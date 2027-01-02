import type { CommitOffer } from "./protocol/gateway-protocol";
import type { CommitDone } from "./types";
import type { GitResult, Project } from "./work-copy";

export class CommitError extends Error {}

export interface CommitHost {
  /** Runs git, or GitHub's `gh`, with `NAME=value` settings added to its environment. */
  run: (program: "git" | "gh", args: string[], env: string[], cwd: string) => Promise<GitResult>;
  projectOf: (dir: string) => Promise<Project | null>;
}

/** What the project's own programs could do is switched off while only looking. */
function lookingArgsFor(root: string): string[] {
  const nullHooks = /^[A-Za-z]:[\\/]/.test(root) ? "NUL" : "/dev/null";
  return [
    "--no-optional-locks",
    "-c",
    `core.hooksPath=${nullHooks}`,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotePath=false",
  ];
}
const QUIET = ["GIT_TERMINAL_PROMPT=0", "GH_PROMPT_DISABLED=1", "LC_ALL=C", "GIT_OPTIONAL_LOCKS=0"];
const MAX_REASON_CHARS = 400;

const literal = (files: readonly string[]): string[] => files.map((f) => `:(top,literal)${f}`);

const normalizeCommitPath = (p: string): string => p.replaceAll("\\", "/").replace(/\/+$/, "");
const isAbsolutePath = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:\//.test(p);

/** The path within the project, or null when it lies elsewhere. */
function pathIn(project: Project, folder: string, path: string): string | null {
  const dir = normalizeCommitPath(folder);
  const normPath = path.replaceAll("\\", "/");
  const inDir = isAbsolutePath(normPath)
    ? normPath
    : `${dir}/${normPath.replace(/^\.\//, "")}`;
  // The folder may be named through a link, and git gives the real place
  const realRoot = normalizeCommitPath(project.root);
  const realPrefix = normalizeCommitPath(project.prefix).replace(/^\/+/, "");
  const real = realPrefix ? `${realRoot}/${realPrefix}` : realRoot;
  const isWin = /^[A-Za-z]:\//.test(realRoot) || /^[A-Za-z]:\//.test(dir);
  const cmp = (s: string) => (isWin ? s.toLowerCase() : s);
  const whole = cmp(inDir).startsWith(`${cmp(dir)}/`) ? `${real}${inDir.slice(dir.length)}` : inDir;
  return cmp(whole).startsWith(`${cmp(realRoot)}/`) && !whole.split("/").includes("..")
    ? whole.slice(realRoot.length + 1)
    : null;
}

/** The end of what a program said, where the reason is. */
function reasonOf(res: GitResult, program: string): string {
  const said = (res.stderr.trim() || res.stdout.trim()).split("\n").slice(-6).join("\n");
  return said.slice(-MAX_REASON_CHARS) || `${program} failed`;
}

/** Deterministic 64-bit FNV-1a hex fingerprint (pure JS, zero Node crypto dependency). */
function fingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function branchNameFor(message: string): string {
  const words = message.split("\n")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `stoa/${words ? `${words.replace(/-+$/, "")}-` : ""}${crypto.randomUUID().slice(0, 6)}`;
}

/** Per-repository serial write queue (shared across linked worktrees via `git-common-dir`). */
const repoWriteTails = new Map<string, Promise<unknown>>();

function withRepoWriteLock<T>(repoKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = repoWriteTails.get(repoKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  repoWriteTails.set(repoKey, settled);
  void settled.finally(() => {
    if (repoWriteTails.get(repoKey) === settled) repoWriteTails.delete(repoKey);
  });
  return next;
}

/** Commits what a reply changed, and opens a pull request of it. */
export function createCommits(host: CommitHost) {
  const ask = async (root: string, args: string[]): Promise<string | null> => {
    const res = await host.run("git", ["-C", root, ...lookingArgsFor(root), ...args], QUIET, root);
    return res.code === 0 ? res.stdout : null;
  };
  /** As the user would run it: with their name, their signature and the project's hooks. */
  const must = async (program: "git" | "gh", root: string, args: string[]): Promise<string> => {
    const res = await host.run(program, program === "git" ? ["-C", root, ...args] : args, QUIET, root);
    if (res.code !== 0) throw new CommitError(reasonOf(res, program));
    return res.stdout;
  };

  /** Canonical lock key shared by a repository and all of its linked worktrees. */
  async function repoLockKey(root: string): Promise<string> {
    const foldWin = (p: string) => (/^[A-Za-z]:\//.test(p) ? p.toLowerCase() : p);
    const abs = await ask(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (abs?.trim()) return foldWin(normalizeCommitPath(abs.trim()));
    const rel = await ask(root, ["rev-parse", "--git-common-dir"]);
    if (rel?.trim()) {
      const cleaned = normalizeCommitPath(rel.trim());
      return foldWin(isAbsolutePath(cleaned) ? cleaned : `${normalizeCommitPath(root)}/${cleaned}`);
    }
    return foldWin(normalizeCommitPath(root));
  }

  /**
   * Computes an atomic `indexToken` covering HEAD, staged index entries, unmerged
   * conflicts, and in-progress merge/rebase/cherry-pick/revert state (inspired by Kiteline).
   * Fails closed if `git status --porcelain=v2` cannot be read.
   */
  async function inspectIndexState(
    root: string,
    opts?: { failClosed?: boolean },
  ): Promise<{
    token: string;
    hasConflicts: boolean;
    inProgressOp: string | null;
    isUnborn: boolean;
  }> {
    const [headSha, porcelainV2, mergeHead, rebaseHead, cherryHead, revertHead, rebaseMerge, rebaseApply] =
      await Promise.all([
        ask(root, ["rev-parse", "--verify", "--quiet", "HEAD"]),
        ask(root, ["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=no"]),
        ask(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]),
        ask(root, ["rev-parse", "--verify", "--quiet", "REBASE_HEAD"]),
        ask(root, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]),
        ask(root, ["rev-parse", "--verify", "--quiet", "REVERT_HEAD"]),
        ask(root, ["rev-parse", "--git-path", "rebase-merge"]),
        ask(root, ["rev-parse", "--git-path", "rebase-apply"]),
      ]);
    if (porcelainV2 === null) {
      if (opts?.failClosed) {
        throw new CommitError("Unable to inspect repository index state (index may be locked) — retry shortly");
      }
      return { token: "", hasConflicts: true, inProgressOp: "unavailable", isUnborn: !headSha?.trim() };
    }
    let rebaseDirOp: string | null = null;
    if (!rebaseHead?.trim() && (rebaseMerge?.trim() || rebaseApply?.trim())) {
      // Check whether rebase-merge/rebase-apply exists via git status header or rev-parse --verify
      const statText = await ask(root, ["rev-parse", "--verify", "--quiet", "ORIG_HEAD"]);
      if (statText?.trim() && /rebase/i.test(porcelainV2)) rebaseDirOp = "rebase";
    }
    const inProgressOp = mergeHead?.trim()
      ? "merge"
      : rebaseHead?.trim() || rebaseDirOp
        ? "rebase"
        : cherryHead?.trim()
          ? "cherry-pick"
          : revertHead?.trim()
            ? "revert"
            : null;
    const entries = porcelainV2.split("\0").filter(Boolean);
    let hasConflicts = false;
    const stagedParts: string[] = [];
    for (const entry of entries) {
      if (entry.startsWith("u ")) {
        hasConflicts = true;
        stagedParts.push(entry);
      } else if (entry.startsWith("1 ")) {
        // Format: `1 XY sub mH mI mW hH hI path` — capture staged state (X != '.') + index mode/hash + path
        const xy = entry.slice(2, 4);
        if (xy[0] && xy[0] !== ".") {
          const cols = entry.split(" ");
          stagedParts.push(`${xy[0]}:${cols[4] ?? ""}:${cols[7] ?? ""}:${cols.slice(8).join(" ")}`);
        }
      }
    }
    stagedParts.sort();
    const isUnborn = !headSha?.trim();
    const raw = `head=${headSha?.trim() ?? "unborn"}|op=${inProgressOp ?? ""}|conf=${hasConflicts ? "1" : "0"}|staged=${stagedParts.join("\n")}`;
    return { token: fingerprint(raw), hasConflicts, inProgressOp, isUnborn };
  }

  async function changed(root: string, files: string[]): Promise<{ all: string[]; untracked: string[] }> {
    if (files.length === 0) return { all: [], untracked: [] };
    const out = await ask(root, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...literal(files)]);
    const lines = (out ?? "").split("\0").filter(Boolean);
    return {
      all: lines.map((l) => l.slice(3)),
      untracked: lines.filter((l) => l.startsWith("??")).map((l) => l.slice(3)),
    };
  }

  /** What could be committed of these files; null when there is nothing, or no branch to commit to. */
  async function offer(folder: string, paths: readonly string[]): Promise<CommitOffer | null> {
    const project = await host.projectOf(folder);
    if (!project) return null;
    const { root } = project;
    const files = [...new Set(paths.flatMap((p) => pathIn(project, folder, p) ?? []))];
    const [{ all }, head, main, remote, idxState] = await Promise.all([
      changed(root, files),
      ask(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
      ask(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
      ask(root, ["remote", "get-url", "origin"]),
      inspectIndexState(root),
    ]);
    const branch = head?.trim();
    if (!branch || all.length === 0 || idxState.hasConflicts || idxState.inProgressOp) return null;
    const mainBranch = main?.trim().replace(/^origin\//, "");
    const isGitHub = /github\.com[:/]/.test(remote ?? "");
    const hasGh = isGitHub && (await host.run("gh", ["--version"], QUIET, root).catch(() => null))?.code === 0;
    return {
      files: all,
      branch,
      isMain: mainBranch ? branch === mainBranch : branch === "main" || branch === "master",
      canOpenPr: hasGh,
      indexToken: idxState.token,
    };
  }

  /** Commits these files as they are now, and nothing else that changed or is staged. */
  async function commit(folder: string, given: CommitOffer, message: string, isOwnBranch: boolean): Promise<CommitDone> {
    const project = await host.projectOf(folder);
    if (!project) throw new CommitError("Not a git project");
    const { root } = project;
    const lockKey = await repoLockKey(root);

    return withRepoWriteLock(lockKey, async () => {
      const now = (await ask(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim();
      // The user agreed to this branch
      if (now !== given.branch) throw new CommitError(`The branch is ${now || "gone"} now, not ${given.branch}`);
      const liveIdx = await inspectIndexState(root, { failClosed: true });
      if (liveIdx.hasConflicts || liveIdx.inProgressOp) {
        throw new CommitError(
          liveIdx.inProgressOp
            ? `Cannot commit while a Git ${liveIdx.inProgressOp} is in progress`
            : "Cannot commit while unresolved merge conflicts exist",
        );
      }
      if (given.indexToken && liveIdx.token !== given.indexToken) {
        throw new CommitError("Repository HEAD or staged index changed since review — refresh and retry");
      }
      const { all, untracked } = await changed(root, given.files);
      if (all.length === 0) throw new CommitError("Nothing to commit");
      const branch = isOwnBranch ? branchNameFor(message) : given.branch;
      if (isOwnBranch) {
        const switched = await host.run("git", ["-C", root, "switch", "--quiet", "--create", branch], QUIET, root);
        // A failing `post-checkout` hook is reported as a failure, but the branch is there by then
        const isThere = async () => (await ask(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim() === branch;
        if (switched.code !== 0 && !(await isThere())) throw new CommitError(reasonOf(switched, "git"));
      }
      try {
        if (untracked.length > 0) await must("git", root, ["add", "--intent-to-add", "--", ...literal(untracked)]);
        await must("git", root, ["commit", "--quiet", "--only", "-m", message, "--", ...literal(all)]);
      } catch (err) {
        if (untracked.length > 0) {
          if (liveIdx.isUnborn) {
            await ask(root, ["rm", "--cached", "--force", "--ignore-unmatch", "--", ...literal(untracked)]);
          } else {
            await ask(root, ["reset", "--quiet", "--", ...literal(untracked)]);
          }
        }
        if (isOwnBranch) {
          await ask(root, ["switch", "--quiet", given.branch]);
          await ask(root, ["branch", "--delete", branch]);
        }
        throw err;
      }
      const hash = (await ask(root, ["rev-parse", "--short", "HEAD"]))?.trim() ?? "";
      return { hash, branch };
    });
  }

  /** Pushes the branch and opens a pull request, or finds the one it already has. Returns its address. */
  async function openPr(folder: string, branch: string): Promise<string> {
    const project = await host.projectOf(folder);
    if (!project) throw new CommitError("Not a git project");
    const { root } = project;
    const lockKey = await repoLockKey(root);
    return withRepoWriteLock(lockKey, async () => {
      await must("git", root, ["push", "--quiet", "--set-upstream", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
      const has = await host.run("gh", ["pr", "view", branch, "--json", "url,state"], QUIET, root);
      if (has.code === 0 && has.stdout.trim()) {
        try {
          const parsed = JSON.parse(has.stdout) as { state?: unknown; url?: unknown };
          if (parsed.state === "OPEN" && typeof parsed.url === "string" && parsed.url.trim()) {
            return parsed.url.trim();
          }
        } catch {
          // Non-JSON output from gh; fall through to creating a PR.
        }
      }
      const message = await must("git", root, ["log", "-1", "--format=%B", `refs/heads/${branch}`]);
      const [title, ...rest] = message.trim().split("\n");
      const out = await must("gh", root, ["pr", "create", "--head", branch, "--title", title, "--body", rest.join("\n").trim()]);
      const url = /https:\/\/\S+/.exec(out)?.[0];
      if (!url) throw new CommitError(out.trim().slice(0, MAX_REASON_CHARS) || "gh gave no address");
      return url;
    });
  }

  return { offer, commit, openPr };
}

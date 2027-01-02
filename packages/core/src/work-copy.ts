import { branchNameFor } from "./commit";
import type { WorkCopy } from "./types";

/** Beyond this many new files the folder probably lacks an ignore list, and copying it would take minutes. */
const MAX_NEW_FILES = 5000;
const MAX_NEW_FILE_BYTES = 50 * 1024 * 1024;
/** More names in one command than this could be refused by the system. */
const BATCH = 500;
const CONFLICT_MARK = /^<{7} /m;
/** Only the user may start what a project's hooks do. The names are for commits that no branch gets to see. */
function gitSettingsFor(homeDir: string): string[] {
  const nullHooks = /^[A-Za-z]:[\\/]/.test(homeDir) ? "NUL" : "/dev/null";
  return [
    `core.hooksPath=${nullHooks}`,
    "core.fsmonitor=false",
    "core.quotePath=false",
    "advice.detachedHead=false",
    "commit.gpgSign=false",
    "user.name=Stoa",
    "user.email=stoa@localhost",
  ].flatMap((setting) => ["-c", setting]);
}

const normalizePath = (p: string): string => p.replaceAll("\\", "/").replace(/\/+$/, "");

function isInsideHome(at: string, home: string): boolean {
  if (!home) return false;
  const win = /^[A-Za-z]:\//.test(home);
  return win
    ? at.toLowerCase().startsWith(`${home.toLowerCase()}/`)
    : at.startsWith(`${home}/`);
}

export class WorkCopyError extends Error {}
class NothingWritten extends WorkCopyError {}

export interface GitResult {
  /** Missing or null when it did not end by itself. */
  code?: number | null;
  stdout: string;
  stderr: string;
}

/** What the host has to offer; the app and the tests run programs in different ways. */
export interface WorkCopyHost {
  homeDir: string;
  /** Runs git with `NAME=value` settings added to its environment. */
  git: (args: string[], env: string[]) => Promise<GitResult>;
  exists: (path: string) => Promise<boolean>;
  sizeOf: (path: string) => Promise<number>;
  readText: (path: string) => Promise<string>;
  makeDir: (path: string) => Promise<unknown>;
  /** Keeps the time of the last change: git goes by that of its index. */
  copyFile: (from: string, to: string) => Promise<unknown>;
  deleteFile: (path: string) => Promise<unknown>;
  listDir: (path: string) => Promise<string[]>;
}

const listOf = (output: string): string[] => output.split("\0").filter(Boolean);
const safeId = (threadId: string): string => threadId.replace(/[^A-Za-z0-9-]/g, "-");
const refOf = (threadId: string): string => `refs/stoa/${safeId(threadId)}`;
const pathspecs = (files: string[], kind: string): string[] => files.map((f) => `:(top,${kind}literal)${f}`);

const batchesOf = (files: string[]): string[][] =>
  Array.from({ length: Math.ceil(files.length / BATCH) }, (_, i) => files.slice(i * BATCH, (i + 1) * BATCH));

export interface Project {
  root: string;
  prefix: string;
}

export type MergeResult =
  /** `copy` is as it is after that, for when it still holds something. */
  | { state: "merged"; files: string[]; copy: WorkCopy }
  /** Both sides changed `files`. Nothing changed in the project; the copy has its changes and marks both versions. */
  | { state: "conflict"; files: string[]; copy: WorkCopy }
  /** Conflict marks are still in `files`. */
  | { state: "unresolved"; files: string[] };

/** The folder the conversation works in. */
export const folderInCopy = (copy: WorkCopy): string => `${copy.root}/${copy.prefix}`.replace(/\/+$/, "");

export function createWorkCopies(host: WorkCopyHost) {
  const home = normalizePath(host.homeDir);
  const copiesDir = `${home}/.stoa/worktrees`;
  const gitSettings = gitSettingsFor(host.homeDir);

  const tryGit = (dir: string, args: string[], env: string[] = []): Promise<GitResult> =>
    host.git(["-C", dir, ...gitSettings, ...args], [...env, "GIT_TERMINAL_PROMPT=0", "LC_ALL=C"]);

  async function git(dir: string, args: string[], env: string[] = []): Promise<string> {
    const res = await tryGit(dir, args, env);
    if (res.code !== 0) throw new WorkCopyError(res.stderr.trim().split("\n").at(-1) || `git ${args[0]} failed`);
    return res.stdout;
  }

  /** The git project `dir` lies in, or null when there is none that a copy can be made of. */
  async function projectOf(dir: string): Promise<Project | null> {
    if (!dir) return null;
    let at = normalizePath(dir);
    // Without developer tools, macOS answers `git` with a dialog, so only a real project may ask
    while (isInsideHome(at, home) && !(await host.exists(`${at}/.git`).catch(() => false))) {
      at = at.slice(0, at.lastIndexOf("/"));
    }
    if (!isInsideHome(at, home)) return null;
    const res = await tryGit(dir, ["rev-parse", "--show-toplevel", "--show-prefix"]).catch(() => null);
    if (res?.code !== 0) return null;
    const [rawRoot = "", rawPrefix = ""] = res.stdout.replaceAll("\r", "").split("\n");
    const root = normalizePath(rawRoot);
    return root ? { root, prefix: rawPrefix } : null;
  }

  const newFiles = async (root: string): Promise<string[]> =>
    listOf(await git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
  /** Git takes only the name of a project within the project, not its files. */
  const isProject = (path: string): boolean => path.endsWith("/");

  /** The other projects within one, also those that were staged. */
  async function projectsIn(root: string): Promise<string[]> {
    const [others, tracked] = await Promise.all([newFiles(root), git(root, ["ls-files", "--stage", "-z"])]);
    const staged = listOf(tracked).filter((line) => line.startsWith("160000 "));
    return [...others.filter(isProject), ...staged.map((line) => `${line.slice(line.indexOf("\t") + 1)}/`)];
  }

  /** New files too large to be kept in the project's history of objects, and projects within it. */
  async function leftOut(root: string, limit = MAX_NEW_FILES): Promise<string[]> {
    const files = await newFiles(root);
    if (files.length > limit) throw new WorkCopyError(`${files.length} new files`);
    const sizes = await Promise.all(files.map((f) => host.sizeOf(`${root}/${f}`)));
    return files.filter((f, i) => isProject(f) || sizes[i] > MAX_NEW_FILE_BYTES);
  }

  /** Runs `use` with an index beside the project's, so that what is staged there stays. */
  async function withOwnIndex<T>(root: string, use: (env: string[], own: string, index: string) => Promise<T>): Promise<T> {
    const index = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim();
    const own = `${index}.stoa-${crypto.randomUUID()}`;
    try {
      return await use([`GIT_INDEX_FILE=${own}`], own, index);
    } finally {
      await host.deleteFile(own).catch(() => undefined);
      await host.deleteFile(`${own}.lock`).catch(() => undefined);
    }
  }

  /** Commits a folder as it is now, on top of `parents`. Neither its files nor what is staged there change. */
  async function snapshot(root: string, parents: string[], without: string[], ignoredToo: string[] = []): Promise<string> {
    return withOwnIndex(root, async (env, own, index) => {
      // Git looks only at files that changed since the index it starts from was written
      if (await host.exists(index)) await host.copyFile(index, own);
      await git(root, ["add", "--all", "--", ":/", ...pathspecs(without.map((f) => f.replace(/\/$/, "")), "exclude,")], env);
      const projects = pathspecs(without.filter(isProject).map((f) => f.slice(0, -1)), "");
      if (projects.length > 0) await git(root, ["rm", "-r", "--quiet", "--cached", "--force", "--ignore-unmatch", "--", ...projects], env);
      for (const files of batchesOf(ignoredToo)) await git(root, ["add", "--force", "--", ...pathspecs(files, "")], env);
      const tree = (await git(root, ["write-tree"], env)).trim();
      const onTop = parents.flatMap((p) => ["-p", p]);
      return (await git(root, ["commit-tree", tree, ...onTop, "-m", "Stoa: state of the project"])).trim();
    });
  }

  const namesBetween = async (root: string, from: string, to: string, paths: string[] = []): Promise<string[]> =>
    listOf(await git(root, ["diff", "--name-only", "--no-renames", "--ignore-submodules=none", "-z", from, to, "--", ...paths]));

  /** Writes the difference of two commits into the files of `root`. */
  async function patchFiles(root: string, from: string, to: string, paths: string[]): Promise<void> {
    const gitDir = (await git(root, ["rev-parse", "--absolute-git-dir"])).trim();
    const patch = `${gitDir}/stoa-${crypto.randomUUID()}.patch`;
    try {
      // What the user set for reading differences must not get into one that is applied
      const plain = ["--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--no-relative", "--no-ext-diff", "--no-textconv"];
      await git(root, ["diff", "--binary", "--no-renames", ...plain, `--output=${patch}`, from, to, "--", ...paths]);
      const res = await tryGit(root, ["apply", "--check", "--whitespace=nowarn", patch]);
      if (res.code !== 0) throw new NothingWritten(res.stderr.trim().split("\n").at(-1));
      await git(root, ["apply", "--whitespace=nowarn", patch]);
    } finally {
      await host.deleteFile(patch).catch(() => undefined);
    }
  }

  /**
   * Git does not take back what it wrote before it failed. What someone else changed meanwhile stays;
   * returns the files that cannot come back because of that.
   */
  async function takeBack(root: string, from: string, to: string, files: string[]): Promise<string[]> {
    const there = await Promise.all(files.map((f) => host.exists(`${root}/${f}`)));
    const now = await snapshot(root, [from], await leftOut(root, Infinity), files.filter((_, k) => there[k]));
    const [changed, notWritten, present] = await Promise.all([
      namesBetween(root, from, now),
      namesBetween(root, to, now),
      git(root, ["ls-tree", "-r", "--name-only", "--full-tree", "-z", now]).then(listOf),
    ]);
    const isChanged = new Set(changed);
    const isNotWritten = new Set(notWritten);
    const isPresent = new Set(present);
    const listed = new Set(files);
    const isWritten = (f: string) => listed.has(f) && !isNotWritten.has(f);
    const foldersOf = (f: string) => [...f.matchAll(/\//g)].map((slash) => f.slice(0, slash.index));
    const others = new Set(present.filter((f) => !isWritten(f)));
    const othersFolders = new Set([...others].flatMap(foldersOf));
    /** Someone else's file or folder is where the file was. */
    const isTaken = (f: string) => othersFolders.has(f) || foldersOf(f).some((folder) => others.has(folder));
    const gone = files.filter((f) => isChanged.has(f) && (!isNotWritten.has(f) || !isPresent.has(f)));
    const ours = gone.filter((f) => !isTaken(f));
    const lost = gone.filter((f) => isTaken(f) && !isPresent.has(f));
    if (ours.length === 0) return lost;
    // In one step, since a file can only come back once the folder in its place is gone
    const before = await withOwnIndex(root, async (env) => {
      await git(root, ["read-tree", now], env);
      for (const some of batchesOf(ours)) await git(root, ["reset", "--quiet", from, "--", ...pathspecs(some, "")], env);
      return (await git(root, ["write-tree"], env)).trim();
    });
    await patchFiles(root, now, before, []);
    return lost;
  }

  /** Brings the difference of two commits into the files of `root`, all of it or nothing. */
  async function applyDifference(root: string, from: string, to: string, without: string[] = []): Promise<string[]> {
    const paths = without.length > 0 ? [":/", ...pathspecs(without, "exclude,")] : [];
    const files = await namesBetween(root, from, to, paths);
    if (files.length === 0) return [];
    try {
      await patchFiles(root, from, to, paths);
    } catch (err) {
      if (err instanceof NothingWritten) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      const missing = await takeBack(root, from, to, files).catch(() => files);
      if (missing.length === 0) throw err;
      // Nothing else keeps what was not committed in them
      const kept = `refs/stoa/before-merge/${crypto.randomUUID().slice(0, 8)}`;
      await git(root, ["update-ref", kept, from]);
      const names = missing.slice(0, 10).join(", ") + (missing.length > 10 ? ", …" : "");
      throw new WorkCopyError(`${reason} (${names}: git show ${kept}:…)`);
    }
    return files;
  }

  /**
   * Copies the project as it is now, with everything that is not committed yet, except what git ignores.
   * Null when other projects lie in it, because their files would be missing.
   */
  async function createWorkCopy(folder: string, { root: repo, prefix }: Project, threadId: string): Promise<WorkCopy | null> {
    if (!home) return null;
    if ((await projectsIn(repo)).length > 0) return null;
    const head = await tryGit(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    const parent = head.code === 0 ? head.stdout.trim() : null;
    const base = await snapshot(repo, parent ? [parent] : [], await leftOut(repo));
    const root = `${copiesDir}/${repo.slice(repo.lastIndexOf("/") + 1)}-${crypto.randomUUID().slice(0, 8)}-${safeId(threadId)}`;
    const copy: WorkCopy = { root, project: folder, repo, prefix, base };
    try {
      await host.makeDir(copiesDir);
      await git(repo, ["update-ref", refOf(threadId), base]);
      await git(repo, ["worktree", "add", "--quiet", "--detach", root, base]);
      // Like in the project, what is not committed there shows as not committed
      if (parent) await git(root, ["reset", "--quiet", "--soft", parent]);
      await host.makeDir(folderInCopy(copy));
      return copy;
    } catch (err) {
      await removeWorkCopy(copy, threadId);
      throw err;
    }
  }

  /** The files that differ from the project the copy was made of. */
  async function changesInCopy(copy: WorkCopy): Promise<string[]> {
    return namesBetween(copy.root, copy.base, await snapshotOfCopy(copy));
  }

  const snapshotOfCopy = async (copy: WorkCopy): Promise<string> =>
    snapshot(copy.root, [copy.base], await projectsIn(copy.root));

  /** What was made in the copy and merging does not bring over: what git ignores, and other projects. */
  async function ignoredInCopy(copy: WorkCopy): Promise<string[]> {
    const [ignored, projects] = await Promise.all([
      git(copy.root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory"]),
      projectsIn(copy.root),
    ]);
    return [...listOf(ignored), ...projects].filter((f) => !/(^|\/)\.DS_Store$/.test(f));
  }

  /** Those of the files that hold both versions between marks in this commit. */
  async function markedIn(root: string, commit: string, files: string[]): Promise<Set<string>> {
    const found = await Promise.all(
      batchesOf(files).map((some) =>
        tryGit(root, ["grep", "--no-color", "-l", "-z", "-I", "-E", "-e", "^<{7} ", commit, "--", ...pathspecs(some, "")]),
      ),
    );
    return new Set(found.flatMap((res) => listOf(res.stdout)).map((f) => f.slice(f.indexOf(":") + 1)));
  }

  const isCopyThere = (copy: WorkCopy): Promise<boolean> => host.exists(`${copy.root}/.git`).catch(() => false);

  /** Brings the changes of a copy into the project's folder, where they stay uncommitted. */
  async function mergeWorkCopy(copy: WorkCopy, threadId: string): Promise<MergeResult> {
    const marked = await Promise.all(
      (copy.conflicts ?? []).map((f) => copy.unmarked?.includes(f) ? false : host.readText(`${copy.root}/${f}`).then((s) => CONFLICT_MARK.test(s), () => false)),
    );
    const unresolved = (copy.conflicts ?? []).filter((_, i) => marked[i]);
    if (unresolved.length > 0) return { state: "unresolved", files: unresolved };

    const [theirs, ours] = await Promise.all([
      leftOut(copy.repo).then((files) => snapshot(copy.repo, [copy.base], files)),
      snapshotOfCopy(copy),
    ]);
    const res = await tryGit(copy.repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", theirs, ours]);
    if (res.code !== 0 && res.code !== 1) {
      throw new WorkCopyError(res.stderr.trim().split("\n").at(-1) || "git merge-tree failed");
    }
    const [merged, ...files] = listOf(res.stdout);
    if (res.code === 0) {
      const changed = await applyDifference(copy.repo, theirs, merged);
      await git(copy.repo, ["update-ref", refOf(threadId), ours]);
      const done: WorkCopy = { ...copy, base: ours, conflicts: undefined, unmarked: undefined, changed: 0 };
      return { state: "merged", files: changed, copy: done };
    }
    const conflicts = [...new Set(files)];
    const withMarks = await markedIn(copy.repo, merged, conflicts);
    const unmarked = conflicts.filter((f) => !withMarks.has(f));
    // Where git just took the project's version, that would replace the conversation's without a word
    const combined = new Set(await namesBetween(copy.repo, theirs, merged));
    await applyDifference(copy.root, ours, merged, unmarked.filter((f) => !combined.has(f)));
    await git(copy.repo, ["update-ref", refOf(threadId), theirs]);
    return { state: "conflict", files: conflicts, copy: { ...copy, base: theirs, conflicts, unmarked } };
  }

  /**
   * Puts the commits that only the copy has on a new branch of the project, whose files stay as they are.
   * Returns its name, or null when there are none. Commits the copy began with lead to its `base`.
   */
  async function keepCommits(copy: WorkCopy): Promise<string | null> {
    const head = await tryGit(copy.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    // A branch that has no commit yet
    if (head.code === 1) return null;
    if (head.code !== 0) throw new WorkCopyError(head.stderr.trim().split("\n").at(-1) || "git rev-parse failed");
    const last = head.stdout.trim();
    const held = [copy.base, "--branches", "--remotes", "--tags"];
    if (!(await git(copy.root, ["rev-list", "--max-count=1", last, "--not", ...held])).trim()) return null;
    const name = branchNameFor(await git(copy.root, ["log", "-1", "--no-show-signature", "--format=%s", last]));
    if ((await tryGit(copy.repo, ["branch", "--no-track", name, last])).code === 0) return name;
    // Next to a branch called "stoa" there can be none called "stoa/…"
    const flat = name.replace("/", "-");
    await git(copy.repo, ["branch", "--no-track", flat, last]);
    return flat;
  }

  /** Deletes a copy with everything in it, also its commits: see `keepCommits`. */
  async function removeWorkCopy(copy: WorkCopy, threadId: string): Promise<void> {
    if (!copy.root.startsWith(`${copiesDir}/`)) return;
    const rel = copy.root.slice(copiesDir.length + 1);
    if (!rel || rel.includes("/") || rel.includes("\\") || rel === "." || rel === "..") return;
    await tryGit(copy.repo, ["worktree", "remove", "--force", copy.root]).catch(() => undefined);
    await tryGit(copy.repo, ["update-ref", "-d", refOf(threadId)]).catch(() => undefined);
  }

  /** Deletes the copies of threads of which only the ids are left. */
  async function removeCopiesOf(threadIds: string[]): Promise<void> {
    if (!home || threadIds.length === 0) return;
    const names = await host.listDir(copiesDir).catch(() => []);
    for (const id of threadIds) {
      for (const name of names.filter((n) => n.endsWith(`-${safeId(id)}`))) {
        const root = `${copiesDir}/${name}`;
        const res = await tryGit(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
        if (res.code !== 0) continue;
        await removeWorkCopy({ root, project: "", repo: res.stdout.trim(), prefix: "", base: "" }, id);
      }
    }
  }

  return {
    projectOf,
    createWorkCopy,
    changesInCopy,
    ignoredInCopy,
    isCopyThere,
    mergeWorkCopy,
    keepCommits,
    removeWorkCopy,
    removeCopiesOf,
  };
}

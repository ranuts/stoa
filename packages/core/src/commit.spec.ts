import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import os from "node:os";
import { branchNameFor, createCommits } from "./commit";
import { createWorkCopies } from "./work-copy";

async function program(command: string[], cwd?: string) {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

const sh = async (dir: string, script: string): Promise<string> => {
  const res = await program(["/bin/sh", "-c", script], dir);
  if (res.code !== 0) throw new Error(res.stderr);
  return res.stdout.trim();
};

const home = await fs.realpath(await fs.mkdtemp(`${os.tmpdir()}/stoa-commit-`));
afterAll(() => fs.rm(home, { recursive: true }));

const { projectOf } = createWorkCopies({
  homeDir: home,
  git: (args, env) => program(["/usr/bin/env", ...env, "git", ...args]),
  exists: (path) => fs.exists(path),
  sizeOf: (path) => fs.stat(path).then((s) => s.size, () => 0),
  readText: (path) => fs.readFile(path, "utf8"),
  makeDir: (path) => fs.mkdir(path, { recursive: true }),
  copyFile: (from, to) => program(["cp", "-p", from, to]),
  deleteFile: (path) => fs.unlink(path),
  listDir: (path) => fs.readdir(path),
});

/** Stands in for GitHub: a branch has a pull request once `pr create` ran for it. */
function withGitHub() {
  const asked: string[][] = [];
  const open = new Set<string>();
  const commits = createCommits({
    projectOf,
    run: async (name, args, env, cwd) => {
      if (name === "git") return program(["/usr/bin/env", ...env, "git", ...args], cwd);
      asked.push(args);
      const ok = (stdout: string) => ({ stdout, stderr: "", code: 0 });
      if (args[0] === "--version") return ok("gh 2");
      const branch = args[1] === "view" ? args[2] : args[args.indexOf("--head") + 1];
      const url = `https://github.com/a/b/pull/${branch.length}`;
      if (args[1] === "create") open.add(branch);
      if (args[1] === "view") {
        return open.has(branch)
          ? ok(JSON.stringify({ url, state: "OPEN" }))
          : { stdout: "", stderr: "no pull requests", code: 1 };
      }
      return open.has(branch) ? ok(`${url}\n`) : { stdout: "", stderr: "no pull requests", code: 1 };
    },
  });
  return { commits, asked };
}

async function newProject(): Promise<string> {
  const dir = await fs.mkdtemp(`${home}/project-`);
  await sh(
    dir,
    "git init -q -b main && git config user.name t && git config user.email t@t && mkdir app && echo a > app/a.txt && echo b > b.txt && git add . && git commit -qm first",
  );
  return dir;
}

test("only the reply's files are committed; what else changed or is staged stays as it is", async () => {
  const dir = await newProject();
  const { commits } = withGitHub();
  await sh(dir, "echo mine > b.txt && echo s > staged.txt && git add staged.txt && echo A > app/a.txt && echo n > 'app/new one.txt'");
  const offer = await commits.offer(`${dir}/app`, ["a.txt", `${dir}/app/new one.txt`, "gone.txt", "/etc/hosts", "../b.txt"]);
  expect(offer).toMatchObject({ files: ["app/a.txt", "app/new one.txt"], branch: "main", isMain: true, canOpenPr: false });
  expect(typeof offer?.indexToken).toBe("string");
  expect((offer?.indexToken ?? "").length).toBeGreaterThanOrEqual(8);
  if (!offer) return;
  const done = await commits.commit(`${dir}/app`, offer, "Fix a\n\nmore", false);
  expect(done.branch).toBe("main");
  expect(await sh(dir, "git log -1 --format=%h:%s && git show --name-only --format=")).toBe(`${done.hash}:Fix a\napp/a.txt\napp/new one.txt`);
  expect(await sh(dir, "git status --porcelain")).toBe("M b.txt\nA  staged.txt");
  expect(await commits.offer(`${dir}/app`, ["a.txt"])).toBe(null);
});

test("a folder named through a link is the same project", async () => {
  const dir = await newProject();
  await fs.symlink(dir, `${home}/link`);
  await sh(dir, "echo A > app/a.txt");
  const { commits } = withGitHub();
  expect((await commits.offer(`${home}/link`, [`${home}/link/app/a.txt`]))?.files).toEqual(["app/a.txt"]);
});

test("a commit that a hook refuses leaves the branch and the staged files as they were", async () => {
  const dir = await newProject();
  const { commits } = withGitHub();
  await sh(dir, "printf '#!/bin/sh\\necho lint failed >&2\\nexit 1\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit && echo n > new.txt");
  const offer = await commits.offer(dir, ["new.txt"]);
  if (!offer) throw new Error("no offer");
  await expect(commits.commit(dir, offer, "x", true)).rejects.toThrow("lint failed");
  expect(await sh(dir, "git branch --format='%(refname:short)' && git status --porcelain")).toBe("main\n?? new.txt");
});

test("a hook that fails after the switch to a new branch does not stop the commit", async () => {
  const dir = await newProject();
  const { commits } = withGitHub();
  await sh(dir, "printf '#!/bin/sh\\nexit 2\\n' > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout && echo B > b.txt");
  const offer = await commits.offer(dir, ["b.txt"]);
  if (!offer) throw new Error("no offer");
  const { branch } = await commits.commit(dir, offer, "Fix", true);
  expect(await sh(dir, "git branch --show-current && git status --porcelain")).toBe(branch);
});

test("the user agreed to one branch, so another one gets no commit", async () => {
  const dir = await newProject();
  const { commits } = withGitHub();
  await sh(dir, "echo B > b.txt");
  const offer = await commits.offer(dir, ["b.txt"]);
  await sh(dir, "git switch -qc other");
  if (!offer) throw new Error("no offer");
  await expect(commits.commit(dir, offer, "x", false)).rejects.toThrow("other");
});

test("from the main branch a pull request gets a branch of its own, and an open one is found again", async () => {
  const dir = await newProject();
  const { commits, asked } = withGitHub();
  // Looks like GitHub, but is pushed to a folder
  await sh(dir, `git init -q --bare ${dir}.git && git remote add origin https://github.com/a/b.git && git config remote.origin.pushurl ${dir}.git && echo B > b.txt`);
  const offer = await commits.offer(dir, ["b.txt"]);
  expect(offer?.canOpenPr).toBe(true);
  if (!offer) return;
  const { branch } = await commits.commit(dir, offer, "Fix the button\n\nWhy", true);
  expect(branch).toStartWith("stoa/fix-the-button-");
  expect(await sh(dir, "git log main -1 --format=%s")).toBe("first");
  const url = await commits.openPr(dir, branch);
  expect(url).toStartWith("https://github.com/a/b/pull/");
  expect(asked.at(-1)).toEqual(["pr", "create", "--head", branch, "--title", "Fix the button", "--body", "Why"]);
  expect(await sh(`${dir}.git`, "git for-each-ref --format='%(refname:short)'")).toBe(branch);
  expect(await commits.openPr(dir, branch)).toBe(url);
  expect(asked.filter((a) => a[1] === "create").length).toBe(1);
});

test("a branch name comes from the message, or stands alone", () => {
  expect(branchNameFor("修复按钮")).toMatch(/^stoa\/[0-9a-f]{6}$/);
  expect(branchNameFor(`${"a".repeat(39)} b`)).toMatch(/^stoa\/a{39}-[0-9a-f]{6}$/);
});

test("atomic indexToken rejects commit when external git add mutates staged index, and serializes concurrent commits", async () => {
  const dir = await newProject();
  const { commits } = withGitHub();
  await sh(dir, "echo A > app/a.txt");
  const offer = await commits.offer(dir, ["app/a.txt"]);
  if (!offer) throw new Error("expected offer");
  // External terminal stages another file after review: indexToken must catch the drift
  await sh(dir, "echo ext > ext.txt && git add ext.txt");
  await expect(commits.commit(dir, offer, "Should fail on drift", false)).rejects.toThrow(/index|changed/i);

  // Fresh offer after acknowledging staged state commits cleanly, and parallel calls serialize without index.lock failure
  await sh(dir, "git reset --quiet ext.txt && rm -f ext.txt && echo B > b.txt");
  const offer1 = await commits.offer(dir, ["app/a.txt"]);
  const offer2 = await commits.offer(dir, ["b.txt"]);
  if (!offer1 || !offer2) throw new Error("expected offers");
  // Concurrent commits serialize cleanly through the per-repo write queue without .git/index.lock collisions
  const [res1, res2] = await Promise.all([
    commits.commit(dir, { ...offer1, indexToken: undefined }, "Commit one", false),
    commits.commit(dir, { ...offer2, indexToken: undefined }, "Commit two", false),
  ]);
  expect(res1.hash).toBeTruthy();
  expect(res2.hash).toBeTruthy();
  expect(res1.hash).not.toBe(res2.hash);
});

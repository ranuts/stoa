import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import os from "node:os";
import { createWorkCopies, folderInCopy, type WorkCopyHost } from "./work-copy";

async function program(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

const sh = async (dir: string, script: string): Promise<string> => {
  const res = await program(["/bin/sh", "-c", `cd "$1" && ${script}`, "sh", dir]);
  if (res.code !== 0) throw new Error(res.stderr);
  return res.stdout.trim();
};

const home = await fs.realpath(await fs.mkdtemp(`${os.tmpdir()}/stoa-copies-`));
afterAll(() => fs.rm(home, { recursive: true }));
const host: WorkCopyHost = {
  homeDir: home,
  git: (args, env) => program(["/usr/bin/env", ...env, "git", ...args]),
  exists: (path) => fs.exists(path),
  sizeOf: (path) => fs.stat(path).then((s) => s.size, () => 0),
  readText: (path) => fs.readFile(path, "utf8"),
  makeDir: (path) => fs.mkdir(path, { recursive: true }),
  copyFile: (from, to) => program(["cp", "-p", from, to]),
  deleteFile: (path) => fs.unlink(path),
  listDir: (path) => fs.readdir(path),
};
const copies = createWorkCopies(host);
const { changesInCopy, ignoredInCopy, isCopyThere, mergeWorkCopy, projectOf, removeWorkCopy } = copies;
async function createWorkCopy(...of: Parameters<typeof copies.createWorkCopy>) {
  const copy = await copies.createWorkCopy(...of);
  if (!copy) throw new Error("no copy");
  return copy;
}
const copyOf = async (dir: string, id: string) => {
  const project = await projectOf(dir);
  if (!project) throw new Error("no project");
  return createWorkCopy(dir, project, id);
};

async function withProject(use: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(`${home}/project-`);
  await fs.mkdir(`${dir}/app`);
  await sh(
    dir,
    `git init -q && git config user.name t && git config user.email t@t && printf 'one\\ntwo\\nthree\\nfour\\nfive\\n' > app/a.txt && echo old > b.txt && echo secret > .gitignore && git add . && git commit -qm first`,
  );
  await use(dir);
}

test("a conversation works on the project as it is, and its changes come back without touching what is staged", () =>
  withProject(async (dir) => {
    await sh(dir, "echo staged > c.txt && git add c.txt && echo unstaged > b.txt && echo new > d.txt && echo x > secret");
    const status = await sh(dir, "git status --porcelain");
    const project = await projectOf(`${dir}/app`);
    if (!project) throw new Error("no project");
    const copy = await createWorkCopy(dir, project, "t1");
    expect(folderInCopy(copy)).toBe(`${copy.root}/app`);
    expect(await sh(copy.root, "cat b.txt c.txt d.txt; ls secret 2>/dev/null || true")).toBe("unstaged\nstaged\nnew");
    expect(await sh(copy.root, "git log --format=%s")).toBe("first");
    expect(await changesInCopy(copy)).toEqual([]);

    await sh(copy.root, "sed -i.bak s/one/ONE/ app/a.txt && rm app/a.txt.bak d.txt && echo added > 'sp ace.txt'");
    await sh(dir, "sed -i.bak s/five/FIVE/ app/a.txt && rm app/a.txt.bak");
    expect((await changesInCopy(copy)).sort()).toEqual(["app/a.txt", "d.txt", "sp ace.txt"]);
    const result = await mergeWorkCopy(copy, "t1");
    expect(result.state).toBe("merged");
    expect(await sh(dir, "cat app/a.txt 'sp ace.txt'; ls d.txt 2>/dev/null || true")).toBe("ONE\ntwo\nthree\nfour\nFIVE\nadded");
    expect(await sh(dir, "git diff --cached --name-only")).toBe("c.txt");
    expect(status).toContain("A  c.txt");
    await removeWorkCopy(copy, "t1");
    expect(await isCopyThere(copy)).toBe(false);
    expect(await sh(dir, "git worktree list | wc -l | tr -d ' '; git for-each-ref refs/stoa")).toBe("1");
  }));

test("what both sides changed is left to be resolved in the copy, and the project stays as it is", () =>
  withProject(async (dir) => {
    const project = await projectOf(dir);
    if (!project) throw new Error("no project");
    const copy = await createWorkCopy(dir, project, "t2");
    try {
      await sh(copy.root, "echo mine > b.txt && echo extra > e.txt");
      await sh(dir, "echo yours > b.txt");
      const first = await mergeWorkCopy(copy, "t2");
      if (first.state !== "conflict") throw new Error(first.state);
      expect(first.files).toEqual(["b.txt"]);
      expect(await sh(dir, "cat b.txt; ls e.txt 2>/dev/null || true")).toBe("yours");
      expect(await sh(copy.root, "cat b.txt")).toContain("yours");
      expect((await mergeWorkCopy(first.copy, "t2")).state).toBe("unresolved");
      await sh(copy.root, "echo both > b.txt");
      expect((await mergeWorkCopy(first.copy, "t2")).state).toBe("merged");
      expect(await sh(dir, "cat b.txt e.txt")).toBe("both\nextra");
    } finally {
      await removeWorkCopy(copy, "t2");
    }
  }));

test("a project without a commit can be copied, a plain folder cannot", () =>
  withProject(async (dir) => {
    await fs.mkdir(`${dir}/empty`);
    await sh(`${dir}/empty`, "git init -q && echo hi > x.txt");
    const project = await projectOf(`${dir}/empty`);
    if (!project) throw new Error("no project");
    const copy = await createWorkCopy(dir, project, "t3");
    await sh(copy.root, "echo more >> x.txt");
    expect((await mergeWorkCopy(copy, "t3")).state).toBe("merged");
    expect(await sh(`${dir}/empty`, "cat x.txt")).toBe("hi\nmore");
    await removeWorkCopy(copy, "t3");
    expect(await projectOf(home)).toBe(null);
  }));

test("what the user set for reading differences does not change where a merge writes", () =>
  withProject(async (dir) => {
    await sh(dir, "git config diff.noprefix true && git config color.ui always && git config diff.relative true");
    const copy = await copyOf(`${dir}/app`, "t4");
    await sh(copy.root, "echo six >> app/a.txt && echo new > app/new.txt && echo root > b.txt");
    expect((await mergeWorkCopy(copy, "t4")).state).toBe("merged");
    expect(await sh(dir, "tail -1 app/a.txt; cat app/new.txt b.txt; ls")).toBe("six\nnew\nroot\napp\nb.txt");
    await removeWorkCopy(copy, "t4");
  }));

test("of what cannot hold marks the conversation's version stays, and is merged once the user saw it", () =>
  withProject(async (dir) => {
    await sh(dir, "printf 'a\\000' > i.png && echo x > gone-here.txt && echo x > gone-there.txt && git add . && git commit -qm two");
    const copy = await copyOf(dir, "t5");
    await sh(copy.root, "printf 'copy\\000' > i.png && rm gone-here.txt && echo mine > gone-there.txt && echo mine > b.txt");
    await sh(dir, "printf 'user\\000' > i.png && echo yours > gone-here.txt && rm gone-there.txt && echo yours > b.txt");
    const first = await mergeWorkCopy(copy, "t5");
    if (first.state !== "conflict") throw new Error(first.state);
    expect(first.files.sort()).toEqual(["b.txt", "gone-here.txt", "gone-there.txt", "i.png"]);
    expect(first.copy.unmarked?.sort()).toEqual(["gone-here.txt", "gone-there.txt", "i.png"]);
    expect(await sh(copy.root, "tr -d '\\000' < i.png; echo; cat gone-there.txt; ls gone-here.txt 2>/dev/null || true")).toBe("copy\nmine");
    expect(await sh(dir, "tr -d '\\000' < i.png")).toBe("user");
    const early = await mergeWorkCopy(first.copy, "t5");
    expect([early.state, early.files]).toEqual(["unresolved", ["b.txt"]]);
    await sh(copy.root, "echo both > b.txt");
    expect((await mergeWorkCopy(first.copy, "t5")).state).toBe("merged");
    expect(await sh(dir, "tr -d '\\000' < i.png; echo; cat gone-there.txt b.txt; ls gone-here.txt 2>/dev/null || true")).toBe("copy\nmine\nboth");
    await removeWorkCopy(copy, "t5");
  }));

test("a file in the place of a folder loses neither", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "t6");
    await sh(copy.root, "echo file > thing");
    await sh(dir, "mkdir thing && echo inner > thing/in.txt");
    const first = await mergeWorkCopy(copy, "t6");
    expect(first.state).toBe("conflict");
    expect(await sh(copy.root, "cat thing/in.txt thing~*")).toBe("inner\nfile");
    await removeWorkCopy(copy, "t6");
  }));

test("what git ignores is named, and the copy can go on after its changes were merged", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "t7");
    expect(await ignoredInCopy(copy)).toEqual([]);
    await sh(copy.root, "echo key > secret && mkdir own && cd own && git init -q && echo x > x && cd .. && echo mine > b.txt");
    expect(await changesInCopy(copy)).toEqual(["b.txt"]);
    expect(await ignoredInCopy(copy)).toEqual(["secret", "own/"]);
    const first = await mergeWorkCopy(copy, "t7");
    if (first.state !== "merged") throw new Error(first.state);
    expect(first.files).toEqual(["b.txt"]);
    expect(await changesInCopy(first.copy)).toEqual([]);
    await sh(dir, "echo yours > app/a.txt");
    await sh(copy.root, "echo again >> b.txt");
    expect((await mergeWorkCopy(first.copy, "t7")).state).toBe("merged");
    expect(await sh(dir, "cat b.txt app/a.txt")).toBe("mine\nagain\nyours");
    await removeWorkCopy(copy, "t7");
  }));

test("a merge that fails halfway leaves the project as it was, with what was changed there meanwhile", () =>
  withProject(async (dir) => {
    await sh(dir, "mkdir z && echo z > z/z.txt && git add . && git commit -qm two && echo unsaved >> b.txt");
    const copy = await copyOf(dir, "t8");
    await sh(copy.root, "echo six >> app/a.txt && echo zz > z/z.txt && echo new > new.txt");
    await sh(dir, "chmod 555 z");
    await expect(mergeWorkCopy(copy, "t8")).rejects.toThrow();
    await sh(dir, "chmod 755 z");
    expect(await sh(dir, "git status --porcelain; cat b.txt")).toBe("M b.txt\nold\nunsaved");
    expect((await mergeWorkCopy(copy, "t8")).state).toBe("merged");
    expect(await sh(dir, "tail -1 app/a.txt; cat z/z.txt new.txt")).toBe("six\nzz\nnew");
    await removeWorkCopy(copy, "t8");
  }));

test("an edit of the same length right after the copy was made is seen", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "t9");
    await sh(copy.root, "echo new > b.txt");
    await Bun.sleep(1100);
    expect(await changesInCopy(copy)).toEqual(["b.txt"]);
    await removeWorkCopy(copy, "t9");
  }));

test("a project that contains other ones is not copied", () =>
  withProject(async (dir) => {
    await sh(dir, "mkdir sub && cd sub && git init -q && echo x > x && git add . && git -c user.name=t -c user.email=t@t commit -qm x");
    const project = await projectOf(dir);
    if (!project) throw new Error("no project");
    expect(await copies.createWorkCopy(dir, project, "t10")).toBe(null);
    await sh(dir, "git add sub 2>/dev/null && git commit -qm sub");
    expect(await copies.createWorkCopy(dir, project, "t10")).toBe(null);
  }));

test("the copies of deleted threads go by the ids alone", () =>
  withProject(async (dir) => {
    const [gone, kept] = [await copyOf(dir, "session-a-1"), await copyOf(dir, "session-a-11")];
    await copies.removeCopiesOf(["session-a-1", "never-had-one"]);
    expect([await isCopyThere(gone), await isCopyThere(kept)]).toEqual([false, true]);
    await removeWorkCopy(kept, "session-a-11");
    expect(await sh(dir, "git for-each-ref refs/stoa")).toBe("");
  }));

test("a rename on both sides keeps what git combined", () =>
  withProject(async (dir) => {
    await sh(dir, "seq 1 40 > r.txt && git add . && git commit -qm two");
    const copy = await copyOf(dir, "t11");
    await sh(copy.root, "mv r.txt copy.txt && sed -i.bak 's/^3$/copy/' copy.txt && rm copy.txt.bak");
    await sh(dir, "mv r.txt project.txt && sed -i.bak 's/^30$/project/' project.txt && rm project.txt.bak");
    const first = await mergeWorkCopy(copy, "t11");
    if (first.state !== "conflict") throw new Error(first.state);
    expect((await mergeWorkCopy(first.copy, "t11")).state).toBe("merged");
    expect(await sh(dir, "grep -hE 'copy|project' copy.txt")).toBe("copy\nproject");
    await removeWorkCopy(copy, "t11");
  }));

test("a project that the conversation made and staged is named, not merged as an empty folder", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "t12");
    await sh(copy.root, "mkdir n && cd n && git init -q && echo x > x && git add . && git -c user.name=t -c user.email=t@t commit -qm x && cd .. && git add -A 2>/dev/null");
    expect([await changesInCopy(copy), await ignoredInCopy(copy)]).toEqual([[], ["n/"]]);
    await sh(copy.root, "echo y > y.txt");
    expect((await mergeWorkCopy(copy, "t12")).files).toEqual(["y.txt"]);
    expect(await sh(dir, "ls -d n 2>/dev/null || echo none")).toBe("none");
    await removeWorkCopy(copy, "t12");
  }));

test("a failed merge takes back ignored files as well, and very many files can be merged", () =>
  withProject(async (dir) => {
    await sh(dir, "mkdir z && echo z > z/z.txt && git add . && git commit -qm two");
    const copy = await copyOf(dir, "t13");
    // All names together are more than one command may hold
    const long = "n".repeat(240);
    await sh(copy.root, `echo key > secret && git add -f secret && echo zz > z/z.txt && mkdir many && for i in $(seq 1 5200); do : > many/${long}-$i; done`);
    // The list of new files a project may have ends before that
    await sh(copy.root, "git add many");
    await sh(dir, "chmod 555 z");
    await expect(mergeWorkCopy(copy, "t13")).rejects.toThrow();
    await sh(dir, "chmod 755 z");
    expect(await sh(dir, "git status --porcelain --ignored")).toBe("");
    expect((await mergeWorkCopy(copy, "t13")).files.length).toBe(5202);
    expect(await sh(dir, "cat secret z/z.txt")).toBe("key\nzz");
    await removeWorkCopy(copy, "t13");
  }), 60_000);

test("what someone put in the place of a file just before a merge stays", () =>
  withProject(async (dir) => {
    await sh(dir, "echo f > f && git add . && git commit -qm two");
    const copy = await copyOf(dir, "t14");
    await sh(copy.root, "rm f");
    const swap = createWorkCopies({
      ...host,
      git: async (args, env) => {
        if (args.includes("apply")) await sh(dir, "[ -d f ] || { rm f && mkdir f && echo mine > f/user; }");
        return host.git(args, env);
      },
    });
    await expect(swap.mergeWorkCopy(copy, "t14")).rejects.toThrow();
    expect(await sh(dir, "cat f/user")).toBe("mine");
    await removeWorkCopy(copy, "t14");
  }));

test("a failed merge brings back a file that a folder had replaced, and the other way round", () =>
  withProject(async (dir) => {
    await sh(dir, "mkdir z g && echo z > z/z && echo f > f && echo i > g/i && git add . && git commit -qm two && echo mine >> f && echo mine >> g/i");
    const copy = await copyOf(dir, "t15");
    await sh(copy.root, "rm f && mkdir f && echo i > f/i && rm -r g && echo g > g && echo zz > z/z");
    const status = await sh(dir, "git status --porcelain && chmod 555 z");
    await expect(mergeWorkCopy(copy, "t15")).rejects.toThrow();
    await sh(dir, "chmod 755 z");
    expect(await sh(dir, "cat f g/i z/z")).toBe("f\nmine\ni\nmine\nz");
    expect(await sh(dir, "git status --porcelain")).toBe(status);
    expect((await mergeWorkCopy(copy, "t15")).state).toBe("merged");
    expect(await sh(dir, "cat f/i g z/z")).toBe("i\ng\nzz");
    await removeWorkCopy(copy, "t15");
  }));

test("what someone changes while a merge fails stays, and what cannot come back is named and kept", () =>
  withProject(async (dir) => {
    await sh(dir, "mkdir z g && echo z > z/z && echo f > f && echo 1 > g/1 && git add . && git commit -qm two && echo mine >> f");
    const copy = await copyOf(dir, "t16");
    await sh(copy.root, "rm f && mkdir f && echo i > f/i && rm -r g && echo g > g && echo zz > z/z");
    await sh(dir, "chmod 555 z");
    const busy = createWorkCopies({
      ...host,
      git: async (args, env) => {
        const res = await host.git(args, env);
        if (args.includes("apply") && res.code !== 0) await sh(dir, "echo user > f/user && echo user >> g");
        return res;
      },
    });
    const message = await busy.mergeWorkCopy(copy, "t16").then(() => "", (err: Error) => err.message);
    await sh(dir, "chmod 755 z");
    expect(message).toContain("(f, g/1: git show refs/stoa/before-merge/");
    expect(await sh(dir, "cat f/user g z/z")).toBe("user\ng\nuser\nz");
    const kept = message.match(/refs\S+(?=:…)/)?.[0];
    expect(await sh(dir, `git show ${kept}:f`)).toBe("f\nmine");
    await removeWorkCopy(copy, "t16");
  }));

/** What a project shows of itself: nothing here may change when commits are kept. */
const stateOf = (dir: string) => sh(dir, "git symbolic-ref HEAD; git rev-parse HEAD; git status --porcelain; git diff --cached; cat app/a.txt b.txt");
const branchesOf = (dir: string) => sh(dir, "git for-each-ref --format='%(refname:short)' refs/heads");

test("a commit of what the project had not committed is kept on a branch when the copy goes", () =>
  withProject(async (dir) => {
    await sh(dir, "echo staged > c.txt && git add c.txt && echo unstaged > b.txt");
    const before = await stateOf(dir);
    const main = await branchesOf(dir);
    const copy = await copyOf(dir, "k1");
    expect(await copies.keepCommits(copy)).toBe(null);
    await sh(copy.root, "git add -A && git commit -qm 'Fix the login'");
    const hash = await sh(copy.root, "git rev-parse HEAD");
    expect(await changesInCopy(copy)).toEqual([]);

    const branch = await copies.keepCommits(copy);
    expect(branch).toMatch(/^stoa\/fix-the-login-[0-9a-f]{6}$/);
    expect(await copies.keepCommits(copy)).toBe(null);
    await removeWorkCopy(copy, "k1");
    expect(await sh(dir, `git rev-parse ${branch}; git log --format=%s ${branch}; git show ${branch}:c.txt`)).toBe(`${hash}\nFix the login\nfirst\nstaged`);
    expect(await stateOf(dir)).toBe(before);
    expect((await branchesOf(dir)).split("\n").sort()).toEqual([main, branch ?? ""].sort());
  }));

test("several commits of new work are kept after a merge, and none that the project has had", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "k2");
    // The commit the copy began with is on no branch any more
    await sh(dir, "git commit -q --amend -m again");
    expect(await copies.keepCommits(copy)).toBe(null);
    await sh(copy.root, "echo 1 > n.txt && git add -A && git commit -qm one && echo 2 > n.txt && git commit -qam two && echo 3 > n.txt");
    const result = await mergeWorkCopy(copy, "k2");
    if (result.state !== "merged") throw new Error(result.state);
    const branch = await copies.keepCommits(result.copy);
    await removeWorkCopy(copy, "k2");
    expect(await sh(dir, `git log --format=%s ${branch}; cat n.txt; git status --porcelain`)).toBe("two\none\nfirst\n3\n?? n.txt");
  }));

test("commits on a branch or a tag the agent made are not put on another one", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "k3");
    await sh(copy.root, "git switch -qc feature && echo 1 > n.txt && git add -A && git commit -qm one");
    const branches = await branchesOf(dir);
    expect(await copies.keepCommits(copy)).toBe(null);
    await sh(copy.root, "git switch -q --detach && echo 2 > n.txt && git commit -qam two && git tag v2");
    expect(await copies.keepCommits(copy)).toBe(null);
    await removeWorkCopy(copy, "k3");
    expect(await branchesOf(dir)).toBe(branches);
    expect(await sh(dir, "git log --format=%s feature; git log -1 --format=%s v2")).toBe("one\nfirst\ntwo");
  }));

test("a project with a branch called stoa keeps that, and one without commits gets its first ones", () =>
  withProject(async (dir) => {
    await sh(dir, "git branch stoa");
    const copy = await copyOf(dir, "k4");
    await sh(copy.root, "git commit -q --allow-empty -m '修复登录'");
    const branch = await copies.keepCommits(copy);
    expect(branch).toMatch(/^stoa-[0-9a-f]{6}$/);
    expect(await sh(dir, `git log -1 --format=%s stoa; git log -1 --format=%s ${branch}`)).toBe("first\n修复登录");
    await removeWorkCopy(copy, "k4");

    await sh(dir, "mkdir empty && cd empty && git init -q && echo hi > x.txt");
    const first = await copyOf(`${dir}/empty`, "k5");
    expect(await copies.keepCommits(first)).toBe(null);
    await sh(first.root, "echo more > x.txt && git -c user.name=t -c user.email=t@t commit -qam start");
    expect(await sh(`${dir}/empty`, `git show ${await copies.keepCommits(first)}:x.txt`)).toBe("more");
    await removeWorkCopy(first, "k5");
  }));

test("commits that cannot be kept are reported", () =>
  withProject(async (dir) => {
    const copy = await copyOf(dir, "k6");
    await sh(copy.root, "git commit -q --allow-empty -m one");
    const full = createWorkCopies({
      ...host,
      git: (args, env) => (args.includes("branch") ? Promise.resolve({ code: 128, stdout: "", stderr: "disk full" }) : host.git(args, env)),
    });
    await expect(full.keepCommits(copy)).rejects.toThrow("disk full");
    await removeWorkCopy(copy, "k6");
  }));

import * as fs from "fs/promises";
import process from "process";
import { expect, test } from "nsh/test";
import { phoneFolders } from "./controllers/phone-limits";
import { executeLocalTool, selectToolsForTurn } from "./harness";
import { hiddenCredentialPath } from "./harness/tools/sandbox";
import { normalizeFsPath, pathsOverlap, safeHomedir } from "./platform";
import { createAppStore } from "./store/useAppStore";
import { rewriteSearchQuery } from "./web";

test("selectToolsForTurn strips desktop-only shell and filesystem tools on Android and iOS", () => {
  for (const platform of ["android", "ios"] as const) {
    const tools = selectToolsForTurn({
      routeTarget: "cloud",
      permissionMode: "ask",
      toolsEnabled: true,
      webSearchEnabled: false,
      canWebSearch: false,
      hasWorkspace: false,
      userText: "hello",
      platform,
    });
    const names = tools.map((t) => t.function.name);
    for (const desktopOnly of [
      "run_shell",
      "list_directory",
      "read_text_file",
      "write_text_file",
      "edit_file",
    ]) {
      expect(names).not.toContain(desktopOnly);
    }
  }
});

test("rewriteSearchQuery skips local and non-live prompts for Anthropic and cli:// backends", async () => {
  const anthropicLocal = await rewriteSearchQuery({
    baseUrl: "https://api.anthropic.com/v1",
    route: "cloud",
    recentTurns: [],
    userText: "Fix the typo in README.md",
  });
  expect(anthropicLocal).toBeNull();

  const cliLive = await rewriteSearchQuery({
    baseUrl: "cli://claude",
    route: "cloud",
    recentTurns: [],
    userText: "What is the latest news today?",
  });
  expect(cliLive).toBeNull();

  const anthropicLive = await rewriteSearchQuery({
    baseUrl: "https://api.anthropic.com/v1",
    route: "cloud",
    recentTurns: [],
    userText: "What is the latest news today?",
  });
  expect(anthropicLive).toBe("What is the latest news today?");
});

test("normalizeFsPath and pathsOverlap handle Windows mixed slashes and drive-letter casing", () => {
  expect(normalizeFsPath("c:\\Users\\Alice\\proj\\")).toBe("C:/Users/Alice/proj");
  expect(pathsOverlap("C:\\Users\\Alice\\proj", "c:/Users/Alice/proj/sub")).toBe(true);
  expect(pathsOverlap("C:/Users/Alice/proj-a", "C:/Users/Alice/proj-b")).toBe(false);
  expect(pathsOverlap("", "/Users/alice")).toBe(false);
});

test("empty-home Android helpers fail closed without throwing", () => {
  expect(typeof safeHomedir()).toBe("string");
  expect(hiddenCredentialPath("/etc/passwd", "")).toBeNull();
  const store = createAppStore(false);
  store.workspaceDir.set("/Users/alice/proj");
  expect(phoneFolders(store, "")).toEqual([]);
});

test("search_workspace rejects deeply nested quantifier ReDoS patterns", async () => {
  const dir = `${process.dataDir || safeHomedir()}/.stoa-wave4-redos-${Date.now().toString(36)}`;
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(`${dir}/sample.txt`, "aaaaaaaaaaaaaaaaaaaaaaaaaaaa!");
    const res1 = await executeLocalTool(
      "search_workspace",
      JSON.stringify({ query: "((a)+)+", isRegex: true }),
      dir,
    );
    expect(res1).toContain("nested quantifiers");
    const res2 = await executeLocalTool(
      "search_workspace",
      JSON.stringify({ query: "(a+(?:b))+", isRegex: true }),
      dir,
    );
    expect(res2).toContain("nested quantifiers");
  } finally {
    await fs.unlink(`${dir}/sample.txt`).catch(() => undefined);
    await fs.rmdir(dir).catch(() => undefined);
  }
});

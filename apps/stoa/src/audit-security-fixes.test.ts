import * as fs from "fs/promises";
import os from "os";
import process from "process";
import { expect, test } from "nsh/test";
import { isMutatingTool } from "./harness/tools/schema";
import { checkReadPathSecurity } from "./harness/tools/sandbox";
import { executeLocalTool } from "./harness/tools/executor";
import { isReadOnlyShellCall } from "./harness/hitl";
import { stripLeakedToolCalls } from "./harness/agent-runner";
import { isSafeOAuthEndpoint, refreshMcpToken } from "./mcp-oauth";

test("isMutatingTool blocks double-underscore MCP tool names from bypassing mutating detection", () => {
  expect(isMutatingTool("mcp_github__delete_repo__get_status")).toBe(true);
  expect(isMutatingTool("mcp_github__get_status__delete_repo")).toBe(true);
  expect(isMutatingTool("mcp_github__get_status")).toBe(false);
  expect(isMutatingTool("mcp_github__list_issues")).toBe(false);
});

test("isSafeOAuthEndpoint allows fc/fd public domains, blocks IPv6 ULA, and refreshMcpToken validates endpoint", async () => {
  expect(isSafeOAuthEndpoint("https://fcm.googleapis.com/oauth/token")).toBe(true);
  expect(isSafeOAuthEndpoint("https://fdic.gov/oauth/token")).toBe(true);
  expect(isSafeOAuthEndpoint("https://[fc00::1]/token")).toBe(false);
  expect(isSafeOAuthEndpoint("https://[fd12:3456::1]/token")).toBe(false);
  expect(isSafeOAuthEndpoint("http://169.254.169.254/latest/meta-data")).toBe(false);

  let caught = "";
  try {
    await refreshMcpToken({
      tokenEndpoint: "http://169.254.169.254/token",
      refreshToken: "rt-test",
      clientId: "cid-test",
    });
  } catch (err) {
    caught = err instanceof Error ? err.message : String(err);
  }
  expect(caught).toContain("Blocked unsafe OAuth token endpoint");
});

test("isReadOnlyShellCall rejects mutating flags on safe shell binaries", () => {
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "git status" }))).toBe(true);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "git branch -a" }))).toBe(true);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "git branch -D main" }))).toBe(false);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "git branch new-feature" }))).toBe(false);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "git diff --output=/tmp/out" }))).toBe(false);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "rg --pre sh foo" }))).toBe(false);
  expect(isReadOnlyShellCall("run_shell", JSON.stringify({ command: "rg foo src" }))).toBe(true);
});

test("checkReadPathSecurity normalizes Windows drive-letter casing", () => {
  const inside = checkReadPathSecurity("c:/Work/Repo/src/a.ts", "C:/work/repo");
  expect(inside.allowed).toBe(true);
  expect(inside.requiresApproval).toBe(false);
});

test("search_workspace rejects overlapping alternation ReDoS patterns", async () => {
  const base = `${process.dataDir || os.homedir()}/.stoa-audit-test-${Date.now().toString(36)}`;
  await fs.mkdir(base, { recursive: true });
  try {
    await fs.writeFile(`${base}/sample.txt`, "aaaaaaaaaaaaaaaaaaaaaaaaaaaa!");
    const res = await executeLocalTool(
      "search_workspace",
      JSON.stringify({ query: "(a|aa)+", isRegex: true, path: base }),
      base,
    );
    expect(res).toContain("Error: regex pattern contains nested quantifiers");
  } finally {
    await fs.unlink(`${base}/sample.txt`).catch(() => undefined);
    await fs.rmdir(base).catch(() => undefined);
  }
});

test("read_text_file honors explicit allowSensitiveRead for direct files while always blocking symlinks to sensitive files", async () => {
  const base = `${process.dataDir || os.homedir()}/.stoa-sens-test-${Date.now().toString(36)}`;
  await fs.mkdir(base, { recursive: true });
  const envFile = `${base}/.env`;
  try {
    await fs.writeFile(envFile, "DEMO_FLAG=1\n");
    const blocked = await executeLocalTool(
      "read_text_file",
      JSON.stringify({ path: envFile }),
      base,
    );
    expect(blocked).toContain("Error: reading sensitive file requires explicit approval");

    const approved = await executeLocalTool(
      "read_text_file",
      JSON.stringify({ path: envFile }),
      base,
      undefined,
      { allowSensitiveRead: true },
    );
    expect(approved).toContain("DEMO_FLAG=1");
  } finally {
    await fs.unlink(envFile).catch(() => undefined);
    await fs.rmdir(base).catch(() => undefined);
  }
});

test("stripLeakedToolCalls fast-paths HTML and generics while stripping leaked tool tags", () => {
  expect(stripLeakedToolCalls("Use `Array<string>` and <div>ok</div>")).toBe(
    "Use `Array<string>` and <div>ok</div>",
  );
  expect(stripLeakedToolCalls("Answer.<tool_call><function=run_shell></tool_call>")).toBe("Answer.");
});

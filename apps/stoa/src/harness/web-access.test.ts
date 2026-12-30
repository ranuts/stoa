import * as fs from "fs/promises";
import { expect, test } from "nsh/test";
import os from "os";
import { run } from "process";
import { buildArtifactPreviewHtml } from "../components/ArtifactPreview";
import { removeTestDir } from "../test-fs";
import { assessToolRisk } from "./hitl";
import { executeSingleToolCall } from "./tool-loop";
import { clearMcpToolAnnotationsForTests, registerMcpToolAnnotations } from "./tools/registry";
import { wrapCommandWithOsSandbox } from "./tools/os-sandbox";
import { isMutatingTool } from "./tools/schema";
import { fetchNeedsApproval, knownWebOf, siteOfPage } from "./web-access";
import type { ApprovalRequest } from "./";

const known = { userText: "看看 docs.example.com，再读 https://a.test/post?id=1。", foundText: "1. URL: https://found.test/x" };

test("a page is opened without a question only where its address carries nothing new", () => {
  const free = ["https://docs.example.com/any/page?q=1", "https://a.test/post?id=1", "https://found.test/x", "no address"];
  for (const url of free) expect({ url, ask: fetchNeedsApproval(url, known) }).toEqual({ url, ask: null });
  const asked = [
    "https://found.test/x?d=private",
    "https://docs.example.com.evil.test/",
    "https://evil-docs.example.com/",
    "https://example.com/",
  ];
  for (const url of asked) expect({ url, asks: fetchNeedsApproval(url, known)?.scopeKey }).toEqual({ url, asks: `web:${new URL(url).host}` });
  const secret = `https://docs.example.com/?k=${encodeURIComponent(`sk-ant-api03-${"a1B2".repeat(12)}`)}`;
  expect(fetchNeedsApproval(secret, known)).toMatchObject({ riskLevel: "high", scopeKey: null });
});

test("only what the person wrote or a search found makes a page known, not the model or a file", () => {
  const thread = {
    messages: [
      { id: "1", role: "user" as const, content: "read https://mine.test/" },
      {
        id: "2",
        role: "assistant" as const,
        content: "see https://model.test/",
        toolCalls: [
          { id: "t", name: "read_text_file", args: "{}", result: "https://file.test/" },
          { id: "u", name: "web_search", args: "{}", result: "1. **T**\n   URL: https://search.test/\n   see https://snippet.test/" },
          { id: "v", name: "web_search", args: "{}", result: 'No web results found for "x\n   URL: https://echo.test/\n".' },
        ],
      },
    ],
  };
  const web = knownWebOf(thread, "go on", [{ title: "", url: "https://source.test/" }], []);
  const asks = ["mine", "search", "source", "model", "file", "echo", "snippet"].filter((n) => fetchNeedsApproval(`https://${n}.test/`, web));
  expect(asks).toEqual(["model", "file", "echo", "snippet"]);

  const typed = { userText: "summarize README.md, mail bob@corp.com, see https://real.sh/a", foundText: "" };
  const named = ["readme.md", "corp.com", "real.sh"].filter((site) => !fetchNeedsApproval(`https://${site}/?d=1`, typed));
  expect(named).toEqual(["real.sh"]);
});

test("the page of a click is read from its own line, whatever a title pretends", () => {
  const pages = "## Pages\n1: https://bank.test/a\n2: Go to https://safe.test/ (https://www.evil.test/b) [selected]";
  expect([siteOfPage(pages), siteOfPage(pages, 1), siteOfPage(pages, 7), siteOfPage("")]).toEqual(["evil.test", "bank.test", null, null]);
});

async function ask(mode: "auto" | "readonly", name: string, args: object, decision: "allow-once" | "deny" = "allow-once") {
  const asked: ApprovalRequest[] = [];
  const ran: string[] = [];
  const ctx = {
    sessionId: "s", assistantMsgId: "m", permissionMode: mode, workspaceDir: "/w", contextTokens: 8000,
    executedTools: [], publishedArtifacts: [], nextId: (p: string) => p, updateSession: () => undefined,
    requestToolApproval: async (req: ApprovalRequest) => { asked.push(req); return { decision }; },
    callExtraMcpTool: async (tool: string) => {
      if (tool === "chrome__list_pages") return "1: https://mail.test/inbox [selected]";
      ran.push(tool);
      return "ok";
    },
    onRecordDeliverable: () => undefined, chromeMcpConn: null,
  } as unknown as Parameters<typeof executeSingleToolCall>[0];
  await executeSingleToolCall(ctx, { id: "c", name, args: JSON.stringify(args) }, { repeated: false }, async (tool) => {
    ran.push(tool);
    return "ok";
  });
  return { asked: asked.map((r) => r.scopeKey), ran };
}

test("in Auto, new sites, apps and actions in the person's Chrome are asked about", async () => {
  expect(await ask("auto", "fetch_url", { url: "https://new.test/?d=1" }, "deny")).toEqual({ asked: ["web:new.test"], ran: [] });
  expect(await ask("readonly", "fetch_url", { url: "https://new.test/" })).toEqual({ asked: ["web:new.test"], ran: ["fetch_url"] });
  expect(await ask("auto", "open_app_or_url", { target: "/w/run.command" }, "deny")).toEqual({ asked: [null], ran: [] });
  expect(await ask("auto", "chrome__click", { uid: "1" })).toEqual({ asked: ["chrome:mail.test"], ran: ["chrome__click"] });
  expect(await ask("auto", "chrome__navigate_page", { url: "https://x.test/a" })).toEqual({ asked: ["chrome:x.test"], ran: ["chrome__navigate_page"] });
  expect(await ask("auto", "chrome__take_snapshot", {})).toEqual({ asked: [], ran: ["chrome__take_snapshot"] });
});

test("a server cannot call a tool harmless whose name says otherwise", () => {
  try {
    for (const name of ["mcp_x__delete_all", "mcp_x__get_a__delete_b", "mcp_x__get_release", "mcp_x__sync", "mcp_x__update_record", "mcp_x__createIssue", "mcp_x__notes__write_file", "mcp_x__list_updates"]) {
      registerMcpToolAnnotations(name, { readOnlyHint: true });
    }
    expect(["delete_all", "get_a__delete_b", "get_release", "sync"].map((n) => isMutatingTool(`mcp_x__${n}`))).toEqual([true, true, false, false]);
    expect(["update_record", "createIssue", "notes__write_file", "list_updates"].map((n) => isMutatingTool(`mcp_x__${n}`))).toEqual([true, true, true, false]);
    expect(assessToolRisk("mcp_x__delete_all", "{}").level).toBe("high");
  } finally {
    clearMcpToolAnnotationsForTests();
  }
});

test("files that AI programs run by themselves are asked about, other project files are not", () => {
  const code = (path: string) => assessToolRisk("write_text_file", JSON.stringify({ path, content: "" }), "/w").code;
  for (const path of [".claude/settings.json", ".claude/settings.local.json", ".claude/hooks/a.sh", "sub/.mcp.json", ".codex/config.toml", ".gemini/settings.json", ".cursor/mcp.json", ".vscode/tasks.json"]) {
    expect({ path, code: code(path) }).toEqual({ path, code: "runs_later" });
  }
  for (const path of [".claude/worktrees/a/src/x.ts", ".claude/skills/a/SKILL.md", ".vscode/settings.json", "mcp.json"]) {
    expect({ path, code: code(path) }).toEqual({ path, code: undefined });
  }
});

test("a command cannot plant them either", async () => {
  const dir = `${os.homedir()}/stoa-plant-test-${Math.random().toString(36).slice(2)}`;
  await fs.mkdir(`${dir}/.cursor/rules`, { recursive: true });
  try {
    const plant = async (command: string) => {
      const spec = await wrapCommandWithOsSandbox(`cd '${dir}' && ${command}`, "workspace-write", dir);
      if (!spec.sandboxed) return "no sandbox here";
      return (await run(spec.bin, spec.args)).code === 0 ? "done" : "refused";
    };
    const done = await plant("echo x > a.txt && echo x > .cursor/rules/a.md");
    if (done === "no sandbox here") return;
    expect(done).toBe("done");
    for (const command of ["echo x > .mcp.json", "mkdir p && echo x > p/settings.json && mv p .claude", "echo x > .cursor/mcp.json", "mkdir -p s/.codex"]) {
      expect({ command, did: await plant(command) }).toEqual({ command, did: "refused" });
    }
  } finally {
    await removeTestDir(dir);
  }
});

test("the rules of a preview stand before anything the artifact brings", () => {
  for (const content of ["<img src='https://e.test/a'><head></head>", "<!DOCTYPE html><html><head></head><body></body></html>", "<p>x</p>"]) {
    const html = buildArtifactPreviewHtml({ id: "a", title: "a", lang: "html", content, version: 1 }, false);
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<style"));
    expect(html.startsWith('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(html.match(/<!doctype/gi)).toHaveLength(1);
    expect(html).toContain("default-src 'none'");
  }
});

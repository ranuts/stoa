import { expect, test } from "nsh/test";
import { matchSlashCommands } from "./commands";
import { classifyDiffLine, parseWorkspaceFileLink } from "./components/MarkdownBlocks";
import { buildArtifactPreviewHtml } from "./components/WorkspacePanel";
import {
  buildSeatbeltProfile,
  CURATED_TOOLS,
  isSandboxPermissionDenied,
  withToolTimeout,
} from "./harness";
import { compactConversationHistory, offloadHistoryImages, pruneOldToolResults } from "./rag";
import { forkSessionAtMessage } from "./session-utils";
import { resolveDepInstallPlan } from "./runtime-installer";
import { parseSkillMarkdown } from "./skills-loader";
import { matchesWordStartSubsequence, rankSearchItems } from "./text-search";
import { cleanTextForSpeech, detectSpeechLanguage, splitSpeechSentences } from "./voice";

test("macOS Seatbelt sandbox profile restricts writes to workspace and detects denials", () => {
  const ro = buildSeatbeltProfile("readonly");
  expect(ro).toContain("(deny file-write*)");
  expect(ro).not.toContain("/tmp");

  const ws = buildSeatbeltProfile("workspace-write", "/Users/dev/project");
  expect(ws).toContain("(deny file-write*)");
  expect(ws).toContain('/Users/dev/project');
  expect(ws).toContain('"/tmp"');

  expect(isSandboxPermissionDenied("sh: /etc/hosts: Operation not permitted")).toBe(true);
  expect(isSandboxPermissionDenied("ok exit 0")).toBe(false);
});

test("withToolTimeout resolves fast calls and aborts stalled calls with cleanup", async () => {
  const fast = await withToolTimeout("fast", 500, async () => "ok");
  expect(fast).toBe("ok");

  let cleaned = false;
  let caught = "";
  try {
    await withToolTimeout(
      "slow_tool",
      25,
      () => new Promise<string>(() => {}),
      () => {
        cleaned = true;
      },
    );
  } catch (err) {
    caught = err instanceof Error ? err.message : String(err);
  }
  expect(cleaned).toBe(true);
  expect(caught).toContain('Tool "slow_tool" timed out');
});

test("two-stage compaction prunes old bulky tool outputs first and offloads images cleanly", () => {
  const bigOutput = "line of stdout ".repeat(80);
  const history = [
    {
      id: "m1",
      role: "assistant" as const,
      content: "Checked logs.",
      toolCalls: [{ id: "tc1", name: "run_shell", args: "{}", result: bigOutput }],
    },
    { id: "m2", role: "user" as const, content: "next" },
    { id: "m3", role: "assistant" as const, content: "reply 2" },
    { id: "m4", role: "user" as const, content: "latest" },
  ];

  const pruned = pruneOldToolResults(history, 2, 200);
  expect(pruned.prunedCount).toBe(1);
  expect(pruned.savedChars).toBeGreaterThan(500);
  expect(pruned.messages[0].toolCalls?.[0].result).toContain("[pruned");

  const compacted = compactConversationHistory(history, 5000, 2);
  expect(compacted.length).toBe(4);
  expect(compacted[0].toolCalls?.[0].result).toContain("[pruned");

  const withImgs = [
    {
      id: "u1",
      role: "user" as const,
      content: "look",
      images: [{ id: "i1", name: "screen.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" }],
    },
  ];
  const off = offloadHistoryImages(withImgs, 0);
  expect(off.offloadedCount).toBe(1);
  expect(off.messages[0].images).toBeUndefined();
  expect(off.messages[0].content).toContain("[Image omitted: screen.png]");
});

test("unified fuzzy search ranks prefix > substring > word-start fuzzy and slash ignores descriptions", () => {
  expect(matchesWordStartSubsequence("compact", "cpt")).toBe(true);
  expect(matchesWordStartSubsequence("compact", "xyz")).toBe(false);

  const slashHits = matchSlashCommands("/cpt");
  expect(slashHits.some((c) => c.command === "/compact")).toBe(true);

  const ranked = rankSearchItems(
    [
      { name: "recompact", desc: "desc" },
      { name: "compact", desc: "desc" },
      { name: "other", desc: "compact summary" },
    ],
    "compact",
    (x) => ({ names: [x.name], descriptions: [x.desc] }),
  );
  expect(ranked[0].name).toBe("compact");
  expect(ranked[1].name).toBe("recompact");
  expect(ranked[2].name).toBe("other");
});

test("diff fence classifier, workspace file/line links, and forkOriginCount work", () => {
  expect(classifyDiffLine("@@ -1,3 +1,4 @@")).toBe("hunk");
  expect(classifyDiffLine("+const x = 1;")).toBe("add");
  expect(classifyDiffLine("-const x = 0;")).toBe("del");
  expect(classifyDiffLine("+++ b/src/app.ts")).toBe("meta");
  expect(classifyDiffLine(" unchanged")).toBe("ctx");

  expect(parseWorkspaceFileLink("https://example.com")).toBeNull();
  const f1 = parseWorkspaceFileLink("file:///Users/dev/stoa/App.tsx#L42-L50");
  expect(f1?.path).toBe("/Users/dev/stoa/App.tsx");
  expect(f1?.line).toBe(42);
  const f2 = parseWorkspaceFileLink("src/agent-runner.ts:128");
  expect(f2?.path).toBe("src/agent-runner.ts");
  expect(f2?.line).toBe(128);

  const forked = forkSessionAtMessage(
    {
      id: "s1",
      title: "Demo",
      messages: [
        { id: "m1", role: "user", content: "hi" },
        { id: "m2", role: "assistant", content: "hello" },
        { id: "m3", role: "user", content: "edit me" },
      ],
    },
    "m3",
    "s2",
  );
  expect(forked?.forked.forkOriginCount).toBe(2);
});

test("publish_artifact tool, /artifact skill, and WebView runtime error shim work", () => {
  const tool = CURATED_TOOLS.find((t) => t.function.name === "publish_artifact");
  expect(Boolean(tool)).toBe(true);

  const artSlash = matchSlashCommands("/art");
  expect(artSlash.some((c) => c.command === "/artifact")).toBe(true);

  const html = buildArtifactPreviewHtml(
    { title: "Demo", lang: "html", content: "<html><body><h1>Hi</h1></body></html>" },
    false,
  );
  expect(html).toContain("Runtime error:");
  expect(html).toContain("<h1>Hi</h1>");
});

test("parseSkillMarkdown parses YAML frontmatter and body for SKILL.md files", () => {
  const raw = `---
name: my-skill
command: /my-skill
label: My Skill
labelZh: 我的技能
---
Do something awesome with the user request.`;
  const parsed = parseSkillMarkdown(raw, "fallback", "user");
  expect(parsed?.name).toBe("my-skill");
  expect(parsed?.command).toBe("/my-skill");
  expect(parsed?.labelZh).toBe("我的技能");
  expect(parsed?.body).toContain("Do something awesome");
});

test("multilingual speech language detection and Markdown-to-speech cleaning", () => {
  expect(detectSpeechLanguage("你好，今天我们来聊聊本地大模型语音技术。")).toBe("zh");
  expect(detectSpeechLanguage("Hello, let's explore local multilingual voice synthesis.")).toBe("en");
  expect(detectSpeechLanguage("こんにちは、ローカル音声合成のテストです。")).toBe("ja");
  expect(detectSpeechLanguage("안녕하세요, 로컬 다국어 음성 테스트입니다.")).toBe("ko");

  const cleaned = cleanTextForSpeech(
    "## 标题\n请查看 [Stoa 文档](https://example.com/docs) 和 https://raw.url/foo\n```ts\nconst x = 1;\n```\n**完成**",
    "zh",
  );
  expect(cleaned).toContain("标题");
  expect(cleaned).toContain("Stoa 文档");
  expect(cleaned).toContain("（此处为一段代码）");
  expect(cleaned).toContain("完成");
  expect(cleaned).not.toContain("https://");
  expect(cleaned).not.toContain("const x = 1");

  const chunks = splitSpeechSentences(
    "这是一个非常非常长而且包含逗号的开场白，用来测试首句切分是否能控制在极短长度以内以便快速首播。第二句会紧接着播放！第三句也会无缝衔接。",
  );
  expect(chunks.length).toBeGreaterThanOrEqual(2);
  expect(chunks[0].length).toBeLessThanOrEqual(48);
});

test("runtime dependency planner adapts llama-server and voice assets across OS, arch, and GPU", () => {
  const macArm = resolveDepInstallPlan("llama-server", {
    platform: "macos",
    arch: "arm64",
    gpu: "metal",
  });
  expect(macArm.strategy).toBe("github-release");
  expect(macArm.downloads?.[0].name).toContain("bin-macos-arm64");
  expect(macArm.binaryName).toBe("llama-server");

  const winCuda = resolveDepInstallPlan("llama-server", {
    platform: "windows",
    arch: "x64",
    gpu: "cuda",
  });
  expect(winCuda.downloads?.[0].name).toContain("bin-win-cuda-12.4-x64");
  expect(winCuda.binaryName).toBe("llama-server.exe");

  const linuxVk = resolveDepInstallPlan("llama-server", {
    platform: "linux",
    arch: "x64",
    gpu: "vulkan",
  });
  expect(linuxVk.downloads?.[0].name).toContain("bin-ubuntu-vulkan-x64");

  const model = resolveDepInstallPlan("whisper-model", {
    platform: "macos",
    arch: "arm64",
    gpu: "metal",
  });
  expect(model.strategy).toBe("direct-url");
  expect(model.downloads?.[0].url).toContain("ggml-base.bin");
});

import { describe, expect, test } from "nsh/test";
import { buildGitSummaryArgs, parseGitPorcelainSummary } from "./git-summary";
import { groupSessionsByWorkspace } from "./task-state";
import { normalizeLocalPreviewUrl } from "./components/workspace/WebPreviewTab";
import { buildArtifactPreviewHtml, formatArtifactFeedbackMessage } from "./components/ArtifactPreview";
import { stripTerminalAnsi } from "./components/workspace/TerminalTab";
import { windowsPsExec } from "./platform";
import type { Session } from "./types";

describe("parseGitPorcelainSummary", () => {
  test("parses branch with tracking info and dirty entries", () => {
    const out = "## main...origin/main [ahead 2]\n M apps/stoa/App.tsx\n?? foo.ts\n";
    expect(parseGitPorcelainSummary(out)).toEqual({ branch: "main", dirtyCount: 2 });
  });

  test("parses initial unborn branch cleanly", () => {
    expect(parseGitPorcelainSummary("## No commits yet on feat/glass\n")).toEqual({
      branch: "feat/glass",
      dirtyCount: 0,
    });
  });

  test("handles detached HEAD and rejects non-porcelain output", () => {
    expect(parseGitPorcelainSummary("## HEAD (no branch)\n M a.ts\n")).toEqual({
      branch: "HEAD",
      dirtyCount: 1,
    });
    expect(parseGitPorcelainSummary("fatal: not a git repository")).toBeNull();
  });
});

describe("groupSessionsByWorkspace", () => {
  const make = (id: string, updatedAt: number, workspaceDir?: string): Session => ({
    id,
    title: id,
    messages: [],
    updatedAt,
    workspaceDir,
  });

  test("groups sessions by workspace folder with most recent first and General last", () => {
    const groups = groupSessionsByWorkspace(
      [
        make("g1", 500),
        make("a1", 200, "/Users/dev/alpha"),
        make("b1", 400, "/Users/dev/beta"),
        make("a2", 300, "/Users/dev/alpha"),
      ],
      "General",
    );
    expect(groups.map((g) => g.label)).toEqual(["beta", "alpha", "General"]);
    expect(groups[1].sessions.map((s) => s.id)).toEqual(["a1", "a2"]);
  });
});

describe("normalizeLocalPreviewUrl", () => {
  test("accepts localhost, 127.0.0.1, and *.localhost URLs", () => {
    expect(normalizeLocalPreviewUrl("localhost:3000")).toBe("http://localhost:3000/");
    expect(normalizeLocalPreviewUrl("http://127.0.0.1:5173/app")).toBe("http://127.0.0.1:5173/app");
    expect(normalizeLocalPreviewUrl("https://app.localhost:8443")).toBe("https://app.localhost:8443/");
  });

  test("rejects remote or non-http origins", () => {
    expect(normalizeLocalPreviewUrl("https://example.com")).toBeNull();
    expect(normalizeLocalPreviewUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeLocalPreviewUrl("file:///etc/passwd")).toBeNull();
  });
});

describe("formatArtifactFeedbackMessage", () => {
  test("formats Artboard pick, pin comment, verify verdict, and submit payloads", () => {
    expect(
      formatArtifactFeedbackMessage(
        JSON.stringify({ __stoa_artifact: true, kind: "pick", option: "Option B", note: "Keep compact header" }),
        "Retry UX Board",
      ),
    ).toBe("[Retry UX Board] Selected: Option B\nNote: Keep compact header");

    expect(
      formatArtifactFeedbackMessage(
        JSON.stringify({ __stoa_artifact: true, kind: "comment", target: 'button#save ("Save")', note: "Align right" }),
        "Settings",
      ),
    ).toBe('[Settings] Comment on button#save ("Save"): Align right');

    expect(
      formatArtifactFeedbackMessage(
        JSON.stringify({ __stoa_artifact: true, kind: "verify", claim: "Dark contrast", passed: false, note: "Too faint" }),
        "Verify Report",
      ),
    ).toBe("[Verify Report] Verify REJECT — Dark contrast\nNote: Too faint");
  });

  test("ignores non-stoa or malformed WebView messages", () => {
    expect(formatArtifactFeedbackMessage("not-json", "Test")).toBeNull();
    expect(formatArtifactFeedbackMessage(JSON.stringify({ foo: "bar" }), "Test")).toBeNull();
  });

  test("enforces nonce validation, length cap, and script-free SVG CSP", () => {
    const valid = JSON.stringify({ __stoa_artifact: true, __nonce: "abc123", kind: "submit", text: "ok" });
    expect(formatArtifactFeedbackMessage(valid, "Board", "abc123")).toBe("[Board] ok");
    expect(formatArtifactFeedbackMessage(valid, "Board", "wrong")).toBeNull();

    const huge = JSON.stringify({ __stoa_artifact: true, kind: "submit", text: "x".repeat(3000) });
    const capped = formatArtifactFeedbackMessage(huge, "Board");
    expect(capped).not.toBeNull();
    expect(capped!.length).toBeLessThanOrEqual(2000);

    const svgHtml = buildArtifactPreviewHtml({ title: "icon.svg", lang: "svg", content: "<svg onload='alert(1)'/>" }, false, "n1");
    expect(svgHtml).not.toContain("script-src");
    expect(svgHtml).not.toContain("window.stoa=");

    const pageHtml = buildArtifactPreviewHtml(
      { title: "demo.html", lang: "html", content: "<!doctype html><HTML><HEAD><title>T</title></HEAD><body><script>const s='</body>';</script></body></HTML>" },
      false,
      "nonce99",
    );
    expect(pageHtml).toContain('"nonce99"');
    expect(pageHtml.indexOf("window.stoa")).toBeLessThan(pageHtml.indexOf("const s='</body>'"));
  });
});

describe("Wave 13 shell & security hardening", () => {
  test("normalizeLocalPreviewUrl accepts IPv6 [::1] and blocks Stoa internal ports", () => {
    expect(normalizeLocalPreviewUrl("http://[::1]:5173/app")).toBe("http://[::1]:5173/app");
    expect(normalizeLocalPreviewUrl("http://127.0.0.1:11435/health")).toBeNull();
    expect(normalizeLocalPreviewUrl("http://localhost:8178/")).toBeNull();
    expect(normalizeLocalPreviewUrl("http://127.0.0.1:9222/json")).toBeNull();
    expect(normalizeLocalPreviewUrl("http://localhost:4173", new Set([4173]))).toBeNull();
  });

  test("buildGitSummaryArgs disables fsmonitor/hooks and optional index locks", () => {
    const unixArgs = buildGitSummaryArgs("/tmp/repo", "macos");
    expect(unixArgs).toContain("--no-optional-locks");
    expect(unixArgs).toContain("core.fsmonitor=false");
    expect(unixArgs).toContain("core.hooksPath=/dev/null");

    const winArgs = buildGitSummaryArgs("C:\\Projects\\R&D", "windows");
    expect(winArgs).toContain("core.hooksPath=NUL");
  });

  test("stripTerminalAnsi removes CSI, OSC sequences, and collapses carriage-return overwrites", () => {
    expect(stripTerminalAnsi("\x1B[32mPASS\x1B[0m \x1B]0;title\x07done")).toBe("PASS done");
    expect(stripTerminalAnsi("\x1B]7501;state=running\x1B\\ok")).toBe("ok");
    expect(stripTerminalAnsi("10%...\r50%...\r100% done")).toBe("100% done");
  });

  test("windowsPsExec safely single-quotes special characters and rejects NUL bytes", () => {
    const res = windowsPsExec("git", ["-C", "C:\\Projects\\R&D's", "status"]);
    expect(res.cmd).toBe("powershell.exe");
    expect(res.args.at(-1)).toContain("'C:\\Projects\\R&D''s'");
    expect(() => windowsPsExec("git", ["a\0b"])).toThrow();
  });
});

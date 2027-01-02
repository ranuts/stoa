import { describe, expect, test } from "nsh/test";
import { parseGitPorcelainSummary } from "./git-summary";
import { groupSessionsByWorkspace } from "./task-state";
import { normalizeLocalPreviewUrl } from "./components/workspace/WebPreviewTab";
import { formatArtifactFeedbackMessage } from "./components/ArtifactPreview";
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
});

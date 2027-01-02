import { describe, expect, test } from "bun:test";
import { parseMacPort5900Listeners } from "./port5900.ts";
import { latestState, setDesktopState, stateFor } from "./desktop-state.ts";

describe("parseMacPort5900Listeners", () => {
  test("parses normal root launchd and space-containing attacker process names", () => {
    const sample = [
      "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)     rxbytes txbytes rhiwat shiwat process:pid",
      "tcp4       0      0  *.5900                 *.*                    LISTEN      0       0       131072 131072 launchd:1 0x0000",
      "tcp4       0      0  127.0.0.1.5900         *.*                    LISTEN      0       0       131072 131072 My Evil Helper:42424 0x0000",
      "tcp4       0      0  127.0.0.1.5900         *.*                    LISTEN      0       0       131072 131072 launchd:1 evil:42425 0x0000",
    ].join("\n");
    const parsed = parseMacPort5900Listeners(sample);
    expect(parsed).toEqual([
      { proto: "tcp4", localAddr: "*.5900", pid: 1 },
      { proto: "tcp4", localAddr: "127.0.0.1.5900", pid: 42424 },
      { proto: "tcp4", localAddr: "127.0.0.1.5900", pid: 42425 },
    ]);
  });

  test("fails closed with pid = -1 on malformed port-5900 LISTEN lines", () => {
    const sample =
      "tcp4       0      0  127.0.0.1.5900         *.*                    LISTEN      0       0       131072 131072 malformed_no_pid 0x0000";
    const parsed = parseMacPort5900Listeners(sample);
    expect(parsed).toEqual([{ proto: "tcp4", localAddr: "127.0.0.1.5900", pid: -1 }]);
  });
});

describe("stateFor X-Stoa-Has placeholder", () => {
  test("keeps streamingOverlay delta aligned when sessionsRev is '-' placeholder", () => {
    setDesktopState({
      modelName: "m",
      workspaceDir: "",
      isGenerating: true,
      activeSessionId: "s1",
      pendingApproval: null,
      sessionsRev: "rev-1",
      streamingOverlay: { msgId: "m1", content: "hello world", reasoning: "step1 step2" },
    });
    const assignedRun = latestState()?.streamingOverlay?.run ?? "";
    expect(assignedRun.length).toBeGreaterThan(0);
    const next = stateFor(`- ${assignedRun} 6 6`, false);
    expect(next?.streamingOverlay?.content).toBe("world");
    expect(next?.streamingOverlay?.reasoning).toBe("step2");
    expect(next?.streamingOverlay?.after).toEqual({ content: 6, reasoning: 6 });
  });
});

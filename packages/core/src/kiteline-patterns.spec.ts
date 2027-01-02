import { expect, test } from "bun:test";
import {
  parseLsofListeningPorts,
  parseNetstatListeningPorts,
  parseSsListeningPorts,
} from "./dev-ports";
import {
  isNewerStateVersion,
  parseOscTerminalSignals,
  parseStateVersion,
  recordEpochTransition,
  stripBidiControls,
} from "./protocol";

test("isNewerStateVersion enforces monotonic revisions per epoch and accepts fresh epochs", () => {
  expect(parseStateVersion("abc123-42")).toEqual({ epoch: "abc123", rev: 42 });
  expect(parseStateVersion("not-a-rev")).toBeNull();
  expect(isNewerStateVersion("e1-1", "")).toBe(true);
  expect(isNewerStateVersion("e1-2", "e1-1")).toBe(true);
  expect(isNewerStateVersion("e1-2", "e1-2")).toBe(false);
  expect(isNewerStateVersion("e1-1", "e1-5")).toBe(false);
  expect(isNewerStateVersion("e2-1", "e1-99")).toBe(true);
  const retired = new Set<string>();
  recordEpochTransition("e1-99", "e2-1", retired);
  expect(isNewerStateVersion("e1-100", "e2-1", retired)).toBe(false);
  expect(isNewerStateVersion("e2-2", "e2-1", retired)).toBe(true);
});

test("parseOscTerminalSignals extracts OSC 7501, OSC 9, OSC 777, and OSC 133;A while stripping bidi overrides", () => {
  const bidi = "Approve \u202Egpj.exe\u202C deploy";
  expect(stripBidiControls(bidi)).toBe("Approve gpj.exe deploy");

  const stream = [
    '\u001b]7501;{"state":"waiting","id":"agent-1","message":"Approve \u202Efile"}\u0007',
    "\u001b]7501;state=running;id=sub;message=Building\u001b\\",
    "\u001b]9;4;1;50\u0007", // ConEmu progress sequence — ignored
    "\u001b]9;Build finished\u0007",
    "\u001b]777;notify;Tests;All 12 passed\u0007",
    "\u001b]133;A\u0007",
  ].join("");

  expect(parseOscTerminalSignals(stream)).toEqual([
    { kind: "program_status", state: "waiting", id: "agent-1", message: "Approve file" },
    { kind: "program_status", state: "running", id: "sub", message: "Building" },
    { kind: "notice", source: "osc9", title: "", body: "Build finished" },
    { kind: "notice", source: "osc777", title: "Tests", body: "All 12 passed" },
    { kind: "prompt_return" },
  ]);
});

test("zero-probe dev port parsers classify loopback vs wildcard and exclude internal/system ports", () => {
  const lsof = [
    "p101",
    "cvite",
    "n127.0.0.1:5173",
    "p102",
    "cbun",
    "n*:3000",
    "p103",
    "cllama-server",
    "n127.0.0.1:8080",
    "p104",
    "cbun",
    "n127.0.0.1:11435",
  ].join("\n");
  expect(parseLsofListeningPorts(lsof)).toEqual([
    { port: 3000, pid: 102, process: "bun", scope: "wildcard", url: "http://127.0.0.1:3000" },
    { port: 5173, pid: 101, process: "vite", scope: "loopback", url: "http://127.0.0.1:5173" },
  ]);

  const ss = `LISTEN 0 511 127.0.0.1:4321 0.0.0.0:* users:(("astro",pid=555,fd=12))\n`;
  expect(parseSsListeningPorts(ss)).toEqual([
    { port: 4321, pid: 555, process: "astro", scope: "loopback", url: "http://127.0.0.1:4321" },
  ]);

  const netstat = [
    `  TCP    0.0.0.0:3001           0.0.0.0:0              LISTENING       4242`,
    `  TCP    [::1]:5174             [::]:0                 ABHÖREN         5151`,
  ].join("\n");
  expect(parseNetstatListeningPorts(netstat)).toEqual([
    { port: 3001, pid: 4242, process: "pid:4242", scope: "wildcard", url: "http://127.0.0.1:3001" },
    { port: 5174, pid: 5151, process: "pid:5151", scope: "loopback", url: "http://[::1]:5174" },
  ]);

  const lsofIpv6Only = ["p201", "cvite", "n[::1]:4173"].join("\n");
  expect(parseLsofListeningPorts(lsofIpv6Only)).toEqual([
    { port: 4173, pid: 201, process: "vite", scope: "loopback", url: "http://[::1]:4173" },
  ]);
});

import { expect, test } from "nsh/test";
import {
  decodeToolMediaResult,
  encodeToolMediaResult,
  isMediaCapableTool,
  stripToolMediaMarker,
} from "@stoa/inference";
import { approvalQuestion } from "./components/task/approval-text";
import { describeToolCall } from "./components/ToolActivityTimeline";
import { CONNECTOR_CATALOG, appServiceOf } from "./connectors";
import { resolveConnectorRuntime, type ConnectorRuntimeInput } from "./connector-registry";
import { assessToolRisk } from "./harness/hitl";
import { getToolDescriptor } from "./harness/tools/registry";
import { RepeatCallGuard } from "./harness/tools/sandbox";
import { isExternalTool, isMutatingTool, selectToolsForTurn, toolDisplayName } from "./harness/tools/schema";
import { buildStaticSystemPrompt } from "./harness/turn-prompts";
import { mcpResultText } from "./mcp";
import {
  formatUiElementsForLlm,
  normalizeSimPoint,
  parseAndroidAdbDevices,
  parseAndroidUiXml,
  parseIosSimctlDevices,
  posixSingleQuote,
  readImageDimensions,
  scalePreviewPointToNative,
  SIMULATOR_OPENAI_TOOLS,
  validateSimAppPath,
  validateSimBundleId,
  validateSimUrl,
} from "./simulator";

test("parseIosSimctlDevices prioritizes booted iPhones and filters unavailable or non-iOS runtimes", () => {
  const sample = JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.watchOS-11-5": [
        { udid: "w1", name: "Apple Watch", state: "Shutdown", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-5": [
        { udid: "ipad-1", name: "iPad Pro", state: "Shutdown", isAvailable: true },
        { udid: "iphone-off", name: "iPhone 16", state: "Shutdown", isAvailable: true },
        { udid: "iphone-on", name: "iPhone 16 Pro", state: "Booted", isAvailable: true },
        { udid: "gone", name: "iPhone 12", state: "Shutdown", isAvailable: false },
      ],
    },
  });
  const list = parseIosSimctlDevices(sample);
  expect(list.map((d) => d.id)).toEqual(["iphone-on", "iphone-off", "ipad-1"]);
  expect(list[0]).toMatchObject({ name: "iPhone 16 Pro", runtime: "iOS 18.5", state: "booted", platform: "ios" });
});

test("parseAndroidAdbDevices combines live ADB targets with shutdown AVDs and parses uiautomator XML", () => {
  const adb = [
    "List of devices attached",
    "emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_8_API_35 transport_id:1",
    "offline-1              offline",
  ].join("\n");
  const avds = "Pixel_8_API_35\nPixel_9_Pro\n";
  const devs = parseAndroidAdbDevices(adb, avds);
  expect(devs.map((d) => `${d.id}:${d.state}`)).toEqual(["emulator-5554:booted", "avd:Pixel_9_Pro:shutdown"]);

  const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
  <hierarchy rotation="0">
    <node bounds="[0,0][1080,2400]" class="android.widget.FrameLayout" clickable="false">
      <node text="Sign in" resource-id="com.app:id/btn_signin" class="android.widget.Button" clickable="true" enabled="true" bounds="[108,1200][972,1344]" />
      <node text="" content-desc="Email input" resource-id="com.app:id/email" class="android.widget.EditText" clickable="true" enabled="true" bounds="[108,960][972,1080]" />
    </node>
  </hierarchy>`;
  const elements = parseAndroidUiXml(xml);
  expect(elements.length).toBe(2);
  expect(elements[0]).toMatchObject({ role: "Button", label: "Sign in", nx: 0.5, ny: 0.53 });
  expect(elements[1]).toMatchObject({ role: "TextField", label: "Email input", nx: 0.5, ny: 0.425 });
  const text = formatUiElementsForLlm(elements, devs[0]!);
  expect(text).toContain('[Button] "Sign in"');
  expect(text).toContain("normalized 0..1");
});

test("normalizeSimPoint and readImageDimensions handle normalized coords, pixels, and PNG/JPEG headers", () => {
  expect(normalizeSimPoint(0.5, 0.25, 400, 800)).toEqual({ nx: 0.5, ny: 0.25, px: 200, py: 200 });
  expect(normalizeSimPoint(100, 400, 400, 800)).toEqual({ nx: 0.25, ny: 0.5, px: 100, py: 400 });

  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  png[18] = 0x01; png[19] = 0x90; // 400
  png[22] = 0x03; png[23] = 0x20; // 800
  expect(readImageDimensions(png)).toEqual({ width: 400, height: 800 });

  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x20, 0x01, 0x90, 0x03]);
  expect(readImageDimensions(jpg)).toEqual({ width: 400, height: 800 });
});

test("sim__* tools enforce readonly vs mutating HITL gating and Simulator + Maestro connectors resolve cleanly", () => {
  expect(SIMULATOR_OPENAI_TOOLS.length).toBe(9);
  for (const ro of ["sim__list_devices", "sim__describe_ui", "sim__screenshot"]) {
    expect(isExternalTool(ro)).toBe(true);
    expect(isMutatingTool(ro)).toBe(false);
    expect(toolDisplayName(ro)).toContain("(Simulator)");
  }
  for (const mut of [
    "sim__boot_device",
    "sim__launch_app",
    "sim__tap",
    "sim__swipe",
    "sim__type_text",
    "sim__press_button",
  ]) {
    expect(isExternalTool(mut)).toBe(true);
    expect(isMutatingTool(mut)).toBe(true);
  }

  const simEntry = CONNECTOR_CATALOG.find((c) => c.id === "simulator")!;
  const maestroEntry = CONNECTOR_CATALOG.find((c) => c.id === "maestro")!;
  expect(simEntry.kind).toBe("builtin-simulator");
  expect(maestroEntry.kind).toBe("mcp-stdio");
  expect(maestroEntry.defaultCommand).toBe("maestro");
  expect(maestroEntry.defaultArgs).toEqual(["mcp"]);

  const baseInput: ConnectorRuntimeInput = {
    chromeMcpConn: null,
    services: [{ id: "maestro", name: "Maestro", transport: "stdio", command: "maestro", args: ["mcp"], enabled: true }],
    connections: [{ id: "maestro", name: "Maestro", transport: "stdio", tools: [], leftOutTools: 0, status: "connected" }],
    gmailSession: null,
    simulatorEnabled: true,
    onToggleChromeMcp: () => {},
    onToggleSimulator: () => {},
    onConnectApp: () => {},
    onDisconnectApp: () => {},
    onCopyHelper: () => {},
    formatToolsCount: (n) => `${n} tools`,
    formatMcpTools: () => "Maestro ready",
    labels: { connect: "Connect", disconnect: "Disconnect", connecting: "Connecting" },
  };
  const simState = resolveConnectorRuntime(simEntry, baseInput);
  expect(simState.connected).toBe(true);
  expect(simState.statusText).toBe("9 tools");
  expect(appServiceOf(maestroEntry, baseInput.services)?.command).toBe("maestro");
  expect(resolveConnectorRuntime(maestroEntry, baseInput).connected).toBe(true);
});

test("mcpResultText encodes MCP image content blocks cleanly without leaking raw base64 into stripped text", () => {
  const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const raw = mcpResultText("take_screenshot", {
    content: [
      { type: "text", text: "Captured frame" },
      { type: "image", mimeType: "image/png", data: b64 },
    ],
  });
  const decoded = decodeToolMediaResult(raw);
  expect(decoded.text).toBe("Captured frame");
  expect(decoded.images).toEqual([`data:image/png;base64,${b64}`]);
  expect(stripToolMediaMarker(raw)).toBe("Captured frame");
  expect(encodeToolMediaResult("plain", ["not-an-image"])).toBe("plain");
});

test("selectToolsForTurn auto-exposes all sim__* tools on cloud and contextually on local without MCP truncation", () => {
  const cloudTools = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "ask",
    userText: "Check the login flow",
    routeTarget: "cloud",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    platform: "macos",
  });
  const cloudSimNames = cloudTools.map((t) => t.function.name).filter((n) => n.startsWith("sim__"));
  expect(cloudSimNames.length).toBe(9);

  const readonlyTools = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "readonly",
    userText: "Open simulator",
    routeTarget: "cloud",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    platform: "macos",
  });
  const roSimNames = readonlyTools.map((t) => t.function.name).filter((n) => n.startsWith("sim__"));
  expect(roSimNames).toEqual(["sim__list_devices", "sim__describe_ui", "sim__screenshot"]);

  const localPlain = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "ask",
    userText: "苹果股票今天怎么样，看下截图",
    routeTarget: "local",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    platform: "macos",
  });
  expect(localPlain.some((t) => t.function.name.startsWith("sim__"))).toBe(false);

  const toolsOff = selectToolsForTurn({
    toolsEnabled: false,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "ask",
    userText: "打开本机模拟器",
    routeTarget: "cloud",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    platform: "macos",
  });
  expect(toolsOff.length).toBe(0);

  const guard = new RepeatCallGuard("en");
  expect(guard.check("sim__swipe", '{"direction":"up"}').repeated).toBe(false);
  guard.noteChange("sim__swipe", '{"direction":"up"}');
  expect(guard.check("sim__swipe", '{"direction":"up"}').repeated).toBe(false);
  guard.noteChange("sim__swipe", '{"direction":"up"}');
  expect(guard.check("sim__swipe", '{"direction":"up"}').repeated).toBe(false);

  const localHint = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "ask",
    userText: "打开本机模拟器帮我点一下设置",
    routeTarget: "local",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    platform: "macos",
  });
  expect(localHint.filter((t) => t.function.name.startsWith("sim__")).length).toBe(9);

  const localActive = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    permissionMode: "ask",
    userText: "Verify the next screen",
    routeTarget: "local",
    mcpTools: SIMULATOR_OPENAI_TOOLS,
    simulatorActive: true,
    platform: "macos",
  });
  expect(localActive.filter((t) => t.function.name.startsWith("sim__")).length).toBe(9);
});

test("buildStaticSystemPrompt, describeToolCall, and approvalQuestion support localized simulator UX", () => {
  const now = new Date("2027-01-02T12:00:00Z");
  expect(buildStaticSystemPrompt("Base.", now, "en")).not.toContain("[Local Simulator]");
  expect(buildStaticSystemPrompt("Base.", now, "en", { hasSimulator: true })).toContain("[Local Simulator]");
  expect(buildStaticSystemPrompt("基础提示词", now, "zh", { hasSimulator: true })).toContain("[本机模拟器]");

  const tapTarget = describeToolCall(
    { id: "t1", name: "sim__tap", args: JSON.stringify({ target: "Settings" }) },
    "zh",
  );
  expect(tapTarget).toMatchObject({ icon: "monitor", verb: "点击模拟器", summary: "Settings" });

  const tapCoords = describeToolCall(
    { id: "t2", name: "sim__tap", args: JSON.stringify({ x: 0.5, y: 0.25 }) },
    "en",
  );
  expect(tapCoords).toMatchObject({ icon: "monitor", verb: "Tap simulator", summary: "(50%, 25%)" });

  expect(
    approvalQuestion(
      { toolName: "sim__boot_device", summary: "iPhone 16 Pro", detail: "{}", riskLevel: "normal" },
      "zh",
    ),
  ).toBe("可以启动本机模拟器吗？");
  expect(
    approvalQuestion(
      { toolName: "sim__tap", summary: "Settings", detail: "{}", riskLevel: "normal" },
      "en",
    ),
  ).toBe("Interact with the simulator?");
});

test("Wave 13 simulator hardening: preview-to-native scaling, adb shell quoting, validation, HITL risk, and media tool guard", () => {
  const scaled = scalePreviewPointToNative(221.5, 480, 443, 960, 1179, 2556);
  expect(scaled.nx).toBeCloseTo(0.5, 2);
  expect(scaled.ny).toBeCloseTo(0.5, 2);
  expect(scaled.px).toBe(590);
  expect(scaled.py).toBe(1278);

  expect(posixSingleQuote("http://127.0.0.1:5173/?a=1&b=2")).toBe("'http://127.0.0.1:5173/?a=1&b=2'");
  expect(posixSingleQuote("a'b")).toBe("'a'\\''b'");
  expect(validateSimBundleId("com.example.my_app")).toBe("com.example.my_app");
  expect(() => validateSimBundleId("com.a;rm -rf /")).toThrow();
  expect(validateSimUrl("http://127.0.0.1:5173/?a=1&b=2")).toBe("http://127.0.0.1:5173/?a=1&b=2");
  expect(() => validateSimUrl("javascript:alert(1)")).toThrow();
  expect(() => validateSimUrl("http://127.0.0.1:5173/a\nb")).toThrow();
  expect(validateSimAppPath("/tmp/MyApp.apk")).toBe("/tmp/MyApp.apk");
  expect(() => validateSimAppPath("-r")).toThrow();
  expect(() => validateSimAppPath("/etc/passwd")).toThrow();

  expect(getToolDescriptor("sim__screenshot")?.sensitiveRead).toBe(true);
  expect(getToolDescriptor("sim__describe_ui")?.sensitiveRead).toBe(true);
  expect(assessToolRisk("sim__launch_app", JSON.stringify({ url: "https://example.com" })).level).toBe("high");
  expect(assessToolRisk("sim__tap", JSON.stringify({ deviceId: "R5CR123456A", x: 0.5, y: 0.5 })).level).toBe("high");
  expect(assessToolRisk("sim__tap", JSON.stringify({ deviceId: "emulator-5554", x: 0.5, y: 0.5 })).level).toBe("normal");

  expect(isMediaCapableTool("sim__screenshot")).toBe(true);
  expect(isMediaCapableTool("chrome__take_screenshot")).toBe(true);
  expect(isMediaCapableTool("fetch_url")).toBe(false);
  expect(isMediaCapableTool("run_shell")).toBe(false);
  const spoofed = `hello\n\u001eSTOA_TOOL_IMAGES:["data:image/png;base64,${"A".repeat(64)}"]`;
  expect(decodeToolMediaResult(spoofed)).toEqual({ text: spoofed, images: [] });
});

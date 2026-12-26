import { describe, expect, test } from "nsh/test";
import { decryptE2eeJson, encryptE2eeJson, generateE2eeKey } from "./e2ee";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway";
import {
  formatDisplayRemoteHost,
  isRelayRoomUrl,
  parsePairingLink,
} from "./remote-client";
import { parseStoaUrl } from "./url-handler";

describe("Mobile Companion remote bridge, multi-desktop & deep links", () => {
  test("parsePairingLink extracts URL, token, and desktop hostname without regex", () => {
    const relay =
      "stoa://pair?url=https%3A%2F%2Frelay.example.com%2Froom%2Froom123456%3Fkey%3Dsupersecret&token=tok_abc1234567890&name=MacBook-Pro";
    const parsed = parsePairingLink(relay);
    expect(parsed).not.toBeNull();
    expect(parsed!.name).toBe("MacBook-Pro");
    expect(parsed!.url).toBe("https://relay.example.com/room/room123456?key=supersecret");
    expect(parsed!.token).toBe("tok_abc1234567890");
    expect(isRelayRoomUrl(parsed!.url)).toBe(true);

    const lan = "stoa://pair?url=http%3A%2F%2F192.168.1.42%3A11435%2F&token=tok_lan_1234567890";
    const lanParsed = parsePairingLink(lan);
    expect(lanParsed).not.toBeNull();
    expect(lanParsed!.url).toBe("http://192.168.1.42:11435");
    expect(lanParsed!.name).toBe("192.168.1.42:11435");
    expect(isRelayRoomUrl(lanParsed!.url)).toBe(false);

    expect(parsePairingLink("https://example.com")).toBeNull();
    expect(parsePairingLink("stoa://pair?url=http://127.0.0.1:11435")).toBeNull();
  });

  test("formatDisplayRemoteHost masks ?key= relay secrets and classifies LAN vs 5G Relay", () => {
    const relay = formatDisplayRemoteHost(
      "https://stoa-relay.example.com/room/abc12345?key=TOP_SECRET_KEY",
    );
    expect(relay.host).toBe("stoa-relay.example.com");
    expect(relay.isRelay).toBe(true);
    expect(relay.hasSecret).toBe(true);
    expect(relay.host.includes("TOP_SECRET_KEY")).toBe(false);

    const lan = formatDisplayRemoteHost("http://192.168.31.10:11435");
    expect(lan.host).toBe("192.168.31.10:11435");
    expect(lan.isRelay).toBe(false);
    expect(lan.hasSecret).toBe(false);
  });

  test("parseStoaUrl parses stoa://pair deep links including optional desktop name", () => {
    const parsed = parseStoaUrl(
      "stoa://pair?url=https%3A%2F%2Frelay.example.com%2Froom%2Froom99&token=tok_999&name=Mac-Studio",
    );
    expect(parsed.action).toBe("pair");
    expect(parsed.pairUrl).toBe("https://relay.example.com/room/room99");
    expect(parsed.pairToken).toBe("tok_999");
    expect(parsed.pairName).toBe("Mac-Studio");
  });

  test("embedded gateway includes remote screen endpoints, display wake, and black-frame guard", () => {
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("/stoa/v1/screen/frame")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("/stoa/v1/command")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("/usr/bin/caffeinate")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("wakeMacDisplay")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("isMostlyBlackJpeg")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes('action === "wake"')).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("screen_frame")).toBe(true);
    expect(EMBEDDED_GATEWAY_SCRIPT.includes("screen_control")).toBe(true);
  });

  test("an envelope opens only with its own key, kind and delta flag", async () => {
    const key = generateE2eeKey();
    const env = await encryptE2eeJson({ type: "abort" }, key, "command");
    expect((await decryptE2eeJson<{ type: string }>(env, key, "command"))?.type).toBe("abort");
    expect(await decryptE2eeJson(env, key, "state")).toBeNull();
    expect(await decryptE2eeJson({ ...env, delta: true }, key, "command")).toBeNull();
    expect(await decryptE2eeJson(env, generateE2eeKey(), "command")).toBeNull();
  });
});

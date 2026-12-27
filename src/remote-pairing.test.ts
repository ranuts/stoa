import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import { createRemoteBridgeController } from "./controllers/remote-bridge";
import {
  forgetCompanionSecrets,
  loadOrCreateCompanionSecrets,
  type SecretStore,
} from "./gateway-credentials";
import { retireRelayRoom } from "./gateway";
import { classifySecretLookup } from "./keychain";
import { pairWithPin, PinPairError } from "./pin-pairing";
import { RemoteHttpError, remoteProblemOf, type RemoteDesktopConfig } from "./remote-client";
import type { AppStore } from "./store/useAppStore";

const link = (room: string, name: string, token = "tok_1234567890123456") =>
  `stoa://pair?url=${encodeURIComponent(`https://relay.example.com/room/${room}?key=k`)}&token=${token}&name=${name}`;

function bridge() {
  const remoteDevices = signal<RemoteDesktopConfig[]>([]);
  // Only what pairing touches
  const store = {
    remoteDevices,
    activeRemoteDeviceId: signal<string | null>(null),
    remoteLastError: signal(""),
    remoteRetryNonce: signal(0),
    locale: () => "en",
  } as unknown as AppStore;
  const notices: string[] = [];
  const controller = createRemoteBridgeController({ store, showNotice: (m) => notices.push(m) });
  return { controller, remoteDevices, notices };
}

describe("pairing links", () => {
  test("a link from outside the app connects only after consent, and names its host", async () => {
    const { controller, remoteDevices } = bridge();
    const refused = controller.pairDesktopFromDeepLink(link("room-aaaa", "Mac"));
    expect(controller.pendingPairLink()?.host).toBe("relay.example.com");
    expect(remoteDevices().length).toBe(0);
    controller.pendingPairLink()?.resolve(false);
    expect(await refused).toBe(false);
    expect(remoteDevices().length).toBe(0);

    const accepted = controller.pairDesktopFromDeepLink(link("room-aaaa", "Mac"));
    controller.pendingPairLink()?.resolve(true);
    expect(await accepted).toBe(true);
    expect(remoteDevices().length).toBe(1);
    expect(controller.pendingPairLink()).toBeNull();
  });

  test("a computer with the same name in another room is kept; the same room is updated", async () => {
    const { controller, remoteDevices, notices } = bridge();
    controller.pairDesktopFromLink(link("room-aaaa", "Mac"));
    const other = controller.pairDesktopFromDeepLink(link("room-bbbb", "Mac"));
    expect(controller.pendingPairLink()?.sameName).toBe("Mac");
    expect(controller.pendingPairLink()?.replaces).toBeNull();
    controller.pendingPairLink()?.resolve(true);
    await other;
    expect(remoteDevices().length).toBe(2);
    expect(notices.at(-1)).toContain("was kept");

    const renewed = controller.pairDesktopFromDeepLink(link("room-aaaa", "Mac", "tok_new_1234567890"));
    expect(controller.pendingPairLink()?.replaces).toBe("Mac");
    controller.pendingPairLink()?.resolve(true);
    await renewed;
    expect(remoteDevices().map((d) => d.token)).toEqual(["tok_new_1234567890", "tok_1234567890123456"]);
  });
});

describe("several pairing links", () => {
  test("are asked about one after another, and a flood is dropped", async () => {
    const { controller, remoteDevices } = bridge();
    const asked = ["room-aaaa", "room-bbbb", "room-cccc", "room-dddd"].map((room) =>
      controller.pairDesktopFromDeepLink(link(room, "Mac")),
    );
    expect(await asked[3]).toBe(false);
    controller.pendingPairLink()?.resolve(true);
    expect(await asked[0]).toBe(true);
    expect(controller.pendingPairLink()).toBeNull();
    await new Promise((r) => setTimeout(r, 600));
    // Worked out when it is shown, so it knows the computer added meanwhile
    expect(controller.pendingPairLink()?.sameName).toBe("Mac");
    controller.pendingPairLink()?.resolve(false);
    await new Promise((r) => setTimeout(r, 600));
    controller.pendingPairLink()?.resolve(false);
    expect(await Promise.all(asked)).toEqual([true, false, false, false]);
    expect(remoteDevices().length).toBe(1);
  });
});

describe("a busy computer", () => {
  test("is reported as busy, not as outdated", async () => {
    const busy = pairWithPin(async () => ({ status: 429, body: { error: {} } }), "123456");
    expect(await busy.catch((err: PinPairError) => err.code)).toBe("wait");
  });
});

describe("6-digit code", () => {
  const codeOf = (work: Promise<unknown>) =>
    work.then(
      () => "paired",
      (err: unknown) => (err instanceof PinPairError ? err.code : String(err)),
    );

  test("an older desktop never gets to see the code", async () => {
    const sent: string[] = [];
    const result = await codeOf(
      pairWithPin(async (body) => {
        sent.push(JSON.stringify(body));
        return { status: 401, body: { error: { message: "Invalid 6-digit pairing code" } } };
      }, "482910"),
    );
    expect(result).toBe("update_desktop");
    expect(sent.join("").includes("482910")).toBe(false);
  });

  test("somebody who answers without knowing the code is not trusted", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const result = await codeOf(
      pairWithPin(
        async (body) =>
          body.pub
            ? { status: 200, body: { v: 2, id: "x", pub: btoa(String.fromCharCode(...pub)) } }
            : { status: 200, body: { v: 2, iv: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } },
        "482910",
      ),
    );
    expect(result).toBe("untrusted");
  });
});

function memoryStore(initial: Record<string, string>) {
  const entries = new Map(Object.entries(initial));
  const failing = new Set<string>();
  const store: SecretStore = {
    read: async (account) => {
      if (failing.has(account)) return { status: "failed", error: "locked" };
      const value = entries.get(account);
      return value ? { status: "found", value } : { status: "missing" };
    },
    save: async (value, account) => {
      if (value) entries.set(account, value);
      else entries.delete(account);
      return true;
    },
  };
  return { store, entries, failing };
}

describe("gateway credentials", () => {
  const OLD = {
    "gateway-companion-token": "t".repeat(48),
    "gateway-e2ee-key": "e".repeat(44),
    "gateway-relay-room-id": "r".repeat(20),
  };

  test("the three old entries become one, so phones stay paired", async () => {
    forgetCompanionSecrets();
    const { store, entries } = memoryStore(OLD);
    const first = await loadOrCreateCompanionSecrets(false, store);
    expect([first.companionToken, first.e2eeKey, first.relayRoomId]).toEqual(Object.values(OLD));
    expect(first.desktopSecret.length >= 32).toBe(true);
    forgetCompanionSecrets();
    for (const account of Object.keys(OLD)) entries.delete(account);
    expect((await loadOrCreateCompanionSecrets(false, store)).desktopSecret).toBe(first.desktopSecret);
  });

  test("a keychain that does not answer changes nothing", async () => {
    forgetCompanionSecrets();
    const { store, entries, failing } = memoryStore(OLD);
    failing.add("gateway-e2ee-key");
    const before = JSON.stringify([...entries]);
    await expect(loadOrCreateCompanionSecrets(false, store)).rejects.toThrow(/could not be read/);
    expect(JSON.stringify([...entries])).toBe(before);
  });

  test("pairing renewed by an older app after a rollback is not undone by the next update", async () => {
    forgetCompanionSecrets();
    const { store, entries } = memoryStore(OLD);
    const migrated = await loadOrCreateCompanionSecrets(false, store);
    forgetCompanionSecrets();
    expect((await loadOrCreateCompanionSecrets(false, store)).desktopSecret).toBe(migrated.desktopSecret);
    entries.set("gateway-companion-token", "n".repeat(48));
    entries.set("gateway-e2ee-key", "k".repeat(44));
    entries.set("gateway-relay-room-id", "q".repeat(20));
    forgetCompanionSecrets();
    const after = await loadOrCreateCompanionSecrets(false, store);
    expect([after.companionToken, after.relayRoomId]).toEqual(["n".repeat(48), "q".repeat(20)]);
  });

  test("old entries that cannot be removed do not bring a renewed pairing back", async () => {
    forgetCompanionSecrets();
    const { store } = memoryStore(OLD);
    const save = store.save;
    store.save = async (value, account) => (value ? save(value, account) : false);
    const renewed = await loadOrCreateCompanionSecrets(true, store);
    forgetCompanionSecrets();
    expect((await loadOrCreateCompanionSecrets(false, store)).companionToken).toBe(renewed.companionToken);
  });

  test("a secret that could not be saved is not shown to the relay for an old room", async () => {
    forgetCompanionSecrets();
    const { store } = memoryStore(OLD);
    store.save = async () => false;
    const loaded = await loadOrCreateCompanionSecrets(false, store);
    expect([loaded.companionToken, loaded.desktopSecret, loaded.saved]).toEqual(["t".repeat(48), "", false]);
    // A new room is named after its secret, so there the relay needs it
    const fresh = await loadOrCreateCompanionSecrets(true, store);
    expect(fresh.relayRoomId.startsWith("d1-") && fresh.desktopSecret.length >= 32).toBe(true);
  });

  test("a failed look at the old entries neither repeats the migration nor revives revoked credentials", async () => {
    const { store } = memoryStore(OLD);
    const read = store.read;
    const save = store.save;
    let oldReads = 0;
    store.read = async (account) =>
      account === "gateway-companion-token" && ++oldReads > 1
        ? { status: "failed", error: "busy" }
        : read(account);
    forgetCompanionSecrets();
    const migrated = await loadOrCreateCompanionSecrets(false, store);
    store.save = async (value, account) => (value ? save(value, account) : true);
    store.read = read;
    forgetCompanionSecrets();
    expect((await loadOrCreateCompanionSecrets(false, store)).desktopSecret).toBe(migrated.desktopSecret);

    store.read = async (account) =>
      account === "gateway-companion-token" ? { status: "failed", error: "busy" } : read(account);
    const renewed = await loadOrCreateCompanionSecrets(true, store);
    store.read = read;
    forgetCompanionSecrets();
    expect((await loadOrCreateCompanionSecrets(false, store)).companionToken).toBe(renewed.companionToken);
  });

  test("a half-missing pairing is replaced as a whole, and renewing leaves no old entry", async () => {
    forgetCompanionSecrets();
    const { store, entries } = memoryStore({ "gateway-companion-token": "t".repeat(48) });
    const fresh = await loadOrCreateCompanionSecrets(false, store);
    expect(fresh.companionToken === "t".repeat(48)).toBe(false);
    const renewed = await loadOrCreateCompanionSecrets(true, store);
    expect(renewed.relayRoomId === fresh.relayRoomId).toBe(false);
    expect([...entries.keys()]).toEqual(["gateway-credentials"]);
    forgetCompanionSecrets();
  });

  test("closing the old relay room proves the desktop and never blocks renewing", async () => {
    forgetCompanionSecrets();
    const secrets = await loadOrCreateCompanionSecrets(false, memoryStore(OLD).store);
    const realFetch = globalThis.fetch;
    const calls: Array<{ url: string; headers: Headers }> = [];
    let answer: () => Promise<Response> = async () => new Response("{}");
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers) });
      return answer();
    }) as typeof fetch;
    try {
      const relay = "https://relay.example.com/?key=relay-key";
      expect(await retireRelayRoom(relay)).toBe("closed");
      expect(calls[0].url).toBe(
        `https://relay.example.com/room/${secrets.relayRoomId}/stoa/v1/room/close`,
      );
      expect(calls[0].headers.get("X-Relay-Secret")).toBe("relay-key");
      expect(calls[0].headers.get("X-Stoa-Desktop")).toBe(secrets.desktopSecret);
      answer = async () => new Response("{}", { status: 404 });
      expect(await retireRelayRoom(relay)).toBe("unsupported");
      answer = async () => Promise.reject(new TypeError("offline"));
      expect(await retireRelayRoom(relay)).toBe("unreachable");
      expect(await retireRelayRoom("")).toBe("none");
    } finally {
      globalThis.fetch = realFetch;
      forgetCompanionSecrets();
    }
  });

  test("tells a missing secret from one that could not be read", () => {
    const out = (code: number | null, stdout = "", stderr = "") => ({ code, stdout, stderr });
    expect(classifySecretLookup(out(0, "abc\n"), 44).status).toBe("found");
    expect(classifySecretLookup(out(44, "", "could not be found"), 44).status).toBe("missing");
    expect(classifySecretLookup(out(36, "", "interaction not allowed"), 44).status).toBe("failed");
    expect(classifySecretLookup(out(null), 44).status).toBe("failed");
    expect(classifySecretLookup(out(1), 1).status).toBe("missing");
    expect(classifySecretLookup(out(1, "", "Cannot autolaunch D-Bus"), 1).status).toBe("failed");
  });
});

test("a phone learns why it cannot join, from old and new relays", () => {
  expect(remoteProblemOf(new RemoteHttpError(410, "", "room_closed"))).toBe("room_closed");
  expect(remoteProblemOf(new RemoteHttpError(403, "", "revoked"))).toBe("revoked");
  expect(remoteProblemOf(new RemoteHttpError(403))).toBe("relay_secret");
  expect(remoteProblemOf(new RemoteHttpError(401))).toBe("credentials");
  expect(remoteProblemOf(new TypeError("Network request failed"))).toBe("unreachable");
});

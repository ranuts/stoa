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
import { createAppStore, makeSession, mirrorRemoteSessions } from "./store/useAppStore";

const link = (room: string, name: string, token = "tok_1234567890123456") =>
  `stoa://pair?url=${encodeURIComponent(`https://relay.example.com/room/${room}?key=k`)}&token=${token}&name=${name}`;

function bridge() {
  const store = createAppStore(true);
  store.locale.set("en");
  const { remoteDevices } = store;
  const notices: string[] = [];
  const controller = createRemoteBridgeController({ store, showNotice: (m) => notices.push(m) });
  return { controller, remoteDevices, notices, store };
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
  test("is reported as busy", async () => {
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

  test("the code is never sent, and an address without Stoa cannot be paired with", async () => {
    const sent: string[] = [];
    const result = await codeOf(
      pairWithPin(async (body) => {
        sent.push(JSON.stringify(body));
        return { status: 404, body: {} };
      }, "482910"),
    );
    expect(result).toBe("unreachable");
    expect(sent.join("").includes("482910")).toBe(false);
  });

  test("somebody who answers without knowing the code is not trusted", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const result = await codeOf(
      pairWithPin(
        async (body) =>
          body.pub
            ? { status: 200, body: { id: "x", pub: btoa(String.fromCharCode(...pub)) } }
            : { status: 200, body: { iv: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } },
        "482910",
      ),
    );
    expect(result).toBe("untrusted");
  });
});

function memoryStore() {
  const entries = new Map<string, string>();
  const state = { isLocked: false, isFull: false };
  const store: SecretStore = {
    read: async (account) => {
      if (state.isLocked) return { status: "failed", error: "locked" };
      const value = entries.get(account);
      return value ? { status: "found", value } : { status: "missing" };
    },
    save: async (value, account) => {
      if (state.isFull) return false;
      entries.set(account, value);
      return true;
    },
  };
  return { store, entries, state };
}

/** As after a restart of the app. */
const loadAgain = (store: SecretStore) => {
  forgetCompanionSecrets();
  return loadOrCreateCompanionSecrets(false, store);
};

describe("gateway credentials", () => {
  test("stay the same over restarts, and are replaced only as a whole", async () => {
    const { store } = memoryStore();
    const first = await loadAgain(store);
    expect(first.saved).toBe(true);
    expect(first.relayRoomId.startsWith("d1-") && first.desktopSecret.length >= 32).toBe(true);
    expect(await loadAgain(store)).toEqual(first);

    const renewed = await loadOrCreateCompanionSecrets(true, store);
    for (const key of ["companionToken", "e2eeKey", "relayRoomId", "desktopSecret"] as const) {
      expect(renewed[key] === first[key]).toBe(false);
    }
    expect(await loadAgain(store)).toEqual(renewed);
  });

  test("a keychain that does not answer changes nothing", async () => {
    const { store, state } = memoryStore();
    const first = await loadAgain(store);
    state.isLocked = true;
    await expect(loadAgain(store)).rejects.toThrow(/could not be read/);
    state.isLocked = false;
    expect(await loadAgain(store)).toEqual(first);
  });

  test("credentials that could not be saved are reported", async () => {
    const { store, state } = memoryStore();
    state.isFull = true;
    expect((await loadAgain(store)).saved).toBe(false);
  });

  test("closing the old relay room proves the desktop and never blocks renewing", async () => {
    const secrets = await loadAgain(memoryStore().store);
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

test("a phone learns why it cannot join", () => {
  expect(remoteProblemOf(new RemoteHttpError(410, "", "room_closed"))).toBe("room_closed");
  expect(remoteProblemOf(new RemoteHttpError(403, "", "revoked"))).toBe("revoked");
  expect(remoteProblemOf(new RemoteHttpError(403, "", "relay_secret"))).toBe("relay_secret");
  expect(remoteProblemOf(new RemoteHttpError(403, "", "credentials"))).toBe("credentials");
  expect(remoteProblemOf(new RemoteHttpError(404))).toBe("not_relay");
  expect(remoteProblemOf(new TypeError("Network request failed"))).toBe("unreachable");
});

test("the threads and models of one computer are not shown for the next one", () => {
  for (const leave of ["select", "unpair"] as const) {
    const { controller, remoteDevices, store } = bridge();
    const own = store.sessions().map((s) => s.id);
    controller.pairDesktopFromLink(link("room-bbbb", "Offline"));
    controller.pairDesktopFromLink(link("room-aaaa", "Mac"));
    const [mac, offline] = ["Mac", "Offline"].map((n) => remoteDevices().find((d) => d.name === n)!.id);
    controller.selectRemoteDevice(mac);
    const theirs = makeSession("private");
    mirrorRemoteSessions(store, [theirs], theirs.id);
    store.remoteModelName.set("Opus");
    if (leave === "select") controller.selectRemoteDevice(offline);
    else controller.unpairDesktop(mac);
    expect(store.activeRemoteDeviceId()).toBe(offline);
    expect(store.sessions().map((s) => s.id)).toEqual(own);
    expect(store.remoteModelName()).toBe("");
  }
});

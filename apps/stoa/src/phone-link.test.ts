import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { encryptE2eeJson } from "./e2ee";
import { makeSession } from "./store/useAppStore";

const URL = "http://192.168.1.2:11435/stoa/v1";
const json = (body: object, status = 200) => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openPhone() {
  const phone = { asked: 0, threadsAsked: 0, run: "run-1", text: "first", work: {} };
  const status = async () => {
    phone.asked += 1;
    const reply = { id: "a1", role: "assistant", content: phone.text, shortened: true };
    const state = await encryptE2eeJson(
      {
        sessionsRev: `${phone.run}-1`,
        modelName: "m",
        workspaceDir: "/w",
        isGenerating: false,
        activeSessionId: "t",
        streamingOverlay: null,
        pendingApproval: null,
        sessions: [
          { ...makeSession("t"), id: "t", loaded: true, messages: [reply], omitted: 7, partial: true },
          { ...makeSession("u"), id: "u", loaded: true, messages: [reply] },
        ],
        ...phone.work,
      },
      "A".repeat(43),
      "state",
    );
    return json({ ok: true, state });
  };
  const app = await open("./phone-link.fixture.tsx", {
    platform: "ios",
    network: {
      [`${URL}/status*`]: status,
      [`POST ${URL}/command`]: () => {
        phone.threadsAsked += 1;
        return json({ ok: true }, 202);
      },
      [`${URL}/screen/frame*`]: () => json({ error: { code: "screen_off", message: "raw" } }, 403),
    },
  });
  return { app, phone };
}

test("a shortened message says so, and a restarted computer's list is not taken for the old one", async () => {
  const { app, phone } = await openPhone();
  await app.waitUntil(() => app.texts().join("\n").includes("last message: first"));
  expect(app.texts().join("\n")).toContain(en.remote.shortened);
  phone.run = "run-2";
  phone.text = "second";
  await app.waitUntil(() => app.texts().join("\n").includes("last message: second"));
});

test("a thread that came cut is asked for once each time it is opened", async () => {
  const { app, phone } = await openPhone();
  await app.waitUntil(() => app.texts().includes("older on the computer: 7"));
  await app.waitUntil(() => phone.threadsAsked === 1);
  phone.run = "run-2";
  phone.text = "second";
  await app.waitUntil(() => app.texts().join("\n").includes("last message: second"));
  await wait(100);
  expect(phone.threadsAsked).toBe(1);
  await app.press("open thread u");
  expect(app.texts()).toContain("older on the computer: 0");
  await app.press("open thread t");
  await app.waitUntil(() => phone.threadsAsked === 2);
});

test("a phone that comes back asks its computer at once", async () => {
  const { app, phone } = await openPhone();
  await app.waitUntil(() => phone.asked >= 1);
  await wait(100);
  await app.setLifecycle("background");
  const before = phone.asked;
  await app.setLifecycle("active");
  await wait(200);
  expect(phone.asked).toBe(before + 1);
});

test("a computer that does not show its screen says where to turn it on", async () => {
  const { app } = await openPhone();
  await app.press("open screen");
  await app.waitUntil(() => app.texts().includes(en.remote.screenOff));
});

test("showing the screen to phones is off until it is turned on", async () => {
  const { app } = await openPhone();
  await app.press("open settings");
  expect(app.texts().includes(en.settings.phoneScreenTitle)).toBe(false);
  await app.press(en.settings.mobileBridgeHostTitle);
  expect(app.texts()).toContain("screen access: false");
  await app.press(en.settings.phoneScreenTitle);
  expect(app.texts()).toContain("screen access: true");
});

test("a phone shows every running conversation, also of a computer that tells only one", async () => {
  const { app, phone } = await openPhone();
  const shows = (text: string) => app.waitUntil(() => app.texts().includes(text));
  const streamingOverlay = { msgId: "a2", content: "so far", reasoning: "" };
  phone.work = {
    isGenerating: true, generatingSessionId: "t", runningIds: ["t", "u"], waitingIds: ["u"], streamingOverlay,
  };
  await shows("running: t,u waiting: u");
  await shows("written: so far");
  phone.work = { isGenerating: true, generatingSessionId: "u", streamingOverlay };
  await shows("running: u waiting: ");
  await shows("written: ");
  phone.work = {};
  await shows("running:  waiting: ");
});

test("before a phone is disconnected it is said that all phones must pair again", async () => {
  const { app } = await openPhone();
  await app.press("open settings");
  await app.press(en.settings.mobileBridgeHostTitle);
  expect(app.texts()).toContain(en.settings.disconnectPeerHint);
  await app.press(en.settings.disconnectPeerBtn);
  expect(app.texts()).toContain(en.settings.disconnectPeerConfirm);
  expect(app.texts()).toContain(en.settings.disconnectPeerHint);
});

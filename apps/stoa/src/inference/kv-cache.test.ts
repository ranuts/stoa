import { describe, expect, test } from "nsh/test";
import { SessionKvSlotManager, slotFilenameForSession } from "./kv-cache";

describe("Per-Session LRU KV Slot cache manager", () => {
  test("sanitizes session IDs into deterministic slot filenames", () => {
    expect(slotFilenameForSession("sess-abc_123")).toBe("stoa-sess-sess-abc_123.bin");
    expect(slotFilenameForSession("../../etc/passwd")).toBe("stoa-sess-etcpasswd.bin");
  });

  test("auto-saves outgoing sessions, restores warm incoming slots, and evicts oldest beyond LRU cap", async () => {
    const saved: string[] = [];
    const restored: string[] = [];
    const mgr = new SessionKvSlotManager(2, {
      save: async (_base, file) => {
        saved.push(file);
        return true;
      },
      restore: async (_base, file) => {
        restored.push(file);
        return true;
      },
    });

    // Empty outgoing session does not save
    const r0 = await mgr.switchSession({
      baseUrl: "http://127.0.0.1:8080",
      fromSessionId: "s0",
      fromHasMessages: false,
      toSessionId: "s1",
    });
    expect(r0).toEqual({ saved: false, restored: false });

    // s1 -> s2 saves s1
    const r1 = await mgr.switchSession({
      baseUrl: "http://127.0.0.1:8080",
      fromSessionId: "s1",
      fromHasMessages: true,
      toSessionId: "s2",
    });
    expect(r1).toEqual({ saved: true, restored: false });
    expect(mgr.hasSlot("s1")).toBe(true);

    // s2 -> s1 saves s2 and restores warm s1
    const r2 = await mgr.switchSession({
      baseUrl: "http://127.0.0.1:8080",
      fromSessionId: "s2",
      fromHasMessages: true,
      toSessionId: "s1",
    });
    expect(r2).toEqual({ saved: true, restored: true });
    expect(restored).toEqual(["stoa-sess-s1.bin"]);
    // LRU order now: ["s2", "s1"] (s1 most recent)

    // s1 -> s3 saves s1; s3 -> s4 saves s3 and evicts s2 (cap=2)
    await mgr.switchSession({
      baseUrl: "http://127.0.0.1:8080",
      fromSessionId: "s1",
      fromHasMessages: true,
      toSessionId: "s3",
    });
    await mgr.switchSession({
      baseUrl: "http://127.0.0.1:8080",
      fromSessionId: "s3",
      fromHasMessages: true,
      toSessionId: "s4",
    });
    expect([mgr.hasSlot("s1"), mgr.hasSlot("s3")]).toEqual([true, true]);
    expect(mgr.hasSlot("s2")).toBe(false);
    expect(saved.length).toBe(4);
  });

  /** An engine whose snapshots are names in a set; saving waits for `held`. */
  function fakeEngine() {
    const files = new Set<string>();
    const engine = { files, held: Promise.resolve() };
    const mgr = new SessionKvSlotManager(2, {
      save: async (_base, file) => {
        await engine.held;
        files.add(file);
        return true;
      },
      restore: async (_base, file) => files.has(file),
      remove: async (file) => {
        if (!files.delete(file)) throw new Error("ENOENT");
      },
    });
    const leave = (from: string, to: string) =>
      mgr.switchSession({ baseUrl: "", fromSessionId: from, fromHasMessages: true, toSessionId: to });
    return { engine, mgr, leave };
  }

  test("the snapshot of an evicted conversation is deleted", async () => {
    const { engine, leave } = fakeEngine();
    await leave("s1", "s2");
    await leave("s2", "s3");
    await leave("s3", "s4");
    expect([...engine.files]).toEqual(["stoa-sess-s2.bin", "stoa-sess-s3.bin"]);
  });

  test("a deleted conversation leaves no snapshot, not even one that was still being saved", async () => {
    const { engine, mgr, leave } = fakeEngine();
    await leave("s1", "s2");
    await mgr.forget("s1");
    expect([...engine.files]).toEqual([]);
    let release = () => {};
    engine.held = new Promise((r) => (release = r));
    const saving = leave("s2", "s3");
    const forgotten = mgr.forget("s2");
    release();
    await Promise.all([saving, forgotten]);
    expect([...engine.files]).toEqual([]);
    expect(mgr.hasSlot("s2")).toBe(false);
  });
});

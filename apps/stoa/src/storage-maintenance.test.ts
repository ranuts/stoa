import * as fs from "fs/promises";
import { describe, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import {
  cleanupOrphanAttachments,
  clearPartialDownloads,
  clearRuntimeBinaries,
  clearRuntimeCaches,
  deleteLocalModelFile,
  exportAllThreadsBackup,
  formatBytes,
  inspectStorageUsage,
  parseThreadsBackupJson,
  pruneOldUnpinnedThreads,
  runStartupStorageMaintenance,
  summarizeExternalModelCaches,
} from "./storage-maintenance";
import { removeTestDir } from "./test-fs";

describe("Local storage inspection & cache cleanup", () => {
  test("formatBytes formats B, KB, MB, and GB cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024)).toBe("25 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe("2.00 GB");
  });

  test("inspectStorageUsage, clearRuntimeCaches, clearPartialDownloads, and startup maintenance work without touching threads or GGUFs", async () => {
    const rootDir = process.dataDir || os.homedir();
    const base = `${rootDir}/.stoa-storage-test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const tmpDir = `${base}/tmp`;
    const dataDir = `${base}/data`;

    try {
      await fs.mkdir(`${dataDir}/kv-slots`, { recursive: true });
      await fs.mkdir(`${dataDir}/voice`, { recursive: true });
      await fs.mkdir(`${dataDir}/spills`, { recursive: true });
      await fs.mkdir(`${dataDir}/undo`, { recursive: true });
      await fs.writeFile(`${dataDir}/undo/a`, "before");
      await fs.mkdir(`${dataDir}/models`, { recursive: true });
      await fs.mkdir(`${dataDir}/threads`, { recursive: true });
      await fs.mkdir(tmpDir, { recursive: true });

      await fs.writeFile(`${dataDir}/kv-slots/stoa-qwen.bin`, "x".repeat(400));
      await fs.writeFile(`${dataDir}/voice/rec-1.wav`, "v".repeat(200));
      await fs.writeFile(`${dataDir}/spills/tool-1.txt`, "s".repeat(150));
      await fs.writeFile(`${tmpDir}/stoa-artifact-123.html`, "<html>hi</html>");
      await fs.writeFile(`${tmpDir}/unrelated.html`, "keep me");
      await fs.writeFile(`${dataDir}/models/qwen.gguf.part`, "p".repeat(500));
      await fs.writeFile(`${dataDir}/models/qwen.gguf`, "m".repeat(1000));
      await fs.writeFile(`${dataDir}/threads/t1.jsonl`, '{"id":"1"}\n');
      await fs.writeFile(`${dataDir}/index.json`, '{"version":1}');

      const before = await inspectStorageUsage(dataDir, tmpDir);
      expect(before.kvSlotsBytes).toBe(400);
      expect(before.kvSlotsCount).toBe(1);
      expect(before.tempCacheBytes).toBe(200 + 150 + 15);
      expect(before.tempCacheCount).toBe(3);
      expect(before.partialDownloadsBytes).toBe(500);
      expect(before.partialDownloadsCount).toBe(1);
      expect(before.modelsBytes).toBe(1000);
      expect(before.modelsCount).toBe(1);
      expect(before.threadsCount).toBe(1);
      expect(before.reclaimableBytes).toBe(400 + 365 + 500);

      // Clear runtime caches: removes kv-slots, voice, spills, stoa-artifact-*.html only
      const cacheRes = await clearRuntimeCaches(dataDir, tmpDir);
      expect(cacheRes.removedFiles).toBe(4);
      expect(cacheRes.freedBytes).toBe(400 + 365);

      // The only copy of a file an AI edit replaced
      expect(await fs.exists(`${dataDir}/undo/a`)).toBe(true);
      // Unrelated temp file, GGUF model, .part file, and thread data must remain intact
      expect(await fs.exists(`${tmpDir}/unrelated.html`)).toBe(true);
      expect(await fs.exists(`${dataDir}/models/qwen.gguf`)).toBe(true);
      expect(await fs.exists(`${dataDir}/models/qwen.gguf.part`)).toBe(true);
      expect(await fs.exists(`${dataDir}/threads/t1.jsonl`)).toBe(true);

      // Clear partial downloads: removes only .part, keeps .gguf
      const partRes = await clearPartialDownloads(dataDir);
      expect(partRes.removedFiles).toBe(1);
      expect(partRes.freedBytes).toBe(500);
      expect(await fs.exists(`${dataDir}/models/qwen.gguf`)).toBe(true);

      // Startup maintenance evicts stale KV slots and orphaned attachments
      await fs.writeFile(`${dataDir}/kv-slots/old.bin`, "old");
      await fs.mkdir(`${dataDir}/attachments`, { recursive: true });
      await fs.writeFile(
        `${dataDir}/threads/t1.jsonl`,
        '{"id":"1","images":[{"id":"keep1","dataUrl":"attachment://keep1.b64"}]}\n',
      );
      await fs.writeFile(`${dataDir}/attachments/keep1.b64`, "k".repeat(120));
      await fs.writeFile(`${dataDir}/attachments/orphan1.b64`, "o".repeat(180));

      // Within grace period: orphan is preserved
      const graceSkip = await cleanupOrphanAttachments(dataDir, { graceMs: 60_000 });
      expect(graceSkip.removedFiles).toBe(0);
      expect(await fs.exists(`${dataDir}/attachments/orphan1.b64`)).toBe(true);

      // Past grace period via startup maintenance: stale KV + orphan removed, referenced kept
      const maintRes = await runStartupStorageMaintenance(dataDir, tmpDir, {
        kvMaxAgeMs: -1,
        artifactMaxAgeMs: -1,
        attachmentGraceMs: -1,
      });
      expect(maintRes.removedFiles).toBe(2);
      expect(await fs.exists(`${dataDir}/attachments/keep1.b64`)).toBe(true);
      expect(await fs.exists(`${dataDir}/attachments/orphan1.b64`)).toBe(false);

      // Runtime binaries & per-model delete (with strict containment)
      await fs.mkdir(`${dataDir}/runtime/bin`, { recursive: true });
      await fs.writeFile(`${dataDir}/runtime/bin/llama-server`, "bin".repeat(100));
      await fs.writeFile(`${dataDir}/models/ggml-base.bin`, "w".repeat(300));
      const reportWithRuntime = await inspectStorageUsage(dataDir, tmpDir);
      expect(reportWithRuntime.runtimeBytes).toBe(300);
      expect(reportWithRuntime.modelFiles.length).toBe(2);
      expect(reportWithRuntime.modelFiles.some((m) => m.kind === "whisper")).toBe(true);

      // Refuses deleting outside Stoa models dir
      const blockedDel = await deleteLocalModelFile(`${dataDir}/threads/t1.jsonl`, dataDir);
      expect(blockedDel.ok).toBe(false);
      // Deletes managed Whisper model cleanly
      const okDel = await deleteLocalModelFile(`${dataDir}/models/ggml-base.bin`, dataDir);
      expect(okDel.ok).toBe(true);
      expect(okDel.freedBytes).toBe(300);

      // Clears runtime binaries cleanly
      const rtRes = await clearRuntimeBinaries(dataDir);
      expect(rtRes.removedFiles).toBe(1);
      expect(rtRes.freedBytes).toBe(300);

      // External cache summary excludes Stoa entries and sums third-party sizes
      const extSummary = await summarizeExternalModelCaches([
        { name: "qwen.gguf", path: `${dataDir}/models/qwen.gguf`, source: "Stoa" },
        { name: "ext.gguf", path: `${dataDir}/models/qwen.gguf`, source: "LM Studio" },
      ]);
      expect(extSummary.length).toBe(1);
      expect(extSummary[0].source).toBe("LM Studio");
      expect(extSummary[0].bytes).toBe(1000);
    } finally {
      const cleanupDir = async (dir: string): Promise<void> => {
        try {
          const entries = await fs.readdir(dir);
          for (const e of entries) {
            const p = `${dir}/${e}`;
            const st = await fs.stat(p).catch(() => null);
            if (st?.isDirectory()) await cleanupDir(p);
            else await fs.unlink(p).catch(() => undefined);
          }
          await fs.rmdir(dir).catch(() => undefined);
        } catch {
          // ignore
        }
      };
      await cleanupDir(base);
    }
  });

  test("at launch only the newest snapshots of conversations stay, and those of models untouched", async () => {
    const dir = `${process.dataDir || os.homedir()}/.stoa-slots-test-${Math.random().toString(36).slice(2)}`;
    try {
      await fs.mkdir(`${dir}/kv-slots`, { recursive: true });
      for (const n of [1, 2, 3, 4, 5]) {
        await fs.writeFile(`${dir}/kv-slots/stoa-sess-s${n}.bin`, "kv");
        await new Promise((r) => setTimeout(r, 15));
        if (n === 1) await fs.writeFile(`${dir}/kv-slots/stoa-qwen.bin`, "kv");
      }
      await runStartupStorageMaintenance(dir, `${dir}/tmp`);
      expect((await fs.readdir(`${dir}/kv-slots`)).sort()).toEqual([
        "stoa-qwen.bin",
        "stoa-sess-s3.bin",
        "stoa-sess-s4.bin",
        "stoa-sess-s5.bin",
      ]);
    } finally {
      await removeTestDir(dir);
    }
  });

  test("exportAllThreadsBackup and pruneOldUnpinnedThreads preserve pinned & active threads", () => {
    const now = 1_800_000_000_000;
    const oldTs = now - 45 * 24 * 60 * 60_000;
    const recentTs = now - 5 * 24 * 60 * 60_000;
    const sessions = [
      { id: "active-old", title: "Active Old", updatedAt: oldTs, messages: [] },
      { id: "pinned-old", title: "Pinned Old", updatedAt: oldTs, pinned: true, messages: [] },
      { id: "stale-unpinned", title: "Stale", updatedAt: oldTs, messages: [] },
      { id: "recent-unpinned", title: "Recent", updatedAt: recentTs, messages: [] },
    ];
    const backupStr = exportAllThreadsBackup(sessions);
    const backup = JSON.parse(backupStr) as {
      app: string;
      threadCount: number;
    };
    expect(backup.app).toBe("Stoa");
    expect(backup.threadCount).toBe(4);

    // Round-trip restore via parseThreadsBackupJson
    const restored = parseThreadsBackupJson(backupStr);
    expect(restored.length).toBe(4);
    expect(restored[0].id).toBe("active-old");
    expect(() => parseThreadsBackupJson('{"invalid":true}')).toThrow();

    const pruned = pruneOldUnpinnedThreads(sessions, 30, "active-old", now);
    expect(pruned.removedIds).toEqual(["stale-unpinned"]);
    expect(pruned.kept.map((s) => s.id)).toEqual(["active-old", "pinned-old", "recent-unpinned"]);
  });
});

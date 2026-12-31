import { expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { createEngineActions } from "./controllers/engine-actions";
import { cancelActiveDownload } from "./inference/engine";
import { MODELS } from "./inference/models";
import { createAppStore } from "./store/useAppStore";
import { removeTestDir, setDataDir } from "./test-fs";

/** Starts a download on a computer without an engine, where no program can be started. */
async function download(onStarted: () => void) {
  const dataDir = process.dataDir;
  const root = `${dataDir || os.homedir()}/stoa-download-test-${Math.random().toString(36).slice(2)}`;
  setDataDir(root);
  const store = createAppStore(false);
  store.locale.set("en");
  const notices: string[] = [];
  const actions = createEngineActions({
    desktop: true,
    store,
    showNotice: (msg) => notices.push(msg),
    onActivity: () => {},
    onSendPrompt: () => {},
  });
  try {
    const done = actions.handleDownloadModel(MODELS[0]);
    const shown = store.downloadProgress();
    onStarted();
    await done;
    return { shown, notices, after: store.downloadProgress() };
  } finally {
    setDataDir(dataDir);
    await removeTestDir(root);
  }
}

const isDownloadFailure = (text: string) => text.startsWith(`Could not download ${MODELS[0].name}`);

test("a download can be seen and cancelled while the engine is still being installed", async () => {
  const kept = await download(() => {});
  expect(kept.shown?.modelId).toBe(MODELS[0].id);
  expect(kept.notices.some(isDownloadFailure)).toBe(true);
  expect(kept.after).toBe(null);

  const cancelled = await download(() => void cancelActiveDownload());
  expect(cancelled.notices.some(isDownloadFailure)).toBe(false);
  expect(cancelled.after).toBe(null);
});

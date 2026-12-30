import { expect, test } from "nsh/test";
import en from "../locales/en.json";
import { createVoiceController } from "./controllers/voice-controller";
import { createAppStore } from "./store/useAppStore";
import { spokenText } from "./voice";

const words = en.voice;

/** Dictation on a computer whose recordings are only names, and which hears what the test says. */
function dictation() {
  const files: string[] = [];
  const notices: string[] = [];
  const heard = { text: "", fails: false };
  let count = 0;
  const store = createAppStore(true);
  const remove = async (wav: string) => void files.splice(files.indexOf(wav), 1);
  const voice = createVoiceController(
    { desktop: true, store, focusComposer: () => {}, showNotice: (m) => notices.push(m) },
    {
      resolveBackend: async () => ({ kind: "cloud-whisper" }),
      record: async () => {
        const wavPath = `${++count}.wav`;
        files.push(wavPath);
        return { wavPath, stop: async () => wavPath, cancel: () => remove(wavPath) };
      },
      transcribe: async () => {
        if (heard.fails) throw new Error("offline");
        return heard.text;
      },
      remove,
    },
  );
  const speak = async (text: string) => {
    heard.text = text;
    await voice.handleToggleVoiceDictation();
    await voice.handleFinishVoice();
  };
  return { store, voice, notices, files, heard, speak };
}

test("a recording in which nothing was heard is kept, and the microphone tries it again", async () => {
  const { store, voice, notices, files, heard, speak } = dictation();
  await speak("");
  expect(notices).toEqual([words.notHeard]);
  expect(files).toEqual(["1.wav"]);

  heard.text = "Hello there";
  await voice.handleToggleVoiceDictation();
  expect(store.draft()).toBe("Hello there");
  expect(notices.at(-1)).toBe(words.added);
  expect(files).toEqual([]);
});

test("recordings of silence do not pile up", async () => {
  const { store, voice, notices, files, speak } = dictation();
  await speak("");
  await voice.handleToggleVoiceDictation();
  expect(notices).toEqual([words.notHeard, words.notHeardAgain]);
  expect(files).toEqual([]);

  // In another conversation the microphone starts a new recording
  for (const thread of ["a", "b", "c"]) {
    store.activeSessionId.set(thread);
    await speak("");
  }
  expect(files).toEqual(["4.wav"]);
});

test("silence in another conversation leaves a recording that failed where it is", async () => {
  const { store, voice, files, heard, speak } = dictation();
  store.activeSessionId.set("a");
  heard.fails = true;
  await speak("");
  heard.fails = false;
  store.activeSessionId.set("b");
  await speak("");

  store.activeSessionId.set("a");
  heard.text = "Hello there";
  await voice.handleToggleVoiceDictation();
  expect(store.draft()).toBe("Hello there");
  expect(files).toEqual(["2.wav"]);
});

test("what whisper writes for silence and noise is not taken for speech", () => {
  for (const noise of ["", " [BLANK_AUDIO]", "[ Silence ]", "(music) (music)", "（音乐）", "*coughs*", "..."]) {
    expect({ noise, said: spokenText(noise) }).toEqual({ noise, said: "" });
  }
  expect(spokenText(" 你好 (laughs) ")).toBe("你好 (laughs)");
  expect(spokenText("Call [Anna] at 5.")).toBe("Call [Anna] at 5.");
});

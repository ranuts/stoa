import { expect, test } from "nsh/test";
import en from "../locales/en.json";
import { createVoiceController, defaultSpeechLangForLocale } from "./controllers/voice-controller";
import type { StoaPlatform } from "./platform";
import { createAppStore } from "./store/useAppStore";
import { offersCloudSpeech, spokenText } from "./voice";

const words = en.voice;

/** Dictation on a computer whose recordings are only names, and which hears what the test says. */
function dictation() {
  const files: string[] = [];
  const notices: string[] = [];
  const heard = { text: "", fails: false, isRecorded: true };
  const computer: { platform: StoaPlatform } = { platform: "macos" };
  let count = 0;
  const store = createAppStore(true);
  const remove = async (wav: string) => void files.splice(files.indexOf(wav), 1);
  const seenLangs: Array<string | undefined> = [];
  const voice = createVoiceController(
    { desktop: true, store, focusComposer: () => {}, showNotice: (m) => notices.push(m) },
    {
      resolveBackend: async () => ({ kind: "cloud-whisper" }),
      record: async () => {
        const wavPath = `${++count}.wav`;
        files.push(wavPath);
        return { wavPath, stop: async () => (heard.isRecorded ? wavPath : null), cancel: () => remove(wavPath) };
      },
      transcribe: async (_wav, opts) => {
        seenLangs.push(opts?.language);
        if (heard.fails) throw new Error("offline");
        return heard.text;
      },
      platform: () => computer.platform,
      remove,
    },
  );
  const speak = async (text: string) => {
    heard.text = text;
    await voice.handleToggleVoiceDictation();
    await voice.handleFinishVoice();
  };
  return { store, voice, notices, files, heard, computer, speak, seenLangs };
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

test("when nothing was recorded, a Mac is asked for the microphone permission", async () => {
  const { notices, heard, computer, speak } = dictation();
  heard.isRecorded = false;
  await speak("");
  computer.platform = "linux";
  await speak("");
  expect(notices).toEqual([words.noMicAccess, words.noAudio]);
});

test("speech goes only to services that take it, and to addresses Stoa does not know", () => {
  expect(offersCloudSpeech("https://api.openai.com/v1")).toBe(true);
  expect(offersCloudSpeech("https://speech.example/v1")).toBe(true);
  for (const url of ["https://api.deepseek.com", "https://api.anthropic.com", "https://openrouter.ai/api/v1", "https://api.x.ai/v1"]) {
    expect({ url, offers: offersCloudSpeech(url) }).toEqual({ url, offers: false });
  }
  expect(offersCloudSpeech("https://proxy.example/v1", { deepseek: "https://proxy.example/v1" })).toBe(false);
});

test("speech language follows active UI locale by default and passes concrete language to STT", async () => {
  expect(defaultSpeechLangForLocale("zh")).toBe("zh");
  expect(defaultSpeechLangForLocale("en")).toBe("en");

  const { store, voice, speak, seenLangs } = dictation();
  store.locale.set("zh");
  expect(voice.voiceLang()).toBe("zh");
  await speak("你好");
  expect(seenLangs.at(-1)).toBe("zh");

  store.locale.set("en");
  expect(voice.voiceLang()).toBe("en");
  await speak("Hello");
  expect(seenLangs.at(-1)).toBe("en");

  // Manual override cycles directly to "auto" in one tap and stays pinned across locale switches
  voice.cycleVoiceLang();
  expect(voice.voiceLang()).toBe("auto");
  store.locale.set("zh");
  expect(voice.voiceLang()).toBe("auto");
});

import type { ShowNotice } from "../notice-duration";
import * as fs from "fs/promises";
import { cleanup, effect, signal } from "nsh";
import { AppSettings } from "nsh/mobile";
import { Speech, type SpeechSession } from "nsh-extra";
import { tr, type Locale } from "../i18n";
import { detectPlatform } from "../platform";
import type { AppStore } from "../store/useAppStore";
import {
  ensureWarmWhisperServer,
  resolveBestSttBackend,
  speakText,
  startVoiceRecording,
  stopSpeaking,
  stopVoiceRecording,
  stopWarmWhisperServer,
  transcribeAudioFile,
  triggerMacOsNativeDictation,
  type SpeechLang,
  type SttBackendResolution,
  type VoiceRecordingHandle,
} from "../voice";

export interface VoiceControllerHooks {
  desktop: boolean;
  store: AppStore;
  focusComposer: () => void;
  showNotice: ShowNotice;
  onSendPrompt?: (text: string) => void;
}

/** What dictation needs from the computer; tests bring their own. */
const defaultIo = {
  resolveBackend: resolveBestSttBackend,
  record: startVoiceRecording,
  transcribe: transcribeAudioFile,
  platform: detectPlatform,
  remove: (wav: string): Promise<void> => fs.unlink(wav).catch(() => undefined),
};
export type VoiceIo = typeof defaultIo;

const SPEECH_BCP47: Record<SpeechLang, string | undefined> = {
  auto: undefined,
  zh: "zh-CN",
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
};

/** Maps the active UI locale to a concrete STT language so Whisper skips slow auto-detect and stays accurate. */
export function defaultSpeechLangForLocale(locale: Locale): SpeechLang {
  return locale.startsWith("zh") ? "zh" : "en";
}

/**
 * Encapsulates voice dictation (desktop Whisper + mobile native `nsh-extra` Speech),
 * neural Read-Aloud (TTS), temp WAV cleanup, and warm whisper-server lifecycle teardown.
 */
export function createVoiceController(hooks: VoiceControllerHooks, io: VoiceIo = defaultIo) {
  const { desktop, store, focusComposer, showNotice, onSendPrompt } = hooks;

  let voiceHandle: VoiceRecordingHandle | null = null;
  let voiceRecordingThreadId = "";
  let activeSttBackend: SttBackendResolution | null = null;
  let mobileSpeech: SpeechSession | null = null;
  let mobileSpeechThreadId = "";
  let mobileSpeechPrefix = "";
  let mobileSpeechCancelled = false;
  let mobileSpeechSendOnEnd = false;
  let mobileSpeechStopTimer: ReturnType<typeof setTimeout> | null = null;

  const voiceRecording = signal<boolean>(false);
  const voiceTranscribing = signal<boolean>(false);
  const voiceTranscript = signal<string>("");
  const voiceElapsedSec = signal<number>(0);
  const voiceLang = signal<SpeechLang>(defaultSpeechLangForLocale(store.locale()));
  let manualVoiceLang = false;
  const speakingMsgId = signal<string | null>(null);

  // Follow App locale changes automatically unless the user explicitly picked a speech language.
  effect(() => {
    const loc = store.locale();
    if (!manualVoiceLang) {
      voiceLang.set(defaultSpeechLangForLocale(loc));
    }
  });

  effect(() => {
    if (!voiceRecording()) {
      voiceElapsedSec.set(0);
      return;
    }
    const timer = setInterval(() => {
      voiceElapsedSec.update((s) => s + 1);
    }, 1000);
    cleanup(() => clearInterval(timer));
  });

  const clearMobileStopTimer = () => {
    if (mobileSpeechStopTimer) {
      clearTimeout(mobileSpeechStopTimer);
      mobileSpeechStopTimer = null;
    }
  };

  // Ensure background audio / whisper-server / speech sessions are cleaned up on teardown
  effect(() => {
    cleanup(() => {
      clearMobileStopTimer();
      mobileSpeech?.abort();
      mobileSpeech = null;
      stopVoiceRecording();
      stopSpeaking();
      stopWarmWhisperServer();
    });
  });

  /** By conversation, the recording that could not be turned into text yet. */
  const keptRecordings = new Map<string, { wav: string; isSilent: boolean }>();
  const keepRecording = (threadId: string, wav: string, isSilent: boolean) => {
    // Only the latest one in which nothing was heard is worth its space
    for (const [id, kept] of [...keptRecordings]) {
      if (!kept.isSilent) continue;
      keptRecordings.delete(id);
      void io.remove(kept.wav);
    }
    keptRecordings.set(threadId, { wav, isSilent });
  };
  let voiceStartInFlight = false;
  let voiceStartCancelled = false;

  const combineTranscript = (prefix: string, current: string): string => {
    const p = prefix.trim();
    const c = current.trim();
    if (!p) return c;
    if (!c) return p;
    return `${p} ${c}`;
  };

  const commitMobileTranscript = (sendNow: boolean) => {
    clearMobileStopTimer();
    const text = voiceTranscript().trim();
    const threadId = mobileSpeechThreadId || store.activeSessionId();
    mobileSpeech = null;
    mobileSpeechPrefix = "";
    mobileSpeechSendOnEnd = false;
    voiceRecording.set(false);
    voiceTranscript.set("");
    voiceElapsedSec.set(0);
    if (!text) return;

    const existing = store.draft.of(threadId).trim();
    const merged = existing ? `${existing} ${text}` : text;
    if (sendNow && onSendPrompt && threadId === store.activeSessionId()) {
      store.draft.set("", threadId);
      onSendPrompt(merged);
      return;
    }
    store.draft.set(merged, threadId);
    if (threadId === store.activeSessionId()) focusComposer();
  };

  const isPermissionDeniedSpeechError = (code: string): boolean => {
    const lower = code.toLowerCase();
    return lower.includes("not-allowed") || lower.includes("notallowed") || lower.includes("denied");
  };

  const mobileSpeechErrorText = (code: string): string => {
    const lower = code.toLowerCase();
    if (isPermissionDeniedSpeechError(code)) {
      return tr(store.locale(), "voice.permissionDenied");
    }
    if (lower.includes("no-speech") || lower.includes("nospeech")) {
      return tr(store.locale(), "voice.noSpeech");
    }
    if (lower.includes("network")) {
      return tr(store.locale(), "voice.networkError");
    }
    if (lower.includes("unavailable")) {
      return tr(store.locale(), "voice.speechUnavailable");
    }
    return tr(store.locale(), "voice.failed", { error: code });
  };

  const notifyMobileSpeechError = (code: string) => {
    const text = mobileSpeechErrorText(code);
    if (!desktop && isPermissionDeniedSpeechError(code)) {
      void AppSettings.available()
        .then((ok) => {
          showNotice(
            text,
            true,
            ok
              ? {
                  label: tr(store.locale(), "notify.openSystemSettings"),
                  onPress: () => void AppSettings.open().catch(() => undefined),
                }
              : undefined,
          );
        })
        .catch(() => showNotice(text, true));
      return;
    }
    showNotice(text, true);
  };

  function startMobileSpeechSession(carryPrefix = "") {
    clearMobileStopTimer();
    mobileSpeechCancelled = false;
    mobileSpeechSendOnEnd = false;
    mobileSpeechPrefix = carryPrefix;
    mobileSpeechThreadId = store.activeSessionId();
    voiceTranscript.set(carryPrefix);
    const langTag = SPEECH_BCP47[voiceLang()];
    let session: SpeechSession;
    try {
      session = Speech.start(langTag ? { lang: langTag } : {});
    } catch (err) {
      voiceRecording.set(false);
      voiceTranscript.set("");
      const msg = err instanceof Error ? err.message : String(err);
      notifyMobileSpeechError(msg);
      return;
    }
    mobileSpeech = session;
    voiceRecording.set(true);

    session.on("result", ({ text }) => {
      if (mobileSpeech !== session || mobileSpeechCancelled) return;
      voiceTranscript.set(combineTranscript(mobileSpeechPrefix, text));
    });

    session.on("end", ({ text, error }) => {
      if (mobileSpeech !== session) return;
      if (mobileSpeechCancelled) {
        clearMobileStopTimer();
        mobileSpeech = null;
        mobileSpeechPrefix = "";
        voiceRecording.set(false);
        voiceTranscript.set("");
        voiceElapsedSec.set(0);
        return;
      }
      if (text && text.trim()) {
        voiceTranscript.set(combineTranscript(mobileSpeechPrefix, text));
      }
      const hadText = Boolean(voiceTranscript().trim());
      if (error && !hadText) {
        clearMobileStopTimer();
        mobileSpeech = null;
        mobileSpeechPrefix = "";
        voiceRecording.set(false);
        voiceTranscript.set("");
        voiceElapsedSec.set(0);
        notifyMobileSpeechError(String(error));
        return;
      }
      commitMobileTranscript(mobileSpeechSendOnEnd);
    });
  }

  function cycleVoiceLang() {
    const order: SpeechLang[] = store.locale().startsWith("zh")
      ? ["zh", "auto", "en", "ja", "ko"]
      : ["en", "auto", "zh", "ja", "ko"];
    const next = order[(order.indexOf(voiceLang()) + 1) % order.length];
    manualVoiceLang = next !== defaultSpeechLangForLocale(store.locale());
    voiceLang.set(next);
    if (mobileSpeech && !mobileSpeech.ended) {
      const carried = voiceTranscript().trim();
      const prev = mobileSpeech;
      mobileSpeech = null;
      prev.abort();
      startMobileSpeechSession(carried);
    }
  }

  async function handleCancelVoice() {
    if (mobileSpeech) {
      clearMobileStopTimer();
      mobileSpeechCancelled = true;
      const prev = mobileSpeech;
      mobileSpeech = null;
      mobileSpeechPrefix = "";
      voiceRecording.set(false);
      voiceTranscript.set("");
      voiceElapsedSec.set(0);
      prev.abort();
      return;
    }
    if (voiceStartInFlight) {
      voiceStartCancelled = true;
    }
    const h = voiceHandle;
    voiceHandle = null;
    activeSttBackend = null;
    voiceRecording.set(false);
    voiceElapsedSec.set(0);
    if (h) {
      await h.cancel().catch(() => undefined);
    }
  }

  async function handleFinishVoice(sendImmediately = false) {
    if (mobileSpeech) {
      mobileSpeechSendOnEnd = sendImmediately;
      const session = mobileSpeech;
      if (!session.ended) {
        session.stop();
        clearMobileStopTimer();
        mobileSpeechStopTimer = setTimeout(() => {
          if (mobileSpeech === session) {
            mobileSpeech = null;
            try {
              session.abort();
            } catch {
              // ignore already ended
            }
            commitMobileTranscript(mobileSpeechSendOnEnd);
          }
        }, 1200);
      } else {
        commitMobileTranscript(sendImmediately);
      }
      return;
    }
    const h = voiceHandle;
    const backend = activeSttBackend;
    const threadId = voiceRecordingThreadId || store.activeSessionId();
    voiceHandle = null;
    voiceRecordingThreadId = "";
    activeSttBackend = null;
    voiceRecording.set(false);
    voiceElapsedSec.set(0);
    if (!h) return;

    voiceTranscribing.set(true);
    try {
      const wav = await h.stop();
      if (wav) await transcribe(wav, threadId, backend, false, sendImmediately);
      else showNotice(tr(store.locale(), io.platform() === "macos" ? "voice.noMicAccess" : "voice.noAudio"), true);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      showNotice(tr(store.locale(), "voice.failed", { error }), true);
    } finally {
      voiceTranscribing.set(false);
    }
  }

  async function transcribe(
    wav: string,
    threadId: string,
    backend: typeof activeSttBackend,
    isRetry: boolean,
    sendImmediately = false,
  ) {
    try {
      const text = await io.transcribe(wav, {
        language: voiceLang(),
        backend: backend ?? undefined,
        skipSilenceCheck: isRetry,
      });
      if (text) {
        store.draft.update((d) => (d.trim() ? `${d.trim()} ${text}` : text), threadId);
        if (sendImmediately && onSendPrompt && store.activeSessionId() === threadId) {
          const toSend = store.draft.of(threadId);
          store.draft.set("", threadId);
          onSendPrompt(toSend);
        } else {
          focusComposer();
          showNotice(tr(store.locale(), "voice.added"));
        }
      } else if (!isRetry) {
        keepRecording(threadId, wav, true);
        showNotice(tr(store.locale(), "voice.notHeard"), true);
        return;
      } else {
        showNotice(tr(store.locale(), "voice.notHeardAgain"), true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isRetry) keepRecording(threadId, wav, false);
      const kept = isRetry
        ? tr(store.locale(), "voice.recordingAt", { path: wav })
        : tr(store.locale(), "voice.recordingKept");
      const problem =
        msg.includes("sox")
          ? tr(store.locale(), "voice.needRecorder")
          : msg.includes("whisper-cpp")
            ? tr(store.locale(), "voice.needWhisper")
            : msg.includes("ggml-")
              ? tr(store.locale(), "voice.needModel")
              : tr(store.locale(), "voice.failed", { error: msg });
      showNotice(`${problem}\n${kept}`, true);
      return;
    }
    void io.remove(wav);
  }

  async function handleToggleVoiceDictation() {
    if (!desktop) {
      if (mobileSpeech) {
        await handleFinishVoice(false);
        return;
      }
      if (voiceStartInFlight) return;
      voiceStartInFlight = true;
      voiceStartCancelled = false;
      try {
        const avail = await Speech.available().catch(() => false);
        if (voiceStartCancelled || mobileSpeech) return;
        if (!avail) {
          showNotice(tr(store.locale(), "voice.speechUnavailable"), true);
          return;
        }
        startMobileSpeechSession("");
      } finally {
        voiceStartInFlight = false;
      }
      return;
    }
    if (voiceTranscribing() || voiceStartInFlight) {
      return;
    }
    if (mobileSpeech || voiceHandle) {
      await handleFinishVoice(false);
      return;
    }
    voiceStartInFlight = true;
    voiceStartCancelled = false;
    try {
      const backend = await io.resolveBackend({
        baseUrl: store.cloudConfig().baseUrl,
        apiKey: store.cloudConfig().apiKey,
        customUrls: store.cloudProviderUrls(),
      });
      if (voiceStartCancelled) return;

      const threadId = store.activeSessionId();
      const kept = keptRecordings.get(threadId);
      // In another conversation the microphone means something new
      if (kept) {
        keptRecordings.delete(threadId);
        voiceTranscribing.set(true);
        try {
          await transcribe(kept.wav, threadId, backend, true);
        } finally {
          voiceTranscribing.set(false);
        }
        return;
      }

      if (backend.kind === "whisper-local" || backend.kind === "cloud-whisper") {
        try {
          activeSttBackend = backend;
          voiceRecordingThreadId = threadId;
          if (backend.kind === "whisper-local" && backend.whisperModel) {
            void ensureWarmWhisperServer(backend.whisperModel);
          }
          const handle = await io.record(backend.recorder, (earlyErr) => {
            if (voiceHandle !== handle) return;
            voiceHandle = null;
            voiceRecordingThreadId = "";
            activeSttBackend = null;
            voiceRecording.set(false);
            voiceElapsedSec.set(0);
            showNotice(
              tr(
                store.locale(),
                /permission|denied|not authorized/i.test(earlyErr) && io.platform() === "macos"
                  ? "voice.noMicAccess"
                  : "voice.failed",
                { error: earlyErr },
              ),
              true,
            );
          });
          if (voiceStartCancelled) {
            await handle.cancel().catch(() => undefined);
            return;
          }
          voiceHandle = handle;
          voiceRecording.set(true);
        } catch (err) {
          activeSttBackend = null;
          voiceRecordingThreadId = "";
          voiceRecording.set(false);
          const msg = err instanceof Error ? err.message : String(err);
          showNotice(tr(store.locale(), "voice.unavailable", { error: msg }), true);
        }
        return;
      }

      // Prefer bundled nsh-extra native Speech on macOS/Windows when ffmpeg+whisper aren't installed
      const nativeSpeechAvailable = await Speech.available().catch(() => false);
      if (voiceStartCancelled || mobileSpeech) return;
      if (nativeSpeechAvailable) {
        startMobileSpeechSession("");
        return;
      }

      if (backend.kind === "macos-dictation") {
        if (voiceStartCancelled) return;
        focusComposer();
        const started = await triggerMacOsNativeDictation();
        showNotice(
          tr(
            store.locale(),
            started ? "voice.dictationStarted" : "voice.dictationUnavailable",
          ),
          !started,
        );
        return;
      }

      showNotice(tr(store.locale(), "voice.needRecorder"));
    } finally {
      voiceStartInFlight = false;
    }
  }

  function handleToggleSpeak(msgId: string, text: string) {
    if (!desktop) return;
    if (speakingMsgId() === msgId) {
      stopSpeaking();
      speakingMsgId.set(null);
      return;
    }
    speakingMsgId.set(msgId);
    const ok = speakText(text, {
      lang: manualVoiceLang ? voiceLang() : "auto",
      onEnd: () => {
        if (speakingMsgId() === msgId) speakingMsgId.set(null);
      },
    });
    if (!ok) speakingMsgId.set(null);
  }

  return {
    voiceRecording,
    voiceTranscribing,
    voiceTranscript,
    voiceElapsedSec,
    voiceLang,
    speakingMsgId,
    cycleVoiceLang,
    handleCancelVoice,
    handleFinishVoice,
    handleToggleVoiceDictation,
    handleToggleSpeak,
  };
}

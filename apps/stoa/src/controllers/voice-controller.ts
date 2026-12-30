import * as fs from "fs/promises";
import { cleanup, effect, signal } from "nsh";
import { tr } from "../i18n";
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
  showNotice: (msg: string) => void;
}

/**
 * Encapsulates voice dictation (STT), neural Read-Aloud (TTS), temp WAV cleanup,
 * and warm whisper-server lifecycle teardown extracted from App.tsx.
 */
export function createVoiceController(hooks: VoiceControllerHooks) {
  const { desktop, store, focusComposer, showNotice } = hooks;

  let voiceHandle: VoiceRecordingHandle | null = null;
  let activeSttBackend: SttBackendResolution | null = null;
  const voiceRecording = signal<boolean>(false);
  const voiceTranscribing = signal<boolean>(false);
  const voiceElapsedSec = signal<number>(0);
  const voiceLang = signal<SpeechLang>("auto");
  const speakingMsgId = signal<string | null>(null);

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

  // Ensure background audio / whisper-server child processes are cleaned up on teardown
  effect(() => {
    cleanup(() => {
      stopVoiceRecording();
      stopSpeaking();
      stopWarmWhisperServer();
    });
  });

  /** A recording that could not be turned into text yet, and where the text belongs. */
  let keptRecording: { wav: string; threadId: string } | null = null;
  let voiceStartInFlight = false;
  let voiceStartCancelled = false;

  function cycleVoiceLang() {
    const order: SpeechLang[] = ["auto", "zh", "en", "ja", "ko"];
    const next = order[(order.indexOf(voiceLang()) + 1) % order.length];
    voiceLang.set(next);
  }

  async function handleCancelVoice() {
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

  async function handleFinishVoice() {
    const h = voiceHandle;
    const backend = activeSttBackend;
    voiceHandle = null;
    activeSttBackend = null;
    voiceRecording.set(false);
    voiceElapsedSec.set(0);
    if (!h) return;

    voiceTranscribing.set(true);
    const threadId = store.activeSessionId();
    try {
      const wav = await h.stop();
      if (wav) await transcribe(wav, threadId, backend, false);
      else showNotice(tr(store.locale(), "voice.noAudio"));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      showNotice(tr(store.locale(), "voice.failed", { error }));
    } finally {
      voiceTranscribing.set(false);
    }
  }

  async function transcribe(wav: string, threadId: string, backend: typeof activeSttBackend, isRetry: boolean) {
    try {
      const text = await transcribeAudioFile(wav, {
        language: voiceLang(),
        backend: backend ?? undefined,
      });
      if (text) {
        store.draft.update((d) => (d.trim() ? `${d.trim()} ${text}` : text), threadId);
        focusComposer();
        showNotice(tr(store.locale(), "voice.added"));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isRetry) keptRecording = { wav, threadId };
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
      showNotice(`${problem}\n${kept}`);
      return;
    }
    void fs.unlink(wav).catch(() => undefined);
  }

  async function handleToggleVoiceDictation() {
    if (!desktop) {
      showNotice(tr(store.locale(), "voice.desktopOnly"));
      return;
    }
    if (voiceTranscribing() || voiceStartInFlight) {
      return;
    }
    if (voiceHandle) {
      await handleFinishVoice();
      return;
    }
    voiceStartInFlight = true;
    voiceStartCancelled = false;
    try {
      const backend = await resolveBestSttBackend({
        baseUrl: store.cloudConfig().baseUrl,
        apiKey: store.cloudConfig().apiKey,
      });
      if (voiceStartCancelled) return;

      const kept = keptRecording;
      // In another conversation the microphone means something new
      if (kept?.threadId === store.activeSessionId()) {
        keptRecording = null;
        voiceTranscribing.set(true);
        await transcribe(kept.wav, kept.threadId, backend, true);
        voiceTranscribing.set(false);
        return;
      }

      if (backend.kind === "whisper-local" || backend.kind === "cloud-whisper") {
        try {
          activeSttBackend = backend;
          if (backend.kind === "whisper-local" && backend.whisperModel) {
            void ensureWarmWhisperServer(backend.whisperModel);
          }
          const handle = await startVoiceRecording(backend.recorder);
          if (voiceStartCancelled) {
            await handle.cancel().catch(() => undefined);
            return;
          }
          voiceHandle = handle;
          voiceRecording.set(true);
        } catch (err) {
          activeSttBackend = null;
          voiceRecording.set(false);
          const msg = err instanceof Error ? err.message : String(err);
          showNotice(tr(store.locale(), "voice.unavailable", { error: msg }));
        }
        return;
      }

      if (backend.kind === "macos-dictation") {
        focusComposer();
        const started = await triggerMacOsNativeDictation();
        showNotice(
          tr(
            store.locale(),
            started ? "voice.dictationStarted" : "voice.dictationUnavailable",
          ),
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
      lang: voiceLang(),
      onEnd: () => {
        if (speakingMsgId() === msgId) speakingMsgId.set(null);
      },
    });
    if (!ok) speakingMsgId.set(null);
  }

  return {
    voiceRecording,
    voiceTranscribing,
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

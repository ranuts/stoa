import { type ChildProcess, spawn } from "process";
import { detectPlatform } from "./platform";

let activeVoice: ChildProcess | null = null;

export function stopSpeaking(): void {
  if (activeVoice) {
    try {
      activeVoice.kill();
    } catch {
      // ignore
    }
    activeVoice = null;
  }
}

/**
 * 100% offline native TTS (zero extra RAM on macOS via /usr/bin/say;
 * gracefully no-ops on platforms without a local speech binary).
 */
export function speakOffline(text: string): boolean {
  stopSpeaking();
  const clean = text.replace(/```[\s\S]*?```/g, " code block ").replace(/\s+/g, " ").trim();
  if (!clean) return false;

  const platform = detectPlatform();
  if (platform === "macos") {
    try {
      const child = spawn("/usr/bin/say", [clean.slice(0, 1200)]);
      activeVoice = child;
      child.on("exit", () => {
        if (activeVoice === child) activeVoice = null;
      });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

import type { ImageAttachment } from "@stoa/core";
import type { CommandAnswer } from "@stoa/core/protocol";
import type { PhoneCommand } from "./envelope.ts";
import { tellHost } from "./host.ts";

const clippedText = (v: unknown, max: number) => String(v || "").trim().slice(0, max);
const clippedId = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

const MAX_REMOTE_IMAGES = 4;
const MAX_SINGLE_IMAGE_CHARS = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_CHARS = 6 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function sanitizeRemoteImages(raw: unknown): ImageAttachment[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  if (raw.length === 0) return [];
  const out: ImageAttachment[] = [];
  let totalChars = 0;
  for (let i = 0; i < Math.min(raw.length, MAX_REMOTE_IMAGES); i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const mimeType = typeof rec.mimeType === "string" ? rec.mimeType.trim().toLowerCase() : "";
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) continue;
    const dataUrl = typeof rec.dataUrl === "string" ? rec.dataUrl.trim() : "";
    const prefix = `data:${mimeType};base64,`;
    if (!dataUrl.startsWith(prefix)) continue;
    const payload = dataUrl.slice(prefix.length);
    if (!payload || dataUrl.length > MAX_SINGLE_IMAGE_CHARS) continue;
    if (!/^[A-Za-z0-9+/=]+$/.test(payload)) continue;
    if (totalChars + dataUrl.length > MAX_TOTAL_IMAGE_CHARS) break;
    totalChars += dataUrl.length;
    const id = clippedId(rec.id, 64) || `rimg-${Date.now().toString(36)}-${i + 1}`;
    const name = clippedText(rec.name, 120) || "image.jpg";
    out.push({ id, name, mimeType, dataUrl });
  }
  return out.length > 0 ? out : null;
}

/** Turns a decrypted phone command into the event the desktop app reads, or null when it is not allowed. */
function toRemoteEvent(cmd: PhoneCommand): Record<string, unknown> | null {
  const { type } = cmd;
  // The desktop names a thread's file after its id
  const sessionId =
    typeof cmd.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(cmd.sessionId)
      ? cmd.sessionId
      : undefined;
  if (cmd.sessionId !== undefined && !sessionId) return null;
  if (type === "prompt") {
    const text = clippedText(cmd.text, 32000);
    const images = sanitizeRemoteImages(cmd.images);
    if (images === null) return null;
    if (!text && images.length === 0) return null;
    return {
      __stoa_remote: type,
      sessionId,
      text,
      ...(images.length > 0 ? { images } : {}),
    };
  }
  if (type === "answer") {
    const text = clippedText(cmd.text, 8000);
    const questionId = clippedId(cmd.questionId, 64);
    return text && questionId ? { __stoa_remote: type, questionId, text } : null;
  }
  if (type === "abort") return { __stoa_remote: type, sessionId };
  if (type === "steer_queued") return sessionId ? { __stoa_remote: type, sessionId } : null;
  if (type === "remove_queued") {
    const id = clippedId(cmd.id, 128);
    return id ? { __stoa_remote: type, id } : null;
  }
  if (type === "load_session") return sessionId ? { __stoa_remote: type, sessionId } : null;
  if (type === "load_work") {
    const messageId = clippedId(cmd.messageId, 128);
    return sessionId && messageId ? { __stoa_remote: type, sessionId, messageId } : null;
  }
  if (type === "approval") {
    const { decision } = cmd;
    const approvalId = clippedId(cmd.approvalId, 64);
    if (decision !== "allow-once" && decision !== "allow-session" && decision !== "deny") return null;
    if (!approvalId) return null;
    const feedback = typeof cmd.feedback === "string" ? cmd.feedback.slice(0, 2000) : undefined;
    return { __stoa_remote: type, approvalId, decision, feedback };
  }
  if (type === "select_model") {
    const modelId = clippedText(cmd.modelId, 160);
    return modelId ? { __stoa_remote: type, modelId } : null;
  }
  // Auto mode skips confirmations, so it can only be turned on at the desktop itself.
  if (type === "set_permission") {
    return cmd.mode === "readonly" || cmd.mode === "ask" ? { __stoa_remote: type, mode: cmd.mode } : null;
  }
  if (type === "set_auto_route") {
    return typeof cmd.enabled === "boolean" ? { __stoa_remote: type, enabled: cmd.enabled } : null;
  }
  if (type === "set_turn_options") {
    return {
      __stoa_remote: type,
      ...(typeof cmd.webSearchEnabled === "boolean" ? { webSearchEnabled: cmd.webSearchEnabled } : {}),
      ...(typeof cmd.enableThinking === "boolean" ? { enableThinking: cmd.enableThinking } : {}),
    };
  }
  return null;
}

/** Passes a phone command on to the desktop app. */
export function forwardCommand(cmd: PhoneCommand): CommandAnswer {
  const event = toRemoteEvent(cmd);
  if (!event) return { ok: false, error: "Command not allowed" };
  tellHost(event);
  return { ok: true };
}

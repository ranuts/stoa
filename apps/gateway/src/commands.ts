import type { ImageAttachment } from "@stoa/core";
import { createPromptMemory, type CommandAnswer, type CommandRefusal } from "@stoa/core/protocol";
import { latestState } from "./desktop-state.ts";
import type { PhoneCommand } from "./envelope.ts";
import { tellHost } from "./host.ts";

const clippedText = (v: unknown, max: number) => String(v || "").trim().slice(0, max);
const clippedId = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

const MAX_PROMPT_CHARS = 32_000;
const MAX_ANSWER_CHARS = 8000;
const MAX_COMMIT_CHARS = 4000;
const MAX_REMOTE_IMAGES = 4;
const MAX_SINGLE_IMAGE_CHARS = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_CHARS = 6 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const REFUSAL_ERRORS: Partial<Record<CommandRefusal, string>> = {
  too_long: "The text is too long.",
  too_many_images: `At most ${MAX_REMOTE_IMAGES} images can be sent at once.`,
  images_too_large: "The images are too large.",
  image_type: "Only PNG, JPEG, WebP and GIF images can be sent.",
  model_gone: "This model is no longer on the desktop.",
  not_offered: "This folder is no longer offered by the desktop.",
  unsupported: "This version of Stoa on the computer cannot do that. Update it there.",
  permission_locked: "This was set at the computer and can only be changed there.",
};

/** Only a folder the desktop named: a phone does not get to point it anywhere else. */
const readFolder = (raw: unknown): string | null =>
  typeof raw === "string" && latestState()?.folders?.includes(raw) ? raw : null;

/** All images or none: a prompt about a picture that is missing makes no sense. */
function readImages(raw: unknown): ImageAttachment[] | CommandRefusal | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_REMOTE_IMAGES) return "too_many_images";
  const out: ImageAttachment[] = [];
  let totalChars = 0;
  for (const [i, item] of raw.entries()) {
    if (!item || typeof item !== "object") return null;
    const rec = item as Record<string, unknown>;
    const mimeType = typeof rec.mimeType === "string" ? rec.mimeType.trim().toLowerCase() : "";
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) return "image_type";
    const dataUrl = typeof rec.dataUrl === "string" ? rec.dataUrl.trim() : "";
    const prefix = `data:${mimeType};base64,`;
    if (!dataUrl.startsWith(prefix)) return "image_type";
    totalChars += dataUrl.length;
    if (dataUrl.length > MAX_SINGLE_IMAGE_CHARS || totalChars > MAX_TOTAL_IMAGE_CHARS) return "images_too_large";
    if (!/^[A-Za-z0-9+/=]+$/.test(dataUrl.slice(prefix.length))) return "image_type";
    const id = clippedId(rec.id, 64) || `rimg-${Date.now().toString(36)}-${i + 1}`;
    const name = clippedText(rec.name, 120) || "image.jpg";
    out.push({ id, name, mimeType, dataUrl });
  }
  return out;
}

/** Turns a decrypted phone command into the event the desktop app reads, or names why not; null when it is not allowed. */
function toRemoteEvent(cmd: PhoneCommand): Record<string, unknown> | CommandRefusal | null {
  const { type } = cmd;
  // The desktop names a thread's file after its id
  const sessionId =
    typeof cmd.sessionId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(cmd.sessionId)
      ? cmd.sessionId
      : undefined;
  if (cmd.sessionId !== undefined && !sessionId) return null;
  if (type === "prompt") {
    const text = String(cmd.text || "").trim();
    if (text.length > MAX_PROMPT_CHARS) return "too_long";
    const images = readImages(cmd.images);
    if (images === null || typeof images === "string") return images;
    if (!text && images.length === 0) return null;
    const folder = readFolder(cmd.folder);
    if (cmd.folder !== undefined && !folder) return "not_offered";
    return {
      __stoa_remote: type,
      sessionId,
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(folder ? { folder } : {}),
    };
  }
  if (type === "answer") {
    const text = String(cmd.text || "").trim();
    if (text.length > MAX_ANSWER_CHARS) return "too_long";
    const questionId = clippedId(cmd.questionId, 64);
    return text && questionId ? { __stoa_remote: type, questionId, text, ...(sessionId ? { sessionId } : {}) } : null;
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
    if (!sessionId || !messageId) return null;
    return { __stoa_remote: type, sessionId, messageId, ...(cmd.actionsOnly === true ? { actionsOnly: true } : {}) };
  }
  if (type === "approval") {
    const { decision } = cmd;
    const approvalId = clippedId(cmd.approvalId, 64);
    if (decision !== "allow-once" && decision !== "allow-session" && decision !== "deny") return null;
    if (!approvalId) return null;
    const feedback = typeof cmd.feedback === "string" ? cmd.feedback.slice(0, 2000) : undefined;
    return { __stoa_remote: type, approvalId, decision, feedback };
  }
  if (type === "list_terminal_sessions") return { __stoa_remote: type };
  if (type === "open_terminal_session") return sessionId ? { __stoa_remote: type, sessionId } : null;
  if (type === "undo_work" || type === "commit_work" || type === "merge_copy" || type === "discard_copy") {
    if (!sessionId) return null;
    // Whoever only lets the computer look does not want its files changed from a phone either
    if (latestState()?.permissionLocked) return "permission_locked";
    if (type === "merge_copy" || type === "discard_copy") return { __stoa_remote: type, sessionId };
    const messageId = clippedId(cmd.messageId, 128);
    if (!messageId) return null;
    if (type === "undo_work") {
      if (cmd.path !== undefined && (typeof cmd.path !== "string" || !cmd.path)) return null;
      return { __stoa_remote: type, sessionId, messageId, ...(cmd.path ? { path: cmd.path } : {}) };
    }
    const text = String(cmd.message || "").trim();
    const branch = clippedText(cmd.branch, 250);
    const indexToken = clippedId(cmd.indexToken, 64);
    if (text.length > MAX_COMMIT_CHARS) return "too_long";
    return text && branch
      ? {
          __stoa_remote: type,
          sessionId,
          messageId,
          text,
          branch,
          opensPr: cmd.opensPr === true,
          ...(indexToken ? { indexToken } : {}),
        }
      : null;
  }
  if (type === "select_model") {
    const modelId = clippedText(cmd.modelId, 160);
    const models = latestState()?.availableModels;
    if (models && !models.some((m) => m.id === modelId)) return "model_gone";
    return modelId ? { __stoa_remote: type, modelId } : null;
  }
  // Auto mode skips confirmations, so it can only be turned on at the desktop itself.
  if (type === "set_permission") {
    if (cmd.mode === "ask" && latestState()?.permissionLocked) return "permission_locked";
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
  return "unsupported";
}

const IDEMPOTENT_WRITE_TYPES = new Set([
  "prompt",
  "answer",
  "approval",
  "undo_work",
  "commit_work",
  "merge_copy",
  "discard_copy",
]);
const passedRequests = createPromptMemory();

/** Passes a phone command on to the desktop app with universal write-command idempotency. */
export function forwardCommand(cmd: PhoneCommand): CommandAnswer {
  const cmdType = typeof cmd.type === "string" ? cmd.type : "";
  const requestId = IDEMPOTENT_WRITE_TYPES.has(cmdType) ? clippedId(cmd.requestId, 64) : "";
  const dedupKey = requestId ? `${cmdType}:${requestId}` : "";
  if (dedupKey && passedRequests.has(dedupKey)) return { ok: true };
  const event = toRemoteEvent(cmd);
  if (!event) return { ok: false, error: "Command not allowed" };
  if (typeof event === "string") return { ok: false, code: event, error: REFUSAL_ERRORS[event] };
  tellHost(requestId ? { ...event, requestId } : event);
  if (dedupKey) passedRequests.add(dedupKey);
  return { ok: true };
}

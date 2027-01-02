/**
 * Zero-intrusion terminal OSC signal parser supporting standard CLI agent
 * reporting protocols without hooks or MCPs:
 * - OSC 7501: Program Status (`waiting`, `running`, `done`, `error`, `clear`)
 * - OSC 9 / OSC 777: Terminal desktop notifications (iTerm2 / Ghostty / rxvt)
 * - OSC 133;A: Shell prompt start (clears active running/waiting state)
 *
 * Strips Unicode bidirectional control characters and caps text length to
 * prevent spoofed or unbounded terminal notices.
 */

export type OscProgramState = "waiting" | "running" | "done" | "error" | "clear";

export type OscTerminalSignal =
  | {
      kind: "program_status";
      state: OscProgramState;
      id: string;
      message: string;
    }
  | {
      kind: "notice";
      source: "osc9" | "osc777";
      title: string;
      body: string;
    }
  | {
      kind: "prompt_return";
    };

const MAX_SIGNAL_TEXT_CHARS = 280;
const BIDI_CONTROL_RE = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
// Match ESC ] <payload> (BEL | ESC \)
const OSC_FRAME_RE = /\u001b\]([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;

/** Removes Unicode bidi overrides and control characters, clamping to safe display length. */
export function stripBidiControls(raw: string, maxChars = MAX_SIGNAL_TEXT_CHARS): string {
  const cleaned = raw
    .replace(BIDI_CONTROL_RE, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

const VALID_STATES = new Set<OscProgramState>(["waiting", "running", "done", "error", "clear"]);

function parseOsc7501(body: string): OscTerminalSignal | null {
  // Formats:
  // 1) JSON payload: 7501;{"state":"waiting","id":"root","message":"Approve?"}
  // 2) Key=value pairs: 7501;state=waiting;id=root;message=Approve?
  // 3) Bare state: 7501;waiting;Approve?
  const trimmed = body.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawState = String(obj.state ?? obj.status ?? "").toLowerCase() as OscProgramState;
      if (!VALID_STATES.has(rawState)) return null;
      const id = stripBidiControls(String(obj.id ?? "main"), 64) || "main";
      const message = stripBidiControls(String(obj.message ?? obj.text ?? obj.summary ?? ""));
      return { kind: "program_status", state: rawState, id, message };
    } catch {
      return null;
    }
  }

  const parts = trimmed.split(";");
  if (parts[0]?.includes("=")) {
    const kv = new Map<string, string>();
    for (const part of parts) {
      const eq = part.indexOf("=");
      if (eq > 0) {
        kv.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1));
      }
    }
    const rawState = (kv.get("state") ?? kv.get("status") ?? "").trim().toLowerCase() as OscProgramState;
    if (!VALID_STATES.has(rawState)) return null;
    const id = stripBidiControls(kv.get("id") ?? "main", 64) || "main";
    const message = stripBidiControls(kv.get("message") ?? kv.get("text") ?? "");
    return { kind: "program_status", state: rawState, id, message };
  }

  const rawState = (parts[0] ?? "").trim().toLowerCase() as OscProgramState;
  if (!VALID_STATES.has(rawState)) return null;
  const message = stripBidiControls(parts.slice(1).join(";"));
  return { kind: "program_status", state: rawState, id: "main", message };
}

/** Extracts zero-intrusion OSC 7501 / OSC 9 / OSC 777 / OSC 133;A signals from a raw CLI stream chunk. */
export function parseOscTerminalSignals(chunk: string): OscTerminalSignal[] {
  if (!chunk || !chunk.includes("\u001b]")) return [];
  const signals: OscTerminalSignal[] = [];
  OSC_FRAME_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = OSC_FRAME_RE.exec(chunk)) !== null) {
    const payload = match[1] ?? "";
    const sep = payload.indexOf(";");
    if (sep <= 0) continue;
    const code = payload.slice(0, sep).trim();
    const body = payload.slice(sep + 1);

    if (code === "7501") {
      const parsed = parseOsc7501(body);
      if (parsed) signals.push(parsed);
    } else if (code === "9") {
      // Ignore ConEmu progress sequences (`9;4;...`) — only treat text notices as alerts
      if (/^4;/.test(body)) continue;
      const text = stripBidiControls(body);
      if (text) signals.push({ kind: "notice", source: "osc9", title: "", body: text });
    } else if (code === "777") {
      // Format: 777;notify;<title>;<body>
      const segs = body.split(";");
      if (segs[0]?.trim().toLowerCase() === "notify") {
        const title = stripBidiControls(segs[1] ?? "", 120);
        const msg = stripBidiControls(segs.slice(2).join(";"));
        if (title || msg) {
          signals.push({ kind: "notice", source: "osc777", title, body: msg });
        }
      }
    } else if (code === "133") {
      if (body === "A" || body.startsWith("A;")) {
        signals.push({ kind: "prompt_return" });
      }
    }
  }
  return signals;
}

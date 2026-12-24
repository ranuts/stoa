/**
 * Auto-heals incomplete trailing Markdown syntax during active token streaming
 * so users never see raw `**`, `` ` ``, or half-typed `[label](url` flicker
 * before snapping into formatted text.
 */
export function remendStreamingMarkdown(raw: string): string {
  if (!raw) return raw;

  // Do not alter inside an unclosed fenced code block
  const fenceCount = (raw.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    return raw;
  }

  let out = raw;

  // 1. Hide incomplete trailing Markdown link URL tail: `[label](https://...` -> `[label](https://placeholder)`
  out = out.replace(/\[([^\]\n]+)\]\([^)\n]*$/, "[$1](https://pending)");

  // 2. Hide incomplete trailing link bracket without closing `]` if very short? Leave normal `[` alone.
  // 3. Auto-close dangling inline code backtick on the last line
  const lastNewline = out.lastIndexOf("\n");
  const head = lastNewline >= 0 ? out.slice(0, lastNewline + 1) : "";
  let tail = lastNewline >= 0 ? out.slice(lastNewline + 1) : out;

  // Suppress half-typed GFM table separator line (e.g. `| :--- | :--`) until newline completes it
  if (/^\|[\s:|-]*$/.test(tail.trim()) && tail.trim().length > 1) {
    return head.trimEnd();
  }

  const backticks = (tail.match(/`/g) ?? []).length;
  if (backticks % 2 === 1) {
    tail += "`";
  }

  // 4. Auto-close dangling `**bold` on the active line (ignore bare trailing `**`)
  const boldMarkers = (tail.match(/\*\*/g) ?? []).length;
  if (boldMarkers % 2 === 1) {
    if (tail.endsWith("**")) {
      tail = tail.slice(0, -2);
    } else if (tail.endsWith("*")) {
      tail = tail.slice(0, -1) + "**";
    } else {
      tail += "**";
    }
  }

  return head + tail;
}

export interface StreamPacer {
  push: (content: string, reasoning?: string) => void;
  flushAll: () => void;
  stop: () => void;
}

/**
 * Adaptive 60fps (16ms) token pacer that smooths irregular N-gram / SSE token
 * bursts into a continuous, liquid typewriter flow without lagging behind.
 */
export function createStreamPacer(
  onEmit: (contentDelta: string, reasoningDelta: string) => void,
  frameMs = 16,
): StreamPacer {
  let contentBuf = "";
  let reasoningBuf = "";
  let timer: ReturnType<typeof setInterval> | null = null;

  const takeSlice = (buf: string): [string, string] => {
    if (!buf) return ["", ""];
    // Adaptive step: 1-2 chars when steady, smoothly accelerates on large bursts
    const step =
      buf.length <= 6
        ? 1
        : buf.length <= 18
          ? 2
          : buf.length <= 48
            ? Math.ceil(buf.length / 8)
            : Math.ceil(buf.length / 4);
    // Keep UTF-16 surrogate pairs intact (emoji / rare CJK)
    let end = Math.min(buf.length, step);
    const code = buf.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff && end < buf.length) {
      end += 1;
    }
    return [buf.slice(0, end), buf.slice(end)];
  };

  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const tick = () => {
    if (!contentBuf && !reasoningBuf) {
      stopTimer();
      return;
    }
    const [cOut, cRest] = takeSlice(contentBuf);
    const [rOut, rRest] = takeSlice(reasoningBuf);
    contentBuf = cRest;
    reasoningBuf = rRest;
    if (cOut || rOut) {
      onEmit(cOut, rOut);
    }
    if (!contentBuf && !reasoningBuf) {
      stopTimer();
    }
  };

  return {
    push(content: string, reasoning = "") {
      if (content) contentBuf += content;
      if (reasoning) reasoningBuf += reasoning;
      if (timer === null && (contentBuf || reasoningBuf)) {
        timer = setInterval(tick, frameMs);
      }
    },
    flushAll() {
      stopTimer();
      if (contentBuf || reasoningBuf) {
        const c = contentBuf;
        const r = reasoningBuf;
        contentBuf = "";
        reasoningBuf = "";
        onEmit(c, r);
      }
    },
    stop() {
      stopTimer();
      contentBuf = "";
      reasoningBuf = "";
    },
  };
}

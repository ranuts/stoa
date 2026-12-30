import { parseInlineMarkdown, parseMarkdown, type MarkdownInline } from "ranlexer/markdown";
import { beautifyLatex } from "./latex";

export { beautifyLatex };

export type InlineRun =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "math"; text: string }
  | { type: "link"; text: string; url: string };

/** `depth` is how many list levels a block lies within; blocks outside of lists have none. */
export type ContentBlock = { depth?: number } & (
  | { type: "text"; content: string; runs?: InlineRun[] }
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; content: string; runs: InlineRun[] }
  /**
   * A run of neighbouring items of one level. An ordered one counts up from `start` (1 without it);
   * `checks` has the state of each task item, `null` for the plain ones among them.
   */
  | { type: "list"; ordered: boolean; items: InlineRun[][]; start?: number; checks?: Array<boolean | null> }
  | { type: "quote"; content: string; runs: InlineRun[] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "math"; content: string }
  | { type: "hr" }
  | { type: "code"; lang: string; content: string }
);

/**
 * ranlexer rewrites formulas while it parses and gives no way back to their source. So inside
 * formulas the characters it would rewrite are swapped for ones that no text contains, and swapped
 * back in every result. A `$` pair that was no formula therefore comes out as it went in.
 */
const SHIELDS: ReadonlyArray<readonly [source: string, shield: string]> = [
  ["\\|", "\ufdd0"],
  ["\\$", "\ufdd1"],
  ["\\", "\ufdd2"],
  ["{", "\ufdd3"],
  ["}", "\ufdd4"],
  ["^", "\ufdd5"],
  ["_", "\ufdd6"],
  ["$", "\ufdd7"],
];
const SHIELD_OF = new Map(SHIELDS);
const SOURCE_OF = new Map(SHIELDS.map(([source, shield]) => [shield, source]));

/** Code and escaped characters first, so a `$` in them opens nothing; then `$$` blocks, the `$` of `$HOME/bin:$PATH`, and `$` pairs. */
const FORMULA =
  /(`{3,}|~{3,})[\s\S]*?\1|(`+)[^\n]*?\2|\\[\s\S]|^[ \t]*\$\$[\s\S]*?(?:\$\$[ \t]*$|(?![\s\S]))|\$(?=[A-Z][A-Z_]+\b[^$\n]*\$[A-Z_]{2})|\$(?![$\s\d])(?:\\[^\n]| \$|[^\\$\n])+(?<! )\$/gm;

function shieldFormulas(raw: string): string {
  if (!raw.includes("$")) return raw;
  return raw.replace(FORMULA, (span) => {
    if (span === "$") return SHIELD_OF.get(span) ?? span;
    return /^\s*\$/.test(span) ? span.replace(/\\[|$]|[\\{}^_]/g, (c) => SHIELD_OF.get(c) ?? c) : span;
  });
}

function unshield(text: string): string {
  return text.replace(/[\ufdd0-\ufdd7]/g, (c) => SOURCE_OF.get(c) ?? c);
}

/** A table needs its `|` escaped, also within a formula, where it still means a plain `|`. */
function unshieldCell(cell: string): string {
  return unshield(cell.replaceAll("\ufdd0", "|"));
}

function mapInlines(nodes: MarkdownInline[]): InlineRun[] {
  return mapShielded(nodes).map((run) => {
    if (run.type === "math") {
      return { type: "math", text: beautifyLatex(unshield(run.text)).replaceAll("\n", " ") };
    }
    const text = unshield(run.text);
    return run.type === "link" ? { type: "link", text, url: unshield(run.url) } : { type: run.type, text };
  });
}

function mapShielded(nodes: MarkdownInline[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const n of nodes) {
    if ((n.type === "strong" || n.type === "italic") && /[`[$]/.test(n.text)) {
      const inner = parseInlineMarkdown(n.text);
      const hasStructured = inner.some((c) => c.type === "code" || c.type === "link" || c.type === "math");
      if (hasStructured) {
        const fallbackType = n.type === "strong" ? "bold" : "italic";
        for (const c of inner) {
          if (c.type === "text") out.push({ type: fallbackType, text: c.text });
          else if (c.type === "strong") out.push({ type: "bold", text: c.text });
          else out.push(c);
        }
        continue;
      }
    }
    if (n.type === "strong") out.push({ type: "bold", text: n.text });
    else out.push(n);
  }
  return out;
}

/** Parses inline Markdown using ranlexer's deterministic O(n) character scanner (zero regex). */
export function parseInlineRuns(text: string): InlineRun[] {
  return mapInlines(parseInlineMarkdown(shieldFormulas(text)));
}

const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const HAS_LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/m;
const RULE = /^(?:(?:-[ ]*){3,}|(?:\*[ ]*){3,}|(?:_[ ]*){3,})$/;
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/;
const TABLE_RULE = /^\|?[ ]*:?-{2,}:?[ ]*(?:\|[ ]*:?-{2,}:?[ ]*)+\|?$/;
/** A line of text that starts with a formula in double dollars. */
const FORMULA_THEN_WORDS = /^([ \t]*)\$\$([^$\n]+)\$\$(?=[ \t]*[^\s$])/m;
const TASK = /^\[([ xX])\](?:[ \t]+|$)/;
/** Fewer spaces than this before a line are sloppy typing, not another level. */
const LEVEL_SPACES = 2;

function indentOf(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width++;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** Takes away up to `width` columns of leading space. */
function dedent(line: string, width: number): string {
  let at = 0;
  let taken = 0;
  while (at < line.length && taken < width && (line[at] === " " || line[at] === "\t")) {
    taken += line[at] === "\t" ? 4 - (taken % 4) : 1;
    at++;
  }
  return line.slice(at);
}

type ListBlock = Extract<ContentBlock, { type: "list" }>;

interface ListLevel {
  indent: number;
  depth: number;
}

/** Where the fenced block, formula or table that starts at `at` ends; `at` when none starts there. */
function endOfSpan(lines: string[], at: number): number {
  const first = lines[at].trim();
  const fence = FENCE.exec(first)?.[1];
  if (fence) {
    let i = at + 1;
    while (i < lines.length) {
      const line = lines[i++].trim();
      if (line.length >= fence.length && line === fence[0].repeat(line.length)) break;
    }
    return i;
  }
  if (first.startsWith("$$")) {
    const close = first.indexOf("$$", 2);
    // With words behind it, the formula is a part of a line of text
    if (close > 2) return close === first.length - 2 ? at + 1 : at;
    let i = at + 1;
    while (i < lines.length && !lines[i++].trim().endsWith("$$"));
    return i;
  }
  if (first.includes("|") && TABLE_RULE.test(lines[at + 1]?.trim() ?? "")) {
    let i = at + 2;
    while (i < lines.length && lines[i].includes("|")) i++;
    return i;
  }
  return at;
}

/** The lists that what follows can still belong to or count on from. */
export interface OpenLists {
  /** The items that the next line can lie within, outermost first. */
  levels: ListLevel[];
  /** The last number at each depth, as written and as shown. */
  numbers: Array<{ written: number; shown: number } | undefined>;
}

/**
 * ranlexer gives list items without their number, their indentation or what else lies within them.
 * So lists are read here line by line, and what is between their items goes to ranlexer.
 */
function parseWithLists(source: string, after?: OpenLists): { blocks: ContentBlock[]; lists: OpenLists } {
  const lines = source.split(/\r?\n/);
  const blocks: ContentBlock[] = [];
  let levels: ListLevel[] = [...(after?.levels ?? [])];
  let numbers: OpenLists["numbers"] = [...(after?.numbers ?? [])];
  let open = null as { block: ListBlock; texts: string[]; next: number } | null;
  let other = null as { lines: string[]; depth: number; indent: number } | null;
  let isAfterBlank = true;

  const closeList = () => {
    if (!open) return;
    open.block.items = open.texts.map((text) => mapInlines(parseInlineMarkdown(text)));
    open = null;
  };
  const closeOther = () => {
    if (!other) return;
    const { lines: own, depth, indent } = other;
    other = null;
    const parsed = parsePlainBlocks(own.map((line) => dedent(line, indent)).join("\n"));
    for (const block of parsed) blocks.push(depth > 0 ? { ...block, depth } : block);
  };
  /**
   * The depth of something indented by `indent`. A reply still being written is parsed in pieces, so
   * the item it lies within can be missing; then the indentation alone has to tell.
   */
  const depthAt = (indent: number): number => {
    while (levels.length > 0 && indent < levels[levels.length - 1].indent + LEVEL_SPACES) levels.pop();
    const owner = levels[levels.length - 1];
    return owner ? owner.depth + 1 : Math.round(indent / 3);
  };

  const addItem = (indent: number, marker: string, content: string) => {
    closeOther();
    const depth = depthAt(indent);
    levels.push({ indent, depth });
    const ordered = marker.length > 1;
    const written = ordered ? Number.parseInt(marker, 10) : 0;
    const last = numbers[depth];
    // Written as 1. 1. 1. a list still counts up, and then goes on from what it showed
    const isCounting = last !== undefined && (last.written === written || last.shown !== last.written);
    const shown = isCounting ? Math.max(last.shown + 1, written) : written;
    numbers = numbers.slice(0, depth);
    if (ordered) numbers[depth] = { written, shown };

    const task = TASK.exec(content);
    const check = task ? task[1] !== " " : null;
    const text = task ? content.slice(task[0].length) : content;
    const isSameRun =
      open !== null &&
      !isAfterBlank &&
      (open.block.depth ?? 0) === depth &&
      open.block.ordered === ordered &&
      (!ordered || open.next === shown);
    if (!isSameRun || !open) {
      closeList();
      const block: ListBlock = {
        type: "list",
        ordered,
        items: [],
        ...(ordered && shown !== 1 ? { start: shown } : {}),
        ...(depth > 0 ? { depth } : {}),
      };
      blocks.push(block);
      open = { block, texts: [], next: shown };
    }
    if (check !== null || open.block.checks) {
      open.block.checks ??= open.texts.map(() => null);
      open.block.checks.push(check);
    }
    open.texts.push(text.trim());
    open.next = shown + 1;
  };

  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      other?.lines.push("");
      isAfterBlank = true;
      i++;
      continue;
    }
    const spanEnd = endOfSpan(lines, i);
    const item = spanEnd === i && !RULE.test(trimmed) ? LIST_ITEM.exec(line) : null;
    // A lone marker is an item only where a list goes on
    if (item && (item[3] !== undefined || (levels.length > 0 && !other))) {
      const content = item[3] ?? "";
      const isCode = FENCE.test(content);
      addItem(indentOf(line), item[2], isCode ? "" : content);
      isAfterBlank = false;
      if (isCode) {
        // Read next, as a block within the item
        const behindMarker = line.trimStart().slice(item[2].length);
        const gap = behindMarker.length - behindMarker.trimStart().length;
        lines[i] = " ".repeat(indentOf(line) + item[2].length + gap) + content;
        continue;
      }
      i++;
      continue;
    }
    const indent = indentOf(line);
    const isPlainLine = spanEnd === i && !RULE.test(trimmed) && !/^(?:#{1,6} |>)/.test(trimmed);
    if (open && isPlainLine && !isAfterBlank && indent >= LEVEL_SPACES) {
      open.texts[open.texts.length - 1] += `\n${trimmed}`;
      i++;
      continue;
    }
    if (open || !other || isAfterBlank || spanEnd > i) {
      closeList();
      const depth = depthAt(indent);
      if (depth === 0) numbers = [];
      if (!other || other.depth !== depth || spanEnd > i) closeOther();
      other ??= { lines: [], depth, indent };
    }
    const end = Math.max(spanEnd, i + 1);
    // ranlexer takes all that follows such a line for a formula
    if (spanEnd === i) lines[i] = line.replace(FORMULA_THEN_WORDS, "$1$$$2$$");
    while (i < end) other.lines.push(lines[i++]);
    isAfterBlank = false;
  }
  closeList();
  closeOther();
  return { blocks, lists: { levels, numbers } };
}

/** Splits a Markdown reply, whole or still being written, into typed blocks. */
export function parseContentBlocks(raw: string): ContentBlock[] {
  return parseContentPart(raw).blocks;
}

/** Parses a part that begins after a blank line. `after` is what the parts before it left open. */
export function parseContentPart(raw: string, after?: OpenLists): { blocks: ContentBlock[]; lists?: OpenLists } {
  if (!raw) return { blocks: [], lists: after };
  const source = shieldFormulas(raw);
  return after || HAS_LIST_ITEM.test(source) || /^[ \t]{2}/.test(source) || FORMULA_THEN_WORDS.test(source)
    ? parseWithLists(source, after)
    : { blocks: parsePlainBlocks(source) };
}

function parsePlainBlocks(source: string): ContentBlock[] {
  const ast = parseMarkdown(source, { streaming: true });
  const blocks: ContentBlock[] = [];

  for (const node of ast) {
    switch (node.type) {
      case "code":
        blocks.push({ type: "code", lang: unshield(node.lang), content: unshield(node.content) });
        break;
      case "math":
        blocks.push({ type: "math", content: beautifyLatex(unshield(node.content)) });
        break;
      case "table":
        blocks.push({
          type: "table",
          headers: node.headers.map(unshieldCell),
          rows: node.rows.map((row) => row.map(unshieldCell)),
        });
        break;
      case "heading":
        blocks.push({
          type: "heading",
          level: node.level,
          content: unshield(node.text),
          runs: mapInlines(node.inlines),
        });
        break;
      case "blockquote":
        blocks.push({
          type: "quote",
          content: unshield(node.text),
          runs: mapInlines(node.inlines),
        });
        break;
      case "list":
        blocks.push({
          type: "list",
          ordered: node.ordered,
          items: node.items.map((item) => mapInlines(parseInlineMarkdown(item))),
        });
        break;
      case "paragraph": {
        const lines = node.text.split("\n");
        const hasDeepHeading = lines.some((l) => /^#{4,6}\s+.+$/.test(l));
        if (!hasDeepHeading) {
          blocks.push({
            type: "text",
            content: unshield(node.text),
            runs: mapInlines(node.inlines),
          });
        } else {
          let buf: string[] = [];
          const flushBuf = () => {
            if (buf.length === 0) return;
            const joined = buf.join("\n");
            blocks.push({
              type: "text",
              content: unshield(joined),
              runs: mapInlines(parseInlineMarkdown(joined)),
            });
            buf = [];
          };
          for (const line of lines) {
            const hm = /^(#{4,6})\s+(.+)$/.exec(line);
            if (hm) {
              flushBuf();
              const lvl = hm[1].length as 4 | 5 | 6;
              blocks.push({
                type: "heading",
                level: lvl,
                content: unshield(hm[2]),
                runs: mapInlines(parseInlineMarkdown(hm[2])),
              });
            } else {
              buf.push(line);
            }
          }
          flushBuf();
        }
        break;
      }
      case "hr":
        blocks.push({ type: "hr" });
        break;
    }
  }

  return blocks;
}

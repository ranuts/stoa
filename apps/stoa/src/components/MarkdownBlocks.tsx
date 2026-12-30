import * as fs from "fs/promises";
import { cleanup, Clipboard, colorScheme, computed, effect, Scroll, signal, Text, View } from "nsh";
import { Link } from "nsh/base";
import { FileDialog, isAvailable as isDesktop } from "nsh/desktop";
import { tr, type Locale, type UiStrings } from "../i18n";
import { parseInlineRuns, type ContentBlock, type InlineRun } from "../markdown";
import { syntaxColor, tokenizeCode } from "../syntax";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem } from "../types";
import { Icon } from "./Icon";

const TAIL_OPACITIES = [0.86, 0.72, 0.56, 0.40, 0.24];
const FOLD_LINE_THRESHOLD = 32;
const FOLD_PREVIEW_LINES = 14;
const EDGE_FADE = 28;
/** What each list level moves its blocks to the right; past the last one a phone has no room left. */
const LEVEL_INDENT = 24;
const MAX_LEVELS = 5;

/** Languages the artifact panel draws as a page or picture; other code it only repeats. */
export function isPreviewableLang(lang: string): boolean {
  return ["html", "htm", "svg", "mermaid"].includes(lang.toLowerCase());
}

const monoFont = () => {
  const fam = getMonoFontFamily();
  return fam ? { fontFamily: fam } : {};
};

function tableToMarkdown(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  return body ? `${head}\n${sep}\n${body}` : `${head}\n${sep}`;
}

/** Estimates rendered single-line width units (CJK ~1.8x, ASCII 1x) of a table cell's plain text. */
function estimateCellDisplayUnits(cell: string): number {
  const plain = parseInlineRuns(cell)
    .map((r) => r.text)
    .join("");
  let units = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 0;
    units += cp > 0x2e7f ? 1.8 : 1;
  }
  return units;
}

/**
 * Computes deterministic column widths so tables inside horizontal `<Scroll>` align cleanly
 * across iOS, Android, and desktop without Yoga `flex-1` stretching columns to viewport width.
 */
export function computeTableColumnWidths(headers: string[], rows: string[][]): number[] {
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);
  const widths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxUnits = estimateCellDisplayUnits(headers[c] ?? "");
    for (const row of rows) {
      const u = estimateCellDisplayUnits(row[c] ?? "");
      if (u > maxUnits) maxUnits = u;
    }
    const px = Math.round(Math.min(240, Math.max(88, maxUnits * 8.2 + 28)));
    widths.push(px);
  }
  return widths;
}

function listMarker(list: Extract<ContentBlock, { type: "list" }>, index: number): string {
  const check = list.checks?.[index];
  if (typeof check === "boolean") return check ? "☑" : "☐";
  return list.ordered ? `${(list.start ?? 1) + index}.` : "•";
}

function renderFadedText(text: string, fadeTail: boolean) {
  if (!fadeTail || text.length === 0) return <Text>{text}</Text>;
  const chars = Array.from(text);
  const tailLen = Math.min(TAIL_OPACITIES.length, chars.length);
  const settled = chars.slice(0, chars.length - tailLen).join("");
  const tailChars = chars.slice(chars.length - tailLen);
  return (
    <Text>
      <If when={settled.length > 0}>
        <Text>{settled}</Text>
      </If>
      <Each of={tailChars} key="index">
        {(ch, idx) => (
          <Text style={{ opacity: TAIL_OPACITIES[idx()] ?? 0.25 }}>{ch()}</Text>
        )}
      </Each>
    </Text>
  );
}

function isAllDigits(s: string): boolean {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

export function parseWorkspaceFileLink(
  href: string | undefined,
): { path: string; line?: number } | null {
  if (!href) return null;
  const raw = href.trim();
  const lower = raw.toLowerCase();
  if (
    !raw ||
    raw === "https://pending" ||
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:")
  ) {
    return null;
  }
  let cleaned = raw.startsWith("file://") ? decodeURIComponent(raw.slice(7)) : raw;
  let line: number | undefined;
  const hashIdx = cleaned.lastIndexOf("#");
  if (hashIdx > 0) {
    const frag = cleaned.slice(hashIdx + 1);
    if (frag.length >= 2 && (frag[0] === "L" || frag[0] === "l")) {
      const dashIdx = frag.indexOf("-");
      const numPart = dashIdx > 0 ? frag.slice(1, dashIdx) : frag.slice(1);
      if (isAllDigits(numPart)) {
        line = Number(numPart);
        cleaned = cleaned.slice(0, hashIdx);
      }
    }
  }
  if (line === undefined) {
    const lastColon = cleaned.lastIndexOf(":");
    if (lastColon > 1) {
      const tail = cleaned.slice(lastColon + 1);
      if (isAllDigits(tail)) {
        const prevColon = cleaned.lastIndexOf(":", lastColon - 1);
        const prevPart = prevColon > 1 ? cleaned.slice(prevColon + 1, lastColon) : "";
        if (prevColon > 1 && isAllDigits(prevPart)) {
          line = Number(prevPart);
          cleaned = cleaned.slice(0, prevColon);
        } else {
          line = Number(tail);
          cleaned = cleaned.slice(0, lastColon);
        }
      }
    }
  }
  if (!cleaned || cleaned.startsWith("#")) return null;
  return { path: cleaned, line };
}

export function classifyDiffLine(line: string): "add" | "del" | "hunk" | "meta" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

export function renderInlineRuns(
  runs: InlineRun[],
  baseClass = "text-sm leading-6 text-foreground",
  fadeTail = false,
  onOpenWorkspaceFile?: (path: string, line?: number) => void,
) {
  return (
    <Text class={baseClass}>
      <Each of={runs} key="index">
        {(run, runIdx) => {
          const r = run();
          const isLastRun = fadeTail && runIdx() === runs.length - 1;
          if (r.type === "bold") {
            return (
              <Text class="font-medium text-foreground">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "italic") {
            return (
              <Text class="italic text-foreground/90">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "link") {
            const wsTarget = parseWorkspaceFileLink(r.url);
            if (wsTarget && onOpenWorkspaceFile) {
              return (
                <Text
                  class="font-medium text-accent hover:underline"
                  onPress={() => onOpenWorkspaceFile(wsTarget.path, wsTarget.line)}
                >
                  {r.text}
                </Text>
              );
            }
            const targetUrl = r.url && r.url !== "https://pending" ? r.url : null;
            const displayLinkText = (() => {
              if (!/^https?:\/\//i.test(r.text)) return r.text;
              try {
                const u = new URL(r.text);
                const host = u.hostname.replace(/^www\./, "");
                const p = u.pathname && u.pathname !== "/" ? u.pathname : "";
                const compact = `${host}${p.length > 18 ? `${p.slice(0, 18)}…` : p}`;
                return `${compact} ↗`;
              } catch {
                return r.text;
              }
            })();
            return (
              <Link
                href={targetUrl}
                disabled={!targetUrl}
                class="align-text-bottom hover:opacity-80"
              >
                <Text class="font-medium text-accent hover:underline">{displayLinkText}</Text>
              </Link>
            );
          }
          if (r.type === "code") {
            return (
              <Text
                class="text-sm px-1.5 py-0.5 rounded-md bg-secondary/90 text-foreground"
                style={monoFont()}
              >
                {r.text}
              </Text>
            );
          }
          if (r.type === "math") {
            return (
              <Text class="text-sm font-medium text-foreground" style={monoFont()}>
                {r.text}
              </Text>
            );
          }
          return renderFadedText(r.text, isLastRun);
        }}
      </Each>
    </Text>
  );
}

export interface MarkdownBlocksProps {
  t: () => UiStrings;
  locale?: () => Locale;
  blocks: () => ContentBlock[];
  isStreaming: () => boolean;
  /** Compact mode (`text-sm` body prose) for internal reasoning scratchpads. */
  compact?: boolean;
  onOpenArtifact?: (artifact: ArtifactItem) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
}

export function MarkdownBlocks(props: MarkdownBlocksProps) {
  const isDark = () => colorScheme() === "dark";
  const foldedBlocks = signal<Record<number, boolean>>({});
  const copiedBlockKey = signal<string | null>(null);
  const saveError = signal<{ key: string; text: string } | null>(null);

  let blockCopyTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    cleanup(() => {
      if (blockCopyTimer) {
        clearTimeout(blockCopyTimer);
        blockCopyTimer = null;
      }
    });
  });
  const setCopiedTransient = (key: string) => {
    copiedBlockKey.set(key);
    if (blockCopyTimer) clearTimeout(blockCopyTimer);
    blockCopyTimer = setTimeout(() => {
      if (copiedBlockKey() === key) copiedBlockKey.set(null);
      blockCopyTimer = null;
    }, 1600);
  };

  const triggerBlockCopy = (key: string, text: string) => {
    void Clipboard.writeText(text).then(() => {
      setCopiedTransient(key);
    });
  };

  const triggerCodeDownload = (key: string, lang: string, content: string) => {
    if (!isDesktop) return;
    const ext = lang && /^[a-z0-9_+-]+$/i.test(lang) ? lang.toLowerCase() : "txt";
    saveError.set(null);
    void (async () => {
      try {
        const dest = await FileDialog.saveFile({ title: `snippet.${ext}` });
        if (!dest) return;
        await fs.writeFile(dest, content);
        setCopiedTransient(key);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        saveError.set({ key, text: tr(props.locale?.() ?? "en", "workspace.saveFailed", { error }) });
      }
    })();
  };

  return (
    <View class="flex-col gap-3">
      <Each of={props.blocks()} key="index">
        {(block, blockIdx) => {
          const isActiveTailBlock = computed(
            () => props.isStreaming() && blockIdx() === props.blocks().length - 1,
          );
          const isCodeBlock = computed(() => block().type === "code");
          /** Sub-lists are blocks of their own, but belong to the list they are in. */
          const continuesList = computed(
            () => block().type === "list" && props.blocks()[blockIdx() - 1]?.type === "list",
          );
          const codeBlock = computed(() => {
            const b = block();
            return b.type === "code" ? b : { type: "code" as const, lang: "", content: "" };
          });
          const codeLines = computed(() => codeBlock().content.split("\n"));
          const isLong = computed(() => codeLines().length > FOLD_LINE_THRESHOLD);
          const isFolded = computed(
            () => isLong() && (foldedBlocks()[blockIdx()] ?? !isActiveTailBlock()),
          );
          const displayCode = computed(() => {
            const lines = codeLines();
            return isFolded()
              ? `${lines.slice(0, FOLD_PREVIEW_LINES).join("\n")}\n${tr(props.locale?.() ?? "en", "a11y.moreLines", { count: lines.length - FOLD_PREVIEW_LINES })}`
              : codeBlock().content;
          });
          const isDiffLang = computed(() => {
            const l = codeBlock().lang.toLowerCase();
            return l === "diff" || l === "patch";
          });
          const tokens = computed(() => {
            if (!isCodeBlock() || isActiveTailBlock() || isDiffLang()) return [];
            return tokenizeCode(displayCode(), codeBlock().lang);
          });
          const renderNonCode = () => {
            const b = block();
            if (b.type === "table") {
              const colWidths = computeTableColumnWidths(b.headers, b.rows);
              const totalWidth = colWidths.reduce((sum, w) => sum + w, 0);
              const colCount = colWidths.length;
              return (
                // As wide as its columns: any wider, it would end in an empty tinted area
                <View
                  class="relative self-start max-w-full rounded-2xl bg-secondary/65 overflow-hidden"
                  style={{ width: totalWidth }}
                >
                  <View
                    role="button"
                    accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.copyTable")}
                    class="absolute top-0 right-0 z-10 w-8 h-8 rounded-lg bg-secondary items-center justify-center opacity-80 hover:opacity-100 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
                    onPress={() =>
                      triggerBlockCopy(`tbl-${blockIdx()}`, tableToMarkdown(b.headers, b.rows))
                    }
                  >
                    <If
                      when={copiedBlockKey() === `tbl-${blockIdx()}`}
                      else={<Icon name="copy" size={12} tone="muted" />}
                    >
                      <Text class="text-xs font-semibold text-accent">✓</Text>
                    </If>
                  </View>
                  <Scroll horizontal fadingEdgeLength={EDGE_FADE}>
                    <View class="flex-col" style={{ width: totalWidth }}>
                      <View class="flex-row bg-secondary border-b border-border">
                        <Each of={b.headers} key="index">
                          {(hdr, colIdx) => (
                            <View
                              class={`shrink-0 px-3 py-2 ${colIdx() === colCount - 1 ? "pr-9" : ""}`}
                              style={{ width: colWidths[colIdx()] ?? 112 }}
                            >
                              {renderInlineRuns(
                                parseInlineRuns(hdr()),
                                "text-xs font-semibold text-foreground",
                                false,
                                props.onOpenWorkspaceFile,
                              )}
                            </View>
                          )}
                        </Each>
                      </View>
                      <Each of={b.rows} key="index">
                        {(row, rowIdx) => (
                          <View
                            class={`flex-row ${
                              rowIdx() % 2 === 1 ? "bg-secondary/25" : ""
                            } ${rowIdx() < b.rows.length - 1 ? "border-b border-border" : ""}`}
                          >
                            <Each of={row()} key="index">
                              {(cell, colIdx) => (
                                <View
                                  class="shrink-0 px-3 py-2"
                                  style={{ width: colWidths[colIdx()] ?? 112 }}
                                >
                                  {renderInlineRuns(
                                    parseInlineRuns(cell()),
                                    "text-sm leading-5 text-foreground",
                                    false,
                                    props.onOpenWorkspaceFile,
                                  )}
                                </View>
                              )}
                            </Each>
                          </View>
                        )}
                      </Each>
                    </View>
                  </Scroll>
                </View>
              );
            }
            if (b.type === "math") {
              return (
                <View class="rounded-xl bg-secondary/70 border border-border px-4 py-3">
                  <Text class="w-full text-center text-sm leading-6 text-foreground" style={monoFont()}>
                    {b.content}
                  </Text>
                </View>
              );
            }
            if (b.type === "hr") {
              return <View class="h-px w-full bg-border/65 my-1" />;
            }
            if (b.type === "heading") {
              const hClass =
                b.level === 1
                  ? "text-xl font-semibold tracking-tight text-foreground pt-3"
                  : b.level === 2
                    ? "text-lg font-semibold tracking-tight text-foreground pt-2.5"
                    : "text-base font-medium tracking-tight text-foreground pt-2";
              return renderInlineRuns(b.runs, hClass, false, props.onOpenWorkspaceFile);
            }
            if (b.type === "quote") {
              return (
                <View class="border-l-2 border-border pl-3.5 py-0.5">
                  {renderInlineRuns(
                    b.runs,
                    "text-base leading-6 text-muted-foreground",
                    false,
                    props.onOpenWorkspaceFile,
                  )}
                </View>
              );
            }
            if (b.type === "list") {
              return (
                <View class="flex-col gap-1.5 pl-1">
                  <Each of={b.items} key="index">
                    {(item, idx) => (
                      <View class="flex-row items-start gap-2.5">
                        <Text class="text-base leading-6 text-muted-foreground min-w-5">
                          {listMarker(b, idx())}
                        </Text>
                        <View class="flex-1">
                          {renderInlineRuns(
                            item(),
                            "text-base leading-6 text-foreground",
                            false,
                            props.onOpenWorkspaceFile,
                          )}
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              );
            }
            return renderInlineRuns(
              b.type === "text" ? (b.runs ?? parseInlineRuns(b.content)) : parseInlineRuns(""),
              props.compact
                ? "text-sm leading-5 text-muted-foreground"
                : "text-base leading-6 text-foreground",
              isActiveTailBlock(),
              props.onOpenWorkspaceFile,
            );
          };
          return (
            <View
              class={continuesList() ? "-mt-1.5" : ""}
              style={{ marginLeft: Math.min(block().depth ?? 0, MAX_LEVELS) * LEVEL_INDENT }}
            >
            <If when={isCodeBlock()} else={<View>{renderNonCode()}</View>}>
              <View class="group rounded-2xl bg-secondary/80 border border-border/70 overflow-hidden">
                <View class="px-3.5 py-2 border-b border-border/40 flex-row items-center justify-between">
                  <Text class="text-xs text-muted-foreground" style={monoFont()}>
                    {codeBlock().lang || "code"}
                    {isLong() ? ` · ${codeLines().length}L` : ""}
                  </Text>
                  <View
                    class={`flex-row items-center gap-3 transition-opacity duration-150 ${
                      isDesktop ? "opacity-55 group-hover:opacity-100" : "opacity-100"
                    }`}
                    selectable={false}
                  >
                    <If when={isLong()}>
                      <View
                        role="button"
                        accessibilityLabel={isFolded() ? "Expand code" : "Collapse code"}
                        class="hover:opacity-80 active:scale-95 transition-all duration-150"
                        onPress={() =>
                          foldedBlocks.update((prev) => ({
                            ...prev,
                            [blockIdx()]: !isFolded(),
                          }))
                        }
                      >
                        <Text class="text-xs text-muted-foreground">
                          {isFolded() ? props.t().show : props.t().hide}
                        </Text>
                      </View>
                    </If>
                    <If when={Boolean(props.onOpenArtifact) && isPreviewableLang(codeBlock().lang)}>
                      <View
                        role="button"
                        accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.openInArtifacts")}
                        class="flex-row items-center gap-1 hover:opacity-80 active:scale-95 transition-all duration-150"
                        onPress={() =>
                          props.onOpenArtifact?.({
                            title: `${codeBlock().lang || "snippet"}.${codeBlock().lang || "txt"}`,
                            lang: codeBlock().lang || "text",
                            content: codeBlock().content,
                          })
                        }
                      >
                        <Icon name="book-open" size={12} tone="muted" />
                        <Text class="text-xs text-muted-foreground">
                          {tr(props.locale?.() ?? "en", "task.preview")}
                        </Text>
                      </View>
                    </If>
                    <If when={isDesktop}>
                      <View
                        role="button"
                        accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.downloadCode")}
                        class={`px-1.5 py-0.5 rounded-md flex-row items-center gap-1 active:scale-95 transition-all duration-150 ${
                          copiedBlockKey() === `dl-${blockIdx()}`
                            ? "bg-primary/10"
                            : "hover:bg-muted/80"
                        }`}
                        onPress={() =>
                          triggerCodeDownload(`dl-${blockIdx()}`, codeBlock().lang || "txt", codeBlock().content)
                        }
                      >
                        <Text
                          class={`text-xs transition-colors ${
                            copiedBlockKey() === `dl-${blockIdx()}`
                              ? "text-accent font-medium"
                              : "text-muted-foreground"
                          }`}
                        >
                          {copiedBlockKey() === `dl-${blockIdx()}`
                            ? "✓"
                            : tr(props.locale?.() ?? "en", "workspace.saveBtn")}
                        </Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.copyCode")}
                      class={`px-1.5 py-0.5 rounded-md flex-row items-center gap-1 active:scale-95 transition-all duration-150 ${
                        copiedBlockKey() === `code-${blockIdx()}`
                          ? "bg-primary/10"
                          : "hover:bg-muted/80"
                      }`}
                      onPress={() => triggerBlockCopy(`code-${blockIdx()}`, codeBlock().content)}
                    >
                      <If
                        when={copiedBlockKey() === `code-${blockIdx()}`}
                        else={<Icon name="copy" size={12} tone="muted" />}
                      >
                        <Text class="text-xs font-semibold text-accent">✓</Text>
                      </If>
                      <Text
                        class={`text-xs transition-colors ${
                          copiedBlockKey() === `code-${blockIdx()}`
                            ? "text-accent font-medium"
                            : "text-muted-foreground"
                        }`}
                      >
                        {copiedBlockKey() === `code-${blockIdx()}`
                          ? props.t().copied
                          : props.t().copy}
                      </Text>
                    </View>
                  </View>
                </View>
                <If when={saveError()?.key === `dl-${blockIdx()}`}>
                  <Text class="px-3.5 pt-2 text-xs text-destructive">{saveError()?.text}</Text>
                </If>
                <Scroll horizontal fadingEdgeLength={EDGE_FADE}>
                  <View class="p-3.5">
                      <If
                        when={isActiveTailBlock() && !isDiffLang()}
                        else={
                          <If
                            when={isDiffLang()}
                            else={
                              <Text class="text-sm leading-5" style={monoFont()}>
                                <Each of={tokens()} key="index">
                                  {(tok) => (
                                    <Text style={{ color: syntaxColor(tok().kind, isDark()) }}>
                                      {tok().text}
                                    </Text>
                                  )}
                                </Each>
                              </Text>
                            }
                          >
                            <View class="flex-col">
                              <Each of={displayCode().split("\n")} key="index">
                          {(line) => {
                            const kind = () => classifyDiffLine(line());
                            return (
                              <View
                                class="px-1.5 rounded"
                                style={{
                                  backgroundColor:
                                    kind() === "add"
                                      ? isDark()
                                        ? "rgba(74, 222, 128, 0.12)"
                                        : "rgba(22, 163, 74, 0.10)"
                                      : kind() === "del"
                                        ? isDark()
                                          ? "rgba(255, 103, 109, 0.14)"
                                          : "rgba(215, 15, 47, 0.10)"
                                        : "transparent",
                                }}
                              >
                                <Text
                                  class="text-sm leading-5"
                                  style={{
                                    ...monoFont(),
                                    color:
                                      kind() === "add"
                                        ? isDark()
                                          ? "#4ade80"
                                          : "#15803d"
                                        : kind() === "del"
                                          ? isDark()
                                            ? "#ff676d"
                                            : "#d70f2f"
                                          : kind() === "hunk"
                                            ? isDark()
                                              ? "#48aeff"
                                              : "#0a6cff"
                                            : undefined,
                                  }}
                                >
                                  {line() || " "}
                                </Text>
                              </View>
                            );
                          }}
                              </Each>
                            </View>
                          </If>
                        }
                      >
                        <Text class="text-sm leading-5 text-foreground" style={monoFont()}>
                          {displayCode()}
                        </Text>
                      </If>
                    </View>
                  </Scroll>
                  <If when={isFolded()}>
                    <View
                      role="button"
                      class="px-3.5 py-1.5 border-t border-border/50 bg-secondary/95 hover:bg-muted/80 items-center justify-center transition-colors"
                      onPress={() =>
                        foldedBlocks.update((prev) => ({
                          ...prev,
                          [blockIdx()]: false,
                        }))
                      }
                    >
                      <Text class="text-xs font-medium text-muted-foreground">
                        {props.t().show} · {codeLines().length}L
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </View>
            );
          }}
        </Each>
      </View>
    );
  }

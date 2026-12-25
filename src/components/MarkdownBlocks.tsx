import * as fs from "fs/promises";
import { Clipboard, colorScheme, Scroll, signal, Text, View } from "nsh";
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
                class="text-[13px] px-1.5 py-0.5 rounded-[5px] bg-secondary/90 text-foreground"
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
  onOpenArtifact?: (artifact: ArtifactItem) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  onCopied: (label: string) => void;
}

export function MarkdownBlocks(props: MarkdownBlocksProps) {
  const isDark = () => colorScheme() === "dark";
  const foldedBlocks = signal<Record<number, boolean>>({});
  const copiedBlockKey = signal<string | null>(null);

  let blockCopyTimer: ReturnType<typeof setTimeout> | null = null;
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
    void (async () => {
      try {
        const dest = await FileDialog.saveFile({ title: `snippet.${ext}` });
        if (!dest) return;
        await fs.writeFile(dest, content);
        setCopiedTransient(key);
      } catch {
        // cancelled
      }
    })();
  };

  return (
    <View class="flex-col gap-3">
      <Each of={props.blocks()} key="index">
        {(block, blockIdx) => {
          const isActiveTailBlock = () =>
            props.isStreaming() && blockIdx() === props.blocks().length - 1;
          const isCodeBlock = () => block().type === "code";
          const codeBlock = () => {
            const b = block();
            return b.type === "code" ? b : { type: "code" as const, lang: "", content: "" };
          };
          const codeLines = () => codeBlock().content.split("\n");
          const isLong = () => codeLines().length > FOLD_LINE_THRESHOLD;
          const isFolded = () =>
            isLong() && (foldedBlocks()[blockIdx()] ?? !isActiveTailBlock());
          const displayCode = () => {
            const lines = codeLines();
            return isFolded()
              ? `${lines.slice(0, FOLD_PREVIEW_LINES).join("\n")}\n… (${lines.length - FOLD_PREVIEW_LINES} more lines)`
              : codeBlock().content;
          };
          const tokens = () => tokenizeCode(displayCode(), codeBlock().lang);
          const isDiffLang = () => {
            const l = codeBlock().lang.toLowerCase();
            return l === "diff" || l === "patch";
          };
          const renderNonCode = () => {
            const b = block();
            if (b.type === "table") {
              return (
                <View class="rounded-2xl bg-secondary/65 overflow-hidden">
                  <View
                    class="px-3 py-1.5 bg-secondary/70 border-b border-border flex-row items-center justify-between"
                    selectable={false}
                  >
                    <Text class="text-[10.5px] text-muted-foreground" style={monoFont()}>
                      {b.rows.length} × {b.headers.length}
                    </Text>
                    <View
                      role="button"
                      accessibilityLabel="Copy table"
                      class={`px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
                        copiedBlockKey() === `tbl-${blockIdx()}`
                          ? "bg-primary/10"
                          : "hover:bg-muted/80"
                      }`}
                      onPress={() =>
                        triggerBlockCopy(`tbl-${blockIdx()}`, tableToMarkdown(b.headers, b.rows))
                      }
                    >
                      <If
                        when={copiedBlockKey() === `tbl-${blockIdx()}`}
                        else={<Icon name="copy" size={11} tone="muted" />}
                      >
                        <Text class="text-[11px] font-semibold text-accent">✓</Text>
                      </If>
                      <Text
                        class={`text-[11px] transition-colors ${
                          copiedBlockKey() === `tbl-${blockIdx()}`
                            ? "text-accent font-medium"
                            : "text-muted-foreground"
                        }`}
                      >
                        {copiedBlockKey() === `tbl-${blockIdx()}`
                          ? props.t().copied
                          : props.t().copy}
                      </Text>
                    </View>
                  </View>
                  <Scroll horizontal>
                    <View class="flex-col min-w-full">
                      <View class="flex-row bg-secondary border-b border-border">
                        <Each of={b.headers} key="index">
                          {(hdr) => (
                            <View class="flex-1 min-w-[110px] px-3 py-2">
                              {renderInlineRuns(
                                parseInlineRuns(hdr()),
                                "text-[12px] font-semibold text-foreground",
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
                              {(cell) => (
                                <View class="flex-1 min-w-[110px] px-3 py-2">
                                  {renderInlineRuns(
                                    parseInlineRuns(cell()),
                                    "text-[13px] leading-[19px] text-foreground",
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
                <View class="rounded-[12px] bg-secondary/70 border border-border px-4 py-3 items-center">
                  <Text class="text-[14px] leading-[22px] text-foreground" style={monoFont()}>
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
                    : "text-[15.5px] font-medium tracking-tight text-foreground pt-2";
              return renderInlineRuns(b.runs, hClass, false, props.onOpenWorkspaceFile);
            }
            if (b.type === "quote") {
              return (
                <View class="border-l-2 border-border pl-3.5 py-0.5">
                  {renderInlineRuns(
                    b.runs,
                    "text-[14.5px] leading-[24px] text-muted-foreground",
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
                        <Text class="text-[15px] leading-[25px] text-muted-foreground min-w-[20px]">
                          {b.ordered ? `${idx() + 1}.` : "•"}
                        </Text>
                        <View class="flex-1">
                          {renderInlineRuns(
                            item(),
                            "text-[15px] leading-[25px] text-foreground",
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
              "text-[15px] leading-[25px] text-foreground",
              isActiveTailBlock(),
              props.onOpenWorkspaceFile,
            );
          };
          return (
            <If when={isCodeBlock()} else={<View>{renderNonCode()}</View>}>
              <View class="group rounded-2xl bg-secondary/80 overflow-hidden">
                <View class="px-3.5 py-2 border-b border-border/40 flex-row items-center justify-between">
                  <Text class="text-xs text-muted-foreground" style={monoFont()}>
                    {codeBlock().lang || "code"}
                    {isLong() ? ` · ${codeLines().length}L` : ""}
                  </Text>
                  <View
                    class="flex-row items-center gap-3 opacity-55 group-hover:opacity-100 transition-opacity duration-150"
                    selectable={false}
                  >
                    <If when={isLong()}>
                      <View
                        role="button"
                        accessibilityLabel={isFolded() ? "Expand code" : "Collapse code"}
                        class="hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                        onPress={() =>
                          foldedBlocks.update((prev) => ({
                            ...prev,
                            [blockIdx()]: !isFolded(),
                          }))
                        }
                      >
                        <Text class="text-[11px] text-muted-foreground">
                          {isFolded() ? props.t().show : props.t().hide}
                        </Text>
                      </View>
                    </If>
                    <If when={Boolean(props.onOpenArtifact)}>
                      <View
                        role="button"
                        accessibilityLabel="Open in Artifacts"
                        class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                        onPress={() =>
                          props.onOpenArtifact?.({
                            title: `${codeBlock().lang || "snippet"}.${codeBlock().lang || "txt"}`,
                            lang: codeBlock().lang || "text",
                            content: codeBlock().content,
                          })
                        }
                      >
                        <Icon name="book-open" size={12} tone="muted" />
                        <Text class="text-[11px] text-muted-foreground">Artifact</Text>
                      </View>
                    </If>
                    <If when={isDesktop}>
                      <View
                        role="button"
                        accessibilityLabel="Download code"
                        class={`px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
                          copiedBlockKey() === `dl-${blockIdx()}`
                            ? "bg-primary/10"
                            : "hover:bg-muted/80"
                        }`}
                        onPress={() =>
                          triggerCodeDownload(`dl-${blockIdx()}`, codeBlock().lang || "txt", codeBlock().content)
                        }
                      >
                        <Text
                          class={`text-[11px] transition-colors ${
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
                      accessibilityLabel="Copy code"
                      class={`px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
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
                        <Text class="text-[11px] font-semibold text-accent">✓</Text>
                      </If>
                      <Text
                        class={`text-[11px] transition-colors ${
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
                <Scroll horizontal>
                  <View class="p-3.5">
                      <If
                        when={isActiveTailBlock() && !isDiffLang()}
                        else={
                          <If
                            when={isDiffLang()}
                            else={
                              <Text class="text-[13px] leading-[20px]" style={monoFont()}>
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
                                class="px-1.5 rounded-[4px]"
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
                                  class="text-[12.5px] leading-[19px]"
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
                        <Text class="text-[13px] leading-[20px] text-foreground" style={monoFont()}>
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
                      <Text class="text-[11px] font-medium text-muted-foreground">
                        {props.t().show} · {codeLines().length}L
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            );
          }}
        </Each>
      </View>
    );
  }

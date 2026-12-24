import { Clipboard, colorScheme, openUrl, Text, View } from "nsh";
import type { UiStrings } from "../i18n";
import { parseInlineRuns, type ContentBlock, type InlineRun } from "../markdown";
import { syntaxColor, tokenizeCode } from "../syntax";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem } from "../types";
import { Icon } from "./Icon";

const TAIL_OPACITIES = [0.86, 0.72, 0.56, 0.40, 0.24];

const monoFont = () => {
  const fam = getMonoFontFamily();
  return fam ? { fontFamily: fam } : {};
};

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
      <Each of={tailChars}>
        {(ch, idx) => (
          <Text style={{ opacity: TAIL_OPACITIES[idx()] ?? 0.25 }}>{ch()}</Text>
        )}
      </Each>
    </Text>
  );
}

export function renderInlineRuns(
  runs: InlineRun[],
  baseClass = "text-[14px] leading-[23px] text-foreground",
  fadeTail = false,
) {
  return (
    <Text class={baseClass}>
      <Each of={runs}>
        {(run, runIdx) => {
          const r = run();
          const isLastRun = fadeTail && runIdx() === runs.length - 1;
          if (r.type === "bold") {
            return (
              <Text class="font-semibold text-foreground">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "italic") {
            return (
              <Text class="text-muted-foreground">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "link") {
            const targetUrl = r.url;
            return (
              <Text
                class="text-accent underline"
                onPress={() => {
                  if (targetUrl && targetUrl !== "https://pending") {
                    void openUrl(targetUrl).catch(() => undefined);
                  }
                }}
              >
                {r.text}
              </Text>
            );
          }
          if (r.type === "code") {
            return (
              <Text class="text-[13px] text-accent" style={monoFont()}>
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
  blocks: () => ContentBlock[];
  isStreaming: () => boolean;
  onOpenArtifact?: (artifact: ArtifactItem) => void;
  onCopied: (label: string) => void;
}

export function MarkdownBlocks(props: MarkdownBlocksProps) {
  const isDark = () => colorScheme() === "dark";

  return (
    <View class="flex-col gap-3">
      <Each of={props.blocks()}>
        {(block, blockIdx) => {
          const b = block();
          const isActiveTailBlock =
            props.isStreaming() && blockIdx() === props.blocks().length - 1;
          if (b.type === "code") {
            const tokens = tokenizeCode(b.content, b.lang);
            return (
              <View class="rounded-[16px] bg-secondary border border-border">
                <View class="px-3.5 py-2 border-b border-border flex-row items-center justify-between">
                  <Text class="text-[11px] text-muted-foreground" style={monoFont()}>
                    {b.lang || "code"}
                  </Text>
                  <View class="flex-row items-center gap-3" selectable={false}>
                    <If when={Boolean(props.onOpenArtifact)}>
                      <View
                        role="button"
                        accessibilityLabel="Open in Artifacts"
                        class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                        onPress={() =>
                          props.onOpenArtifact?.({
                            title: `${b.lang || "snippet"}.${b.lang || "txt"}`,
                            lang: b.lang || "text",
                            content: b.content,
                          })
                        }
                      >
                        <Icon name="book-open" size={12} tone="muted" />
                        <Text class="text-[11px] text-muted-foreground">Artifact</Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      accessibilityLabel="Copy code"
                      class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                      onPress={() => {
                        void Clipboard.writeText(b.content).then(() =>
                          props.onCopied(props.t().copied),
                        );
                      }}
                    >
                      <Icon name="copy" size={12} tone="muted" />
                      <Text class="text-[11px] text-muted-foreground">{props.t().copy}</Text>
                    </View>
                  </View>
                </View>
                <View class="p-3.5">
                  <Text class="text-[13px] leading-[20px]" style={monoFont()}>
                    <Each of={tokens}>
                      {(tok) => (
                        <Text style={{ color: syntaxColor(tok().kind, isDark()) }}>
                          {tok().text}
                        </Text>
                      )}
                    </Each>
                  </Text>
                </View>
              </View>
            );
          }
          if (b.type === "table") {
            return (
              <View class="rounded-[16px] bg-card border border-border overflow-hidden">
                <View class="flex-row bg-secondary border-b border-border">
                  <Each of={b.headers}>
                    {(hdr) => (
                      <View class="flex-1 px-3 py-2">
                        <Text class="text-[12px] font-medium text-foreground">{hdr()}</Text>
                      </View>
                    )}
                  </Each>
                </View>
                <Each of={b.rows}>
                  {(row, rowIdx) => (
                    <View
                      class={`flex-row ${
                        rowIdx() < b.rows.length - 1 ? "border-b border-border" : ""
                      }`}
                    >
                      <Each of={row()}>
                        {(cell) => (
                          <View class="flex-1 px-3 py-2">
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
            );
          }
          if (b.type === "heading") {
            const hClass =
              b.level === 1
                ? "text-[18px] font-medium text-foreground pt-1"
                : b.level === 2
                  ? "text-[16px] font-medium text-foreground pt-1"
                  : "text-[14px] font-medium text-foreground";
            return renderInlineRuns(b.runs, hClass);
          }
          if (b.type === "quote") {
            return (
              <View class="border-l-2 border-border pl-3 py-0.5">
                {renderInlineRuns(
                  b.runs,
                  "text-[13px] leading-[21px] text-muted-foreground",
                )}
              </View>
            );
          }
          if (b.type === "list") {
            return (
              <View class="flex-col gap-1.5 pl-1">
                <Each of={b.items}>
                  {(item, idx) => (
                    <View class="flex-row items-start gap-2">
                      <Text class="text-[13px] leading-[23px] text-muted-foreground">
                        {b.ordered ? `${idx() + 1}.` : "•"}
                      </Text>
                      <View class="flex-1">{renderInlineRuns(item())}</View>
                    </View>
                  )}
                </Each>
              </View>
            );
          }
          return renderInlineRuns(
            b.runs ?? parseInlineRuns(b.content),
            "text-[14px] leading-[23px] text-foreground",
            isActiveTailBlock,
          );
        }}
      </Each>
    </View>
  );
}

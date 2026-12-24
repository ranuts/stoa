import { Clipboard, Image, Scroll, Text, View } from "nsh";
import type { UiStrings } from "../i18n";
import { parseContentBlocks, parseInlineRuns, type InlineRun } from "../markdown";
import { getMonoFontFamily } from "../theme";
import type { ChatMessage, TurnMetrics } from "../types";

export interface MessageListProps {
  t: () => UiStrings;
  messages: () => ChatMessage[];
  isGenerating: () => boolean;
  progressDots: () => string;
  expandedThinking: () => Record<string, boolean>;
  onToggleThinkingCard: (msgId: string) => void;
  onSpeak: (text: string) => void;
  onEditAndBranch: (msgId: string) => void;
  onRegenerate: (msgId: string) => void;
  onQuickPrompt: (prompt: string) => void;
  onCopied: (label: string) => void;
}

function formatMetrics(m: TurnMetrics): string {
  const parts: string[] = [];
  if (m.predTps) parts.push(`${m.predTps.toFixed(1)} tok/s`);
  if (m.promptMs !== undefined) parts.push(`prefill ${(m.promptMs / 1000).toFixed(2)}s`);
  if (m.cacheN && m.cacheN > 0) parts.push(`cache ${m.cacheN} tok`);
  if (m.draftN && m.draftN > 0 && m.draftAccepted !== undefined) {
    const pct = Math.round((m.draftAccepted / m.draftN) * 100);
    parts.push(`ngram ${pct}%`);
  }
  parts.push(`${(m.wallMs / 1000).toFixed(2)}s`);
  return parts.join(" · ");
}

export function MessageList(props: MessageListProps) {
  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  const renderInline = (runs: InlineRun[], baseClass = "text-[14px] leading-[23px] text-foreground") => (
    <Text class={baseClass}>
      <Each of={runs}>
        {(run) => {
          const r = run();
          if (r.type === "bold") {
            return <Text class="font-semibold text-foreground">{r.text}</Text>;
          }
          if (r.type === "code") {
            return (
              <Text class="text-[12.5px] text-accent" style={monoFont()}>
                {r.text}
              </Text>
            );
          }
          return <Text>{r.text}</Text>;
        }}
      </Each>
    </Text>
  );

  return (
    <Scroll class="flex-1 px-6 py-6">
      <If
        when={props.messages().length === 0}
        else={
          <View class="flex-col gap-6 max-w-[700px] w-full self-center pb-6">
            <Each of={props.messages()}>
              {(msg) => {
                const isUser = () => msg().role === "user";
                const blocks = () => parseContentBlocks(msg().content);
                const showThink = () => Boolean(props.expandedThinking()[msg().id]);

                return (
                  <View
                    class={
                      isUser()
                        ? "self-end max-w-[82%] px-4 py-3 rounded-2xl bg-muted"
                        : "self-start w-full py-1"
                    }
                  >
                    {/* Attached Images */}
                    <If when={Boolean(msg().images && msg().images!.length > 0)}>
                      <View class="flex-row flex-wrap gap-2 mb-2.5">
                        <Each of={msg().images ?? []}>
                          {(img) => (
                            <Image
                              src={img().dataUrl}
                              class="w-[132px] h-[96px] rounded-xl border border-border"
                            />
                          )}
                        </Each>
                      </View>
                    </If>

                    {/* Quiet Collapsible Thinking Disclosure */}
                    <If when={!isUser() && Boolean(msg().reasoning)}>
                      <View class="mb-3 rounded-xl bg-secondary border border-border">
                        <View
                          role="button"
                          class="px-3 py-2 flex-row items-center justify-between"
                          onPress={() => props.onToggleThinkingCard(msg().id)}
                        >
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            Thinking · {msg().reasoning?.length ?? 0} chars
                          </Text>
                          <Text class="text-[10px] text-muted-foreground">
                            {showThink() ? props.t().hide : props.t().show}
                          </Text>
                        </View>
                        <If when={showThink()}>
                          <View class="px-3 pb-2.5 border-t border-border">
                            <Text class="text-[12px] leading-[19px] text-muted-foreground mt-2">
                              {msg().reasoning ?? ""}
                            </Text>
                          </View>
                        </If>
                      </View>
                    </If>

                    {/* Waiting for TTFT / Prefill animated progress indicator */}
                    <If
                      when={
                        !isUser() &&
                        props.isGenerating() &&
                        !msg().content &&
                        !msg().reasoning
                      }
                    >
                      <View class="flex-row items-center gap-2 py-1">
                        <View
                          class="w-2 h-2 rounded-full"
                          style={{ backgroundColor: "#0a6cff" }}
                        />
                        <Text class="text-[13px] text-muted-foreground">
                          ✦ {props.t().generatingLabel}
                          {props.progressDots()}
                        </Text>
                      </View>
                    </If>

                    {/* Editorial Prose + GFM Tables + Headings + Lists + Maple Mono Code Cards */}
                    <View class="flex-col gap-3">
                      <Each of={blocks()}>
                        {(block) => {
                          const b = block();
                          if (b.type === "code") {
                            return (
                              <View class="rounded-xl bg-secondary border border-border">
                                <View class="px-3.5 py-1.5 border-b border-border flex-row items-center justify-between">
                                  <Text
                                    class="text-[11px] text-muted-foreground"
                                    style={monoFont()}
                                  >
                                    {b.lang || "code"}
                                  </Text>
                                  <View
                                    role="button"
                                    onPress={() => {
                                      void Clipboard.writeText(b.content).then(() =>
                                        props.onCopied("Copied code"),
                                      );
                                    }}
                                  >
                                    <Text class="text-[11px] text-muted-foreground">
                                      {props.t().copy}
                                    </Text>
                                  </View>
                                </View>
                                <View class="p-3.5">
                                  <Text
                                    class="text-[12.5px] leading-[19px] text-foreground"
                                    style={monoFont()}
                                  >
                                    {b.content}
                                  </Text>
                                </View>
                              </View>
                            );
                          }
                          if (b.type === "table") {
                            return (
                              <View class="rounded-xl bg-card border border-border overflow-hidden">
                                {/* Header Row */}
                                <View class="flex-row bg-secondary border-b border-border">
                                  <Each of={b.headers}>
                                    {(hdr) => (
                                      <View class="flex-1 px-3 py-2">
                                        <Text class="text-[12px] font-semibold text-foreground">
                                          {hdr()}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                                {/* Data Rows */}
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
                                            {renderInline(
                                              parseInlineRuns(cell()),
                                              "text-[12.5px] leading-[18px] text-foreground",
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
                                ? "text-[18px] font-semibold text-foreground pt-1"
                                : b.level === 2
                                  ? "text-[16px] font-semibold text-foreground pt-1"
                                  : "text-[14.5px] font-semibold text-foreground";
                            return renderInline(b.runs, hClass);
                          }
                          if (b.type === "quote") {
                            return (
                              <View class="border-l-2 border-border pl-3 py-0.5">
                                {renderInline(
                                  b.runs,
                                  "text-[13.5px] leading-[22px] text-muted-foreground",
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
                                      <View class="flex-1">
                                        {renderInline(item())}
                                      </View>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            );
                          }
                          return renderInline(b.runs ?? parseInlineRuns(b.content));
                        }}
                      </Each>
                    </View>

                    {/* Quiet Footer Actions & Tabular Telemetry */}
                    <View class="flex-row items-center justify-between mt-2.5 gap-3">
                      <View class="flex-row items-center gap-3">
                        <View
                          role="button"
                          onPress={() => {
                            void Clipboard.writeText(msg().content).then(() =>
                              props.onCopied("Copied"),
                            );
                          }}
                        >
                          <Text class="text-[11px] text-muted-foreground">
                            {props.t().copy}
                          </Text>
                        </View>
                        <If
                          when={isUser()}
                          else={
                            <View class="flex-row items-center gap-3">
                              <View role="button" onPress={() => props.onSpeak(msg().content)}>
                                <Text class="text-[11px] text-muted-foreground">
                                  {props.t().speak}
                                </Text>
                              </View>
                              <View role="button" onPress={() => props.onRegenerate(msg().id)}>
                                <Text class="text-[11px] text-muted-foreground">
                                  {props.t().regenerate}
                                </Text>
                              </View>
                            </View>
                          }
                        >
                          <View role="button" onPress={() => props.onEditAndBranch(msg().id)}>
                            <Text class="text-[11px] text-muted-foreground">
                              {props.t().editBranch}
                            </Text>
                          </View>
                        </If>
                      </View>

                      <If when={Boolean(msg().metrics)}>
                        <Text
                          class="text-[10.5px] text-muted-foreground"
                          style={monoFont()}
                        >
                          {msg().metrics ? formatMetrics(msg().metrics!) : ""}
                        </Text>
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        }
      >
        <View />
      </If>
    </Scroll>
  );
}

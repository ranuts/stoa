import { Clipboard, Image, Scroll, Text, View } from "nsh";
import { parseContentBlocks } from "../markdown";
import { QUICK_PROMPTS } from "../presets";
import type { ChatMessage, TurnMetrics } from "../types";

export interface MessageListProps {
  messages: () => ChatMessage[];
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
  return (
    <Scroll class="flex-1 px-6 py-4">
      <If
        when={props.messages().length === 0}
        else={
          <View class="flex-col gap-4 max-w-[760px] w-full self-center">
            <Each of={props.messages()}>
              {(msg) => {
                const isUser = () => msg().role === "user";
                const blocks = () => parseContentBlocks(msg().content);
                const showThink = () => Boolean(props.expandedThinking()[msg().id]);

                return (
                  <View
                    class={`p-3.5 rounded-xl border ${
                      isUser()
                        ? "bg-[#1A2233] border-[#29354D] self-end max-w-[88%]"
                        : "bg-[#141720] border-[#222736] self-start w-full"
                    }`}
                  >
                    <View class="flex-row items-center justify-between mb-1.5">
                      <Text class="text-[11px] font-semibold text-[#7AA2F7]">
                        {isUser() ? "You" : "Stoa"}
                      </Text>
                      <View class="flex-row gap-2.5">
                        <If
                          when={isUser()}
                          else={
                            <View class="flex-row gap-2.5">
                              <View role="button" onPress={() => props.onSpeak(msg().content)}>
                                <Text class="text-[10px] text-[#8E98AB]">Speak</Text>
                              </View>
                              <View role="button" onPress={() => props.onRegenerate(msg().id)}>
                                <Text class="text-[10px] text-[#8E98AB]">Regenerate</Text>
                              </View>
                            </View>
                          }
                        >
                          <View role="button" onPress={() => props.onEditAndBranch(msg().id)}>
                            <Text class="text-[10px] text-[#8E98AB]">Edit & Branch</Text>
                          </View>
                        </If>
                        <View
                          role="button"
                          onPress={() => {
                            void Clipboard.writeText(msg().content).then(() =>
                              props.onCopied("Copied message"),
                            );
                          }}
                        >
                          <Text class="text-[10px] text-[#8E98AB]">Copy</Text>
                        </View>
                      </View>
                    </View>

                    <If when={Boolean(msg().images && msg().images!.length > 0)}>
                      <View class="flex-row flex-wrap gap-2 mb-2">
                        <Each of={msg().images ?? []}>
                          {(img) => (
                            <Image
                              src={img().dataUrl}
                              class="w-[120px] h-[90px] rounded-md border border-[#2C3347]"
                            />
                          )}
                        </Each>
                      </View>
                    </If>

                    <If when={!isUser() && Boolean(msg().reasoning)}>
                      <View class="mb-2.5 rounded-lg bg-[#0F1219] border border-[#232836]">
                        <View
                          role="button"
                          class="px-2.5 py-1.5 flex-row items-center justify-between"
                          onPress={() => props.onToggleThinkingCard(msg().id)}
                        >
                          <Text class="text-[11px] font-medium text-[#9AA5B8]">
                            Thinking ({msg().reasoning?.length ?? 0} chars)
                          </Text>
                          <Text class="text-[10px] text-[#6E778A]">
                            {showThink() ? "Hide ▲" : "Show ▼"}
                          </Text>
                        </View>
                        <If when={showThink()}>
                          <View class="px-2.5 pb-2 border-t border-[#1D2230]">
                            <Text class="text-[11px] text-[#838D9F] mt-1.5">
                              {msg().reasoning ?? ""}
                            </Text>
                          </View>
                        </If>
                      </View>
                    </If>

                    <View class="flex-col gap-2">
                      <Each of={blocks()}>
                        {(block) => {
                          const b = block();
                          if (b.type === "code") {
                            return (
                              <View class="rounded-lg bg-[#0D1017] border border-[#252B3B]">
                                <View class="px-3 py-1 bg-[#161B26] border-b border-[#252B3B] flex-row items-center justify-between">
                                  <Text class="text-[10px] font-mono text-[#7E8799]">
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
                                    <Text class="text-[10px] text-[#7AA2F7]">Copy</Text>
                                  </View>
                                </View>
                                <View class="p-3">
                                  <Text class="text-[12px] font-mono text-[#D8DEE9]">
                                    {b.content}
                                  </Text>
                                </View>
                              </View>
                            );
                          }
                          return (
                            <Text class="text-[13px] leading-[20px] text-[#ECEFF4]">
                              {b.content}
                            </Text>
                          );
                        }}
                      </Each>
                    </View>

                    <If when={Boolean(msg().metrics)}>
                      <Text class="text-[10px] text-[#6E778A] mt-2">
                        {msg().metrics ? formatMetrics(msg().metrics!) : ""}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        }
      >
        <View class="mt-10 max-w-[620px] self-center">
          <Text class="text-[20px] font-bold text-[#F3F5F9] mb-1.5">
            Stoa · Native Local LLM Workbench
          </Text>
          <Text class="text-[13px] text-[#8E98AB] mb-5">
            Zero-Electron native shell · N-gram / MTP speculative decode · File-mounted Local RAG · Local AI Gateway.
          </Text>
          <View class="flex-col gap-2">
            <Each of={QUICK_PROMPTS}>
              {(qp) => (
                <View
                  role="button"
                  class="px-3.5 py-2.5 rounded-lg bg-[#161922] border border-[#232836]"
                  onPress={() => props.onQuickPrompt(qp().prompt)}
                >
                  <Text class="text-[12px] font-semibold text-[#D8DEE9]">{qp().label}</Text>
                  <Text class="text-[11px] text-[#7E8799] mt-0.5" style={{ numberOfLines: 1 }}>
                    {qp().prompt}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
    </Scroll>
  );
}

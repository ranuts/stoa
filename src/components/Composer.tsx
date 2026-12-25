import { cleanup, effect, Image, keymap, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import type { CloudProviderId } from "../cloud-presets";
import type { SlashCommand } from "../commands";
import type { LocalModelPaths } from "../engine";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import type { ModelSpec } from "../models";
import type { AttachedDocument } from "../rag";
import type { CloudConfig, ImageAttachment, RouteTarget, ServerStatus } from "../types";
import { ComposerPopovers } from "./ComposerPopovers";
import { Icon } from "./Icon";

export interface AtMentionItem {
  label: string;
  fullPath?: string;
  attached: boolean;
}

export interface ComposerProps {
  t: () => UiStrings;
  locale: () => Locale;
  desktop: boolean;
  draft: () => string;
  onDraftChange: (v: string) => void;
  queuedPrompts: () => string[];
  onSteerNow: () => void;
  onClearQueue: () => void;
  atMentionMatches: () => AtMentionItem[];
  onInsertAtMention: (item: AtMentionItem) => void;
  slashMatches: () => SlashCommand[];
  onExecuteSlash: (cmd: SlashCommand) => void;
  modelMenuOpen: () => boolean;
  onToggleModelMenu: () => void;
  onCloseModelMenu: () => void;
  plusMenuOpen: () => boolean;
  onTogglePlusMenu: () => void;
  onClosePlusMenu: () => void;
  permMenuOpen: () => boolean;
  onTogglePermMenu: () => void;
  onClosePermMenu: () => void;
  allModels: () => ModelSpec[];
  routeTarget: () => RouteTarget;
  runningModelId: () => string | null;
  cachedModels: () => Record<string, LocalModelPaths>;
  cloudConfig: () => CloudConfig;
  cloudProviderKeys: () => Record<string, string>;
  cloudProviderUrls: () => Record<string, string>;
  cloudProviderModels: () => Record<string, string[]>;
  status: () => ServerStatus;
  currentModelDisplay: () => string;
  onSelectLocalModel: (m: ModelSpec) => void;
  onActivateCloudModel: (providerId: CloudProviderId, model: string) => void;
  onOpenModels: () => void;
  onOpenCloudSetup: () => void;
  workspaceDir: () => string;
  workspaceFiles: () => string[];
  onChooseWorkspaceDir: () => void;
  onClearWorkspaceDir: () => void;
  permissionMode: () => "ask" | "readonly" | "auto";
  onSetPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  attachedDocs: () => AttachedDocument[];
  onPickDocs: () => void;
  onRemoveDoc: (id: string) => void;
  pendingImages: () => ImageAttachment[];
  onPickImages: () => void;
  onPasteImage: () => void;
  onRemoveImage: (id: string) => void;
  webSearchEnabled: () => boolean;
  onToggleWebSearch: () => void;
  enableThinking: () => boolean;
  onToggleThinking: () => void;
  temperature: () => number;
  onCycleTemperature: () => void;
  maxTokens: () => number;
  onCycleMaxTokens: () => void;
  isGenerating: () => boolean;
  canSend: () => boolean;
  showDisclaimer?: () => boolean;
  popoverPlacement?: "up" | "down";
  focusNonce?: () => number;
  startingModelId?: () => string | null;
  contextPercent?: () => number;
  onCompactContext?: () => void;
  slashSelectedIdx?: () => number;
  mentionSelectedIdx?: () => number;
  promptHistory?: () => string[];
  isVoiceRecording?: () => boolean;
  onToggleVoice?: () => void;
  onOpenWorkspacePanel?: () => void;
  onSend: () => void;
  onStop: () => void;
}

export function Composer(props: ComposerProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  let inputRef: InputRef | undefined;
  const slashIdx = signal(0);
  const mentionIdx = signal(0);
  const historyCursor = signal<number>(-1);
  const historyRecallText = signal<string>("");

  // Terminal-style ↑/↓ prompt history recall when empty & no popup menu is active
  effect(() => {
    const sLen = props.slashMatches().length;
    const mLen = props.atMentionMatches().length;
    if (sLen > 0 || mLen > 0) return;
    if (!props.promptHistory) return;

    const offUp = keymap.bind(
      "up",
      () => {
        const hist = props.promptHistory?.() ?? [];
        if (hist.length === 0) return;
        const curDraft = props.draft();
        const isEmptyOrRecalling =
          curDraft.length === 0 || (historyCursor() >= 0 && curDraft === historyRecallText());
        if (!isEmptyOrRecalling) return;
        const nextIdx = Math.min(hist.length - 1, historyCursor() + 1);
        const text = hist[nextIdx];
        if (!text) return;
        historyCursor.set(nextIdx);
        historyRecallText.set(text);
        props.onDraftChange(text);
      },
      { when: "always", overFocused: true },
    );
    const offDown = keymap.bind(
      "down",
      () => {
        if (historyCursor() < 0) return;
        const curDraft = props.draft();
        if (curDraft !== historyRecallText()) {
          historyCursor.set(-1);
          historyRecallText.set("");
          return;
        }
        const hist = props.promptHistory?.() ?? [];
        const nextIdx = historyCursor() - 1;
        if (nextIdx < 0) {
          historyCursor.set(-1);
          historyRecallText.set("");
          props.onDraftChange("");
        } else {
          const text = hist[nextIdx] ?? "";
          historyCursor.set(nextIdx);
          historyRecallText.set(text);
          props.onDraftChange(text);
        }
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offUp();
      offDown();
    });
  });

  effect(() => {
    const n = props.focusNonce?.() ?? 0;
    if (n > 0) {
      setTimeout(() => {
        inputRef?.focus();
      }, 30);
    }
  });

  // Keyboard ↑/↓/Tab navigation for inline `/` slash commands & `@` file mentions
  effect(() => {
    const sLen = props.slashMatches().length;
    const mLen = props.atMentionMatches().length;
    if (slashIdx() >= sLen) slashIdx.set(0);
    if (mentionIdx() >= mLen) mentionIdx.set(0);
    if (sLen === 0 && mLen === 0) return;

    const offDown = keymap.bind(
      "down",
      () => {
        if (mLen > 0) mentionIdx.set((mentionIdx() + 1) % mLen);
        else if (sLen > 0) slashIdx.set((slashIdx() + 1) % sLen);
      },
      { when: "always", overFocused: true },
    );
    const offUp = keymap.bind(
      "up",
      () => {
        if (mLen > 0) mentionIdx.set((mentionIdx() - 1 + mLen) % mLen);
        else if (sLen > 0) slashIdx.set((slashIdx() - 1 + sLen) % sLen);
      },
      { when: "always", overFocused: true },
    );
    const offTab = keymap.bind(
      "tab",
      () => {
        const mentions = props.atMentionMatches();
        if (mentions.length > 0) {
          props.onInsertAtMention(mentions[mentionIdx()] ?? mentions[0]);
          return;
        }
        const slashes = props.slashMatches();
        if (slashes.length > 0) {
          props.onExecuteSlash(slashes[slashIdx()] ?? slashes[0]);
        }
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offDown();
      offUp();
      offTab();
    });
  });

  const handleInputSubmit = () => {
    const mentions = props.atMentionMatches();
    if (mentions.length > 0) {
      props.onInsertAtMention(mentions[mentionIdx()] ?? mentions[0]);
      return;
    }
    const slashes = props.slashMatches();
    if (slashes.length > 0) {
      props.onExecuteSlash(slashes[slashIdx()] ?? slashes[0]);
      return;
    }
    props.onSend();
  };

  const permissionLabel = () => {
    const mode = props.permissionMode();
    if (mode === "ask") return L("composer.permAsk");
    if (mode === "readonly") return L("composer.permReadonly");
    return L("composer.permAuto");
  };

  return (
    <View class="max-w-[680px] w-full self-center flex-col gap-2 relative">
      {/* Context >= 75% Gentle One-Click Compact Banner */}
      <If when={(props.contextPercent?.() ?? 0) >= 75 && Boolean(props.onCompactContext)}>
        <View class="rounded-[12px] bg-secondary border border-border px-3 py-1.5 flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <View class="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "#d97706" }} />
            <Text class="text-[11.5px] text-muted-foreground">
              {L("tools.contextHighHint", { pct: props.contextPercent?.() ?? 75 })}
            </Text>
          </View>
          <View
            role="button"
            class="px-2.5 py-0.5 rounded-[7px] bg-card border border-border hover:bg-muted active:scale-[0.96] transition-all"
            onPress={props.onCompactContext}
          >
            <Text class="text-[11px] font-medium text-foreground">{L("tools.compactNow")}</Text>
          </View>
        </View>
      </If>

      {/* Queued Follow-Up Bar */}
      <If when={props.queuedPrompts().length > 0}>
        <View class="rounded-[12px] bg-secondary border border-border px-3 py-2 flex-row items-center justify-between gap-2">
          <Text class="flex-1 text-[12px] text-foreground" style={{ numberOfLines: 1 }}>
            {props.t().queuedLabel} ({props.queuedPrompts().length}): {props.queuedPrompts()[0]}
          </Text>
          <View class="flex-row items-center gap-1.5">
            <View
              role="button"
              class="px-2 py-0.5 rounded-[6px] bg-primary"
              onPress={props.onSteerNow}
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {props.t().steerNow}
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel="Clear queued prompts"
              class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
              onPress={props.onClearQueue}
            >
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
        </View>
      </If>

      <If when={props.plusMenuOpen() || props.modelMenuOpen() || props.permMenuOpen()}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel="Dismiss menu"
          class="absolute -top-[2000px] -bottom-[2000px] -left-[2000px] -right-[2000px]"
          onPress={() => {
            props.onClosePlusMenu();
            props.onCloseModelMenu();
            props.onClosePermMenu();
          }}
        />
      </If>

      <ComposerPopovers
        {...props}
        slashSelectedIdx={slashIdx}
        mentionSelectedIdx={mentionIdx}
      />

      {/* Sculptural Floating Composer Card (concentric R26 outer / R8 inner chips) */}
      <View class="w-full rounded-[26px] bg-card border border-border/80 shadow-lg px-4 pt-3.5 pb-2.5">
        {/* Bound Folder / Attached Docs / Images Row (only shown when non-empty) */}
        <If
          when={
            Boolean(props.workspaceDir()) ||
            props.attachedDocs().length > 0 ||
            props.pendingImages().length > 0
          }
        >
          <View class="flex-row flex-wrap gap-1.5 mb-2.5">
            <If when={Boolean(props.workspaceDir())}>
              <View class="px-2.5 py-1 rounded-[8px] bg-secondary border border-border flex-row items-center gap-1.5">
                <View
                  role="button"
                  class="flex-row items-center gap-1.5 hover:opacity-80"
                  onPress={() => props.onOpenWorkspacePanel?.()}
                >
                  <Icon name="folder" size={12} tone="accent" />
                  <Text class="text-[12px] font-medium text-foreground">
                    {props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()}
                  </Text>
                </View>
                <View
                  role="button"
                  accessibilityLabel={L("composer.clearFolder")}
                  class="w-5 h-5 rounded items-center justify-center hover:bg-muted"
                  onPress={props.onClearWorkspaceDir}
                >
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </View>
            </If>
            <Each of={props.attachedDocs()}>
              {(doc) => (
                <View class="px-2.5 py-1 rounded-[8px] bg-muted flex-row items-center gap-1.5">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="text-[12px] text-foreground">
                    {doc().name} ({Math.ceil(doc().chars / 1000)}k)
                  </Text>
                  <View
                    role="button"
                    accessibilityLabel={`Remove ${doc().name}`}
                    class="w-5 h-5 rounded items-center justify-center hover:bg-background/60"
                    onPress={() => props.onRemoveDoc(doc().id)}
                  >
                    <Text class="text-[12px] text-muted-foreground">×</Text>
                  </View>
                </View>
              )}
            </Each>
            <Each of={props.pendingImages()}>
              {(img) => (
                <View class="flex-row items-center gap-1.5 px-2 py-1 rounded-[8px] bg-muted">
                  <Image src={img().dataUrl} class="w-[18px] h-[18px] rounded-[4px]" />
                  <Text class="text-[12px] text-foreground">{img().name}</Text>
                  <View
                    role="button"
                    accessibilityLabel={`Remove ${img().name}`}
                    class="w-5 h-5 rounded items-center justify-center hover:bg-background/60"
                    onPress={() => props.onRemoveImage(img().id)}
                  >
                    <Text class="text-[12px] text-muted-foreground">×</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <Input
          ref={(el: InputRef) => {
            inputRef = el;
          }}
          autoFocus
          multiline
          submitBehavior="submit"
          class="w-full min-h-[36px] max-h-[150px] py-1 bg-transparent text-[14px] text-foreground"
          placeholder={
            props.routeTarget() === "cloud"
              ? L("composer.placeholderCloud", { model: props.currentModelDisplay() })
              : L("composer.placeholderLocal")
          }
          value={props.draft()}
          onChange={(e) => {
            if (historyCursor() >= 0 && e.value !== historyRecallText()) {
              historyCursor.set(-1);
              historyRecallText.set("");
            }
            props.onDraftChange(e.value);
          }}
          onSubmit={() => {
            historyCursor.set(-1);
            historyRecallText.set("");
            handleInputSubmit();
          }}
        />

        {/* Refined Action Bar: [+] [Model ▾] [Perm ▾] [Think] [Web] —— [Ctx%] [Voice] [Send] */}
        <View class="flex-row items-center justify-between pt-2.5 gap-2">
          <View class="flex-row items-center gap-1 flex-wrap">
            <View
              role="button"
              accessibilityLabel={L("composer.attachOptions")}
              class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] focus-visible:ring-2 focus-visible:ring-ring ${
                props.plusMenuOpen() ? "bg-muted" : "hover:bg-muted/70"
              }`}
              onPress={() => {
                props.onCloseModelMenu();
                props.onClosePermMenu();
                props.onTogglePlusMenu();
              }}
            >
              <Icon name="plus" size={16} tone="foreground" />
            </View>

            <View
              role="button"
              accessibilityLabel={L("composer.switchModel")}
              class={`h-8 px-2.5 rounded-full active:scale-[0.97] flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                props.modelMenuOpen() ? "bg-muted" : "hover:bg-muted/70"
              }`}
              onPress={() => {
                props.onClosePlusMenu();
                props.onClosePermMenu();
                props.onToggleModelMenu();
              }}
            >
              <View
                class="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor: props.startingModelId?.()
                    ? "#d97706"
                    : (props.routeTarget() === "local" && props.status().state === "online") ||
                        (props.routeTarget() === "cloud" &&
                          Boolean(props.cloudConfig().apiKey.trim()))
                      ? "#28a948"
                      : "#8a8a94",
                }}
              />
              <Text class="text-[12.5px] font-medium text-foreground">
                {props.currentModelDisplay()}
              </Text>
              <If when={Boolean(props.startingModelId?.())}>
                <Text class="text-[11px] text-muted-foreground">· {L("tools.loadingModel")}</Text>
              </If>
              <Icon name="chevron-down" size={13} tone="muted" />
            </View>

            <View
              role="button"
              accessibilityLabel={L("composer.choosePermission")}
              class={`h-8 px-2.5 rounded-full active:scale-[0.97] flex-row items-center gap-1 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                props.permMenuOpen() ? "bg-muted" : "hover:bg-muted/70"
              }`}
              onPress={() => {
                props.onClosePlusMenu();
                props.onCloseModelMenu();
                props.onTogglePermMenu();
              }}
            >
              <Text class="text-[12px] text-muted-foreground">{permissionLabel()}</Text>
              <Icon name="chevron-down" size={13} tone="muted" />
            </View>

            {/* Direct 1-click Thinking toggle */}
            <View
              role="button"
              accessibilityLabel={props.t().thinkingOn}
              class={`h-7 px-2 rounded-[8px] flex-row items-center gap-1 transition-all duration-150 active:scale-[0.96] ${
                props.enableThinking()
                  ? "bg-accent/12 border border-accent/30"
                  : "hover:bg-muted/70"
              }`}
              onPress={props.onToggleThinking}
            >
              <Icon
                name="sparkles"
                size={12}
                tone={props.enableThinking() ? "accent" : "muted"}
              />
              <Text
                class={`text-[11.5px] font-medium ${
                  props.enableThinking() ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {props.locale() === "zh" ? "思考" : "Think"}
              </Text>
            </View>

            {/* Direct 1-click Web Search toggle */}
            <View
              role="button"
              accessibilityLabel="Toggle web search"
              class={`h-7 px-2 rounded-[8px] flex-row items-center gap-1 transition-all duration-150 active:scale-[0.96] ${
                props.webSearchEnabled()
                  ? "bg-accent/12 border border-accent/30"
                  : "hover:bg-muted/70"
              }`}
              onPress={props.onToggleWebSearch}
            >
              <Icon
                name="search"
                size={12}
                tone={props.webSearchEnabled() ? "accent" : "muted"}
              />
              <Text
                class={`text-[11.5px] font-medium ${
                  props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {props.locale() === "zh" ? "联网" : "Web"}
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5">
            {/* Compact Context Occupancy pill */}
            <If when={(props.contextPercent?.() ?? 0) >= 10 && Boolean(props.onCompactContext)}>
              <View
                role="button"
                accessibilityLabel="Compact context"
                class="h-7 px-2 rounded-[8px] hover:bg-muted/70 flex-row items-center gap-1"
                onPress={props.onCompactContext}
              >
                <View
                  class="w-1.5 h-1.5 rounded-full"
                  style={{
                    backgroundColor:
                      (props.contextPercent?.() ?? 0) >= 75 ? "#d97706" : "#8a8a94",
                  }}
                />
                <Text class="text-[11px] text-muted-foreground">
                  {props.contextPercent?.() ?? 0}%
                </Text>
              </View>
            </If>

            {/* Desktop Offline Voice Dictation button (ghost-first, pulsing red when recording) */}
            <If when={props.desktop && Boolean(props.onToggleVoice)}>
              <View
                role="button"
                accessibilityLabel="Voice dictation"
                class={`h-7 px-2 rounded-[8px] items-center justify-center flex-row gap-1 transition-all duration-150 active:scale-[0.95] ${
                  props.isVoiceRecording?.()
                    ? "bg-destructive/12 border border-destructive/35"
                    : "hover:bg-muted/70"
                }`}
                onPress={() => props.onToggleVoice?.()}
              >
                <If when={Boolean(props.isVoiceRecording?.())}>
                  <View
                    class="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: "#d70f2f" }}
                  />
                </If>
                <Text
                  class={`text-[11.5px] font-medium ${
                    props.isVoiceRecording?.() ? "text-destructive" : "text-muted-foreground"
                  }`}
                >
                  {props.isVoiceRecording?.()
                    ? props.locale() === "zh"
                      ? "录音中"
                      : "Rec"
                    : props.locale() === "zh"
                      ? "语音"
                      : "Mic"}
                </Text>
              </View>
            </If>

            <View
              role="button"
              accessibilityLabel={
                props.isGenerating() ? L("composer.stopGeneration") : L("composer.sendMessage")
              }
              class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.90] focus-visible:ring-2 focus-visible:ring-ring ${
                props.isGenerating()
                  ? "bg-destructive shadow-sm hover:opacity-90"
                  : props.canSend()
                    ? "bg-primary shadow-sm hover:scale-[1.04]"
                    : "bg-muted/60"
              }`}
              onPress={() => {
                if (props.isGenerating()) props.onStop();
                else if (props.canSend()) props.onSend();
              }}
            >
              <Icon
                name={props.isGenerating() ? "square" : "arrow-up"}
                size={14}
                tone={props.isGenerating() || props.canSend() ? "primary-foreground" : "muted"}
              />
            </View>
          </View>
        </View>
      </View>

      {/* Quiet AI Disclaimer with reserved single-line height to prevent layout jump */}
      <If when={props.showDisclaimer ? props.showDisclaimer() : true}>
        <View class="h-4 justify-center">
          <Text class="text-[11px] text-muted-foreground/75 text-center">
            {props.t().aiDisclaimer}
          </Text>
        </View>
      </If>
    </View>
  );
}

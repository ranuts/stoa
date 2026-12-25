import { cleanup, effect, Image, keymap, signal, Text, View, type InputRef } from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { CloudProviderId } from "../cloud-presets";
import type { SlashCommand } from "../commands";
import type { LocalModelPaths } from "../engine";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import type { ModelSpec } from "../models";
import type { AttachedDocument } from "../rag";
import { getMonoFontFamily } from "../theme";
import type { CloudConfig, ImageAttachment, RouteTarget, ServerStatus } from "../types";
import type { SpeechLang } from "../voice";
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
  isVoiceTranscribing?: () => boolean;
  voiceElapsedSec?: () => number;
  voiceLang?: () => SpeechLang;
  onCycleVoiceLang?: () => void;
  onCancelVoice?: () => void;
  onFinishVoice?: () => void;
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
  const inputFocused = signal<boolean>(false);
  const wavePhase = signal(0);

  // Smooth 90ms fluid waveform tick while recording (replaces choppy 1s tick)
  effect(() => {
    if (!props.isVoiceRecording?.()) {
      wavePhase.set(0);
      return;
    }
    const timer = setInterval(() => {
      wavePhase.update((p) => (p + 1) % 360);
    }, 90);
    cleanup(() => clearInterval(timer));
  });

  // Terminal-style ↑/↓ prompt history recall when composer is focused, empty & no popup menu is active
  effect(() => {
    if (!inputFocused()) return;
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
      const t = setTimeout(() => {
        inputRef?.focus();
      }, 30);
      cleanup(() => clearTimeout(t));
    }
  });

  // Esc cancels and Enter finishes while immersive Recording Bar is active
  effect(() => {
    if (!props.isVoiceRecording?.()) return;
    const offEsc = keymap.bind(
      "escape",
      () => {
        props.onCancelVoice?.();
      },
      { when: "always", overFocused: true },
    );
    const offEnter = keymap.bind(
      "return",
      () => {
        props.onFinishVoice?.();
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offEsc();
      offEnter();
    });
  });

  const formatRecTimer = (sec: number): string => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  const voiceLangLabel = (): string => {
    const lang = props.voiceLang?.() ?? "auto";
    if (lang === "zh") return "中文";
    if (lang === "en") return "EN";
    if (lang === "ja") return "日本語";
    if (lang === "ko") return "한국어";
    return L("voice.langAuto");
  };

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
    <View class="max-w-2xl w-full self-center flex-col gap-2 relative">
      {/* Context >= 75% Gentle One-Click Compact Banner */}
      <If when={(props.contextPercent?.() ?? 0) >= 75 && Boolean(props.onCompactContext)}>
        <View class="rounded-xl bg-secondary border border-border/80 px-3 py-1.5 flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <View class="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "#d97706" }} />
            <Text class="text-xs text-muted-foreground">
              {L("tools.contextHighHint", { pct: props.contextPercent?.() ?? 75 })}
            </Text>
          </View>
          <View
            role="button"
            class="px-2.5 py-0.5 rounded-lg bg-card border border-border hover:bg-muted active:scale-95 transition-all"
            onPress={props.onCompactContext}
          >
            <Text class="text-xs font-medium text-foreground">{L("tools.compactNow")}</Text>
          </View>
        </View>
      </If>

      {/* Queued Follow-Up Bar */}
      <If when={props.queuedPrompts().length > 0}>
        <View class="rounded-xl bg-secondary border border-border/80 px-3 py-2 flex-row items-center justify-between gap-2">
          <Text class="flex-1 text-xs text-foreground" style={{ numberOfLines: 1 }}>
            {props.t().queuedLabel} ({props.queuedPrompts().length}): {props.queuedPrompts()[0]}
          </Text>
          <View class="flex-row items-center gap-1.5">
            <View
              role="button"
              class="px-2 py-0.5 rounded-md bg-primary"
              onPress={props.onSteerNow}
            >
              <Text class="text-xs font-medium text-primary-foreground">
                {props.t().steerNow}
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel="Clear queued prompts"
              class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
              onPress={props.onClearQueue}
            >
              <Text class="text-xs text-muted-foreground">×</Text>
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

      {/* Elevated Claude/Linear-grade Composer card (always crisp bg-card with ambient depth) */}
      <View
        class={`w-full rounded-[24px] px-4 pt-3.5 pb-2.5 border transition-all duration-200 ease-out bg-card ${
          inputFocused() && !props.isVoiceRecording?.()
            ? "border-foreground/25 shadow-md"
            : "border-border/90 shadow-sm"
        }`}
      >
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
              <View class="px-2.5 py-1 rounded-lg bg-secondary border border-border/80 flex-row items-center gap-1.5">
                <View
                  role="button"
                  class="flex-row items-center gap-1.5 hover:opacity-80"
                  onPress={() => props.onOpenWorkspacePanel?.()}
                >
                  <Icon name="folder" size={12} tone="accent" />
                  <Text class="text-xs font-medium text-foreground">
                    {props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()}
                  </Text>
                </View>
                <View
                  role="button"
                  accessibilityLabel={L("composer.clearFolder")}
                  class="w-5 h-5 rounded items-center justify-center hover:bg-muted"
                  onPress={props.onClearWorkspaceDir}
                >
                  <Text class="text-xs text-muted-foreground">×</Text>
                </View>
              </View>
            </If>
            <Each of={props.attachedDocs()} key={(d) => d.id}>
              {(doc) => (
                <View class="px-2.5 py-1 rounded-lg bg-muted flex-row items-center gap-1.5">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="text-xs text-foreground">
                    {doc().name} ({Math.ceil(doc().chars / 1000)}k)
                  </Text>
                  <View
                    role="button"
                    accessibilityLabel={`Remove ${doc().name}`}
                    class="w-5 h-5 rounded items-center justify-center hover:bg-background/60"
                    onPress={() => props.onRemoveDoc(doc().id)}
                  >
                    <Text class="text-xs text-muted-foreground">×</Text>
                  </View>
                </View>
              )}
            </Each>
            <Each of={props.pendingImages()} key={(img) => img.id}>
              {(img) => (
                <View class="relative group">
                  <Image
                    src={img().dataUrl}
                    class="w-12 h-12 rounded-xl border border-border/80 bg-muted"
                  />
                  <View
                    role="button"
                    accessibilityLabel={`Remove ${img().name}`}
                    tooltip={<Tooltip>{img().name}</Tooltip>}
                    class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-foreground/85 items-center justify-center hover:bg-foreground active:scale-90 transition-all"
                    onPress={() => props.onRemoveImage(img().id)}
                  >
                    <Text class="text-[11px] font-medium text-background">×</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If
          when={Boolean(props.isVoiceRecording?.())}
          else={
            <View class="flex-col">
              <Input
                ref={(el: InputRef) => {
                  inputRef = el;
                }}
                autoFocus={props.desktop}
                multiline
                submitBehavior="submit"
                class="w-full min-h-9 max-h-56 py-1 bg-transparent text-sm text-foreground"
                placeholder={
                  props.routeTarget() === "cloud"
                    ? L("composer.placeholderCloud", { model: props.currentModelDisplay() })
                    : L("composer.placeholderLocal")
                }
                value={props.draft()}
                onFocus={() => inputFocused.set(true)}
                onBlur={() => inputFocused.set(false)}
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
                    class={`w-8 h-8 -ml-2 rounded-full items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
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
                    class={`h-8 px-2.5 rounded-full active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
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
                                (Boolean(props.cloudConfig().apiKey.trim()) ||
                                  props.cloudConfig().baseUrl.startsWith("cli://") ||
                                  props.cloudConfig().baseUrl.includes("127.0.0.1") ||
                                  props.cloudConfig().baseUrl.includes("localhost")))
                            ? "#28a948"
                            : "#8a8a94",
                      }}
                    />
                    <Text
                      class={`text-xs leading-4 font-medium text-foreground ${
                        props.desktop ? "max-w-[160px]" : "max-w-[116px]"
                      }`}
                      style={{ numberOfLines: 1 }}
                    >
                      {props.currentModelDisplay()}
                    </Text>
                    <If when={Boolean(props.startingModelId?.())}>
                      <Text class="text-xs leading-4 text-muted-foreground">
                        · {L("tools.loadingModel")}
                      </Text>
                    </If>
                    <Icon name="chevron-down" size={13} tone="muted" />
                  </View>

                  <View
                    role="button"
                    accessibilityLabel={L("composer.choosePermission")}
                    tooltip={<Tooltip>{L("composer.permMenuTitle")}</Tooltip>}
                    class={`h-8 ${props.desktop ? "px-2.5" : "w-8 justify-center"} rounded-full active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                      props.permMenuOpen()
                        ? "bg-muted"
                        : props.permissionMode() === "auto"
                          ? "bg-amber-500/10 hover:bg-amber-500/15"
                          : "hover:bg-muted/70"
                    }`}
                    onPress={() => {
                      props.onClosePlusMenu();
                      props.onCloseModelMenu();
                      props.onTogglePermMenu();
                    }}
                  >
                    <Icon
                      name={
                        props.permissionMode() === "auto"
                          ? "zap"
                          : props.permissionMode() === "readonly"
                            ? "lock"
                            : "shield"
                      }
                      size={12}
                      tone={props.permissionMode() === "auto" ? "accent" : "muted"}
                    />
                    <If when={props.desktop}>
                      <Text
                        class={`text-xs leading-4 ${
                          props.permissionMode() === "auto"
                            ? "font-medium text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {permissionLabel()}
                      </Text>
                      <Icon name="chevron-down" size={12} tone="muted" />
                    </If>
                  </View>

                  {/* Direct 1-click Thinking toggle: icon-only when off, labeled pill when on */}
                  <View
                    role="button"
                    accessibilityLabel={props.t().thinkingOn}
                    tooltip={<Tooltip>{props.t().thinkingOn}</Tooltip>}
                    class={`h-8 rounded-full flex-row items-center justify-center gap-1 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                      props.enableThinking()
                        ? props.desktop
                          ? "px-2.5 bg-accent/10"
                          : "w-8 bg-accent/10"
                        : "w-8 hover:bg-muted/70"
                    }`}
                    onPress={props.onToggleThinking}
                  >
                    <Icon
                      name="sparkles"
                      size={13}
                      tone={props.enableThinking() ? "accent" : "muted"}
                    />
                    <If when={props.enableThinking() && props.desktop}>
                      <Text class="text-xs leading-4 font-medium text-accent">
                        {L("composerBar.think")}
                      </Text>
                    </If>
                  </View>

                  {/* Direct 1-click Web Search toggle: icon-only when off, labeled pill when on */}
                  <View
                    role="button"
                    accessibilityLabel="Toggle web search"
                    tooltip={<Tooltip>{L("composer.webSearchMenu")}</Tooltip>}
                    class={`h-8 rounded-full flex-row items-center justify-center gap-1 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                      props.webSearchEnabled()
                        ? props.desktop
                          ? "px-2.5 bg-accent/10"
                          : "w-8 bg-accent/10"
                        : "w-8 hover:bg-muted/70"
                    }`}
                    onPress={props.onToggleWebSearch}
                  >
                    <Icon
                      name="search"
                      size={13}
                      tone={props.webSearchEnabled() ? "accent" : "muted"}
                    />
                    <If when={props.webSearchEnabled() && props.desktop}>
                      <Text class="text-xs leading-4 font-medium text-accent">
                        {L("composerBar.web")}
                      </Text>
                    </If>
                  </View>
                </View>

                <View class="flex-row items-center gap-1.5">
                  {/* Compact Context Occupancy pill (hidden when >=75% banner is already shown) */}
                  <If
                    when={
                      (props.contextPercent?.() ?? 0) >= 10 &&
                      (props.contextPercent?.() ?? 0) < 75 &&
                      Boolean(props.onCompactContext)
                    }
                  >
                    <View
                      role="button"
                      accessibilityLabel="Compact context"
                      tooltip={
                        <Tooltip>
                          {props.locale() === "zh"
                            ? `上下文占用 ${props.contextPercent?.() ?? 0}% · 点击压缩历史释放空间`
                            : `Context usage ${props.contextPercent?.() ?? 0}% · Click to compact history`}
                        </Tooltip>
                      }
                      class="h-8 px-2.5 rounded-full hover:bg-muted/70 flex-row items-center gap-1"
                      onPress={props.onCompactContext}
                    >
                      <View
                        class="w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            (props.contextPercent?.() ?? 0) >= 75 ? "#d97706" : "#8a8a94",
                        }}
                      />
                      <Text class="text-xs leading-4 text-muted-foreground">
                        {props.contextPercent?.() ?? 0}%
                      </Text>
                    </View>
                  </If>

                  {/* Desktop Voice Dictation icon button (matches + and Send icon language) */}
                  <If when={props.desktop && Boolean(props.onToggleVoice)}>
                    <If
                      when={Boolean(props.isVoiceTranscribing?.())}
                      else={
                        <View
                          role="button"
                          accessibilityLabel={L("composerBar.mic")}
                          class="w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-95 hover:bg-muted/70"
                          onPress={() => props.onToggleVoice?.()}
                        >
                          <Icon name="mic" size={15} tone="muted" />
                        </View>
                      }
                    >
                      <View class="h-8 px-2.5 rounded-full bg-accent/10 flex-row items-center gap-1.5">
                        <View class="w-1.5 h-1.5 rounded-full bg-accent" />
                        <Text class="text-xs leading-4 font-medium text-accent">
                          {L("voice.transcribing")}
                        </Text>
                      </View>
                    </If>
                  </If>

                  {/* Secondary Stop button when user types a queued follow-up while generating */}
                  <If when={props.isGenerating() && props.draft().trim().length > 0}>
                    <View
                      role="button"
                      accessibilityLabel={L("composer.stopGeneration")}
                      tooltip={<Tooltip>{L("composer.stopGeneration")}</Tooltip>}
                      class={`${props.desktop ? "w-8 h-8" : "w-10 h-10"} rounded-full bg-foreground hover:opacity-85 items-center justify-center active:scale-90 transition-all`}
                      onPress={() => props.onStop()}
                    >
                      <Icon name="square" size={11} tone="primary-foreground" />
                    </View>
                  </If>

                  <View
                    role="button"
                    accessibilityLabel={
                      props.isGenerating() && !props.draft().trim()
                        ? L("composer.stopGeneration")
                        : L("composer.sendMessage")
                    }
                    class={`${props.desktop ? "w-8 h-8" : "w-10 h-10"} rounded-full items-center justify-center transition-all duration-150 active:scale-90 focus-visible:ring-2 focus-visible:ring-ring ${
                      props.isGenerating() && !props.draft().trim()
                        ? "bg-foreground shadow-xs hover:opacity-85"
                        : props.canSend() || (props.isGenerating() && props.draft().trim().length > 0)
                          ? "bg-primary shadow-xs hover:opacity-90"
                          : "bg-muted/70"
                    }`}
                    onPress={() => {
                      if (props.isGenerating() && !props.draft().trim()) props.onStop();
                      else if (props.canSend() || props.draft().trim().length > 0) props.onSend();
                    }}
                  >
                    <Icon
                      name={props.isGenerating() && !props.draft().trim() ? "square" : "arrow-up"}
                      size={props.isGenerating() && !props.draft().trim() ? 11 : props.desktop ? 14 : 16}
                      tone={
                        props.isGenerating() || props.canSend()
                          ? "primary-foreground"
                          : "muted"
                      }
                    />
                  </View>
                </View>
              </View>
            </View>
          }
        >
          {/* Refined Fluid 20-Bar Voice Recording Bar (ChatGPT / Superwhisper style) */}
          <View class="flex-row items-center justify-between py-2.5 gap-3">
            <View
              role="button"
              accessibilityLabel={L("voice.cancel")}
              class="w-8 h-8 rounded-full bg-card items-center justify-center hover:bg-muted active:scale-95 transition-all"
              onPress={() => props.onCancelVoice?.()}
            >
              <Text class="text-sm text-muted-foreground">×</Text>
            </View>

            <View class="flex-1 flex-row items-center justify-center gap-4">
              <View class="flex-row items-center gap-2">
                <View
                  class="w-2 h-2 rounded-full bg-destructive transition-opacity duration-150"
                  style={{
                    opacity: wavePhase() % 12 < 6 ? 1 : 0.4,
                  }}
                />
                <Text
                  class="text-xs font-medium text-foreground"
                  style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                >
                  {formatRecTimer(props.voiceElapsedSec?.() ?? 0)}
                </Text>
              </View>

              {/* 20 ultra-fine 2px center-weighted organic waveform bars */}
              <View class="flex-row items-center gap-1 h-7">
                {Array.from({ length: 20 }, (_, idx) => {
                  const centerDist = Math.abs(idx - 9.5) / 9.5;
                  const envelope = Math.max(0.22, 1 - centerDist * centerDist * 0.78);
                  const barHeight = () => {
                    const t = wavePhase() * 0.42;
                    const wave =
                      0.5 +
                      0.32 * Math.sin(t + idx * 0.58) +
                      0.18 * Math.cos(t * 1.65 - idx * 0.92);
                    return Math.max(4, Math.round(4 + 22 * envelope * wave));
                  };
                  return (
                    <View
                      class="w-0.5 rounded-full bg-foreground/75 transition-all duration-100"
                      style={{ height: barHeight() }}
                    />
                  );
                })}
              </View>

              <If when={Boolean(props.onCycleVoiceLang)}>
                <View
                  role="button"
                  accessibilityLabel="Switch speech language"
                  class="h-7 px-2.5 rounded-full bg-card items-center justify-center hover:bg-muted active:scale-95 transition-all"
                  onPress={() => props.onCycleVoiceLang?.()}
                >
                  <Text class="text-xs font-medium text-muted-foreground">{voiceLangLabel()}</Text>
                </View>
              </If>
            </View>

            <View class="flex-row items-center gap-2">
              <Text class="text-[11px] text-muted-foreground/70">Esc · ↵</Text>
              <View
                role="button"
                accessibilityLabel={L("voice.done")}
                class="w-8 h-8 rounded-full bg-primary items-center justify-center hover:opacity-90 active:scale-95 transition-all"
                onPress={() => props.onFinishVoice?.()}
              >
                <Text class="text-xs font-medium text-primary-foreground">✓</Text>
              </View>
            </View>
          </View>
        </If>
      </View>

      {/* Quiet AI Disclaimer with reserved single-line height to prevent layout jump */}
      <If when={props.showDisclaimer ? props.showDisclaimer() : true}>
        <View class="h-4 justify-center">
          <Text class="text-xs text-muted-foreground/70 text-center">
            {props.t().aiDisclaimer}
          </Text>
        </View>
      </If>
    </View>
  );
}

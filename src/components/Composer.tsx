import {
  cleanup,
  effect,
  Image,
  keymap,
  signal,
  Text,
  View,
  windowSize,
  type InputRef,
  type JSX,
  type ViewRef,
} from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { CloudProviderId } from "../cloud-presets";
import type { SlashCommand } from "../commands";
import type { LocalModelPaths } from "../engine";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import type { ModelSpec } from "../models";
import { isMobilePlatform, isWebPlatform, openDownloadPage } from "../platform";
import type { AttachedDocument } from "../rag";
import { getMonoFontFamily } from "../theme";
import type { CloudConfig, ImageAttachment, RouteTarget, ServerStatus } from "../types";
import type { SpeechLang } from "../voice";
import { ComposerPopovers } from "./ComposerPopovers";
import { Icon } from "./Icon";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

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
  /** Absent where stopping the current reply would stop someone else's work. */
  canSteerNow?: () => boolean;
  onSteerNow: () => void;
  /** Absent where the queue belongs to another device. */
  onClearQueue?: () => void;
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
  autoRoute?: () => boolean;
  onToggleAutoRoute?: () => void;
  placeholder?: () => string;
  /** The page around the composer already names the folder. */
  hideWorkspace?: () => boolean;
  /** Requests run on the paired computer. */
  isRemoteMode?: () => boolean;
  /** Replaces the model, permission, thinking and web buttons. */
  taskControls?: () => JSX.Element;
  onSend: () => void;
  onStop: () => void;
}

export function Composer(props: ComposerProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showsWorkspace = () => Boolean(props.workspaceDir()) && !props.hideWorkspace?.();
  let inputRef: InputRef | undefined;
  let rootRef: ViewRef | undefined;
  const room = signal<{ above: number; below: number } | null>(null);
  const measureRoom = () => {
    const total = windowSize().height;
    void rootRef?.measure().then((m) => {
      if (!m) return;
      const above = m.pagePosition.y;
      room.set({ above, below: total - above - m.bounds.size.height });
    });
  };
  effect(() => {
    if (props.plusMenuOpen() || props.modelMenuOpen() || props.permMenuOpen()) measureRoom();
  });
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

  const phone = isMobilePlatform();

  const inputBox = () => (
    <Input
      ref={(el: InputRef) => {
        inputRef = el;
      }}
      autoFocus={props.desktop}
      multiline
      submitBehavior="submit"
      class={
        phone
          ? "flex-1 min-w-0 min-h-9 max-h-40 py-1.5 bg-transparent text-base text-foreground placeholder:text-muted-foreground"
          : "w-full min-h-9 max-h-56 py-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground"
      }
      placeholder={
        props.placeholder?.() ??
        (!props.desktop
          ? L("composer.placeholderMobile")
          : props.routeTarget() === "cloud"
            ? L("composer.placeholderCloud", { model: props.currentModelDisplay() })
            : L("composer.placeholderLocal"))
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
  );

  /** Automatic routing picks among local models, so elsewhere the mark would promise nothing. */
  const routesByItself = () =>
    Boolean(props.autoRoute?.()) &&
    (!props.desktop ||
      (props.routeTarget() === "local" && Object.values(props.cachedModels()).some(Boolean)));

  const plusButton = () => (
    <View
      role="button"
      accessibilityLabel={L("composer.attachOptions")}
      tooltip={props.desktop ? <Tooltip>{L("composer.attachOptions")}</Tooltip> : undefined}
      class={`${props.desktop ? "w-8 h-8 -ml-2" : "w-11 h-11 -my-1"} rounded-full items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
        props.plusMenuOpen() ? "bg-muted" : "hover:bg-muted/70"
      }`}
      onPress={() => {
        props.onCloseModelMenu();
        props.onClosePermMenu();
        props.onTogglePlusMenu();
      }}
    >
      <Icon name="plus" size={props.desktop ? 16 : 20} tone="foreground" />
    </View>
  );

  const folderButton = () => (
    <If
      when={showsWorkspace()}
      else={
        <If when={!props.workspaceDir()}>
          <View
            role="button"
            class="h-8 px-2.5 rounded-lg hover:bg-muted/70 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onChooseWorkspaceDir}
          >
            <Icon name="folder" size={13} tone="muted" />
            <Text class="text-xs leading-4 text-muted-foreground">{L("composer.pickFolder")}</Text>
          </View>
        </If>
      }
    >
      <View class="h-8 pl-2.5 pr-1.5 rounded-lg hover:bg-muted/70 flex-row items-center gap-1 transition-colors">
        <View
          role="button"
          class="flex-row items-center gap-1.5"
          onPress={() => props.onOpenWorkspacePanel?.()}
        >
          <Icon name="folder" size={13} tone="muted" />
          <Text class="text-xs leading-4 text-foreground max-w-36" style={{ numberOfLines: 1 }}>
            {props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()}
          </Text>
        </View>
        <View
          role="button"
          accessibilityLabel={L("composer.clearFolder")}
          class={`${props.desktop ? "w-5 h-5" : "w-11 h-11 -my-3 -mr-2.5"} rounded items-center justify-center hover:bg-muted`}
          onPress={props.onClearWorkspaceDir}
        >
          <Text class="text-xs text-muted-foreground">×</Text>
        </View>
      </View>
    </If>
  );

  const sendCluster = () => (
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
          accessibilityLabel={L("a11y.compactContext")}
          tooltip={
            <Tooltip>
              {L("composer.contextTooltip", { percent: props.contextPercent?.() ?? 0 })}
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
              tooltip={<Tooltip>{L("composerBar.mic")}</Tooltip>}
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
          class={`${props.desktop ? "w-8 h-8" : "w-11 h-11 -my-1"} rounded-full bg-foreground hover:opacity-85 items-center justify-center active:scale-90 transition-all`}
          onPress={() => props.onStop()}
        >
          <Icon name="square" size={11} tone="primary-foreground" />
        </View>
      </If>

      <If when={!phone || props.isGenerating() || props.canSend()}>
      <View
        role="button"
        accessibilityLabel={
          props.isGenerating() && !props.draft().trim()
            ? L("composer.stopGeneration")
            : L("composer.sendMessage")
        }
        tooltip={
          props.desktop ? (
            <Tooltip>
              {props.isGenerating() && !props.draft().trim()
                ? L("composer.stopGeneration")
                : L("composer.sendMessage")}
            </Tooltip>
          ) : undefined
        }
        class={`${props.desktop ? "w-8 h-8" : "w-11 h-11 -my-1"} rounded-full items-center justify-center transition-all duration-150 active:scale-90 focus-visible:ring-2 focus-visible:ring-ring ${
          props.isGenerating() && !props.draft().trim()
            ? "bg-foreground shadow-xs hover:opacity-85"
            : props.canSend() || (props.isGenerating() && props.draft().trim().length > 0)
              ? "bg-primary shadow-xs hover:opacity-90"
              : "bg-muted"
        }`}
        onPress={() => {
          if (props.isGenerating() && !props.draft().trim()) {
            props.onStop();
          } else if (
            props.canSend() ||
            (props.isGenerating() && props.draft().trim().length > 0)
          ) {
            props.onSend();
          }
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
      </If>
    </View>
  );

  return (
    <View
      ref={(el: ViewRef) => {
        rootRef = el;
      }}
      class="max-w-2xl w-full self-center flex-col gap-2 relative"
      onLayout={measureRoom}
    >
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
            <If when={props.canSteerNow?.() ?? true}>
              <View
                role="button"
                class="px-2 py-0.5 rounded-md bg-primary"
                onPress={props.onSteerNow}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {props.t().steerNow}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.onClearQueue)}>
              <View
                role="button"
                accessibilityLabel={L("a11y.clearQueuedPrompts")}
                class={`${props.desktop ? "w-6 h-6" : "w-11 h-11 -my-2"} rounded-md items-center justify-center hover:bg-muted`}
                onPress={props.onClearQueue}
              >
                <Text class="text-xs text-muted-foreground">×</Text>
              </View>
            </If>
          </View>
        </View>
      </If>

      <If when={props.plusMenuOpen() || props.modelMenuOpen() || props.permMenuOpen()}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel={L("a11y.dismissMenu")}
          class="absolute"
          style={{ top: -2000, bottom: -2000, left: -2000, right: -2000 }}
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
        room={room}
      />

      <View
        class={`w-full transition-colors duration-200 ease-out ${
          phone
            ? "rounded-3xl bg-muted px-1.5 py-1.5"
            : `rounded-2xl border bg-card shadow-sm px-4 pt-3 pb-2.5 ${
                inputFocused() && !props.isVoiceRecording?.() ? "border-foreground/20" : "border-border"
              }`
        }`}
      >
        {/* Bound Folder / Attached Docs / Images Row (only shown when non-empty) */}
        <If
          when={
            (showsWorkspace() && !props.taskControls) ||
            props.attachedDocs().length > 0 ||
            props.pendingImages().length > 0
          }
        >
          <View class={`flex-row flex-wrap gap-1.5 ${phone ? "px-1.5 pt-1.5 pb-2" : "mb-2.5"}`}>
            <If when={showsWorkspace() && !props.taskControls}>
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
                  class={`${props.desktop ? "w-5 h-5" : "w-11 h-11 -my-3 -mr-2.5"} rounded items-center justify-center hover:bg-muted`}
                  onPress={props.onClearWorkspaceDir}
                >
                  <Text class="text-xs text-muted-foreground">×</Text>
                </View>
              </View>
            </If>
            <Each of={props.attachedDocs()} key={(d) => d.id}>
              {(doc) => (
                <View class="max-w-full px-2.5 py-1 rounded-lg bg-muted flex-row items-center gap-1.5">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="shrink min-w-0 max-w-80 text-xs text-foreground" style={{ numberOfLines: 1 }}>
                    {doc().name}
                  </Text>
                  <Text class="shrink-0 text-xs text-muted-foreground">
                    {Math.ceil(doc().chars / 1000)}k
                  </Text>
                  <View
                    role="button"
                    accessibilityLabel={L("composer.removeItem", { name: doc().name })}
                    class={`${props.desktop ? "w-5 h-5" : "w-11 h-11 -my-3 -mr-2.5"} rounded items-center justify-center hover:bg-background/60`}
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
                    accessibilityLabel={L("composer.removeItem", { name: img().name })}
                    tooltip={<Tooltip>{img().name}</Tooltip>}
                    class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-foreground/85 items-center justify-center hover:bg-foreground active:scale-90 transition-all"
                    onPress={() => props.onRemoveImage(img().id)}
                  >
                    <Text class="text-xs font-medium text-background">×</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If
          when={Boolean(props.isVoiceRecording?.())}
          else={
            <If
              when={phone}
              else={
                <View class="flex-col">
                  {inputBox()}

                  {/* Refined Action Bar: Desktop full strip vs Mobile ultra-clean thumb bar */}
                  <View class="flex-row items-center justify-between pt-2 gap-2">
                    <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
                      {plusButton()}

                      <If when={Boolean(props.taskControls)}>
                    {folderButton()}
                    {props.taskControls?.()}
                  </If>

                      {/* Phones pick the model in the header */}
                      <If when={(props.desktop || isWebPlatform()) && !props.taskControls}>
                      <View
                        role="button"
                        accessibilityLabel={L("composer.switchModel")}
                        tooltip={
                          <Tooltip>
                            {routesByItself()
                              ? `${L("mobileHub.autoRouteTitle")} · ${props.currentModelDisplay()}`
                              : props.currentModelDisplay()}
                          </Tooltip>
                        }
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
                          class={`w-1.5 h-1.5 rounded-full ${
                            props.startingModelId?.()
                              ? "bg-amber-500"
                              : (props.routeTarget() === "local" && props.status().state === "online") ||
                                  (props.routeTarget() === "cloud" &&
                                    (Boolean(props.cloudConfig().apiKey.trim()) ||
                                      props.cloudConfig().baseUrl.startsWith("cli://") ||
                                      props.cloudConfig().baseUrl.includes("127.0.0.1") ||
                                      props.cloudConfig().baseUrl.includes("localhost")))
                                ? "bg-emerald-500"
                                : "bg-muted-foreground/50"
                          }`}
                        />
                        <Text
                          class={`text-xs leading-4 font-medium text-foreground ${
                            props.desktop || isWebPlatform() ? "max-w-44" : "max-w-28"
                          }`}
                          style={{ numberOfLines: 1 }}
                        >
                          {routesByItself()
                            ? `✨ ${props.currentModelDisplay()}`
                            : props.currentModelDisplay()}
                        </Text>
                        <If when={Boolean(props.startingModelId?.())}>
                          <Text class="text-xs leading-4 text-muted-foreground">
                            · {L("tools.loadingModel")}
                          </Text>
                        </If>
                        <Icon name="chevron-down" size={13} tone="muted" />
                      </View>
                      </If>

                      {/* Contextual native-app trigger on Web: Local GGUF/MLX models require Desktop/Mobile */}
                      <If when={isWebPlatform()}>
                        <View
                          role="button"
                          accessibilityLabel={L("web.localModelsTooltip")}
                          tooltip={<Tooltip>{L("web.localModelsTooltip")}</Tooltip>}
                          class="h-8 px-2.5 rounded-full hover:bg-muted/70 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={openDownloadPage}
                        >
                          <Icon name="lock" size={11} tone="muted" />
                          <Text class="text-xs leading-4 text-muted-foreground">
                            {L("web.localModelsPill")}
                          </Text>
                        </View>
                      </If>

                      <If when={props.desktop && !props.taskControls}>
                      <View
                        role="button"
                        accessibilityLabel={L("composer.choosePermission")}
                        tooltip={<Tooltip>{L("composer.permMenuTitle")}</Tooltip>}
                        class={`h-8 ${props.desktop ? "px-2.5" : "w-8 justify-center"} rounded-full active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                          props.permMenuOpen() ? "bg-muted" : "hover:bg-muted/70"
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
                          tone="muted"
                        />
                        <If when={props.desktop}>
                          <Text class="text-xs leading-4 text-muted-foreground">
                            {permissionLabel()}
                          </Text>
                          <Icon name="chevron-down" size={12} tone="muted" />
                        </If>
                      </View>
                      </If>

                      {/* Direct 1-click Thinking toggle: on mobile show compact labeled pill only when active */}
                      <If when={(props.desktop || (isWebPlatform() && props.enableThinking())) && !props.taskControls}>
                      <View
                        role="button"
                        accessibilityLabel={props.t().thinkingOn}
                        tooltip={<Tooltip>{props.t().thinkingOn}</Tooltip>}
                        class={`${props.desktop ? "h-8" : "h-8 px-2.5"} rounded-full flex-row items-center justify-center gap-1 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                          props.enableThinking()
                            ? "px-2.5 bg-accent/15 border border-accent/30"
                            : "w-8 hover:bg-muted/70"
                        }`}
                        onPress={props.onToggleThinking}
                      >
                        <Icon
                          name="sparkles"
                          size={13}
                          tone={props.enableThinking() ? "accent" : "muted"}
                        />
                        <If when={props.enableThinking()}>
                          <Text class="text-xs leading-4 font-medium text-accent">
                            {L("composerBar.think")}
                          </Text>
                        </If>
                      </View>
                      </If>

                      {/* Direct 1-click Web Search toggle: on mobile show compact labeled pill only when active */}
                      <If when={(props.desktop || (isWebPlatform() && props.webSearchEnabled())) && !props.taskControls}>
                      <View
                        role="button"
                        accessibilityLabel={L("a11y.toggleWebSearch")}
                        tooltip={<Tooltip>{L("composer.webSearchMenu")}</Tooltip>}
                        class={`${props.desktop ? "h-8" : "h-8 px-2.5"} rounded-full flex-row items-center justify-center gap-1 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                          props.webSearchEnabled()
                            ? "px-2.5 bg-accent/15 border border-accent/30"
                            : "w-8 hover:bg-muted/70"
                        }`}
                        onPress={props.onToggleWebSearch}
                      >
                        <Icon
                          name="search"
                          size={13}
                          tone={props.webSearchEnabled() ? "accent" : "muted"}
                        />
                        <If when={props.webSearchEnabled()}>
                          <Text class="text-xs leading-4 font-medium text-accent">
                            {L("composerBar.web")}
                          </Text>
                        </If>
                      </View>
                      </If>
                    </View>

                    {sendCluster()}
                  </View>
                </View>
              }
            >
              <View class="flex-row items-end gap-1">
                {plusButton()}
                {inputBox()}
                {sendCluster()}
              </View>
            </If>
          }
        >
          {/* Refined Fluid 20-Bar Voice Recording Bar (ChatGPT / Superwhisper style) */}
          <VoiceRecordingBar
            locale={props.locale}
            wavePhase={wavePhase}
            elapsedSec={() => props.voiceElapsedSec?.() ?? 0}
            voiceLangLabel={voiceLangLabel}
            onCycleVoiceLang={props.onCycleVoiceLang}
            onCancelVoice={props.onCancelVoice}
            onFinishVoice={props.onFinishVoice}
          />
        </If>
      </View>

      {/* Quiet AI Disclaimer on Desktop only (mobile stays ultra-clean in thumb zone) */}
      <If when={props.desktop && (props.showDisclaimer ? props.showDisclaimer() : true)}>
        <View class="h-4 justify-center">
          <Text class="text-xs text-muted-foreground/70 text-center">
            {props.t().aiDisclaimer}
          </Text>
        </View>
      </If>
    </View>
  );
}

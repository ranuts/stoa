import {
  cleanup,
  computed,
  effect,
  Image,
  keymap,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  windowSize,
  type InputRef,
  type JSX,
  type ViewRef,
} from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { CloudProviderId } from "../inference/cloud-presets";
import type { SlashCommand } from "../commands";
import type { LocalModelPaths } from "../inference/engine";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import type { ModelSpec } from "../inference/models";
import { isMobilePlatform } from "../platform";
import type { AttachedDocument } from "../harness/rag";
import { getMonoFontFamily } from "../theme";
import type { ComposerPopoverId } from "../store/useAppStore";
import type { CloudConfig, ImageAttachment, ReasoningEffort, RouteTarget } from "../types";
import { GLASS_CHROME_STYLE, GLASS_MOBILE_BAR_IOS, glassMobileComposerClass } from "./ui/glass";
import { MOTION_SNAPPY_STYLE } from "./ui/Enter";
import { Z_LAYER } from "./ui/layers";
import type { SpeechLang } from "../voice";
import { ComposerPopovers } from "./ComposerPopovers";
import type { CliPermissionState } from "../cli-backend";
import { Icon } from "./Icon";
import { VoiceRecordingBar } from "./VoiceRecordingBar";

export interface AtMentionItem {
  label: string;
  fullPath?: string;
  attached: boolean;
}

export interface QueuedMessage {
  id: string;
  text: string;
  /** The running reply reads it after its current step instead of leaving it for later. */
  willRead: boolean;
}

export interface ComposerProps {
  t: () => UiStrings;
  locale: () => Locale;
  desktop: boolean;
  draft: () => string;
  onDraftChange: (v: string) => void;
  /** What waits to be sent in this conversation, in order. */
  queued: () => QueuedMessage[];
  canSteerNow: () => boolean;
  onSteerNow: () => void;
  /** Absent where the queue belongs to another device. */
  onEditQueued?: (id: string) => void;
  onRemoveQueued?: (id: string) => void;
  atMentionMatches: () => AtMentionItem[];
  onInsertAtMention: (item: AtMentionItem) => void;
  slashMatches: () => SlashCommand[];
  onExecuteSlash: (cmd: SlashCommand) => void;
  activePopover: () => ComposerPopoverId | null;
  onOpenPopover: (id: ComposerPopoverId) => void;
  onTogglePopover: (id: ComposerPopoverId) => void;
  onClosePopover: () => void;
  modelLabel?: () => string;
  allModels: () => ModelSpec[];
  routeTarget: () => RouteTarget;
  runningModelId: () => string | null;
  cachedModels: () => Record<string, LocalModelPaths>;
  cloudConfig: () => CloudConfig;
  cloudProviderKeys: () => Record<string, string>;
  cloudProviderUrls: () => Record<string, string>;
  cloudProviderModels: () => Record<string, string[]>;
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
  /** The permissions of the CLI that is selected; null for other models. */
  cliPermission?: () => CliPermissionState | null;
  /** Null gives it back its own setting. */
  onPickCliMode?: (cli: string, mode: string | null) => void;
  attachedDocs: () => AttachedDocument[];
  onPickDocs: () => void;
  onRemoveDoc: (id: string) => void;
  pendingImages: () => ImageAttachment[];
  onTakePhoto?: () => void;
  onPickImages: () => void;
  onPasteImage: () => void;
  onRemoveImage: (id: string) => void;
  webSearchEnabled: () => boolean;
  onToggleWebSearch: () => void;
  enableThinking: () => boolean;
  onToggleThinking: () => void;
  reasoningEffort?: () => ReasoningEffort;
  onSetReasoningEffort?: (effort: ReasoningEffort) => void;
  temperature: () => number;
  onCycleTemperature: () => void;
  maxTokens: () => number;
  onCycleMaxTokens: () => void;
  isGenerating: () => boolean;
  canSend: () => boolean;
  popoverPlacement?: "up" | "down";
  focusNonce?: () => number;
  /** Something lies over it, so a phone's keyboard has to go. */
  isCovered?: () => boolean;
  contextPercent?: () => number;
  onCompactContext?: () => void;
  promptHistory?: () => string[];
  isVoiceRecording?: () => boolean;
  isVoiceTranscribing?: () => boolean;
  voiceTranscript?: () => string;
  voiceElapsedSec?: () => number;
  voiceLang?: () => SpeechLang;
  onCycleVoiceLang?: () => void;
  onCancelVoice?: () => void;
  onFinishVoice?: () => void;
  onSendVoice?: () => void;
  onToggleVoice?: () => void;
  onOpenWorkspacePanel?: () => void;
  autoRoute?: () => boolean;
  onToggleAutoRoute?: () => void;
  placeholder?: () => string;
  /** The page around the composer already names the folder. */
  hideWorkspace?: () => boolean;
  /** Requests run on the paired computer. */
  isRemoteMode?: () => boolean;
  /** The desktop's model, permission, thinking and web controls. */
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
    if (props.activePopover() !== null) {
      measureRoom();
    }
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

  // Terminal-style ↑/↓ prompt history recall ONLY when composer is focused & empty (or actively recalling),
  // using memoized booleans so keystrokes don't tear down & rebind keymaps on every character.
  const isRecallingHistory = computed(() => historyCursor() >= 0 && props.draft() === historyRecallText());
  const canRecallUp = computed(() => props.draft().length === 0 || isRecallingHistory());
  const canRecallDown = computed(() => isRecallingHistory());
  effect(() => {
    if (!inputFocused() || props.isCovered?.()) return;
    const sLen = props.slashMatches().length;
    const mLen = props.atMentionMatches().length;
    if (sLen > 0 || mLen > 0) return;
    if (!props.promptHistory) return;

    const up = canRecallUp();
    const down = canRecallDown();
    if (!up && !down) {
      if (untracked(historyCursor) >= 0) {
        historyCursor.set(-1);
        historyRecallText.set("");
      }
      return;
    }

    const offUp = up
      ? keymap.bind(
          "up",
          () => {
            const hist = props.promptHistory?.() ?? [];
            if (hist.length === 0) return;
            const nextIdx = Math.min(hist.length - 1, historyCursor() + 1);
            const text = hist[nextIdx];
            if (!text) return;
            historyCursor.set(nextIdx);
            historyRecallText.set(text);
            props.onDraftChange(text);
          },
          { when: "always", overFocused: true },
        )
      : undefined;
    const offDown = down
      ? keymap.bind(
          "down",
          () => {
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
        )
      : undefined;
    cleanup(() => {
      offUp?.();
      offDown?.();
    });
  });

  let lastHandledFocusNonce = untracked(() => props.focusNonce?.() ?? 0);
  effect(() => {
    const n = props.focusNonce?.() ?? 0;
    if (n > 0 && n !== lastHandledFocusNonce) {
      lastHandledFocusNonce = n;
      const t = setTimeout(() => {
        inputRef?.focus();
      }, 30);
      cleanup(() => clearTimeout(t));
    }
  });

  effect(() => {
    if (!props.desktop && props.isCovered?.()) inputRef?.blur();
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
    cleanup(() => offEsc());
    const offEnter = keymap.bind(
      "enter",
      () => {
        props.onFinishVoice?.();
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => offEnter());
  });

  const voiceLangLabel = (): string => {
    const lang = props.voiceLang?.() ?? "auto";
    if (lang === "zh") return "中文";
    if (lang === "en") return "EN";
    if (lang === "ja") return "日本語";
    if (lang === "ko") return "한국어";
    return L("voice.langAuto");
  };

  const dismissedMenuDraft = signal<string | null>(null);
  const visibleSlashMatches = computed(() =>
    dismissedMenuDraft() === props.draft() ? [] : props.slashMatches(),
  );
  const visibleMentionMatches = computed(() =>
    dismissedMenuDraft() === props.draft() ? [] : props.atMentionMatches(),
  );

  // Keyboard ↑/↓/Tab/Esc navigation for inline `/` slash commands & `@` file mentions
  effect(() => {
    if (!inputFocused() || props.isCovered?.()) return;
    const sLen = visibleSlashMatches().length;
    const mLen = visibleMentionMatches().length;
    untracked(() => {
      if (slashIdx() >= sLen) slashIdx.set(0);
      if (mentionIdx() >= mLen) mentionIdx.set(0);
    });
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
        const mentions = visibleMentionMatches();
        if (mentions.length > 0) {
          props.onInsertAtMention(mentions[mentionIdx()] ?? mentions[0]);
          return;
        }
        const slashes = visibleSlashMatches();
        if (slashes.length > 0) {
          props.onExecuteSlash(slashes[slashIdx()] ?? slashes[0]);
        }
      },
      { when: "always", overFocused: true },
    );
    const offEsc = keymap.bind(
      "escape",
      () => {
        dismissedMenuDraft.set(props.draft());
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offDown();
      offUp();
      offTab();
      offEsc();
    });
  });

  const handleInputSubmit = () => {
    const mentions = visibleMentionMatches();
    if (mentions.length > 0) {
      props.onInsertAtMention(mentions[mentionIdx()] ?? mentions[0]);
      return;
    }
    const slashes = visibleSlashMatches();
    if (slashes.length > 0) {
      props.onExecuteSlash(slashes[slashIdx()] ?? slashes[0]);
      return;
    }
    props.onSend();
  };

  const phone = isMobilePlatform();

  const inputBox = () => (
    <Input
      ref={(el: InputRef) => {
        inputRef = el;
      }}
      autoFocus={props.desktop}
      multiline
      accessibilityLabel={props.placeholder?.() ?? L("composer.placeholderMobile")}
      submitBehavior={phone ? "newline" : "submit"}
      class={
        phone
          ? "flex-1 min-w-0 min-h-9 max-h-40 py-1.5 bg-transparent text-base text-foreground placeholder:text-muted-foreground"
          : "w-full min-h-9 max-h-56 py-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground"
      }
      placeholder={props.placeholder?.() ?? L("composer.placeholderMobile")}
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

  const plusButton = () => (
    <View
      role="button"
      accessibilityLabel={L("composer.attachOptions")}
      tooltip={props.desktop ? <Tooltip>{L("composer.attachOptions")}</Tooltip> : undefined}
      class={`${props.desktop ? "w-8 h-8 -ml-1.5" : "w-11 h-11 -my-1"} rounded-full items-center justify-center transition-colors duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
        props.activePopover() === "plus" ? "bg-muted" : "hover:bg-muted/70"
      }`}
      style={MOTION_SNAPPY_STYLE}
      onPress={() => props.onTogglePopover("plus")}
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
            class="h-8 px-2.5 rounded-lg hover:bg-muted/70 active:scale-95 flex-row items-center gap-1.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring"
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
          class="w-5 h-5 rounded items-center justify-center hover:bg-muted"
          onPress={props.onClearWorkspaceDir}
        >
          <Text class="text-xs text-muted-foreground">×</Text>
        </View>
      </View>
    </If>
  );

  const queueButton = `${props.desktop ? "w-7 h-7" : "w-11 h-11"} rounded-lg hover:bg-muted active:scale-95 items-center justify-center transition-colors focus-visible:ring-2 focus-visible:ring-ring`;

  const queueRow = (item: () => QueuedMessage, index: () => number) => (
    <View class="min-h-11 flex-row items-center gap-1 pl-3 pr-1.5">
      <View class="flex-1 min-w-0 flex-col py-1">
        <Text class="text-sm text-foreground" style={{ numberOfLines: 1 }}>
          {item().text.replace(/\s+/g, " ")}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {L(item().willRead ? "queue.willRead" : "queue.waits")}
        </Text>
      </View>
      <If when={index() === 0 && props.canSteerNow()}>
        <View
          role="button"
          class={`${props.desktop ? "h-7" : "h-11"} px-2.5 rounded-lg hover:bg-muted active:scale-95 justify-center transition-colors focus-visible:ring-2 focus-visible:ring-ring`}
          onPress={props.onSteerNow}
        >
          <Text class="text-xs font-medium text-foreground">{L("queue.sendNow")}</Text>
        </View>
      </If>
      <If when={Boolean(props.onEditQueued)}>
        <View
          role="button"
          accessibilityLabel={L("queue.edit")}
          tooltip={<Tooltip>{L("queue.edit")}</Tooltip>}
          class={queueButton}
          onPress={() => props.onEditQueued?.(item().id)}
        >
          <Icon name="pen-line" size={13} tone="muted" />
        </View>
      </If>
      <If when={Boolean(props.onRemoveQueued)}>
        <View
          role="button"
          accessibilityLabel={L("queue.remove")}
          tooltip={<Tooltip>{L("queue.remove")}</Tooltip>}
          class={queueButton}
          onPress={() => props.onRemoveQueued?.(item().id)}
        >
          <Text class="text-sm text-muted-foreground">×</Text>
        </View>
      </If>
    </View>
  );

  const sendCluster = () => (
    <View class="flex-row items-center gap-1.5">
      {/* Voice Dictation icon button (desktop Whisper + mobile native streaming speech) */}
      <If when={Boolean(props.onToggleVoice)}>
        <If
          when={Boolean(props.isVoiceTranscribing?.())}
          else={
            <View
              role="button"
              accessibilityLabel={L("composerBar.mic")}
              tooltip={props.desktop ? <Tooltip>{L("composerBar.mic")}</Tooltip> : undefined}
              class={`${props.desktop ? "w-8 h-8" : "w-11 h-11 -my-1"} rounded-full items-center justify-center transition-colors duration-150 active:scale-95 hover:bg-muted/70`}
              style={MOTION_SNAPPY_STYLE}
              onPress={() => props.onToggleVoice?.()}
            >
              <Icon name="mic" size={props.desktop ? 15 : 18} tone="muted" />
            </View>
          }
        >
          <View class="h-8 px-2.5 rounded-full bg-accent/10 flex-row items-center gap-1.5">
            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
            <Text class="text-xs leading-4 font-medium text-accent dark:text-foreground">
              {L("voice.transcribing")}
            </Text>
          </View>
        </If>
      </If>

      {/* Secondary Stop button when user types or attaches images for a queued follow-up while generating */}
      <If when={props.isGenerating() && props.canSend()}>
        <View
          role="button"
          accessibilityLabel={L("composer.stopGeneration")}
          tooltip={<Tooltip>{L("composer.stopGeneration")}</Tooltip>}
          class={`${props.desktop ? "w-8 h-8" : "w-11 h-11 -my-1"} rounded-full bg-foreground hover:opacity-85 items-center justify-center active:scale-90 transition-opacity`}
          style={MOTION_SNAPPY_STYLE}
          onPress={() => props.onStop()}
        >
          <Icon name="square" size={12} tone="primary-foreground" />
        </View>
      </If>

      <If when={!phone || props.isGenerating() || props.canSend()}>
      <View
        role="button"
        accessibilityLabel={
          props.isGenerating() && !props.canSend()
            ? L("composer.stopGeneration")
            : L("composer.sendMessage")
        }
        tooltip={
          props.desktop ? (
            <Tooltip>
              {props.isGenerating() && !props.canSend()
                ? L("composer.stopGeneration")
                : L("composer.sendMessage")}
            </Tooltip>
          ) : undefined
        }
        class={`${props.desktop ? "w-8 h-8" : "w-11 h-11 -my-1"} rounded-full items-center justify-center transition-colors duration-150 active:scale-90 focus-visible:ring-2 focus-visible:ring-ring ${
          props.isGenerating() && !props.canSend()
            ? "bg-foreground shadow-xs hover:opacity-85"
            : props.canSend()
              ? "bg-primary shadow-xs hover:opacity-90"
              : "bg-muted"
        }`}
        style={MOTION_SNAPPY_STYLE}
        onPress={() => {
          const hasInput = props.canSend();
          if (props.isGenerating() && !hasInput) {
            props.onStop();
          } else if (hasInput) {
            props.onSend();
          }
        }}
      >
        <Icon
          name={props.isGenerating() && !props.canSend() ? "square" : "arrow-up"}
          size={props.isGenerating() && !props.canSend() ? (props.desktop ? 12 : 14) : props.desktop ? 14 : 16}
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
      style={
        props.activePopover() !== null ||
        visibleMentionMatches().length > 0 ||
        visibleSlashMatches().length > 0
          ? { zIndex: Z_LAYER.POPOVER }
          : undefined
      }
      onLayout={measureRoom}
    >
      {/* Context >= 75% Gentle One-Click Compact Banner */}
      <If when={(props.contextPercent?.() ?? 0) >= 75 && Boolean(props.onCompactContext)}>
        <View class="rounded-r-xl bg-secondary border-l-2 border-amber-500 px-3 py-1.5 flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
              {L("tools.contextHighHint", { pct: props.contextPercent?.() ?? 75 })}
            </Text>
          </View>
          <View
            role="button"
            class={`${props.desktop ? "py-0.5" : "min-h-11 justify-center"} shrink-0 px-2.5 rounded-lg bg-background border border-border hover:bg-muted active:scale-95 transition-colors`}
            onPress={props.onCompactContext}
          >
            <Text class="text-xs font-medium text-foreground">{L("tools.compactNow")}</Text>
          </View>
        </View>
      </If>

      <If when={props.queued().length > 0}>
        <View
          accessibilityLabel={L("queue.title", { count: props.queued().length })}
          class="rounded-xl bg-secondary border border-border overflow-hidden"
        >
          <Scroll class="max-h-44">
            <Each of={props.queued()} key={(item) => item.id}>
              {(item, index) => queueRow(item, index)}
            </Each>
          </Scroll>
        </View>
      </If>

      <If when={props.activePopover() !== null}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel={L("a11y.dismissMenu")}
          class="absolute"
          style={{
            top: -2000,
            bottom: -2000,
            left: -2000,
            right: -2000,
            zIndex: Z_LAYER.POPOVER - 1,
          }}
          onPress={props.onClosePopover}
        />
      </If>

      <ComposerPopovers
        {...props}
        atMentionMatches={visibleMentionMatches}
        slashMatches={visibleSlashMatches}
        slashSelectedIdx={slashIdx}
        mentionSelectedIdx={mentionIdx}
        room={room}
      />

      <View
        class={`w-full transition-colors duration-200 ease-out ${
          phone
            ? glassMobileComposerClass()
            : `rounded-2xl border bg-card px-4 pt-3 pb-2.5 ${
                inputFocused() && !props.isVoiceRecording?.()
                  ? "border-foreground/30 shadow-sm"
                  : "border-border shadow-xs"
              }`
        }`}
        style={phone ? GLASS_CHROME_STYLE : undefined}
        ios={phone ? GLASS_MOBILE_BAR_IOS : undefined}
      >
        {/* Attached Docs / Images Row (only shown when non-empty) */}
        <If
          when={
            props.attachedDocs().length > 0 ||
            props.pendingImages().length > 0
          }
        >
          <View class={`flex-row flex-wrap gap-1.5 ${phone ? "px-1.5 pt-1.5 pb-2" : "mb-2.5"}`}>
            <Each of={props.attachedDocs()} key={(d) => d.id}>
              {(doc) => (
                <View
                  class={`max-w-full px-2.5 py-1 rounded-lg flex-row items-center gap-1.5 ${
                    phone ? "bg-background/85 border border-border/70" : "bg-muted"
                  }`}
                >
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="shrink min-w-0 max-w-80 text-xs text-foreground" style={{ numberOfLines: 1 }}>
                    {doc().name}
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
                    class={
                      props.desktop
                        ? "absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-foreground/85 items-center justify-center hover:bg-foreground active:scale-90 transition-colors"
                        : "absolute -top-3.5 -right-3.5 w-11 h-11 items-center justify-center active:scale-90 transition-opacity"
                    }
                    onPress={() => props.onRemoveImage(img().id)}
                  >
                    <View
                      class={
                        props.desktop
                          ? "items-center justify-center"
                          : "w-5 h-5 rounded-full bg-foreground/85 items-center justify-center"
                      }
                    >
                      <Text class="text-xs font-medium text-background">×</Text>
                    </View>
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

                  <View class="flex-row items-center justify-between pt-2 gap-2">
                    <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
                      {plusButton()}

                      <If when={Boolean(props.taskControls)}>
                        {folderButton()}
                        {props.taskControls?.()}
                      </If>
                    </View>

                    {sendCluster()}
                  </View>
                </View>
              }
            >
              <View class="flex-col gap-1.5">
                <If when={props.webSearchEnabled() || props.enableThinking()}>
                  <View class="flex-row items-center gap-1 px-1 flex-wrap">
                    <If when={props.webSearchEnabled()}>
                      <View
                        role="button"
                        accessibilityLabel={L("composer.webSearch")}
                        class="min-h-11 justify-center active:opacity-80"
                        onPress={props.onToggleWebSearch}
                      >
                        <View class="h-7 px-2.5 rounded-full bg-accent/15 flex-row items-center gap-1">
                          <Icon name="search" size={11} tone="accent" />
                          <Text class="text-xs font-medium text-accent">{L("composer.webSearch")}</Text>
                        </View>
                      </View>
                    </If>
                    <If when={props.enableThinking()}>
                      <View
                        role="button"
                        accessibilityLabel={L("common.thinking")}
                        class="min-h-11 justify-center active:opacity-80"
                        onPress={props.onToggleThinking}
                      >
                        <View class="h-7 px-2.5 rounded-full bg-accent/15 flex-row items-center gap-1">
                          <Icon name="sparkles" size={11} tone="accent" />
                          <Text class="text-xs font-medium text-accent">{L("common.thinking")}</Text>
                        </View>
                      </View>
                    </If>
                  </View>
                </If>
                <View class="flex-row items-end gap-1">
                  {plusButton()}
                  {inputBox()}
                  {sendCluster()}
                </View>
              </View>
            </If>
          }
        >
          {/* Refined Fluid Voice Recording Bar (desktop Whisper + mobile live streaming transcript) */}
          <VoiceRecordingBar
            desktop={props.desktop}
            locale={props.locale}
            wavePhase={wavePhase}
            elapsedSec={() => props.voiceElapsedSec?.() ?? 0}
            voiceLangLabel={voiceLangLabel}
            liveTranscript={props.voiceTranscript}
            onCycleVoiceLang={props.onCycleVoiceLang}
            onCancelVoice={props.onCancelVoice}
            onFinishVoice={props.onFinishVoice}
            onSendVoice={props.onSendVoice}
          />
        </If>
      </View>

    </View>
  );
}

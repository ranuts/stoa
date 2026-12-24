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
  onSend: () => void;
  onStop: () => void;
}

export function Composer(props: ComposerProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  let inputRef: InputRef | undefined;
  const slashIdx = signal(0);
  const mentionIdx = signal(0);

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

      {/* Sculptural Floating Composer Card */}
      <View class="w-full rounded-[24px] bg-card border border-border/75 shadow-lg px-4 pt-3.5 pb-2.5">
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
                <Icon name="folder" size={12} tone="accent" />
                <Text class="text-[12px] font-medium text-foreground">
                  {props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()}
                </Text>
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
          onChange={(e) => props.onDraftChange(e.value)}
          onSubmit={handleInputSubmit}
        />

        {/* Ghost-First Bottom Bar: [+] [Model ▾] [Permission ▾] ———— [Send] */}
        <View class="flex-row items-center justify-between pt-2.5">
          <View class="flex-row items-center gap-1">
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
              <If when={props.enableThinking()}>
                <Text class="text-[11.5px] text-accent">· {props.t().thinkingOn}</Text>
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
          </View>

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

      {/* Quiet AI Disclaimer (shown only in active chat, not wedged above Welcome starters) */}
      <If when={props.showDisclaimer ? props.showDisclaimer() : true}>
        <Text class="text-[11px] text-muted-foreground/75 text-center pt-0.5">
          {props.t().aiDisclaimer}
        </Text>
      </If>
    </View>
  );
}

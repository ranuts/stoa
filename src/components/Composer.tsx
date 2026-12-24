import { Image, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { SlashCommand } from "../commands";
import type { LocalModelPaths } from "../engine";
import type { Locale, UiStrings } from "../i18n";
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
  allModels: () => ModelSpec[];
  routeTarget: () => RouteTarget;
  runningModelId: () => string | null;
  cachedModels: () => Record<string, LocalModelPaths>;
  cloudConfig: () => CloudConfig;
  status: () => ServerStatus;
  currentModelDisplay: () => string;
  onSelectLocalModel: (m: ModelSpec) => void;
  onSelectCloudRoute: () => void;
  onOpenModels: () => void;
  workspaceDir: () => string;
  workspaceFiles: () => string[];
  onChooseWorkspaceDir: () => void;
  onClearWorkspaceDir: () => void;
  attachedDocs: () => AttachedDocument[];
  onPickDocs: () => void;
  onRemoveDoc: (id: string) => void;
  pendingImages: () => ImageAttachment[];
  onPickImages: () => void;
  onPasteImage: () => void;
  onRemoveImage: (id: string) => void;
  webSearchEnabled: () => boolean;
  onToggleWebSearch: () => void;
  chromeMcpConnected: () => boolean;
  onToggleChromeMcp: () => void;
  enableThinking: () => boolean;
  onToggleThinking: () => void;
  isRecordingVoice: () => boolean;
  onVoiceInput: () => void;
  isGenerating: () => boolean;
  canSend: () => boolean;
  onSend: () => void;
  onStop: () => void;
}

export function Composer(props: ComposerProps) {
  return (
    <View class="max-w-[680px] w-full self-center flex-col gap-2 relative">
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

      <ComposerPopovers {...props} />

      {/* Main Composer Card */}
      <View class="w-full rounded-[20px] bg-card border border-border shadow-md px-4 pt-3.5 pb-3">
        <If when={props.attachedDocs().length > 0 || props.pendingImages().length > 0}>
          <View class="flex-row flex-wrap gap-1.5 mb-2.5">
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
          multiline
          submitBehavior="submit"
          class="w-full min-h-[36px] max-h-[150px] py-1 bg-transparent text-[14px] text-foreground"
          placeholder={props.t().composerPlaceholder}
          value={props.draft()}
          onChange={(e) => props.onDraftChange(e.value)}
          onSubmit={props.onSend}
        />

        <View class="flex-row items-center justify-between pt-3">
          {/* Sculptural 2+2 Composer Bottom Axis */}
          <View class="flex-row items-center gap-2">
            <View
              role="button"
              accessibilityLabel={props.locale() === "zh" ? "附件与工具菜单" : "Attachments and tools"}
              class={`w-8 h-8 rounded-full border items-center justify-center transition-all duration-150 active:scale-[0.92] focus-visible:ring-2 focus-visible:ring-ring ${
                props.plusMenuOpen()
                  ? "bg-muted border-foreground/20"
                  : "bg-muted/70 border-transparent hover:bg-muted"
              }`}
              onPress={props.onTogglePlusMenu}
            >
              <Icon name="plus" size={15} tone="foreground" />
            </View>

            <View
              role="button"
              accessibilityLabel={props.locale() === "zh" ? "切换模型" : "Switch model"}
              class="h-8 px-3 rounded-full bg-secondary hover:bg-muted/80 hover:border-foreground/20 active:scale-[0.97] border border-border flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => {
                props.onClosePlusMenu();
                props.onToggleModelMenu();
              }}
            >
              <View
                class="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor:
                    props.status().state === "online" || props.routeTarget() === "cloud"
                      ? "#28a948"
                      : "#8a8a94",
                }}
              />
              <Text class="text-[12.5px] font-medium text-foreground">
                {props.currentModelDisplay()}
              </Text>
              <If when={props.enableThinking()}>
                <Text class="text-[11.5px] text-accent">· {props.t().thinkingOn}</Text>
              </If>
              <If when={props.webSearchEnabled()}>
                <Text class="text-[11.5px] text-muted-foreground">· {props.t().webSearch}</Text>
              </If>
            </View>

            <If when={props.desktop}>
              <View
                role="button"
                accessibilityLabel={props.locale() === "zh" ? "绑定本地目录" : "Bind local folder"}
                class={`h-8 px-2.5 rounded-full border flex-row items-center gap-1.5 transition-all duration-150 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring ${
                  props.workspaceDir()
                    ? "bg-secondary border-border hover:bg-muted/80"
                    : "bg-transparent border-border/70 hover:bg-muted/60"
                }`}
                onPress={props.onChooseWorkspaceDir}
              >
                <Icon name="folder" size={13} tone={props.workspaceDir() ? "accent" : "muted"} />
                <Text
                  class={`text-[12px] max-w-[130px] ${
                    props.workspaceDir() ? "font-medium text-foreground" : "text-muted-foreground"
                  }`}
                  style={{ numberOfLines: 1 }}
                >
                  {props.workspaceDir()
                    ? props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()
                    : props.locale() === "zh"
                      ? "选择目录"
                      : "Folder"}
                </Text>
                <If when={Boolean(props.workspaceDir())}>
                  <View
                    role="button"
                    accessibilityLabel={props.locale() === "zh" ? "取消绑定目录" : "Clear folder"}
                    class="w-5 h-5 rounded-full items-center justify-center opacity-60 hover:opacity-100"
                    onPress={props.onClearWorkspaceDir}
                  >
                    <Text class="text-[12px] text-muted-foreground">×</Text>
                  </View>
                </If>
              </View>
            </If>
          </View>

          <View class="flex-row items-center gap-1.5">
            <If when={props.desktop}>
              <View
                role="button"
                accessibilityLabel={props.locale() === "zh" ? "语音输入" : "Voice input"}
                class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] focus-visible:ring-2 focus-visible:ring-ring ${
                  props.isRecordingVoice() ? "bg-destructive" : "bg-muted/70 hover:bg-muted"
                }`}
                onPress={props.onVoiceInput}
              >
                <Icon
                  name="mic"
                  size={14}
                  tone={props.isRecordingVoice() ? "destructive-foreground" : "muted"}
                />
              </View>
            </If>

            <View
              role="button"
              accessibilityLabel={
                props.isGenerating()
                  ? props.locale() === "zh"
                    ? "停止生成"
                    : "Stop generation"
                  : props.locale() === "zh"
                    ? "发送消息"
                    : "Send message"
              }
              class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] focus-visible:ring-2 focus-visible:ring-ring ${
                props.isGenerating()
                  ? "bg-destructive hover:opacity-90"
                  : props.canSend()
                    ? "bg-primary hover:opacity-90"
                    : "bg-muted"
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
    </View>
  );
}

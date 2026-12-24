import { Image, Text, View } from "nsh";
import { Input } from "nsh/base";
import { commandDesc, commandLabel, type SlashCommand } from "../commands";
import type { LocalModelPaths } from "../engine";
import type { Locale, UiStrings } from "../i18n";
import type { ModelSpec } from "../models";
import type { AttachedDocument } from "../rag";
import { getMonoFontFamily } from "../theme";
import type { CloudConfig, ImageAttachment, RouteTarget, ServerStatus } from "../types";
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
            <View role="button" class="px-1.5 py-0.5" onPress={props.onClearQueue}>
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
        </View>
      </If>

      {/* Inline `@file` Reference Picker (floating overlay — zero layout shift) */}
      <If when={props.atMentionMatches().length > 0}>
        <View class="absolute bottom-full left-0 right-0 mb-2 rounded-[14px] bg-card border border-border shadow-xl p-1 flex-col">
          <Each of={props.atMentionMatches()}>
            {(item) => (
              <View
                role="button"
                class="px-3 py-1.5 rounded-[8px] hover:bg-muted/80 active:bg-muted flex-row items-center justify-between gap-2"
                onPress={() => props.onInsertAtMention(item())}
              >
                <View class="flex-row items-center gap-2">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="text-[12px] font-medium text-foreground">@{item().label}</Text>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {item().attached ? "RAG" : "Workspace"}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline `/` Slash Command Menu (floating overlay — zero layout shift) */}
      <If when={props.slashMatches().length > 0}>
        <View class="absolute bottom-full left-0 right-0 mb-2 rounded-[14px] bg-card border border-border shadow-xl p-1 flex-col">
          <Each of={props.slashMatches()}>
            {(cmd) => (
              <View
                role="button"
                class="px-3 py-2 rounded-[8px] hover:bg-muted/80 active:bg-muted flex-row items-center justify-between gap-3 transition-colors"
                onPress={() => props.onExecuteSlash(cmd())}
              >
                <View class="flex-row items-center gap-2.5">
                  <Icon name={cmd().icon} size={13} tone="muted" />
                  <Text
                    class="text-[12px] font-medium text-foreground"
                    style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                  >
                    {cmd().command}
                  </Text>
                  <Text class="text-[12px] text-muted-foreground">
                    {commandLabel(cmd(), props.locale())}
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {commandDesc(cmd(), props.locale())}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline Lightweight Model & Mode Popover */}
      <If when={props.modelMenuOpen()}>
        <View class="absolute bottom-full left-10 mb-2 w-[280px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            {props.locale() === "zh" ? "快速切换模型" : "Quick Model Switch"}
          </Text>
          <Each of={props.allModels().slice(0, 5)}>
            {(m) => {
              const isRun = () =>
                props.routeTarget() === "local" && props.runningModelId() === m().id;
              const isCached = () => Boolean(props.cachedModels()[m().id]);
              return (
                <View
                  role="button"
                  class={`px-2.5 py-2 rounded-[10px] flex-row items-center justify-between gap-2 transition-colors ${
                    isRun() ? "bg-muted" : "hover:bg-muted/70"
                  }`}
                  onPress={() => {
                    props.onCloseModelMenu();
                    props.onSelectLocalModel(m());
                  }}
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: isRun() ? "#28a948" : isCached() ? "#0a6cff" : "#8a8a94",
                      }}
                    />
                    <Text class="text-[12.5px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                      {m().name}
                    </Text>
                  </View>
                  <Text class="text-[11px] text-muted-foreground">{m().sizeLabel}</Text>
                </View>
              );
            }}
          </Each>
          <View
            role="button"
            class={`px-2.5 py-2 rounded-[10px] flex-row items-center justify-between transition-colors ${
              props.routeTarget() === "cloud" ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={() => {
              props.onCloseModelMenu();
              props.onSelectCloudRoute();
            }}
          >
            <Text class="text-[12.5px] text-foreground">
              {props.t().cloud} · {props.cloudConfig().model}
            </Text>
            <If when={props.routeTarget() === "cloud"}>
              <Text class="text-[11px] text-accent">✓</Text>
            </If>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-2.5 py-1.5 rounded-[10px] hover:bg-muted/70 flex-row items-center justify-between"
            onPress={() => {
              props.onCloseModelMenu();
              props.onOpenModels();
            }}
          >
            <Text class="text-[12px] text-muted-foreground">
              {props.locale() === "zh" ? "管理全部模型 / 导入 GGUF…" : "Manage All Models / Import GGUF…"}
            </Text>
          </View>
        </View>
      </If>

      {/* Sculptural `+` Attachments & Tools Popover */}
      <If when={props.plusMenuOpen()}>
        <View class="absolute bottom-full left-0 mb-2 w-[264px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <If when={props.desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between gap-2 transition-colors"
              onPress={() => {
                props.onClosePlusMenu();
                props.onChooseWorkspaceDir();
              }}
            >
              <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                <Icon name="folder" size={14} tone={props.workspaceDir() ? "accent" : "muted"} />
                <Text class="text-[13px] text-foreground" style={{ numberOfLines: 1 }}>
                  {props.workspaceDir()
                    ? props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()
                    : props.locale() === "zh"
                      ? "打开本地目录 (⌘O)"
                      : "Open Local Folder (⌘O)"}
                </Text>
              </View>
              <If when={Boolean(props.workspaceDir())}>
                <Text class="text-[11px] text-accent">
                  {props.workspaceFiles().length} {props.locale() === "zh" ? "项" : "files"}
                </Text>
              </If>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickDocs();
            }}
          >
            <Icon name="paperclip" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {props.locale() === "zh"
                ? "添加文件 (PDF / DOCX / 代码)"
                : "Attach Files (PDF / DOCX / Code)"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickImages();
            }}
          >
            <Icon name="image" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {props.locale() === "zh" ? "添加图片 (离线识图)" : "Attach Images"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPasteImage();
            }}
          >
            <Icon name="copy" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {props.locale() === "zh" ? "粘贴剪贴板截图" : "Paste Screenshot"}
            </Text>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleWebSearch}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon name="plug" size={14} tone={props.webSearchEnabled() ? "accent" : "muted"} />
              <Text class="text-[13px] text-foreground">
                {props.locale() === "zh" ? "实时联网搜索" : "Live Web Search"}
              </Text>
            </View>
            <Text
              class={`text-[11.5px] font-medium ${
                props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {props.webSearchEnabled() ? "ON" : "OFF"}
            </Text>
          </View>
          <If when={props.desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
              onPress={() => {
                props.onClosePlusMenu();
                props.onToggleChromeMcp();
              }}
            >
              <View class="flex-row items-center gap-2.5">
                <Icon
                  name="cpu"
                  size={14}
                  tone={props.chromeMcpConnected() ? "accent" : "muted"}
                />
                <Text class="text-[13px] text-foreground">
                  {props.locale() === "zh" ? "连接本地 Chrome (MCP)" : "Local Chrome (MCP)"}
                </Text>
              </View>
              <Text
                class={`text-[11.5px] font-medium ${
                  props.chromeMcpConnected() ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {props.chromeMcpConnected() ? "ON" : "OFF"}
              </Text>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleThinking}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon
                name="sparkles"
                size={14}
                tone={props.enableThinking() ? "accent" : "muted"}
              />
              <Text class="text-[13px] text-foreground">{props.t().thinkingOn}</Text>
            </View>
            <Text
              class={`text-[11.5px] font-medium ${
                props.enableThinking() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {props.enableThinking() ? "ON" : "OFF"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onDraftChange("/");
            }}
          >
            <Icon name="pen-line" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {props.locale() === "zh" ? "使用 / 快捷技能…" : "Use / Skill…"}
            </Text>
          </View>
        </View>
      </If>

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
                  <View role="button" onPress={() => props.onRemoveDoc(doc().id)}>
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
                  <View role="button" onPress={() => props.onRemoveImage(img().id)}>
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
              class={`w-8 h-8 rounded-full border items-center justify-center transition-all duration-150 active:scale-[0.92] ${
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
              class="h-8 px-3 rounded-full bg-secondary hover:bg-muted/80 hover:border-foreground/20 active:scale-[0.97] border border-border flex-row items-center gap-1.5 transition-all duration-150"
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
                class={`h-8 px-2.5 rounded-full border flex-row items-center gap-1.5 transition-all duration-150 active:scale-[0.97] ${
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
                    class="pl-0.5 opacity-60 hover:opacity-100"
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
                class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] ${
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
              class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] ${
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

import { Text, View } from "nsh";
import { commandDesc, commandLabel } from "../commands";
import { getMonoFontFamily } from "../theme";
import type { ComposerProps } from "./Composer";
import { Icon } from "./Icon";

/**
 * Floating overlays anchored above the Composer (`@file` mention picker,
 * `/` slash command menu, quick Model switcher, and `+` attachment/tool popover).
 */
export function ComposerPopovers(props: ComposerProps) {
  return (
    <>
      {/* Inline `@file` Reference Picker */}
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

      {/* Inline `/` Slash Command Menu */}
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

      {/* Inline Quick Model Switcher Popover */}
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
                  accessibilityLabel={`${m().name} (${isRun() ? "Running" : isCached() ? "Cached" : "Not cached"})`}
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
    </>
  );
}

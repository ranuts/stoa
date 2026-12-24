import { Text, View } from "nsh";
import { CLOUD_PROVIDERS, detectCloudProvider } from "../cloud-presets";
import { commandDesc, commandLabel } from "../commands";
import { getMonoFontFamily } from "../theme";
import type { ComposerProps } from "./Composer";
import { Icon } from "./Icon";

/**
 * Floating overlays anchored above the Composer (`@file` mention picker,
 * `/` slash command menu, quick Model switcher with clear Local/Download/Cloud
 * labels, and compact `+` attachment/tool popover).
 */
export function ComposerPopovers(props: ComposerProps) {
  const zh = () => props.locale() === "zh";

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

      {/* Inline Quick Model Switcher with clear Running / Ready / Download / Cloud badges */}
      <If when={props.modelMenuOpen()}>
        <View class="absolute bottom-full left-10 mb-2 w-[310px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            {zh() ? "本地模型（离线运行）" : "Local Models (Offline)"}
          </Text>
          <Each of={props.allModels().slice(0, 5)}>
            {(m) => {
              const isRun = () =>
                props.routeTarget() === "local" && props.runningModelId() === m().id;
              const isCached = () => Boolean(props.cachedModels()[m().id]);
              return (
                <View
                  role="button"
                  accessibilityLabel={`${m().name} (${isRun() ? "Running" : isCached() ? "Downloaded" : "Download required"})`}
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
                  <View
                    class={`px-1.5 py-0.5 rounded-[6px] ${
                      isRun()
                        ? "bg-primary/10"
                        : isCached()
                          ? "bg-secondary border border-border"
                          : "bg-muted/60"
                    }`}
                  >
                    <Text
                      class={`text-[10.5px] font-medium ${
                        isRun()
                          ? "text-accent"
                          : isCached()
                            ? "text-foreground"
                            : "text-muted-foreground"
                      }`}
                    >
                      {isRun()
                        ? zh()
                          ? "运行中"
                          : "Running"
                        : isCached()
                          ? zh()
                            ? "已下载"
                            : "Downloaded"
                          : zh()
                            ? `需下载 · ${m().sizeLabel}`
                            : `Download · ${m().sizeLabel}`}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>

          <View class="h-[1px] bg-border my-1" />
          <Text class="px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
            {zh() ? "云端模型（需 API Key）" : "Cloud Models (API Key)"}
          </Text>
          <Each of={CLOUD_PROVIDERS}>
            {(prov) => {
              const isSelected = () =>
                props.routeTarget() === "cloud" &&
                detectCloudProvider(props.cloudConfig().baseUrl)?.id === prov().id;
              return (
                <View
                  role="button"
                  class={`px-2.5 py-1.5 rounded-[10px] flex-row items-center justify-between gap-2 transition-colors ${
                    isSelected() ? "bg-muted" : "hover:bg-muted/70"
                  }`}
                  onPress={() => {
                    props.onCloseModelMenu();
                    props.onSelectCloudProvider(prov());
                  }}
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Text class="text-[12.5px] font-medium text-foreground">{prov().label}</Text>
                    <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {prov().model}
                    </Text>
                  </View>
                  <View class="px-1.5 py-0.5 rounded-[6px] bg-secondary border border-border">
                    <Text class="text-[10.5px] font-medium text-muted-foreground">
                      {isSelected()
                        ? zh()
                          ? "云端 · 使用中"
                          : "Cloud · Active"
                        : zh()
                          ? "云端"
                          : "Cloud"}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>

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
              {zh() ? "管理全部模型 / 导入 GGUF…" : "Manage All Models / Import GGUF…"}
            </Text>
          </View>
        </View>
      </If>

      {/* Compact `+` Attachments & Modes Popover */}
      <If when={props.plusMenuOpen()}>
        <View class="absolute bottom-full left-0 mb-2 w-[224px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <If when={props.desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between gap-2 transition-colors"
              onPress={() => {
                props.onClosePlusMenu();
                props.onChooseWorkspaceDir();
              }}
            >
              <Text class="text-[13px] text-foreground flex-1" style={{ numberOfLines: 1 }}>
                {props.workspaceDir()
                  ? props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()
                  : zh()
                    ? "打开本地目录 (⌘O)"
                    : "Open Folder (⌘O)"}
              </Text>
              <If when={Boolean(props.workspaceDir())}>
                <Text class="text-[11px] text-accent">{props.workspaceFiles().length}</Text>
              </If>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickDocs();
            }}
          >
            <Text class="text-[13px] text-foreground">
              {zh() ? "添加文件 (PDF / 代码)" : "Attach Files"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickImages();
            }}
          >
            <Text class="text-[13px] text-foreground">
              {zh() ? "添加图片 (识图)" : "Attach Images"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPasteImage();
            }}
          >
            <Text class="text-[13px] text-foreground">
              {zh() ? "粘贴剪贴板截图" : "Paste Screenshot"}
            </Text>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleThinking}
          >
            <Text class="text-[13px] text-foreground">{props.t().thinkingOn}</Text>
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
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleWebSearch}
          >
            <Text class="text-[13px] text-foreground">
              {zh() ? "官方联网检索" : "Web Search"}
            </Text>
            <Text
              class={`text-[11.5px] font-medium ${
                props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {props.webSearchEnabled() ? "ON" : "OFF"}
            </Text>
          </View>
        </View>
      </If>
    </>
  );
}

import { Scroll, Text, View } from "nsh";
import { CLOUD_PROVIDERS, detectCloudProvider, type CloudProviderId } from "../cloud-presets";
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

  const configuredCloudModels = () => {
    const keys = props.cloudProviderKeys();
    const urls = props.cloudProviderUrls();
    const fetched = props.cloudProviderModels();
    const out: Array<{ providerId: CloudProviderId; providerLabel: string; model: string }> = [];
    for (const prov of CLOUD_PROVIDERS) {
      const hasKey = Boolean(keys[prov.id]?.trim());
      const hasCustom = Boolean(prov.isCustom && urls[prov.id]?.trim());
      if (!hasKey && !hasCustom) continue;
      const list = fetched[prov.id]?.length ? fetched[prov.id] : prov.models;
      for (const m of list.slice(0, 4)) {
        out.push({
          providerId: prov.id,
          providerLabel: prov.isCustom ? (zh() ? "自定义" : "Custom") : prov.label,
          model: m,
        });
      }
    }
    return out;
  };

  const permissionOptions: Array<{
    id: "ask" | "readonly" | "auto";
    titleZh: string;
    titleEn: string;
    descZh: string;
    descEn: string;
  }> = [
    {
      id: "ask",
      titleZh: "询问审批",
      titleEn: "Ask Approval",
      descZh: "写文件与执行命令前弹窗确认（推荐）",
      descEn: "Prompt before writing files or running commands",
    },
    {
      id: "readonly",
      titleZh: "仅只读",
      titleEn: "Read-Only",
      descZh: "允许读取与分析，禁止任何写入与命令执行",
      descEn: "Read & inspect only; block writes and shell",
    },
    {
      id: "auto",
      titleZh: "自动执行",
      titleEn: "Auto Execute",
      descZh: "工作区内免确认，高危命令仍强制拦截",
      descEn: "Auto-approve in workspace; high-risk still prompts",
    },
  ];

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
                  {item().attached
                    ? zh()
                      ? "已挂载"
                      : "RAG"
                    : zh()
                      ? "工作区"
                      : "Workspace"}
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
        <View class="absolute bottom-full left-10 mb-2 w-[312px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 overflow-hidden">
          <Scroll class="max-h-[340px]">
            <View class="flex-col gap-0.5">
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
                            backgroundColor: isRun()
                              ? "#28a948"
                              : isCached()
                                ? "#0a6cff"
                                : "#8a8a94",
                          }}
                        />
                        <Text
                          class="text-[12.5px] font-medium text-foreground flex-1"
                          style={{ numberOfLines: 1 }}
                        >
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
                {zh() ? "云端模型（已配置 Key）" : "Cloud Models (Configured)"}
              </Text>
              <If
                when={configuredCloudModels().length > 0}
                else={
                  <View
                    role="button"
                    class="px-2.5 py-2 rounded-[10px] hover:bg-muted/70 flex-row items-center justify-between gap-2 transition-colors"
                    onPress={() => {
                      props.onCloseModelMenu();
                      props.onOpenCloudSetup();
                    }}
                  >
                    <Text
                      class="text-[12px] text-accent font-medium flex-1"
                      style={{ numberOfLines: 1 }}
                    >
                      {zh() ? "+ 配置云端服务商 / API Key…" : "+ Configure Cloud Providers…"}
                    </Text>
                  </View>
                }
              >
                <Each of={configuredCloudModels()}>
                  {(item) => {
                    const isSelected = () =>
                      props.routeTarget() === "cloud" &&
                      detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls())
                        ?.id === item().providerId &&
                      props.cloudConfig().model === item().model;
                    return (
                      <View
                        role="button"
                        class={`px-2.5 py-1.5 rounded-[10px] flex-row items-center justify-between gap-2 transition-colors ${
                          isSelected() ? "bg-muted" : "hover:bg-muted/70"
                        }`}
                        onPress={() => {
                          props.onCloseModelMenu();
                          props.onActivateCloudModel(item().providerId, item().model);
                        }}
                      >
                        <View class="flex-row items-center gap-2 flex-1 min-w-0">
                          <View
                            class="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: isSelected() ? "#28a948" : "#0a6cff" }}
                          />
                          <Text
                            class="text-[12.5px] font-medium text-foreground flex-1"
                            style={{ numberOfLines: 1 }}
                          >
                            {item().model}
                          </Text>
                        </View>
                        <View class="px-1.5 py-0.5 rounded-[6px] bg-secondary border border-border">
                          <Text class="text-[10.5px] font-medium text-muted-foreground">
                            {item().providerLabel}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-[10px] hover:bg-muted/70 flex-row items-center justify-between"
                  onPress={() => {
                    props.onCloseModelMenu();
                    props.onOpenCloudSetup();
                  }}
                >
                  <Text
                    class="text-[11.5px] text-muted-foreground flex-1"
                    style={{ numberOfLines: 1 }}
                  >
                    {zh() ? "+ 配置更多云端服务商 / Key…" : "+ Configure Cloud Providers…"}
                  </Text>
                </View>
              </If>

              <View class="h-[1px] bg-border my-1" />
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-[10px] hover:bg-muted/70 flex-row items-center justify-between"
                onPress={() => {
                  props.onCloseModelMenu();
                  props.onOpenModels();
                }}
              >
                <Text
                  class="text-[12px] text-muted-foreground flex-1"
                  style={{ numberOfLines: 1 }}
                >
                  {zh() ? "管理全部模型 / 导入 GGUF…" : "Manage All Models / Import GGUF…"}
                </Text>
              </View>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Permission Mode Selector Popover */}
      <If when={props.permMenuOpen()}>
        <View class="absolute bottom-full left-36 mb-2 w-[272px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            {zh() ? "Agent 工具执行权限" : "Agent Execution Permission"}
          </Text>
          <Each of={permissionOptions}>
            {(opt) => {
              const active = () => props.permissionMode() === opt().id;
              return (
                <View
                  role="button"
                  accessibilityLabel={zh() ? opt().titleZh : opt().titleEn}
                  class={`px-2.5 py-2 rounded-[10px] flex-col gap-0.5 transition-colors ${
                    active() ? "bg-muted" : "hover:bg-muted/70"
                  }`}
                  onPress={() => {
                    props.onSetPermissionMode(opt().id);
                    props.onClosePermMenu();
                  }}
                >
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[12.5px] font-medium text-foreground">
                      {zh() ? opt().titleZh : opt().titleEn}
                    </Text>
                    <If when={active()}>
                      <Text class="text-[11px] font-semibold text-accent">✓</Text>
                    </If>
                  </View>
                  <Text class="text-[11px] text-muted-foreground">
                    {zh() ? opt().descZh : opt().descEn}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Compact `+` Attachments & Modes Popover */}
      <If when={props.plusMenuOpen()}>
        <View class="absolute bottom-full left-0 mb-2 w-[240px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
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
                <Text class="text-[13px] text-foreground flex-1" style={{ numberOfLines: 1 }}>
                  {props.workspaceDir()
                    ? props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()
                    : zh()
                      ? "打开本地目录 (⌘O)"
                      : "Open Folder (⌘O)"}
                </Text>
              </View>
              <If when={Boolean(props.workspaceDir())}>
                <Text class="text-[11px] text-accent">{props.workspaceFiles().length}</Text>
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
              {zh() ? "添加文件 (PDF / 代码)" : "Attach Files"}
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
              {zh() ? "添加图片 (识图)" : "Attach Images"}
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
              {zh() ? "粘贴剪贴板截图" : "Paste Screenshot"}
            </Text>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleThinking}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon name="sparkles" size={14} tone={props.enableThinking() ? "accent" : "muted"} />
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
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onToggleWebSearch}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon name="plug" size={14} tone={props.webSearchEnabled() ? "accent" : "muted"} />
              <Text class="text-[13px] text-foreground">
                {zh() ? "官方联网检索" : "Web Search"}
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
        </View>
      </If>
    </>
  );
}

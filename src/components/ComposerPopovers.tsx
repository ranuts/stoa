import { Scroll, Text, View } from "nsh";
import { CLOUD_PROVIDERS, detectCloudProvider, type CloudProviderId } from "../cloud-presets";
import { commandDesc, commandLabel } from "../commands";
import { tr, type I18nKey } from "../i18n";
import { getMonoFontFamily } from "../theme";
import type { ComposerProps } from "./Composer";
import { Icon } from "./Icon";

/**
 * Floating overlays anchored above the Composer (`@file` mention picker,
 * `/` slash command menu, quick Model switcher with clear Local/Download/Cloud
 * labels, and compact `+` attachment/tool popover).
 */
export function ComposerPopovers(props: ComposerProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const anchorClass = () =>
    props.popoverPlacement === "down" ? "top-full mt-2" : "bottom-full mb-2";
  const scrollMaxClass = () =>
    props.popoverPlacement === "down" ? "max-h-60" : "max-h-72";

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
          providerLabel: prov.isCustom ? L("composer.customProviderBadge") : prov.label,
          model: m,
        });
      }
    }
    return out;
  };

  const permissionOptions: Array<{
    id: "ask" | "readonly" | "auto";
    titleKey: I18nKey;
    descKey: I18nKey;
  }> = [
    { id: "ask", titleKey: "composer.permAskTitle", descKey: "composer.permAskDesc" },
    { id: "readonly", titleKey: "composer.permReadonlyTitle", descKey: "composer.permReadonlyDesc" },
    { id: "auto", titleKey: "composer.permAutoTitle", descKey: "composer.permAutoDesc" },
  ];

  return (
    <>
      {/* Inline `@file` Reference Picker */}
      <If when={props.atMentionMatches().length > 0}>
        <View
          class={`absolute ${anchorClass()} left-0 right-0 rounded-xl bg-card border border-border shadow-xl p-1 flex-col`}
        >
          <Each of={props.atMentionMatches()}>
            {(item, i) => (
              <View
                role="button"
                class={`px-3 py-1.5 rounded-[8px] flex-row items-center justify-between gap-2 transition-colors ${
                  (props.mentionSelectedIdx?.() ?? 0) === i()
                    ? "bg-muted"
                    : "hover:bg-muted/80 active:bg-muted"
                }`}
                onPress={() => props.onInsertAtMention(item())}
              >
                <View class="flex-row items-center gap-2">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="text-[12px] font-medium text-foreground">@{item().label}</Text>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {item().attached ? L("composer.mentionRag") : L("composer.mentionWorkspace")}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline `/` Slash Command Menu */}
      <If when={props.slashMatches().length > 0}>
        <View
          class={`absolute ${anchorClass()} left-0 right-0 rounded-xl bg-card border border-border shadow-xl p-1 flex-col`}
        >
          <Each of={props.slashMatches()}>
            {(cmd, i) => (
              <View
                role="button"
                class={`px-3 py-2 rounded-[8px] flex-row items-center justify-between gap-3 transition-colors ${
                  (props.slashSelectedIdx?.() ?? 0) === i()
                    ? "bg-muted"
                    : "hover:bg-muted/80 active:bg-muted"
                }`}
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
        <View
          class={`absolute ${anchorClass()} left-10 w-80 rounded-2xl bg-card border border-border shadow-xl p-1.5 overflow-hidden`}
        >
          <Scroll class={scrollMaxClass()}>
            <View class="flex-col gap-0.5">
              <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                {L("composer.localModelsHeader")}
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
                            ? L("common.running")
                            : isCached()
                              ? L("composer.downloaded")
                              : L("composer.needDownload", { size: m().sizeLabel })}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>

              <View class="h-px bg-border my-1" />
              <Text class="px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {L("composer.cloudModelsHeader")}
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
                      {L("composer.configureCloudCta")}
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
                    {L("composer.configureMoreCloudCta")}
                  </Text>
                </View>
              </If>

              <View class="h-px bg-border my-1" />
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
                  {L("composer.manageAllModels")}
                </Text>
              </View>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Permission Mode Selector Popover */}
      <If when={props.permMenuOpen()}>
        <View
          class={`absolute ${anchorClass()} left-36 w-72 rounded-2xl bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5`}
        >
          <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            {L("composer.permMenuTitle")}
          </Text>
          <Each of={permissionOptions}>
            {(opt) => {
              const active = () => props.permissionMode() === opt().id;
              return (
                <View
                  role="button"
                  accessibilityLabel={L(opt().titleKey)}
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
                      {L(opt().titleKey)}
                    </Text>
                    <If when={active()}>
                      <Text class="text-[11px] font-semibold text-accent">✓</Text>
                    </If>
                  </View>
                  <Text class="text-[11px] text-muted-foreground">{L(opt().descKey)}</Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Compact `+` Attachments & Modes Popover */}
      <If when={props.plusMenuOpen()}>
        <View
          class={`absolute ${anchorClass()} left-0 w-60 rounded-2xl bg-card border border-border shadow-xl p-1.5 overflow-hidden`}
        >
          <Scroll class={scrollMaxClass()}>
            <View class="flex-col gap-0.5">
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
                    : L("composer.openFolder")}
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
            <Text class="text-[13px] text-foreground">{L("composer.attachFiles")}</Text>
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
            <Text class="text-[13px] text-foreground">{L("composer.attachImages")}</Text>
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
            <Text class="text-[13px] text-foreground">{L("composer.pasteScreenshot")}</Text>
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
              <Text class="text-[13px] text-foreground">{L("composer.webSearchMenu")}</Text>
            </View>
            <Text
              class={`text-[11.5px] font-medium ${
                props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {props.webSearchEnabled() ? "ON" : "OFF"}
            </Text>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onCycleTemperature}
          >
            <Text class="text-[12.5px] text-muted-foreground">{L("composer.temperature")}</Text>
            <Text class="text-[11.5px] font-medium text-foreground">
              {props.temperature().toFixed(1)}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onCycleMaxTokens}
          >
            <Text class="text-[12.5px] text-muted-foreground">{L("composer.maxTokens")}</Text>
            <Text class="text-[11.5px] font-medium text-foreground">
              {props.maxTokens() <= 0 ? L("common.themeAuto") : String(props.maxTokens())}
            </Text>
          </View>
            </View>
          </Scroll>
        </View>
      </If>
    </>
  );
}

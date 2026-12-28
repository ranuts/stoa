import { computed, effect, keyboardFrame, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { cliDetectionDone, readyCliProviderIds } from "../cli-backend";
import { CLOUD_PROVIDERS, detectCloudProvider, quickModels, type CloudProviderId } from "../inference/cloud-presets";
import { commandDesc, commandLabel } from "../commands";
import { tr, type I18nKey } from "../i18n";
import { friendlyModelName } from "../inference/model-names";
import type { ModelSpec } from "../inference/models";
import { isProviderCoolingDown, providerHealthVersion } from "../inference/provider-pool";
import { getMonoFontFamily } from "../theme";
import type { ReasoningEffort } from "../types";
import type { ComposerProps } from "./Composer";
import { Icon } from "./Icon";

export interface ComposerPopoversProps extends ComposerProps {
  slashSelectedIdx?: () => number;
  mentionSelectedIdx?: () => number;
  /** Free window height above and below the composer; null until it is measured. */
  room?: () => { above: number; below: number } | null;
}

const MENU_FULL_HEIGHT = 340;
const MENU_CHROME_HEIGHT = 76;

/**
 * Floating overlays anchored above the Composer (`@file` mention picker,
 * `/` slash command menu, quick Model switcher with clear Local/Download/Cloud
 * labels, and compact `+` attachment/tool popover).
 */
export function ComposerPopovers(props: ComposerPopoversProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const effectivePlacement = () => {
    if (!props.desktop && keyboardFrame().height > 0) return "up";
    const room = props.room?.();
    if (props.popoverPlacement !== "down" || !room) return props.popoverPlacement;
    return room.below < MENU_FULL_HEIGHT && room.above > room.below ? "up" : "down";
  };
  const scrollMaxStyle = () => {
    const room = props.room?.();
    if (!props.desktop || !room) return undefined;
    const free = effectivePlacement() === "down" ? room.below : room.above;
    return { maxHeight: Math.max(96, Math.min(288, free - MENU_CHROME_HEIGHT)) };
  };
  const anchorClass = () =>
    effectivePlacement() === "down" ? "top-full mt-2" : "bottom-full mb-2";
  const scrollMaxClass = () =>
    !props.desktop && keyboardFrame().height > 0
      ? "max-h-48"
      : effectivePlacement() === "down"
        ? "max-h-60"
        : "max-h-72";

  const modelFilter = signal("");
  const activeCloudProviderId = computed(
    () => detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls())?.id ?? null,
  );
  effect(() => {
    if (!props.modelMenuOpen()) modelFilter.set("");
  });

  const shortProviderLabel = (prov: (typeof CLOUD_PROVIDERS)[number]): string => {
    if (prov.isCustom) return L("composer.customProviderBadge");
    if (prov.id === "claude-cli") return "Claude CLI";
    if (prov.id === "codex-cli") return "Codex CLI";
    if (prov.id === "gemini-cli") return "Gemini CLI";
    return prov.label.replace(/\s*\(.*\)$/, "");
  };

  const configuredCloudModels = computed(() => {
    providerHealthVersion();
    const readyClis = readyCliProviderIds();
    const cliChecked = cliDetectionDone();
    const keys = props.cloudProviderKeys();
    const urls = props.cloudProviderUrls();
    const fetched = props.cloudProviderModels();
    const curCloudUrl = props.cloudConfig().baseUrl;
    const q = modelFilter().trim().toLowerCase();
    const out: Array<{
      providerId: CloudProviderId;
      providerLabel: string;
      model: string;
      coolingDown: boolean;
    }> = [];
    for (const prov of CLOUD_PROVIDERS) {
      const isCli = prov.baseUrl.startsWith("cli://");
      if (isCli) {
        const isReady = readyClis[prov.id] === true;
        const isCurrentFallback = !cliChecked && curCloudUrl === prov.baseUrl;
        if (!isReady && !isCurrentFallback) continue;
      } else {
        const hasKey = Boolean(keys[prov.id]?.trim());
        const hasCustom = Boolean((prov.isCustom || prov.allowEmptyKey) && urls[prov.id]?.trim());
        if (!hasKey && !hasCustom) continue;
      }
      const coolingDown = isProviderCoolingDown(prov.id);
      const inUse = curCloudUrl === (urls[prov.id]?.trim() || prov.baseUrl);
      const list = q
        ? fetched[prov.id]?.length ? fetched[prov.id] : prov.models
        : quickModels(prov, fetched[prov.id], inUse ? props.cloudConfig().model : undefined);
      for (const m of list) {
        if (
          q &&
          !m.toLowerCase().includes(q) &&
          !prov.label.toLowerCase().includes(q) &&
          !prov.id.toLowerCase().includes(q)
        ) {
          continue;
        }
        out.push({
          providerId: prov.id,
          providerLabel: shortProviderLabel(prov),
          model: m,
          coolingDown,
        });
        if (out.length >= 40) return out;
      }
    }
    return out;
  });

  const quickLocalModels = computed(() => {
    const runningId = props.runningModelId();
    const cached = props.cachedModels();
    const q = modelFilter().trim().toLowerCase();
    // Only show downloaded or currently running local models in the quick switcher
    const list = props
      .allModels()
      .filter((m) => Boolean(cached[m.id]) || m.id === runningId)
      .filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
    list.sort((a, b) => {
      const score = (m: ModelSpec) => (m.id === runningId ? 2 : 1);
      return score(b) - score(a);
    });
    return q ? list : list.slice(0, 10);
  });

  const permissionOptions: Array<{
    id: "ask" | "readonly" | "auto";
    titleKey: I18nKey;
    shortKey: I18nKey;
    descKey: I18nKey;
  }> = [
    { id: "ask", titleKey: "composer.permAskTitle", shortKey: "task.permShortAsk", descKey: "composer.permAskDesc" },
    { id: "auto", titleKey: "composer.permAutoTitle", shortKey: "task.permShortAuto", descKey: "composer.permAutoDesc" },
    { id: "readonly", titleKey: "composer.permReadonlyTitle", shortKey: "task.permShortReadonly", descKey: "composer.permReadonlyDesc" },
  ];

  const effortOptions: Array<{ id: ReasoningEffort; labelKey: I18nKey }> = [
    { id: "none", labelKey: "task.effortOff" },
    { id: "low", labelKey: "task.effortLow" },
    { id: "medium", labelKey: "task.effortMedium" },
    { id: "high", labelKey: "task.effortHigh" },
    { id: "xhigh", labelKey: "task.effortXhigh" },
  ];

  const activeEffort = (): ReasoningEffort => {
    if (!props.enableThinking()) return "none";
    const eff = props.reasoningEffort?.();
    return eff && eff !== "none" ? eff : "high";
  };

  const chooseEffort = (level: ReasoningEffort) => {
    if (props.onSetReasoningEffort) {
      props.onSetReasoningEffort(level);
    } else if ((level !== "none") !== props.enableThinking()) {
      props.onToggleThinking();
    }
  };

  return (
    <>
      {/* Inline `@file` Reference Picker */}
      <If when={props.atMentionMatches().length > 0}>
        <View
          class={`absolute z-30 ${anchorClass()} left-0 right-0 rounded-xl bg-popover border border-border shadow-xl p-1 overflow-hidden`}
        >
          <Scroll class="max-h-60">
            <View class="flex-col">
              <Each of={props.atMentionMatches()} key={(item) => item.fullPath ?? item.label}>
                {(item, i) => (
                  <View
                    role="button"
                    class={`px-3 py-1.5 rounded-lg flex-row items-center justify-between gap-2 transition-colors ${
                      (props.mentionSelectedIdx?.() ?? 0) === i()
                        ? "bg-muted"
                        : "hover:bg-muted/80 active:bg-muted"
                    }`}
                    onPress={() => props.onInsertAtMention(item())}
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <Icon name="paperclip" size={12} tone="muted" />
                      <Text class="text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                        @{item().label}
                      </Text>
                    </View>
                    <Text class="text-xs text-muted-foreground shrink-0">
                      {item().attached ? L("composer.mentionRag") : L("composer.mentionWorkspace")}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Inline `/` Slash Command Menu */}
      <If when={props.slashMatches().length > 0}>
        <View
          class={`absolute z-30 ${anchorClass()} left-0 right-0 rounded-xl bg-popover border border-border shadow-xl p-1 overflow-hidden`}
        >
          <Scroll class="max-h-64">
            <View class="flex-col">
              <Each of={props.slashMatches()} key={(cmd) => cmd.command}>
                {(cmd, i) => (
                  <View
                    role="button"
                    class={`px-3 py-2 rounded-lg flex-row items-center justify-between gap-3 transition-colors ${
                      (props.slashSelectedIdx?.() ?? 0) === i()
                        ? "bg-muted"
                        : "hover:bg-muted/80 active:bg-muted"
                    }`}
                    onPress={() => props.onExecuteSlash(cmd())}
                  >
                    <View class="flex-row items-center gap-2.5 shrink-0">
                      <Icon name={cmd().icon} size={13} tone="muted" />
                      <Text
                        class="text-xs font-medium text-foreground"
                        style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                      >
                        {cmd().command}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {commandLabel(cmd(), props.locale())}
                      </Text>
                    </View>
                    <Text class="text-xs text-muted-foreground flex-1 min-w-0 text-right" style={{ numberOfLines: 1 }}>
                      {commandDesc(cmd(), props.locale())}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Inline Quick Model Switcher with Auto-Router toggle, search & health dots */}
      <If when={props.modelMenuOpen()}>
        <View
          class={`absolute z-30 ${anchorClass()} ${props.desktop ? "left-10 w-80" : "left-0 right-0"} rounded-2xl bg-popover border border-border shadow-xl p-1.5 overflow-hidden`}
        >
          <View class="px-1 pt-0.5 pb-1.5 flex-col gap-1.5">
            <Input
              autoFocus
              class="w-full h-8 px-2.5 rounded-xl bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("composer.filterModelsPlaceholder")}
              value={modelFilter()}
              onChange={(e) => modelFilter.set(e.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  props.onCloseModelMenu();
                  return;
                }
                if (e.key === "Enter") {
                  const firstLocal = props.desktop ? quickLocalModels()[0] : undefined;
                  const firstCloud = configuredCloudModels()[0];
                  if (firstLocal) {
                    props.onCloseModelMenu();
                    props.onSelectLocalModel(firstLocal);
                  } else if (firstCloud) {
                    props.onCloseModelMenu();
                    props.onActivateCloudModel(firstCloud.providerId, firstCloud.model);
                  }
                }
              }}
            />
            <If when={props.desktop && Boolean(props.onToggleAutoRoute)}>
              <View
                role="button"
                class={`px-2.5 py-2 rounded-xl border flex-row items-center justify-between gap-2 transition-colors ${
                  props.autoRoute?.()
                    ? "bg-accent/10 border-accent/40"
                    : "bg-background border-border/60 hover:bg-muted/70"
                }`}
                onPress={() => {
                  props.onToggleAutoRoute?.();
                }}
              >
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Icon name="sparkles" size={14} tone={props.autoRoute?.() ? "accent" : "muted"} />
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                      {L("mobileHub.autoRouteTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {L("mobileHub.autoRouteDesc")}
                    </Text>
                  </View>
                </View>
                <View
                  class={`px-2 py-0.5 rounded-full shrink-0 ${
                    props.autoRoute?.() ? "bg-accent" : "bg-secondary"
                  }`}
                >
                  <Text
                    class={`text-xs font-semibold ${
                      props.autoRoute?.() ? "text-primary-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {props.autoRoute?.() ? L("common.on") : L("common.off")}
                  </Text>
                </View>
              </View>
            </If>
          </View>
          <Scroll class={scrollMaxClass()} style={scrollMaxStyle()}>
            <View class="flex-col gap-0.5">
              <If when={props.desktop}>
                <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
                  {L("composer.localModelsHeader")}
                </Text>
                <Each of={quickLocalModels()} key={(m) => m.id}>
                {(m) => {
                  const isRun = () =>
                    props.routeTarget() === "local" && props.runningModelId() === m().id;
                  const isCached = () => Boolean(props.cachedModels()[m().id]);
                  return (
                    <View
                      role="button"
                      accessibilityLabel={`${m().name} (${
                        isRun()
                          ? L("common.running")
                          : isCached()
                            ? L("composer.downloaded")
                            : L("composer.needDownload", { size: m().sizeLabel })
                      })`}
                      class={`px-2.5 py-2 rounded-xl flex-row items-center justify-between gap-2 transition-colors ${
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
                          class="text-sm font-medium text-foreground flex-1"
                          style={{ numberOfLines: 1 }}
                        >
                          {m().name}
                        </Text>
                      </View>
                      <View
                        class={`px-1.5 py-0.5 rounded-md ${
                          isRun()
                            ? "bg-primary/10"
                            : isCached()
                              ? "bg-secondary border border-border"
                              : "bg-muted/60"
                        }`}
                      >
                        <Text
                          class={`text-xs font-medium ${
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
              </If>
              <Text class="px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                {L("composer.cloudModelsHeader")}
              </Text>
              <If
                when={configuredCloudModels().length > 0}
                else={
                  <View
                    role="button"
                    class="px-2.5 py-2 rounded-xl hover:bg-muted/70 flex-row items-center justify-between gap-2 transition-colors"
                    onPress={() => {
                      props.onCloseModelMenu();
                      props.onOpenCloudSetup();
                    }}
                  >
                    <Text
                      class="text-xs text-accent font-medium flex-1"
                      style={{ numberOfLines: 1 }}
                    >
                      {L("composer.configureCloudCta")}
                    </Text>
                  </View>
                }
              >
                <Each of={configuredCloudModels()} key={(item) => `${item.providerId}:${item.model}`}>
                  {(item) => {
                    const isSelected = () =>
                      props.routeTarget() === "cloud" &&
                      activeCloudProviderId() === item().providerId &&
                      props.cloudConfig().model === item().model;
                    return (
                      <View
                        role="button"
                        class={`px-2.5 py-1.5 rounded-xl flex-row items-center justify-between gap-2 transition-colors ${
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
                            class="text-sm font-medium text-foreground flex-1"
                            style={{ numberOfLines: 1 }}
                          >
                            {item().model}
                          </Text>
                        </View>
                        <View class="px-1.5 py-0.5 rounded-md bg-secondary border border-border">
                          <Text class="text-xs font-medium text-muted-foreground">
                            {item().providerLabel}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-xl hover:bg-muted/70 flex-row items-center justify-between"
                  onPress={() => {
                    props.onCloseModelMenu();
                    props.onOpenCloudSetup();
                  }}
                >
                  <Text
                    class="text-xs text-muted-foreground flex-1"
                    style={{ numberOfLines: 1 }}
                  >
                    {L("composer.configureMoreCloudCta")}
                  </Text>
                </View>
              </If>

              <View class="h-px bg-border my-1" />
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-xl hover:bg-muted/70 flex-row items-center justify-between"
                onPress={() => {
                  props.onCloseModelMenu();
                  props.onOpenModels();
                }}
              >
                <Text
                  class="text-xs text-muted-foreground flex-1"
                  style={{ numberOfLines: 1 }}
                >
                  {L("composer.manageAllModels")}
                </Text>
              </View>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Custom Desktop Run Options Popover (replaces native OS dropdown menu) */}
      <If when={Boolean(props.controlsMenuOpen?.())}>
        <View
          accessibilityLabel={L("task.controlsTitle")}
          class={`absolute z-30 ${anchorClass()} ${props.desktop ? "left-10 w-80" : "left-0 right-0"} rounded-2xl bg-popover border border-border shadow-xl p-2 flex-col gap-2 overflow-hidden`}
        >
          {/* Model & Auto-Routing */}
          <View class="flex-col gap-1">
            <If when={props.desktop && Boolean(props.onToggleAutoRoute)}>
              <View
                role="button"
                class={`px-2.5 py-2 rounded-xl border flex-row items-center justify-between gap-2 transition-colors ${
                  props.autoRoute?.()
                    ? "bg-accent/10 border-accent/40"
                    : "bg-background border-border/60 hover:bg-muted/70"
                }`}
                onPress={() => props.onToggleAutoRoute?.()}
              >
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Icon name="sparkles" size={14} tone={props.autoRoute?.() ? "accent" : "muted"} />
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                      {L("mobileHub.autoRouteTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {L("mobileHub.autoRouteDesc")}
                    </Text>
                  </View>
                </View>
                <View
                  class={`px-2 py-0.5 rounded-full shrink-0 ${
                    props.autoRoute?.() ? "bg-accent" : "bg-secondary"
                  }`}
                >
                  <Text
                    class={`text-xs font-semibold ${
                      props.autoRoute?.() ? "text-primary-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {props.autoRoute?.() ? L("common.on") : L("common.off")}
                  </Text>
                </View>
              </View>
            </If>

            <View
              role="button"
              class="px-2.5 py-2 rounded-xl bg-background border border-border/60 hover:bg-muted/70 flex-row items-center justify-between gap-2 transition-colors"
              onPress={() => {
                props.onCloseControlsMenu?.();
                props.onOpenModelMenu?.();
              }}
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <Icon name="cpu" size={14} tone={!props.autoRoute?.() ? "accent" : "muted"} />
                <Text class="text-xs font-medium text-foreground shrink-0">
                  {L("task.menuPick")}
                </Text>
              </View>
              <View class="flex-row items-center gap-1 min-w-0">
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {friendlyModelName(props.modelLabel?.() ?? "")}
                </Text>
                <Icon name="chevron-right" size={12} tone="muted" />
              </View>
            </View>
          </View>

          <View class="h-px bg-border/80" />

          {/* Thinking Effort Segmented Control */}
          <View class="flex-col gap-1.5 px-0.5">
            <View class="flex-row items-center justify-between px-1">
              <Text class="text-xs font-medium text-muted-foreground">
                {L("task.thinkingEffort")}
              </Text>
              <Text class="text-xs text-accent font-medium">
                {L(effortOptions.find((e) => e.id === activeEffort())?.labelKey ?? "task.effortOff")}
              </Text>
            </View>
            <View class="p-1 rounded-xl bg-secondary flex-row gap-1">
              <Each of={effortOptions} key={(opt) => opt.id}>
                {(opt) => {
                  const selected = () => activeEffort() === opt().id;
                  return (
                    <View
                      role="button"
                      accessibilityLabel={`${L("task.thinkingEffort")}: ${L(opt().labelKey)}`}
                      class={`flex-1 py-1.5 rounded-lg items-center justify-center transition-colors ${
                        selected() ? "bg-card shadow-xs" : "hover:bg-muted/60"
                      }`}
                      onPress={() => chooseEffort(opt().id)}
                    >
                      <Text
                        class={`text-xs font-medium ${
                          selected() ? "text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {L(opt().labelKey)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Permission Mode Segmented Control */}
          <View class="flex-col gap-1.5 px-0.5">
            <Text class="px-1 text-xs font-medium text-muted-foreground">
              {L("task.menuPerm")}
            </Text>
            <View class="p-1 rounded-xl bg-secondary flex-row gap-1">
              <Each of={permissionOptions} key={(opt) => opt.id}>
                {(opt) => {
                  const selected = () => props.permissionMode() === opt().id;
                  return (
                    <View
                      role="button"
                      accessibilityLabel={L(opt().titleKey)}
                      class={`flex-1 py-1.5 rounded-lg items-center justify-center transition-colors ${
                        selected() ? "bg-card shadow-xs" : "hover:bg-muted/60"
                      }`}
                      onPress={() => props.onSetPermissionMode(opt().id)}
                    >
                      <Text
                        class={`text-xs font-medium ${
                          selected() ? "text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {L(opt().shortKey)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <View class="h-px bg-border/80" />

          {/* Web Search Toggle */}
          <View
            role="button"
            class="px-2.5 py-2 rounded-xl hover:bg-muted/70 flex-row items-center justify-between gap-2 transition-colors"
            onPress={props.onToggleWebSearch}
          >
            <View class="flex-row items-center gap-2">
              <Icon name="search" size={14} tone={props.webSearchEnabled() ? "accent" : "muted"} />
              <Text class="text-xs font-medium text-foreground">{L("task.menuWeb")}</Text>
            </View>
            <View
              class={`px-2 py-0.5 rounded-full ${
                props.webSearchEnabled() ? "bg-accent/15" : "bg-secondary"
              }`}
            >
              <Text
                class={`text-xs font-medium ${
                  props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {props.webSearchEnabled() ? L("common.on") : L("common.off")}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* Permission Mode Selector Popover */}
      <If when={props.permMenuOpen()}>
        <View
          class={`absolute z-30 ${anchorClass()} left-0 right-0 rounded-2xl bg-popover border border-border shadow-xl p-1.5 flex-col gap-0.5`}
        >
          <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
            {L("composer.permMenuTitle")}
          </Text>
          <Each of={permissionOptions} key={(opt) => opt.id}>
            {(opt) => {
              const active = () => props.permissionMode() === opt().id;
              return (
                <View
                  role="button"
                  accessibilityLabel={L(opt().titleKey)}
                  class={`px-2.5 py-2 rounded-xl flex-col gap-0.5 transition-colors ${
                    active() ? "bg-muted" : "hover:bg-muted/70"
                  }`}
                  onPress={() => {
                    props.onSetPermissionMode(opt().id);
                    props.onClosePermMenu();
                  }}
                >
                  <View class="flex-row items-center justify-between">
                    <Text class="text-sm font-medium text-foreground">
                      {L(opt().titleKey)}
                    </Text>
                    <If when={active()}>
                      <Text class="text-xs font-semibold text-accent">✓</Text>
                    </If>
                  </View>
                  <Text class="text-xs text-muted-foreground">{L(opt().descKey)}</Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Compact `+` Attachments & Modes Popover (Desktop) / Rich Native Sheet (Mobile) */}
      <If when={props.plusMenuOpen()}>
        <View
          class={`absolute z-30 ${anchorClass()} ${props.desktop ? "left-0 w-60" : "left-0 right-0"} rounded-2xl bg-popover border border-border shadow-xl p-2 overflow-hidden`}
        >
          <If when={!props.desktop}>
            <View class="items-center pb-2">
              <View class="w-9 h-1 rounded-full bg-muted-foreground/30" />
            </View>
          </If>
          <Scroll class={scrollMaxClass()} style={scrollMaxStyle()}>
            <View class="flex-col gap-0.5">
          {/* Mobile-native Mode Toggles (Web Search, Deep Thinking, Permission) inside `+` sheet */}
          <If when={!props.desktop}>
            <View
              role="button"
              class="px-3 py-2.5 rounded-xl active:bg-muted flex-row items-center justify-between gap-2"
              onPress={() => {
                props.onToggleWebSearch();
              }}
            >
              <View class="flex-row items-center gap-2.5">
                <Icon name="search" size={16} tone={props.webSearchEnabled() ? "accent" : "muted"} />
                <Text class="text-sm font-medium text-foreground">{L("composer.webSearchMenu")}</Text>
              </View>
              <View class={`px-2 py-0.5 rounded-full ${props.webSearchEnabled() ? "bg-accent/15" : "bg-secondary"}`}>
                <Text class={`text-xs font-medium ${props.webSearchEnabled() ? "text-accent" : "text-muted-foreground"}`}>
                  {props.webSearchEnabled() ? L("common.on") : L("common.off")}
                </Text>
              </View>
            </View>
            <View class="px-3 py-2 flex-col gap-1.5">
              <View class="flex-row items-center justify-between">
                <View class="flex-row items-center gap-2">
                  <Icon name="sparkles" size={16} tone={props.enableThinking() ? "accent" : "muted"} />
                  <Text class="text-sm font-medium text-foreground">{L("task.thinkingEffort")}</Text>
                </View>
                <Text class="text-xs font-medium text-accent">
                  {L(effortOptions.find((e) => e.id === activeEffort())?.labelKey ?? "task.effortOff")}
                </Text>
              </View>
              <View class="p-1 rounded-xl bg-secondary flex-row gap-1">
                <Each of={effortOptions} key={(opt) => opt.id}>
                  {(opt) => {
                    const selected = () => activeEffort() === opt().id;
                    return (
                      <View
                        role="button"
                        class={`flex-1 py-2 rounded-lg items-center justify-center ${
                          selected() ? "bg-card shadow-xs" : ""
                        }`}
                        onPress={() => chooseEffort(opt().id)}
                      >
                        <Text
                          class={`text-xs font-medium ${
                            selected() ? "text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {L(opt().labelKey)}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
            <If when={!props.isRemoteMode?.()}>
            <View
              role="button"
              class="px-3 py-2.5 rounded-xl active:bg-muted flex-row items-center justify-between gap-2"
              onPress={() => {
                props.onClosePlusMenu();
                props.onTogglePermMenu();
              }}
            >
              <View class="flex-row items-center gap-2.5">
                <Icon name="shield" size={16} tone="muted" />
                <Text class="text-sm font-medium text-foreground">{L("composer.permMenuTitle")}</Text>
              </View>
              <Icon name="chevron-right" size={14} tone="muted" />
            </View>
            <View class="h-px bg-border my-1" />
            </If>
          </If>
          <If when={props.desktop || !props.isRemoteMode?.()}>
          <If when={props.desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-xl hover:bg-muted/80 flex-row items-center justify-between gap-2 transition-colors"
              onPress={() => {
                props.onClosePlusMenu();
                props.onChooseWorkspaceDir();
              }}
            >
              <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                <Icon name="folder" size={14} tone={props.workspaceDir() ? "accent" : "muted"} />
                <Text class="text-sm text-foreground flex-1" style={{ numberOfLines: 1 }}>
                  {props.workspaceDir()
                    ? props.workspaceDir().split(/[/\\]/).pop() ?? props.workspaceDir()
                    : L("composer.openFolder")}
                </Text>
              </View>
              <If when={Boolean(props.workspaceDir())}>
                <Text class="text-xs text-accent">{props.workspaceFiles().length}</Text>
              </If>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-xl hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickDocs();
            }}
          >
            <Icon name="paperclip" size={14} tone="muted" />
            <Text class="text-sm text-foreground">{L("composer.attachFiles")}</Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-xl hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPickImages();
            }}
          >
            <Icon name="image" size={14} tone="muted" />
            <Text class="text-sm text-foreground">{L("composer.attachImages")}</Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-xl hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              props.onClosePlusMenu();
              props.onPasteImage();
            }}
          >
            <Icon name="copy" size={14} tone="muted" />
            <Text class="text-sm text-foreground">{L("composer.pasteScreenshot")}</Text>
          </View>
          <View class="h-px bg-border my-1" />
          <View
            role="button"
            class="px-3 py-1.5 rounded-xl hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onCycleTemperature}
          >
            <Text class="text-sm text-muted-foreground">{L("composer.temperature")}</Text>
            <Text class="text-xs font-medium text-foreground">
              {props.temperature().toFixed(1)}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-xl hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={props.onCycleMaxTokens}
          >
            <Text class="text-sm text-muted-foreground">{L("composer.maxTokens")}</Text>
            <Text class="text-xs font-medium text-foreground">
              {props.maxTokens() <= 0 ? L("common.themeAuto") : String(props.maxTokens())}
            </Text>
          </View>
          </If>
            </View>
          </Scroll>
        </View>
      </If>
    </>
  );
}

import { computed, safeArea, Scroll, Text, View } from "nsh";
import type { RemoteAvailableModel } from "../gateway";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticImpact, hapticSelection } from "../mobile-haptics";
import { Icon } from "./Icon";

export interface RemoteModelSheetProps {
  open: () => boolean;
  locale: () => Locale;
  desktopName: () => string;
  autoRoute?: () => boolean;
  onToggleAutoRoute?: () => void;
  models: () => RemoteAvailableModel[];
  onSelectModel: (model: RemoteAvailableModel) => void;
  onNewThreadWithModel?: (model: RemoteAvailableModel) => void;
  onClose: () => void;
}

/**
 * Native Mobile Bottom Sheet displaying all ready Local GGUF models,
 * authorized CLI subscriptions (Claude Code / Codex / Gemini), and
 * configured Cloud APIs available on the connected Desktop.
 */
export function RemoteModelSheet(props: RemoteModelSheetProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const localModels = computed(() => props.models().filter((m) => m.kind === "local"));
  const cliModels = computed(() => props.models().filter((m) => m.kind === "cli"));
  const cloudModels = computed(() => props.models().filter((m) => m.kind === "cloud"));

  const renderRow = (m: () => RemoteAvailableModel) => (
    <View
      class={`px-3.5 min-h-14 py-2 rounded-2xl border flex-row items-center justify-between gap-2.5 transition-all ${
        m().active ? "bg-secondary border-accent/50" : "bg-background border-border/60"
      }`}
    >
      <View
        role="button"
        class="flex-row items-center gap-2.5 flex-1 min-w-0 py-1 active:opacity-80"
        onPress={() => {
          hapticImpact("light");
          props.onSelectModel(m());
        }}
      >
        <View
          class={`w-2 h-2 rounded-full shrink-0 ${
            m().active
              ? "bg-emerald-500"
              : m().loaded
                ? "bg-accent"
                : "bg-muted-foreground/40"
          }`}
        />
        <View class="flex-col flex-1 min-w-0">
          <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
            {m().label}
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
            {m().kind === "local"
              ? m().loaded
                ? L("mobileHub.localLoadedTag")
                : L("mobileHub.localOnDiskTag")
              : m().kind === "cli"
                ? `${m().provider} · CLI`
                : m().provider}
          </Text>
        </View>
      </View>
      <View class="flex-row items-center gap-2 shrink-0">
        <If when={Boolean(props.onNewThreadWithModel)}>
          <View
            role="button"
            class="h-9 px-3 rounded-full bg-card border border-border/80 items-center justify-center active:scale-95"
            onPress={() => {
              hapticImpact("medium");
              props.onNewThreadWithModel?.(m());
            }}
          >
            <Text class="text-xs font-medium text-foreground">{L("remote.newWithModelBtn")}</Text>
          </View>
        </If>
        <If when={m().active}>
          <Text class="text-xs font-semibold text-emerald-500">✓</Text>
        </If>
      </View>
    </View>
  );

  return (
    <If when={props.open()}>
      <View
        role="button"
        class="absolute inset-0 z-50 bg-black/45 justify-end"
        onPress={props.onClose}
      >
        <View
          class="w-full rounded-t-3xl bg-card border-t border-border px-4 pt-2.5 flex-col gap-3"
          style={{ paddingBottom: Math.max(safeArea().bottom, 20) }}
          onPress={() => {}}
          onPanEnd={(e) => {
            if (
              !e.cancelled &&
              e.translation.y > 56 &&
              Math.abs(e.translation.y) > Math.abs(e.translation.x) * 1.3
            ) {
              hapticSelection();
              props.onClose();
            }
          }}
        >
          <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center" />
          <View class="flex-row items-center justify-between gap-2 px-1">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Icon name="cpu" size={16} tone="accent" />
              <View class="flex-1 min-w-0">
                <Text class="text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                  {L("remote.desktopModelsTitle")}
                </Text>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {L("remote.desktopModelsSub", { name: props.desktopName() })}
                </Text>
              </View>
            </View>
            <View
              role="button"
              class="h-9 px-3.5 rounded-full bg-secondary items-center justify-center active:scale-95"
              onPress={props.onClose}
            >
              <Text class="text-xs font-medium text-muted-foreground">{L("remote.done")}</Text>
            </View>
          </View>

          {/* Auto-Router Master Toggle Card */}
          <If when={Boolean(props.onToggleAutoRoute)}>
            <View
              role="button"
              class={`px-3.5 py-3 rounded-2xl border flex-row items-center justify-between gap-3 active:scale-95 transition-all ${
                props.autoRoute?.()
                  ? "bg-accent/10 border-accent/40"
                  : "bg-background border-border/60"
              }`}
              onPress={() => {
                hapticImpact("light");
                props.onToggleAutoRoute?.();
              }}
            >
              <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                <View class="w-8 h-8 rounded-xl bg-accent/15 items-center justify-center shrink-0">
                  <Icon name="sparkles" size={15} tone="accent" />
                </View>
                <View class="flex-1 min-w-0">
                  <Text class="text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                    {L("mobileHub.autoRouteTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                    {L("mobileHub.autoRouteDesc")}
                  </Text>
                </View>
              </View>
              <View
                class={`px-2.5 py-1 rounded-full shrink-0 ${
                  props.autoRoute?.() ? "bg-accent" : "bg-secondary"
                }`}
              >
                <Text
                  class={`text-xs font-semibold ${
                    props.autoRoute?.() ? "text-accent-foreground" : "text-muted-foreground"
                  }`}
                >
                  {props.autoRoute?.() ? L("common.on") : L("common.off")}
                </Text>
              </View>
            </View>
          </If>

          <If
            when={props.models().length > 0}
            else={
              <View class="py-6 px-3 items-center">
                <Text class="text-xs text-muted-foreground text-center leading-5">
                  {L("remote.desktopModelsEmpty")}
                </Text>
              </View>
            }
          >
            <Scroll class="max-h-96">
              <View class="flex-col gap-3 pb-2">
                <If when={localModels().length > 0}>
                  <View class="flex-col gap-1.5">
                    <Text class="px-1 text-xs font-medium text-muted-foreground">
                      {L("remote.desktopLocalHeader")}
                    </Text>
                    <Each of={localModels()} key={(m) => m.id}>
                      {(m) => renderRow(m)}
                    </Each>
                  </View>
                </If>
                <If when={cliModels().length > 0}>
                  <View class="flex-col gap-1.5">
                    <Text class="px-1 text-xs font-medium text-muted-foreground">
                      {L("mobileHub.cliModelsHeader")}
                    </Text>
                    <Each of={cliModels()} key={(m) => m.id}>
                      {(m) => renderRow(m)}
                    </Each>
                  </View>
                </If>
                <If when={cloudModels().length > 0}>
                  <View class="flex-col gap-1.5">
                    <Text class="px-1 text-xs font-medium text-muted-foreground">
                      {L("mobileHub.cloudModelsHeader")}
                    </Text>
                    <Each of={cloudModels()} key={(m) => m.id}>
                      {(m) => renderRow(m)}
                    </Each>
                  </View>
                </If>
              </View>
            </Scroll>
          </If>
        </View>
      </View>
    </If>
  );
}

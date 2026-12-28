import { computed, effect, Scroll, signal, Text, View } from "nsh";
import type { RemoteAvailableModel } from "../gateway";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticSelection } from "../mobile-haptics";
import { BottomSheet } from "./ui/BottomSheet";
import { Z_LAYER } from "./ui/layers";

export interface RemoteModelSheetProps {
  open: () => boolean;
  locale: () => Locale;
  desktopName: () => string;
  autoRoute: () => boolean;
  onSelectAuto: () => void;
  models: () => RemoteAvailableModel[];
  onSelectModel: (model: RemoteAvailableModel) => void;
  onClose: () => void;
}

const GROUPS: Array<{ kind: RemoteAvailableModel["kind"]; label: I18nKey }> = [
  { kind: "local", label: "remote.desktopLocalHeader" },
  { kind: "cli", label: "mobileHub.cliModelsHeader" },
  { kind: "cloud", label: "mobileHub.cloudModelsHeader" },
];

/** Picks what the paired computer answers with: automatic, or one of its local, subscription or cloud models. */
export function RemoteModelSheet(props: RemoteModelSheetProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showOlder = signal(false);
  effect(() => {
    if (!props.open()) showOlder.set(false);
  });
  const groups = computed(() =>
    GROUPS.map((g) => {
      const all = props.models().filter((m) => m.kind === g.kind);
      const models = showOlder() ? all : all.filter((m) => !m.older);
      return { ...g, models, total: all.length, hasOlder: all.some((m) => m.older) };
    }).filter((g) => g.total > 0),
  );
  const detail = (m: RemoteAvailableModel) =>
    m.kind !== "local"
      ? m.provider
      : L(m.loaded ? "mobileHub.localLoadedTag" : "mobileHub.localOnDiskTag");

  const renderRow = (row: {
    title: () => string;
    detail: () => string;
    chosen: () => boolean;
    onPress: () => void;
  }) => (
    <View
      role="button"
      class="min-h-12 px-3 py-2 rounded-xl flex-row items-center gap-3 active:bg-muted transition-colors"
      onPress={() => {
        hapticSelection();
        row.onPress();
        props.onClose();
      }}
    >
      <View class="flex-1 min-w-0">
        <Text class="text-base text-foreground" style={{ numberOfLines: 1 }}>
          {row.title()}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {row.detail()}
        </Text>
      </View>
      <If when={row.chosen()}>
        <Text class="text-base font-semibold text-foreground shrink-0">✓</Text>
      </If>
    </View>
  );

  return (
    <BottomSheet
      open={props.open}
      onClose={props.onClose}
      closeLabel={L("common.close")}
      titleLabel={() => L("remote.desktopModelsTitle")}
      zIndex={Z_LAYER.SHEET}
      backdropOpacity="medium"
      minBottomPad={20}
      header={
        <View class="px-3 pt-1 pb-1">
          <Text class="text-base font-semibold text-foreground">
            {L("remote.desktopModelsTitle")}
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
            {L("remote.desktopModelsSub", { name: props.desktopName() })}
          </Text>
        </View>
      }
    >
          <Scroll class="max-h-96">
            {renderRow({
              title: () => L("mobileHub.autoRouteTitle"),
              detail: () => L("mobileHub.autoRouteDesc"),
              chosen: props.autoRoute,
              onPress: props.onSelectAuto,
            })}
            <Each of={groups()} key={(g) => g.kind}>
              {(group) => (
                <View class="pt-3">
                  <Text class="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    {L(group().label)}
                  </Text>
                  <Each of={group().models} key={(m) => m.id}>
                    {(m) =>
                      renderRow({
                        title: () => m().label,
                        detail: () => detail(m()),
                        chosen: () => !props.autoRoute() && m().active,
                        onPress: () => props.onSelectModel(m()),
                      })
                    }
                  </Each>
                  <If when={group().hasOlder}>
                    <View
                      role="button"
                      class="min-h-12 px-3 py-2 rounded-xl flex-row items-center active:bg-muted transition-colors"
                      onPress={() => {
                        hapticSelection();
                        showOlder.update((v) => !v);
                      }}
                    >
                      <Text class="text-sm text-muted-foreground">
                        {showOlder()
                          ? L("models.showFewerModels")
                          : L("models.showAllModels", { count: group().total })}
                      </Text>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <If when={props.models().length === 0}>
              <Text class="py-6 px-3 text-sm text-muted-foreground text-center">
                {L("remote.desktopModelsEmpty")}
              </Text>
            </If>
          </Scroll>
    </BottomSheet>
  );
}

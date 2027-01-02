import { safeArea, Text, View } from "nsh";
import { tr, type Locale, type UiStrings } from "../i18n";
import { friendlyModelName } from "../inference/model-names";
import { Icon } from "./Icon";
import { GLASS_MOBILE_BAR_IOS, GLASS_PILL_STYLE, glassMobilePillClass } from "./ui/glass";

export interface TopBarProps {
  t: () => UiStrings;
  locale?: () => Locale;
  isEmptyThread: () => boolean;
  sessionTitle: () => string;
  /** The shown thread is stopped at a question or an approval. */
  isWaiting?: () => boolean;
  /** Something outside the shown thread wants a look; marks the menu button. */
  hasNews?: () => boolean;
  remoteDeviceName?: () => string | null;
  remoteConnected?: () => boolean;
  /** Not connected yet, and nothing has gone wrong so far. */
  remoteConnecting?: () => boolean;
  modelLabel?: () => string;
  isModelReady?: () => boolean;
  remoteModelLabel?: () => string;
  onOpenRemoteModels?: () => void;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenNetwork?: () => void;
  onNewThread?: () => void;
}

export function TopBar(props: TopBarProps) {
  /** The first screen has its own button for this in the middle. */
  const showsModelPill = () =>
    Boolean(props.isModelReady?.()) || !props.isEmptyThread();

  /* [menu] [title] [new] */
  return (
    <View class="px-3 pb-1.5" style={{ paddingTop: Math.max(safeArea().top, 12) }}>
      <View class="min-h-11 flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1">
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.toggleSidebar")}
            class={`relative w-11 h-11 rounded-full active:scale-95 items-center justify-center transition-all ${glassMobilePillClass()}`}
            style={GLASS_PILL_STYLE}
            ios={GLASS_MOBILE_BAR_IOS}
            onPress={() => props.onToggleSidebar()}
          >
            <Icon name="menu" size={22} tone="foreground" />
            <If when={Boolean(props.hasNews?.())}>
              <View class="absolute top-2 right-2 w-2 h-2 rounded-full bg-accent" />
            </If>
          </View>
        </View>

        <View class="flex-1 min-w-0 items-center justify-center px-1">
          <If
            when={Boolean(props.remoteDeviceName?.())}
            else={
          <If when={props.isEmptyThread()} else={
            <View
              role="button"
              accessibilityLabel={`${props.sessionTitle()}, ${tr(props.locale?.() ?? "en", "a11y.switchModelOrDesktop")}`}
              class="min-h-11 py-0.5 px-3 rounded-xl active:bg-muted/70 items-center justify-center max-w-full transition-colors"
              onPress={() => {
                if (props.isModelReady?.() || !props.onOpenNetwork) props.onOpenModels();
                else props.onOpenNetwork();
              }}
            >
              <Text class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                {props.sessionTitle()}
              </Text>
              <View class="flex-row items-center gap-1 max-w-full">
                <Text class="text-xs text-muted-foreground shrink" style={{ numberOfLines: 1 }}>
                  {props.isModelReady?.()
                    ? friendlyModelName(props.modelLabel?.() ?? "") || "Stoa"
                    : tr(props.locale?.() ?? "en", "mobileOnboard.connectPill")}
                </Text>
                <Icon name="chevron-down" size={11} tone="muted" />
              </View>
            </View>
          }>
          <If when={showsModelPill()}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.switchModelOrDesktop")}
            class={`min-h-11 py-0.5 px-3.5 rounded-full active:scale-95 flex-row items-center gap-1.5 max-w-full overflow-hidden transition-all ${glassMobilePillClass()}`}
            style={GLASS_PILL_STYLE}
            ios={GLASS_MOBILE_BAR_IOS}
            onPress={() => {
              if (props.isModelReady?.()) {
                props.onOpenModels();
              } else if (props.onOpenNetwork) {
                props.onOpenNetwork();
              } else {
                props.onOpenModels();
              }
            }}
          >
            <View
              class={`w-2 h-2 rounded-full shrink-0 ${
                props.isModelReady?.() ? "bg-emerald-500" : "bg-accent"
              }`}
            />
            <Text
              class="text-xs font-semibold text-foreground shrink"
              style={{ numberOfLines: 1 }}
            >
              {props.isModelReady?.()
                ? friendlyModelName(props.modelLabel?.() ?? "") || "Stoa"
                : tr(props.locale?.() ?? "en", "mobileOnboard.connectPill")}
            </Text>
            <Icon name="chevron-down" size={12} tone="muted" />
          </View>
          </If>
          </If>
            }
          >
            <View
              role="button"
              accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.chooseDesktopModel")}
              class="min-h-11 py-0.5 px-3.5 rounded-full bg-background/55 dark:bg-card/60 shadow-sm active:scale-95 items-center justify-center max-w-full transition-all"
              style={GLASS_PILL_STYLE}
              ios={GLASS_MOBILE_BAR_IOS}
              onPress={() => {
                if (props.remoteConnected?.()) props.onOpenRemoteModels?.();
                else props.onOpenNetwork?.();
              }}
            >
              <Text class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                {props.isEmptyThread() ? props.t().newThread : props.sessionTitle()}
              </Text>
              <View class="flex-row items-center gap-1.5 max-w-full">
                <View
                  class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    props.remoteConnected?.() && !props.isWaiting?.() ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                <Text class="text-xs text-muted-foreground shrink" style={{ numberOfLines: 1 }}>
                  {!props.remoteConnected?.()
                    ? tr(props.locale?.() ?? "en", props.remoteConnecting?.() ? "mobileHub.connectingBar" : "mobileHub.desktopOfflineBar", {
                        name: props.remoteDeviceName?.() ?? "",
                      })
                    : props.isWaiting?.()
                      ? tr(props.locale?.() ?? "en", "mobileHub.sidebarNeedsApproval")
                      : props.remoteModelLabel?.()}
                </Text>
                <Icon name="chevron-down" size={11} tone="muted" />
              </View>
            </View>
          </If>
        </View>

        <If when={!props.isEmptyThread()} else={<View class="w-11" />}>
          <View
            role="button"
            accessibilityLabel={props.t().newThread}
            class={`w-11 h-11 rounded-full active:scale-95 items-center justify-center transition-all ${glassMobilePillClass()}`}
            style={GLASS_PILL_STYLE}
            ios={GLASS_MOBILE_BAR_IOS}
            onPress={() => props.onNewThread?.()}
          >
            <Icon name="pen-line" size={19} tone="foreground" />
          </View>
        </If>
      </View>
    </View>
  );
}

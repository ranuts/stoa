import { safeArea, Scroll, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticSelection } from "../mobile-haptics";
import { formatDisplayRemoteHost, type RemoteDesktopConfig } from "../remote-client";

export interface DeviceSwitcherSheetProps {
  open: () => boolean;
  locale: () => Locale;
  devices: () => RemoteDesktopConfig[];
  activeDevice: () => RemoteDesktopConfig | null;
  activeConnected: () => boolean;
  onlineMap: () => Record<string, boolean>;
  onSelect: (id: string) => void;
  onAddDesktop: () => void;
  onClose: () => void;
}

export function DeviceSwitcherSheet(props: DeviceSwitcherSheetProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <If when={props.open()}>
      <View
        role="button"
        class="absolute inset-0 z-50 bg-black/35 justify-end"
        onPress={props.onClose}
      >
        <View
          class="w-full rounded-t-2xl bg-card border-t border-border px-4 pt-2.5 pb-6 flex-col gap-3"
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
          <View class="flex-row items-center justify-between">
            <Text class="text-sm font-semibold text-foreground">
              {L("remote.switchDesktopTitle")}
            </Text>
            <View
              role="button"
              class="px-3 py-1.5 rounded-lg bg-secondary active:scale-95"
              onPress={props.onAddDesktop}
            >
              <Text class="text-xs font-medium text-foreground">
                {L("remote.addDesktopBtn")}
              </Text>
            </View>
          </View>
          <Scroll class="max-h-72">
          <View class="flex-col gap-1.5">
            <Each of={props.devices()} key={(d) => d.id}>
              {(dev) => {
                const isActive = () => props.activeDevice()?.id === dev().id;
                const online = () =>
                  isActive() ? props.activeConnected() : Boolean(props.onlineMap()[dev().id]);
                const info = () => formatDisplayRemoteHost(dev().url);
                return (
                  <View
                    role="button"
                    class={`px-3.5 py-2.5 rounded-xl border flex-row items-center justify-between gap-2 active:scale-95 ${
                      isActive()
                        ? "bg-secondary border-foreground/20"
                        : "bg-background border-border/70"
                    }`}
                    onPress={() => props.onSelect(dev().id)}
                  >
                    <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                      <View
                        class={`w-2 h-2 rounded-full ${
                          online() ? "bg-emerald-500" : "bg-muted-foreground/40"
                        }`}
                      />
                      <View class="flex-col min-w-0 flex-1">
                        <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                          {dev().name}
                        </Text>
                        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                          {online() ? L("remote.online") : L("remote.offline")} ·{" "}
                          {info().isRelay ? "5G Relay" : "LAN"} ({info().host})
                        </Text>
                      </View>
                    </View>
                    <If when={isActive()}>
                      <Text class="text-xs font-semibold text-emerald-500">✓</Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
          </Scroll>
        </View>
      </View>
    </If>
  );
}

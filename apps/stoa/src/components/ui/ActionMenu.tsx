import { createMotion, safeArea, Scroll, signal, Text, View, windowSize, type JSX } from "nsh";
import { tr, type Locale } from "../../i18n";
import { isDesktopPlatform } from "../../platform";
import { Icon, type IconName } from "../Icon";
import { GLASS_POPOVER_STYLE } from "./glass";
import { isSwipeDownDismiss, Z_LAYER } from "./layers";

export type ActionMenuItem =
  | { type: "separator"; id?: string }
  | {
      type?: "item";
      id?: string;
      label: string;
      /** A second line, on phones. */
      note?: string;
      icon?: IconName;
      checked?: boolean;
      destructive?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };

export interface ActionMenuRequest {
  title?: string;
  subtitle?: string;
  items: ActionMenuItem[];
  anchor?: { x: number; y: number };
}

/** Mounted with each menu, so that each one fades in. */
function MenuLayer(props: { class: string; children?: JSX.Element | JSX.Element[] }) {
  const motion = createMotion({ enter: "fadeIn", duration: 140 });
  return (
    <View class={props.class} style={{ ...motion.style, zIndex: Z_LAYER.ACTION_MENU }}>
      {props.children}
    </View>
  );
}

const activeMenu = signal<ActionMenuRequest | null>(null);

export function openActionMenu(req: ActionMenuRequest): void {
  if (req.items.length === 0) return;
  activeMenu.set(req);
}

export function closeActionMenu(): void {
  activeMenu.set(null);
}

export function isActionMenuOpen(): boolean {
  return activeMenu() !== null;
}

const DESKTOP_MENU_W = 224;
const ROW_ESTIMATE_H = 36;
const SEP_ESTIMATE_H = 10;
const EDGE_MARGIN = 12;

/**
 * Global custom ActionMenu host replacing native OS popup menus and action sheets.
 * Renders an edge-clamped custom popover on desktop and a swipeable bottom sheet on mobile.
 */
export function ActionMenuHost(props: { locale: () => Locale }) {
  const desktop = isDesktopPlatform();
  const menu = () => activeMenu();

  const keyedItems = () =>
    (menu()?.items ?? []).map((item, idx) => ({
      key: item.id ?? `${item.type ?? "item"}-${idx}`,
      item,
    }));

  const desktopPosition = () => {
    const m = menu();
    const win = windowSize();
    const items = m?.items ?? [];
    const headerH = m?.title || m?.subtitle ? 36 : 0;
    const estH =
      headerH +
      16 +
      items.reduce((sum, it) => sum + (it.type === "separator" ? SEP_ESTIMATE_H : ROW_ESTIMATE_H), 0);
    const rawX = m?.anchor?.x ?? Math.round((win.width - DESKTOP_MENU_W) / 2);
    const rawY = m?.anchor?.y ?? Math.round((win.height - estH) / 2);
    const left = Math.max(EDGE_MARGIN, Math.min(rawX, Math.max(EDGE_MARGIN, win.width - DESKTOP_MENU_W - EDGE_MARGIN)));
    const top = Math.max(EDGE_MARGIN, Math.min(rawY, Math.max(EDGE_MARGIN, win.height - estH - EDGE_MARGIN)));
    return { left, top };
  };

  const triggerItem = (item: Extract<ActionMenuItem, { type?: "item" }>) => {
    if (item.disabled) return;
    closeActionMenu();
    item.onSelect();
  };

  return (
    <If when={Boolean(menu())}>
      <If
        when={desktop}
        else={
          <MenuLayer class="absolute inset-0 justify-end">
            <View
              role="button"
              focusable={false}
              accessibilityLabel={tr(props.locale(), "common.cancel")}
              class="absolute inset-0 bg-black/40"
              onPress={closeActionMenu}
            />
            <View
              role="dialog"
              focusable={false}
              accessible={false}
              accessibilityLabel={menu()?.title ?? tr(props.locale(), "chatExtra.messageActions")}
              class="w-full rounded-t-3xl bg-card border-t border-border px-3 pt-2.5 flex-col gap-1.5 shadow-2xl"
              style={{ paddingBottom: Math.max(safeArea().bottom, 16) }}
              onPress={() => {}}
            >
              <View
                class="flex-col"
                onPanEnd={(e) => {
                  if (!isSwipeDownDismiss(e)) return;
                  closeActionMenu();
                }}
              >
                <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center mb-1" />
                <If when={Boolean(menu()?.title) || Boolean(menu()?.subtitle)}>
                  <View class="px-2 pb-1 flex-col gap-0.5">
                    <If when={Boolean(menu()?.title)}>
                      <Text class="text-xs font-medium text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {menu()?.title ?? ""}
                      </Text>
                    </If>
                    <If when={Boolean(menu()?.subtitle)}>
                      <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {menu()?.subtitle ?? ""}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
              <Scroll class="max-h-72">
                <View class="flex-col gap-1.5">
                  <Each of={keyedItems()} key={(entry) => entry.key}>
                    {(entry) => {
                      const it = () => entry().item;
                      return (
                        <If
                          when={it().type === "separator"}
                          else={(() => {
                            const row = () => it() as Extract<ActionMenuItem, { type?: "item" }>;
                            return (
                              <View
                                role="button"
                                accessibilityLabel={[row().label, row().note].filter(Boolean).join(", ")}
                                accessibilityState={{ selected: row().checked, disabled: row().disabled }}
                                class={`min-h-11 px-3.5 py-2.5 rounded-xl flex-row items-center justify-between gap-2 transition-colors ${
                                  row().disabled
                                    ? "opacity-45 bg-secondary/50"
                                    : row().destructive
                                      ? "bg-destructive/10 active:opacity-80"
                                      : "bg-secondary active:bg-muted"
                                }`}
                                onPress={() => triggerItem(row())}
                              >
                                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                                  <If when={Boolean(row().icon)}>
                                    <Icon
                                      name={row().icon!}
                                      size={15}
                                      tone={row().destructive ? "destructive" : "muted"}
                                    />
                                  </If>
                                  <View class="flex-1 min-w-0 flex-col gap-0.5">
                                    <Text
                                      class={`text-sm font-medium ${
                                        row().destructive ? "text-destructive" : "text-foreground"
                                      }`}
                                      style={{ numberOfLines: 2 }}
                                    >
                                      {row().label}
                                    </Text>
                                    <If when={Boolean(row().note)}>
                                      <Text class="text-xs text-muted-foreground">{row().note ?? ""}</Text>
                                    </If>
                                  </View>
                                </View>
                                <If when={Boolean(row().checked)}>
                                  <Text class="text-xs font-semibold text-accent">✓</Text>
                                </If>
                              </View>
                            );
                          })()}
                        >
                          <View class="h-px bg-border/70 my-0.5" />
                        </If>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
              <View
                role="button"
                class="min-h-11 mt-1 px-3.5 py-2.5 rounded-xl bg-background border border-border items-center justify-center active:bg-muted"
                onPress={closeActionMenu}
              >
                <Text class="text-sm font-medium text-muted-foreground">
                  {tr(props.locale(), "common.cancel")}
                </Text>
              </View>
            </View>
          </MenuLayer>
        }
      >
        <MenuLayer class="absolute inset-0">
          <View
            role="button"
            focusable={false}
            accessibilityLabel={tr(props.locale(), "a11y.dismissMenu")}
            class="absolute inset-0 bg-transparent"
            onPress={closeActionMenu}
          />
          <View
            role="menu"
            focusable={false}
            accessible={false}
            accessibilityLabel={menu()?.title ?? tr(props.locale(), "chatExtra.messageActions")}
            class="absolute w-56 rounded-2xl bg-popover/85 border border-border/80 shadow-xl p-1.5 flex-col gap-0.5"
            style={{ ...GLASS_POPOVER_STYLE, ...desktopPosition() }}
            onPress={() => {}}
          >
            <If when={Boolean(menu()?.title)}>
              <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground" style={{ numberOfLines: 1 }}>
                {menu()?.title ?? ""}
              </Text>
            </If>
            <Each of={keyedItems()} key={(entry) => entry.key}>
              {(entry) => {
                const it = () => entry().item;
                return (
                  <If
                    when={it().type === "separator"}
                    else={(() => {
                      const row = () => it() as Extract<ActionMenuItem, { type?: "item" }>;
                      return (
                        <View
                          role="button"
                          accessibilityLabel={row().label}
                          class={`px-2.5 py-1.5 rounded-xl flex-row items-center justify-between gap-2 transition-colors ${
                            row().disabled
                              ? "opacity-40"
                              : row().destructive
                                ? "hover:bg-destructive/10 active:bg-destructive/15"
                                : "hover:bg-muted/80 active:bg-muted"
                          }`}
                          onPress={() => triggerItem(row())}
                        >
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <If when={Boolean(row().icon)}>
                              <Icon
                                name={row().icon!}
                                size={13}
                                tone={row().destructive ? "destructive" : "muted"}
                              />
                            </If>
                            <Text
                              class={`text-xs font-medium ${
                                row().destructive ? "text-destructive" : "text-foreground"
                              }`}
                              style={{ numberOfLines: 1 }}
                            >
                              {row().label}
                            </Text>
                          </View>
                          <If when={Boolean(row().checked)}>
                            <Text class="text-xs font-semibold text-accent">✓</Text>
                          </If>
                        </View>
                      );
                    })()}
                  >
                    <View class="h-px bg-border/75 my-1 mx-1" />
                  </If>
                );
              }}
            </Each>
          </View>
        </MenuLayer>
      </If>
    </If>
  );
}

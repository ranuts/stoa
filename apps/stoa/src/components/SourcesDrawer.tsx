import { safeArea, Scroll, Text, View } from "nsh";
import { Link } from "nsh/base";
import { tr, type Locale } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { Icon } from "./Icon";
import { isSwipeDownDismiss, Z_LAYER } from "./ui/layers";

export interface SourceLinkItem {
  title: string;
  url: string;
}

export interface SourcesDrawerProps {
  open: () => boolean;
  locale: () => Locale;
  sources: () => SourceLinkItem[];
  onClose: () => void;
}

export function SourcesDrawer(props: SourcesDrawerProps) {
  const desktop = isDesktopPlatform();

  const renderLinks = () => (
    <Scroll class="flex-1" contentClass="px-2 pt-1 pb-4">
      <View class="flex-col gap-1">
        <Each of={props.sources()} key={(s, idx) => `${idx}:${s.url}`}>
          {(src, idx) => {
            const host = () => {
              try {
                return new URL(src().url).hostname.replace(/^www\./, "");
              } catch {
                return "web";
              }
            };
            return (
              <Link
                href={src().url || null}
                class={`px-2.5 py-2.5 rounded-xl flex-col gap-1 transition-colors ${
                  desktop ? "hover:bg-sidebar-accent" : "hover:bg-muted/70"
                }`}
              >
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-muted-foreground">
                    {idx() + 1}. {host()}
                  </Text>
                  <Text class="text-xs text-muted-foreground">↗</Text>
                </View>
                <Text
                  class={`text-xs leading-5 ${
                    desktop ? "text-sidebar-foreground" : "text-foreground"
                  }`}
                  style={{ numberOfLines: 2 }}
                >
                  {src().title}
                </Text>
              </Link>
            );
          }}
        </Each>
      </View>
    </Scroll>
  );

  if (!desktop) {
    return (
      <If when={props.open()}>
        <View class="absolute inset-0 justify-end" style={{ zIndex: Z_LAYER.SHEET }}>
          <View
            role="button"
            focusable={false}
            accessibilityLabel={tr(props.locale(), "common.close")}
            class="absolute inset-0 bg-black/35"
            onPress={props.onClose}
          />
          <View
            focusable={false}
            accessible={false}
            class="w-full h-3/4 rounded-t-2xl bg-card border-t border-border px-3 pt-2.5 flex-col gap-2"
            style={{ paddingBottom: Math.max(safeArea().bottom, 16) }}
            onPress={() => {}}
          >
            <View
              class="flex-col gap-1"
              onPanEnd={(e) => {
                if (!isSwipeDownDismiss(e)) return;
                props.onClose();
              }}
            >
              <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center" />
              <View class="px-2 py-1 flex-row items-center justify-between">
                <View class="flex-row items-center gap-2">
                  <Icon name="book-open" size={14} tone="muted" />
                  <Text class="text-sm font-medium text-foreground">
                    {tr(props.locale(), "tools.sourcesCount", {
                      count: props.sources().length,
                    })}
                  </Text>
                </View>
                <View
                  role="button"
                  accessibilityLabel={tr(props.locale(), "a11y.closeSources")}
                  class="w-9 h-9 rounded-lg items-center justify-center hover:bg-muted active:scale-95"
                  onPress={props.onClose}
                >
                  <Text class="text-sm text-muted-foreground">×</Text>
                </View>
              </View>
            </View>
            {renderLinks()}
          </View>
        </View>
      </If>
    );
  }

  return (
    <View
      class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
        props.open() ? "w-72 opacity-100" : "w-0 opacity-0"
      }`}
    >
      <View class="w-72 shrink-0 bg-sidebar border-l border-sidebar-border flex-col">
        <View class="px-4 pt-2.5 pb-1.5">
          <View class="h-8 flex-row items-center justify-between">
            <View class="flex-row items-center gap-2">
              <Icon name="book-open" size={13} tone="muted" />
              <Text class="text-sm font-medium text-sidebar-foreground">
                {tr(props.locale(), "tools.sourcesCount", {
                  count: props.sources().length,
                })}
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel={tr(props.locale(), "a11y.closeSources")}
              class="w-7 h-7 -mr-1.5 rounded-lg items-center justify-center hover:bg-sidebar-accent transition-colors"
              onPress={props.onClose}
            >
              <Text class="text-sm text-muted-foreground">×</Text>
            </View>
          </View>
        </View>
        {renderLinks()}
      </View>
    </View>
  );
}

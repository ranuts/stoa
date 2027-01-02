import { Scroll, Text, View } from "nsh";
import { Link } from "nsh/base";
import { tr, type Locale } from "../i18n";
import { detectPlatform, isDesktopPlatform } from "../platform";
import { Icon } from "./Icon";
import { BottomSheet } from "./ui/BottomSheet";
import { GLASS_PILL_STYLE, glassClusterClass, glassDockCardClass, titleBarInsets } from "./ui/glass";
import { Z_LAYER } from "./ui/layers";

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
                  desktop ? "hover:bg-sidebar-accent" : "min-h-11 justify-center hover:bg-muted/70"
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
      <BottomSheet
        open={props.open}
        onClose={props.onClose}
        closeLabel={tr(props.locale(), "common.close")}
        titleLabel={() => tr(props.locale(), "tools.sourcesCount", { count: props.sources().length })}
        zIndex={Z_LAYER.SHEET}
        sheetClass="w-full h-3/4 rounded-t-3xl bg-card border-t border-border px-3 pt-2.5 flex-col gap-2"
        header={
          <View class="px-2 py-1 flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Icon name="book-open" size={14} tone="muted" />
              <Text class="text-sm font-medium text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                {tr(props.locale(), "tools.sourcesCount", {
                  count: props.sources().length,
                })}
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel={tr(props.locale(), "a11y.closeSources")}
              class="shrink-0 w-11 h-11 rounded-lg items-center justify-center hover:bg-muted active:scale-95"
              onPress={props.onClose}
            >
              <Text class="text-base text-muted-foreground">×</Text>
            </View>
          </View>
        }
      >
        {renderLinks()}
      </BottomSheet>
    );
  }

  const mac = detectPlatform() === "macos";

  return (
    <View
      class={`overflow-hidden flex-row transition-all duration-200 ease-out ${
        mac ? "bg-transparent" : "bg-sidebar"
      } ${props.open() ? (mac ? "w-72 opacity-100 pr-2 pb-1" : "w-72 opacity-100") : "w-0 opacity-0"}`}
    >
      <View class="w-full shrink-0 flex-col">
        <View
          desktop={{ windowDrag: true }}
          class={`h-11 flex-row items-center justify-between gap-2 ${
            mac ? "pl-1" : "pl-3 border-l border-border"
          }`}
          style={{ paddingRight: Math.max(mac ? 2 : 8, titleBarInsets().right) }}
        >
          <View class="flex-row items-center gap-2 min-w-0">
            <Icon name="book-open" size={13} tone="muted" />
            <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {tr(props.locale(), "tools.sourcesCount", {
                count: props.sources().length,
              })}
            </Text>
          </View>
          <View
            role="button"
            accessibilityLabel={tr(props.locale(), "a11y.closeSources")}
            class={`w-7 h-7 rounded-xl items-center justify-center hover:bg-background/45 dark:hover:bg-white/10 active:scale-95 transition-colors shrink-0 ${glassClusterClass()}`}
            style={mac ? GLASS_PILL_STYLE : undefined}
            onPress={props.onClose}
          >
            <Text class="text-sm text-muted-foreground">×</Text>
          </View>
        </View>
        <View class={`flex-1 min-h-0 flex-col ${glassDockCardClass()}`}>
          {renderLinks()}
        </View>
      </View>
    </View>
  );
}

import { Scroll, Text, View } from "nsh";
import { Link } from "nsh/base";
import { tr, type Locale } from "../i18n";
import { Icon } from "./Icon";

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
              accessibilityLabel="Close sources"
              class="w-7 h-7 -mr-1.5 rounded-lg items-center justify-center hover:bg-sidebar-accent transition-colors"
              onPress={props.onClose}
            >
              <Text class="text-sm text-muted-foreground">×</Text>
            </View>
          </View>
        </View>
        <Scroll class="flex-1" contentClass="px-2 pt-1 pb-4">
          <View class="flex-col gap-1">
            <Each of={props.sources()} key={(s) => s.url}>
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
                    class="px-2 py-2.5 rounded-xl hover:bg-sidebar-accent flex-col gap-1 transition-colors"
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs text-muted-foreground">
                        {idx() + 1}. {host()}
                      </Text>
                      <Text class="text-xs text-muted-foreground">↗</Text>
                    </View>
                    <Text
                      class="text-xs text-sidebar-foreground leading-5"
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
      </View>
    </View>
  );
}

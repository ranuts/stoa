import { Text, View } from "nsh";
import type { Locale } from "../i18n";
import { Icon } from "./Icon";

export type WebSetupDecision = "connect-chrome" | "open-settings" | "local-only";

export interface PendingWebSetupState {
  query: string;
  resolve: (decision: WebSetupDecision) => void;
}

export interface WebSetupModalProps {
  locale: () => Locale;
  pending: () => PendingWebSetupState | null;
}

export function WebSetupModal(props: WebSetupModalProps) {
  const zh = () => props.locale() === "zh";

  return (
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        role="button"
        focusable={false}
        accessibilityLabel="Dismiss web search setup"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
        onPress={() => props.pending()?.resolve("local-only")}
      />
      <View class="w-[460px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
        <View class="flex-row items-center gap-2">
          <Icon name="plug" size={16} tone="accent" />
          <Text class="text-[15px] font-medium text-foreground">
            {zh() ? "配置官方联网通道" : "Connect Official Web Channel"}
          </Text>
        </View>

        <Text class="text-[13px] leading-[20px] text-muted-foreground">
          {zh()
            ? `当前问题「${props.pending()?.query ?? ""}」需要实时全网检索。Stoa 仅使用官方本地 Chrome (DevTools MCP) 或你配置的 MCP 通道，不使用不稳定的网页爬虫。`
            : `"${props.pending()?.query ?? ""}" requires live web search. Stoa uses official Local Chrome (DevTools MCP) or your configured MCP servers rather than unstable scrapers.`}
        </Text>

        <View class="p-3 rounded-[12px] bg-secondary border border-border">
          <Text class="text-[12px] leading-[18px] text-muted-foreground">
            {zh()
              ? "若暂不配置，Stoa 将自动关闭联网开关，后续仅在本地离线运行与回答。"
              : "If you prefer not to connect now, Stoa will switch to Local-Only mode and answer offline without web requests."}
          </Text>
        </View>

        <View class="flex-row justify-end gap-2 pt-1">
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("local-only")}
          >
            <Text class="text-[12px] text-foreground">
              {zh() ? "仅本地运行" : "Local-Only"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-muted border border-border hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("open-settings")}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {zh() ? "去设置配置" : "Open Settings"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-primary hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("connect-chrome")}
          >
            <Text class="text-[12px] font-medium text-primary-foreground">
              {zh() ? "一键连接 Chrome" : "Connect Chrome"}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

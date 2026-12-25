import { Text, View } from "nsh";
import { detectCloudProvider } from "../../cloud-presets";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { FailoverCandidate } from "../../provider-pool";
import type { CloudConfig } from "../../types";

export interface FailoverChainCardProps {
  locale: () => Locale;
  configuredProviderCount: () => number;
  cloudConfig: () => CloudConfig;
  cloudProviderUrls: () => Record<string, string>;
  failoverChain: () => FailoverCandidate[];
  onMoveFailoverProvider: (providerId: string, delta: -1 | 1) => void;
}

export function FailoverChainCard(props: FailoverChainCardProps) {
  const L = (key: I18nKey, vars?: Record<string, string | number>) =>
    tr(props.locale(), key, vars);

  return (
    <If when={props.configuredProviderCount() >= 1}>
      <View class="rounded-xl bg-card border border-border/80 p-3.5 flex-col gap-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs font-medium text-foreground">
            {props.configuredProviderCount() >= 2
              ? L("models.failoverPoolActive", { count: props.configuredProviderCount() })
              : L("models.failoverSingleHint")}
          </Text>
          <Text class="text-xs text-muted-foreground">429 / 5xx Auto-Failover</Text>
        </View>
        <View class="flex-col gap-1.5">
          <View class="px-2.5 py-1.5 rounded-lg bg-accent/10 border border-accent/25 flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Text class="text-xs font-semibold text-accent">{L("models.primaryBadge")}</Text>
              <Text class="text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls())?.label ?? "Cloud"}
                {props.cloudConfig().model ? ` · ${props.cloudConfig().model}` : ""}
              </Text>
            </View>
          </View>
          <Each of={props.failoverChain()} key={(c) => c.providerId}>
            {(cand, cIdx) => (
              <View class="px-2.5 py-1.5 rounded-lg bg-secondary/70 border border-border/60 flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Text class="text-xs font-medium text-muted-foreground">
                    #{cIdx() + 1}
                  </Text>
                  <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                    {cand().label} · {cand().model}
                  </Text>
                </View>
                <View class="flex-row items-center gap-1">
                  <If when={cIdx() > 0}>
                    <View
                      role="button"
                      accessibilityLabel="Move failover up"
                      class="px-1.5 py-0.5 rounded bg-card border border-border hover:bg-muted/80"
                      onPress={() => props.onMoveFailoverProvider(cand().providerId, -1)}
                    >
                      <Text class="text-xs text-muted-foreground">↑</Text>
                    </View>
                  </If>
                  <If when={cIdx() < props.failoverChain().length - 1}>
                    <View
                      role="button"
                      accessibilityLabel="Move failover down"
                      class="px-1.5 py-0.5 rounded bg-card border border-border hover:bg-muted/80"
                      onPress={() => props.onMoveFailoverProvider(cand().providerId, 1)}
                    >
                      <Text class="text-xs text-muted-foreground">↓</Text>
                    </View>
                  </If>
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
    </If>
  );
}

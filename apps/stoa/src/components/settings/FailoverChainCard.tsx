import { cleanup, effect, signal, Text, View } from "nsh";
import { detectCloudProvider } from "../../inference/cloud-presets";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isMobilePlatform } from "../../platform";
import { friendlyModelName } from "../../inference/model-names";
import {
  getProviderHealth,
  providerHealthVersion,
  resetProviderCooldown,
  type FailoverCandidate,
} from "../../inference/provider-pool";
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
  const nowTick = signal(Date.now());
  effect(() => {
    providerHealthVersion();
    const anyCooling = props
      .failoverChain()
      .some((c) => getProviderHealth(c.providerId).cooldownUntil > Date.now());
    if (!anyCooling) return;
    nowTick.set(Date.now());
    const timer = setInterval(() => nowTick.set(Date.now()), 1000);
    cleanup(() => clearInterval(timer));
  });
  const primaryLabel = () => {
    const p = detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls());
    if (!p) return L("common.cloud");
    return props.locale() === "zh" && p.labelZh ? p.labelZh : p.label;
  };

  return (
    <If when={props.configuredProviderCount() >= 1}>
      <View class="rounded-2xl bg-secondary p-3.5 flex-col gap-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="flex-1 min-w-0 text-xs font-medium text-foreground">
            {props.configuredProviderCount() >= 2
              ? L("models.failoverPoolActive", { count: props.configuredProviderCount() })
              : L("models.failoverSingleHint")}
          </Text>
          <Text class="shrink-0 text-xs text-muted-foreground">{L("models.failoverAutoTag")}</Text>
        </View>
        <View class="flex-col gap-1.5">
          <View class="px-2.5 py-1.5 rounded-lg bg-accent/10 border border-accent/25 flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Text class="text-xs font-semibold text-accent dark:text-foreground">{L("models.primaryBadge")}</Text>
              <Text class="shrink min-w-0 text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {primaryLabel()}
                {props.cloudConfig().model ? ` · ${friendlyModelName(props.cloudConfig().model)}` : ""}
              </Text>
            </View>
          </View>
          <Each of={props.failoverChain()} key={(c) => c.providerId}>
            {(cand, cIdx) => {
              const cooldownSec = () => {
                providerHealthVersion();
                const st = getProviderHealth(cand().providerId);
                return st.cooldownUntil > nowTick()
                  ? Math.ceil((st.cooldownUntil - nowTick()) / 1000)
                  : 0;
              };
              const lastLat = () => {
                providerHealthVersion();
                return getProviderHealth(cand().providerId).lastLatencyMs;
              };
              return (
                <View class="px-2.5 py-1.5 rounded-lg bg-background flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        cooldownSec() > 0 ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                    />
                    <Text class="text-xs font-medium text-muted-foreground">
                      #{cIdx() + 1}
                    </Text>
                    <Text class="text-xs text-foreground flex-1" style={{ numberOfLines: 1 }}>
                      {cand().label} · {friendlyModelName(cand().model)}
                    </Text>
                    <If when={cooldownSec() > 0}>
                      <View
                        role="button"
                        class={`${isMobilePlatform() ? "min-h-11 px-3 justify-center" : "px-1.5 py-0.5"} rounded bg-amber-500/15 active:opacity-80 shrink-0`}
                        onPress={() => resetProviderCooldown(cand().providerId)}
                      >
                        <Text class="text-xs font-medium text-amber-800 dark:text-amber-400">
                          {L("models.cooldownReset", { sec: cooldownSec() })}
                        </Text>
                      </View>
                    </If>
                    <If when={cooldownSec() === 0 && Boolean(lastLat())}>
                      <Text class="text-xs text-muted-foreground shrink-0">
                        {Math.round(lastLat()!)}ms
                      </Text>
                    </If>
                  </View>
                  <View class="flex-row items-center gap-1 shrink-0">
                    <If when={cIdx() > 0}>
                      <View
                        role="button"
                        accessibilityLabel={L("a11y.moveFailoverUp")}
                        class={`${isMobilePlatform() ? "w-11 h-11 items-center justify-center" : "px-1.5 py-0.5"} rounded bg-background border border-border/80 hover:bg-muted/80`}
                        onPress={() => props.onMoveFailoverProvider(cand().providerId, -1)}
                      >
                        <Text class="text-xs text-muted-foreground">↑</Text>
                      </View>
                    </If>
                    <If when={cIdx() < props.failoverChain().length - 1}>
                      <View
                        role="button"
                        accessibilityLabel={L("a11y.moveFailoverDown")}
                        class={`${isMobilePlatform() ? "w-11 h-11 items-center justify-center" : "px-1.5 py-0.5"} rounded bg-background border border-border/80 hover:bg-muted/80`}
                        onPress={() => props.onMoveFailoverProvider(cand().providerId, 1)}
                      >
                        <Text class="text-xs text-muted-foreground">↓</Text>
                      </View>
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </If>
  );
}

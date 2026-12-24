import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey } from "../../i18n";
import {
  CTX_LABELS,
  FormRow,
  SectionLabel,
  SPEC_LABELS,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

export function AdvancedTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-3.5 pb-4">
      <Text class="text-[15px] font-semibold text-foreground">{L("advanced.title")}</Text>

      {/* Section 1: Engine & Memory */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.sectionEngine")} />
        <View class="rounded-xl bg-card border border-border/80">
          <If when={props.isMac}>
            <FormRow
              label={L("advanced.inferenceBackend")}
              value={props.engineBackend()}
              active={props.engineBackend() === "mlx"}
              onPress={props.onToggleBackend}
            />
          </If>
          <FormRow
            label={L("advanced.contextKv")}
            desc={L("advanced.contextKvDesc")}
            value={CTX_LABELS[props.contextMode()]}
            active={props.contextMode() !== "16k"}
            onPress={props.onCycleContextMode}
          />
          <FormRow
            label={L("advanced.specDecode")}
            desc={L("advanced.specDecodeDesc")}
            value={SPEC_LABELS[props.specMode()]}
            active
            onPress={props.onCycleSpecMode}
          />
          <SwitchRow
            label={L("advanced.moeOffload")}
            desc={L("advanced.moeOffloadDesc")}
            checked={props.cpuMoeOffload()}
            onToggle={props.onToggleCpuMoe}
          />
          <FormRow
            label={L("settings.idleUnloadLabel")}
            desc={L("settings.idleUnloadDesc")}
            value={
              props.idleUnloadMins() === 0
                ? L("common.off")
                : L("settings.idleUnloadMins", { mins: props.idleUnloadMins() })
            }
            active={props.idleUnloadMins() > 0}
            last
            onPress={props.onCycleIdleUnload}
          />
        </View>
      </View>

      {/* Section 2: Intelligence & Tools */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.sectionIntelligence")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SwitchRow
            label={L("advanced.autoRoute")}
            checked={props.autoRoute()}
            onToggle={props.onToggleAutoRoute}
          />
          <SwitchRow
            label={L("advanced.localRag")}
            checked={props.localRag()}
            onToggle={props.onToggleLocalRag}
          />
          <SwitchRow
            label={L("advanced.localTools")}
            checked={props.toolsEnabled()}
            last
            onToggle={props.onToggleTools}
          />
        </View>
      </View>

      {/* Section 3: On-Demand Modes */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.onDemandHeader")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SwitchRow
            label={L("advanced.ecoMode")}
            desc={L("advanced.ecoModeDesc")}
            checked={props.ecoMode()}
            onToggle={props.onToggleEcoMode}
          />
          <SwitchRow
            label={L("advanced.strictJson")}
            desc={L("advanced.strictJsonDesc")}
            checked={props.strictJson()}
            last
            onToggle={props.onToggleStrictJson}
          />
        </View>
      </View>

      {/* Section 4: KV Snapshots & Local Endpoint */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.sectionKvPort")} />
        <View class="flex-row gap-2">
          <View
            role="button"
            class="flex-1 py-2 rounded-xl bg-card border border-border/80 hover:bg-muted/70 active:scale-[0.98] items-center transition-all duration-150"
            onPress={props.onSaveKvSlot}
          >
            <Text class="text-[12px] font-medium text-foreground">{props.t().saveKv}</Text>
          </View>
          <View
            role="button"
            class="flex-1 py-2 rounded-xl bg-card border border-border/80 hover:bg-muted/70 active:scale-[0.98] items-center transition-all duration-150"
            onPress={props.onRestoreKvSlot}
          >
            <Text class="text-[12px] font-medium text-foreground">{props.t().loadKv}</Text>
          </View>
        </View>

        <View class="rounded-xl bg-card border border-border/80 p-3.5 mt-1">
          <Text class="text-[11px] text-muted-foreground mb-1.5">{props.t().localServerUrl}</Text>
          <Input
            class="w-full px-3 py-1.5 rounded-lg bg-background border border-border/80 text-[12px] text-foreground"
            value={props.baseUrl()}
            onChange={(e) => props.onBaseUrlChange(e.value)}
          />
        </View>
      </View>
    </View>
  );
}

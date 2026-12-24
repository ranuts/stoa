import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey } from "../../i18n";
import { CTX_LABELS, FormRow, SPEC_LABELS, SwitchRow, type SettingsModalProps } from "./shared";

export function AdvancedTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-4">
      <Text class="text-[15px] font-semibold text-foreground">{L("advanced.title")}</Text>

      <View class="rounded-xl bg-card border border-border">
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

      <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
        {L("advanced.onDemandHeader")}
      </Text>
      <View class="rounded-xl bg-card border border-border">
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

      <View class="flex-row gap-2">
        <View
          role="button"
          class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
          onPress={props.onSaveKvSlot}
        >
          <Text class="text-[11.5px] font-medium text-foreground">{props.t().saveKv}</Text>
        </View>
        <View
          role="button"
          class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
          onPress={props.onRestoreKvSlot}
        >
          <Text class="text-[11.5px] font-medium text-foreground">{props.t().loadKv}</Text>
        </View>
      </View>

      <View class="rounded-xl bg-card border border-border p-4">
        <Text class="text-[11px] text-muted-foreground mb-1.5">{props.t().localServerUrl}</Text>
        <Input
          class="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
          value={props.baseUrl()}
          onChange={(e) => props.onBaseUrlChange(e.value)}
        />
      </View>
    </View>
  );
}

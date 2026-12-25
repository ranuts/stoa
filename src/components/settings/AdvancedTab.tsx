import { Clipboard, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { wiredLimitCommand } from "../../fit";
import { tr, type I18nKey } from "../../i18n";
import {
  detectRuntimeEnvironment,
  inspectRuntimeDependencies,
  installRuntimeDependencies,
  type RuntimeDepId,
  type RuntimeDepStatus,
  type RuntimeEnvironment,
} from "../../runtime-installer";
import {
  CTX_LABELS,
  FormRow,
  SectionLabel,
  SegmentedRow,
  SettingsPageHeader,
  SPEC_LABELS,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

export function AdvancedTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const runtimeEnv = signal<RuntimeEnvironment | null>(null);
  const runtimeDeps = signal<RuntimeDepStatus[]>([]);
  const installingDep = signal<string | null>(null);
  const installDetail = signal<string>("");
  const proTuningOpen = signal(false);

  const refreshRuntime = () => {
    if (!props.desktop) return;
    void Promise.all([detectRuntimeEnvironment(), inspectRuntimeDependencies()]).then(
      ([env, deps]) => {
        runtimeEnv.set(env);
        runtimeDeps.set(deps);
      },
    );
  };

  effect(() => {
    refreshRuntime();
  });

  const runInstall = async (ids: RuntimeDepId[]) => {
    if (installingDep() || ids.length === 0) return;
    installingDep.set(ids[0]);
    installDetail.set("");
    try {
      const res = await installRuntimeDependencies(ids, (ev) => {
        installingDep.set(ev.id);
        installDetail.set(ev.detail ? `${ev.id}: ${ev.phase} (${ev.detail})` : `${ev.id}: ${ev.phase}`);
      });
      refreshRuntime();
      if (res.failed.length === 0) {
        props.onNotice?.(L("runtime.doneNotice", { count: res.installed.length }));
      } else {
        props.onNotice?.(
          L("runtime.partialNotice", {
            ok: res.installed.length,
            fail: res.failed.length,
            error: res.failed[0]?.error ?? "",
          }),
        );
      }
    } finally {
      installingDep.set(null);
      installDetail.set("");
    }
  };

  const depLabel = (id: RuntimeDepId): string => {
    if (id === "llama-server") return L("runtime.depLlama");
    if (id === "ffmpeg") return L("runtime.depFfmpeg");
    if (id === "whisper-cli") return L("runtime.depWhisperCli");
    return L("runtime.depWhisperModel");
  };

  const missingIds = (): RuntimeDepId[] =>
    runtimeDeps()
      .filter((d) => !d.installed)
      .map((d) => d.id);

  return (
    <View class="flex-col gap-5 pb-4">
      <SettingsPageHeader
        title={L("settings.tabRuntime")}
        subtitle={L("settings.runtimeSubtitle")}
      />

      {/* Section 0: Cross-Platform On-Demand Runtime Dependencies */}
      <If when={props.desktop}>
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between">
            <SectionLabel title={L("runtime.sectionTitle")} />
            <If when={Boolean(runtimeEnv())}>
              <Text class="text-xs text-muted-foreground">{runtimeEnv()?.label ?? ""}</Text>
            </If>
          </View>
          <View class="rounded-xl bg-card border border-border/80 p-3 flex-col gap-2.5">
            <Each of={runtimeDeps()} key={(d) => d.id}>
              {(dep) => (
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class="w-2 h-2 rounded-full"
                      style={{
                        backgroundColor: dep().installed ? "#28a948" : "#8a8a94",
                      }}
                    />
                    <View class="flex-col flex-1 min-w-0">
                      <Text class="text-xs font-medium text-foreground">
                        {depLabel(dep().id)}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {dep().installed
                          ? `${L("runtime.ready")} · ${dep().source}`
                          : `${L("runtime.missing")} · ${dep().sizeHint}`}
                      </Text>
                    </View>
                  </View>
                  <If when={!dep().installed}>
                    <View
                      role="button"
                      class="px-2.5 py-1 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                      onPress={() => void runInstall([dep().id])}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {installingDep() === dep().id ? L("runtime.installing") : L("runtime.install")}
                      </Text>
                    </View>
                  </If>
                </View>
              )}
            </Each>

            <If when={Boolean(installDetail())}>
              <Text class="text-xs text-accent">{installDetail()}</Text>
            </If>

            <View class="flex-row items-center justify-end gap-2 pt-1 border-t border-border/60">
              <View
                role="button"
                class="px-2.5 py-1 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                onPress={refreshRuntime}
              >
                <Text class="text-xs font-medium text-muted-foreground">{L("runtime.recheck")}</Text>
              </View>
              <If when={missingIds().length > 0}>
                <View
                  role="button"
                  class="px-3 py-1 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
                  onPress={() => void runInstall(missingIds())}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {installingDep() ? L("runtime.installing") : L("runtime.installAll")}
                  </Text>
                </View>
              </If>
            </View>
          </View>
        </View>
      </If>

      {/* Section 1: Engine & Memory */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.sectionEngine")} />
        <View class="rounded-xl bg-card border border-border/80">
          <If when={props.isMac}>
            <SegmentedRow
              label={L("advanced.inferenceBackend")}
              value={props.engineBackend}
              options={[
                { id: "llama.cpp", label: "llama.cpp" },
                { id: "mlx", label: "Apple MLX" },
              ]}
              onChange={(next) => {
                if (next !== props.engineBackend()) props.onToggleBackend();
              }}
            />
          </If>
          <FormRow
            label={L("advanced.contextKv")}
            desc={L("advanced.contextKvDesc")}
            value={CTX_LABELS[props.contextMode()]}
            active={props.contextMode() !== "16k"}
            last
            onPress={props.onCycleContextMode}
          />
        </View>
      </View>

      {/* Progressive Disclosure: Pro / Low-Level Tuning, Eco/JSON Modes & KV Snapshots */}
      <View class="flex-col gap-1.5">
        <View class="rounded-xl bg-card border border-border/80 overflow-hidden">
          <View
            role="button"
            class="px-4 py-3 flex-row items-center justify-between gap-3 hover:bg-muted/40 active:opacity-80 transition-colors"
            onPress={() => proTuningOpen.update((v) => !v)}
          >
            <View class="flex-1 min-w-0">
              <Text class="text-[13px] font-medium text-foreground">
                {props.locale() === "zh" ? "高级引擎调优与 KV 快照" : "Advanced Engine Tuning & KV Snapshots"}
              </Text>
              <Text class="text-[11.5px] text-muted-foreground mt-0.5">
                {SPEC_LABELS[props.specMode()]}
                {props.ecoMode() ? " · Eco ON" : ""}
                {props.strictJson() ? " · JSON ON" : ""}
                {props.cpuMoeOffload() ? " · MoE Offload" : ""}
              </Text>
            </View>
            <View class="px-2.5 py-1 rounded-[7px] bg-secondary border border-border/70">
              <Text class="text-[11px] font-medium text-foreground">
                {proTuningOpen()
                  ? props.locale() === "zh" ? "收起" : "Hide"
                  : props.locale() === "zh" ? "展开" : "Configure"}
              </Text>
            </View>
          </View>

          <If when={proTuningOpen()}>
            <View class="border-t border-border/60 flex-col">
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
              <If when={props.isMac}>
                <FormRow
                  label={L("models.wiredLimitLabel")}
                  value={L("models.copyCmd")}
                  onPress={() => {
                    void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() => {
                      props.onNotice(L("models.copiedWiredLimit"));
                    });
                  }}
                />
              </If>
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

              <View class="px-4 py-3 border-t border-border/60 flex-col gap-2.5 bg-secondary/25">
                <View class="flex-row gap-2">
                  <View
                    role="button"
                    class="flex-1 py-2 rounded-lg bg-card border border-border/80 hover:bg-muted/70 active:scale-[0.98] items-center transition-all duration-150"
                    onPress={props.onSaveKvSlot}
                  >
                    <Text class="text-[12px] font-medium text-foreground">{props.t().saveKv}</Text>
                  </View>
                  <View
                    role="button"
                    class="flex-1 py-2 rounded-lg bg-card border border-border/80 hover:bg-muted/70 active:scale-[0.98] items-center transition-all duration-150"
                    onPress={props.onRestoreKvSlot}
                  >
                    <Text class="text-[12px] font-medium text-foreground">{props.t().loadKv}</Text>
                  </View>
                </View>

                <View>
                  <Text class="text-[11px] text-muted-foreground mb-1">{props.t().localServerUrl}</Text>
                  <Input
                    class="w-full px-3 py-1.5 rounded-lg bg-background border border-border/80 text-[12px] text-foreground"
                    value={props.baseUrl()}
                    onChange={(e) => props.onBaseUrlChange(e.value)}
                  />
                </View>

                <If when={Boolean(props.engineLog())}>
                  <View class="rounded-lg bg-secondary/70 border border-border/70 px-3 py-2 flex-row items-center justify-between gap-2">
                    <Text class="text-[11px] text-muted-foreground flex-1" style={{ numberOfLines: 2 }}>
                      {props.engineLog()}
                    </Text>
                    <View
                      role="button"
                      class="px-2 py-1 rounded-md bg-card border border-border hover:bg-muted/80"
                      onPress={() => {
                        void Clipboard.writeText(props.engineLog()).then(() => {
                          props.onNotice(L("common.copied"));
                        });
                      }}
                    >
                      <Text class="text-[10.5px] font-medium text-foreground">{L("common.copy")}</Text>
                    </View>
                  </View>
                </If>
              </View>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

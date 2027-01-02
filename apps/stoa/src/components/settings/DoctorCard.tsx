import type { ShowNotice } from "../../notice-duration";
import { cleanup, Clipboard, effect, signal, Text, untracked, View } from "nsh";
import {
  formatDoctorReport,
  runEnvironmentDoctor,
  type DoctorReport,
  type DoctorSeverity,
} from "../../doctor";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { SectionLabel } from "./shared";

export interface DoctorCardProps {
  locale: () => Locale;
  workspaceDir?: () => string;
  onNotice?: ShowNotice;
}

/**
 * One-click local environment health diagnostics card (inspired by Kiteline's
 * `doctor`): inspects Gateway, permissions, runtime binaries, simulators, CLI
 * subscriptions, and active dev ports in one non-destructive pass.
 */
export function DoctorCard(props: DoctorCardProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const report = signal<DoctorReport | null>(null);
  const checking = signal(false);
  let disposed = false;
  let seq = 0;

  const runCheck = (loc: Locale) => {
    const mySeq = ++seq;
    checking.set(true);
    const ws = props.workspaceDir ? untracked(props.workspaceDir) : undefined;
    void runEnvironmentDoctor(loc, ws)
      .then((res) => {
        if (!disposed && mySeq === seq) report.set(res);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!disposed && mySeq === seq) checking.set(false);
      });
  };

  effect(() => {
    const loc = props.locale();
    disposed = false;
    untracked(() => runCheck(loc));
    cleanup(() => {
      disposed = true;
      seq += 1;
    });
  });

  const dotClass = (s: DoctorSeverity) =>
    s === "ok"
      ? "bg-emerald-500"
      : s === "warn"
        ? "bg-amber-500"
        : "bg-muted-foreground/40";

  return (
    <View class="flex-col gap-1.5">
      <View class="flex-row items-end justify-between pr-2">
        <SectionLabel id="doctor.sectionTitle" title={L("doctor.sectionTitle")} />
        <View class="flex-row items-center gap-1.5">
          <If when={Boolean(report())}>
            <View
              role="button"
              class="px-2 py-0.5 rounded-md hover:bg-muted/70 active:scale-95 transition-colors"
              onPress={() => {
                const r = report();
                if (!r) return;
                void Clipboard.writeText(formatDoctorReport(r)).then(() => {
                  props.onNotice?.(L("doctor.copiedReport"));
                });
              }}
            >
              <Text class="text-xs font-medium text-muted-foreground">{L("doctor.copyReport")}</Text>
            </View>
          </If>
          <View
            role="button"
            accessibilityState={{ disabled: checking() }}
            class="px-2 py-0.5 rounded-md hover:bg-muted/70 active:scale-95 transition-colors"
            onPress={() => runCheck(untracked(props.locale))}
          >
            <Text class="text-xs font-medium text-foreground">
              {checking() ? L("doctor.checking") : L("doctor.recheck")}
            </Text>
          </View>
        </View>
      </View>

      <View class="rounded-2xl bg-secondary overflow-hidden">
        <If
          when={Boolean(report()) && (report()?.checks.length ?? 0) > 0}
          else={
            <View class="px-4 py-3">
              <Text class="text-xs text-muted-foreground">{L("doctor.checking")}</Text>
            </View>
          }
        >
          <Each of={report()?.checks ?? []} key={(c) => c.id}>
            {(item, idx) => (
              <View
                class={`px-4 py-2.5 flex-row items-start gap-2.5 ${
                  idx() > 0 ? "border-t border-border/60" : ""
                }`}
              >
                <View class={`w-2 h-2 mt-1.5 rounded-full shrink-0 ${dotClass(item().status)}`} />
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <Text class="text-xs font-medium text-foreground">{item().label}</Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                    {item().detail}
                  </Text>
                </View>
              </View>
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}

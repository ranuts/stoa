import { cleanup, effect, signal, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import {
  checkSystemPermissions,
  openSystemPermissionSettings,
  type SystemPermissionStatus,
} from "../../harness/permissions";
import { SectionLabel } from "./shared";

export function PermissionsCard(props: { locale: () => Locale }) {
  const perms = signal<SystemPermissionStatus[]>([]);
  const permCheckState = signal<"idle" | "checking" | "done">("idle");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  const clearFeedbackTimer = () => {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
  };
  let permCheckSeq = 0;

  const runPermissionCheck = (withFeedback = false) => {
    const seq = ++permCheckSeq;
    clearFeedbackTimer();
    if (withFeedback) permCheckState.set("checking");
    void Promise.all([
      checkSystemPermissions(),
      withFeedback ? new Promise((r) => setTimeout(r, 260)) : Promise.resolve(),
    ]).then(([list]) => {
      if (seq !== permCheckSeq) return;
      perms.set(list);
      if (withFeedback) {
        permCheckState.set("done");
        feedbackTimer = setTimeout(() => {
          feedbackTimer = null;
          if (permCheckState() === "done") permCheckState.set("idle");
        }, 1400);
      }
    });
  };

  effect(() => {
    runPermissionCheck();
    cleanup(() => {
      permCheckSeq++;
      clearFeedbackTimer();
    });
  });

  const permTitle = (id: SystemPermissionStatus["id"]) =>
    id === "chrome_data"
      ? L("permissions.chromeDataTitle")
      : id === "files_folders"
        ? L("permissions.filesTitle")
        : id === "screen_recording"
          ? L("permissions.screenTitle")
          : id === "accessibility"
            ? L("permissions.accessibilityTitle")
            : L("permissions.automationTitle");

  const permDesc = (item: SystemPermissionStatus) =>
    item.id === "chrome_data"
      ? item.status === "denied" || item.status === "needs_setup"
        ? L("permissions.chromeDataDescAction")
        : L("permissions.chromeDataDesc")
      : item.id === "files_folders"
        ? L("permissions.filesDesc")
        : item.id === "screen_recording"
          ? L("permissions.screenDesc")
          : item.id === "accessibility"
            ? L("permissions.accessibilityDesc")
            : L("permissions.automationDesc");

  const permBadge = (status: SystemPermissionStatus["status"]) => {
    if (status === "granted") {
      return { text: L("permissions.granted"), dotClass: "bg-emerald-500", textClass: "text-emerald-700 dark:text-emerald-400" };
    }
    if (status === "denied") {
      return { text: L("permissions.denied"), dotClass: "bg-amber-500", textClass: "text-amber-700 dark:text-amber-400" };
    }
    if (status === "needs_setup") {
      return { text: L("permissions.needsSetup"), dotClass: "bg-amber-500", textClass: "text-amber-700 dark:text-amber-400" };
    }
    return { text: L("permissions.onDemand"), dotClass: "bg-muted-foreground/50", textClass: "text-muted-foreground" };
  };

  return (
    <If when={perms().length > 0}>
      <View class="flex-col gap-1.5">
        <View class="flex-row items-end justify-between pr-2">
          <SectionLabel id="permissions.title" title={L("permissions.title")} />
          <View
            role="button"
            class={`px-2 py-0.5 rounded-md active:scale-95 transition-all duration-150 ${
              permCheckState() === "done" ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={() => runPermissionCheck(true)}
          >
            <Text
              class={`text-xs font-medium ${
                permCheckState() === "done" ? "text-accent dark:text-foreground" : "text-muted-foreground"
              }`}
            >
              {permCheckState() === "checking"
                ? L("permissions.checking")
                : permCheckState() === "done"
                  ? L("permissions.checked")
                  : L("permissions.recheck")}
            </Text>
          </View>
        </View>
        <View class="rounded-2xl bg-secondary overflow-hidden">
          <Each of={perms()} key={(p) => p.id}>
            {(item, idx) => {
              const badge = () => permBadge(item().status);
              return (
                <View
                  class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
                    idx() > 0 ? "border-t border-border/70" : ""
                  }`}
                >
                  <View class="flex-1 min-w-0 flex-col gap-0.5">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-sm font-medium text-foreground">
                        {permTitle(item().id)}
                      </Text>
                      <If when={item().status !== "granted"}>
                        <View class="flex-row items-center gap-1 px-1.5 py-0.5 rounded-md bg-secondary">
                          <View
                            class={`w-1.5 h-1.5 rounded-full ${badge().dotClass}`}
                          />
                          <Text class="text-xs font-medium text-muted-foreground">
                            {badge().text}
                          </Text>
                        </View>
                      </If>
                    </View>
                    <Text class="text-xs text-muted-foreground">{permDesc(item())}</Text>
                  </View>
                  <If
                    when={item().status === "granted"}
                    else={
                      <View
                        role="button"
                        class={`px-2.5 py-1.5 rounded-lg active:scale-95 transition-all ${
                          item().status === "denied" || item().status === "needs_setup"
                            ? "bg-primary hover:opacity-90"
                            : "hover:bg-muted/70"
                        }`}
                        onPress={() => void openSystemPermissionSettings(item().settingsUrl)}
                      >
                        <Text
                          class={`text-xs font-medium ${
                            item().status === "denied" || item().status === "needs_setup"
                              ? "text-primary-foreground"
                              : "text-muted-foreground"
                          }`}
                        >
                          {item().status === "denied" || item().status === "needs_setup"
                            ? L("permissions.openSettings")
                            : L("permissions.manageSettings")}
                        </Text>
                      </View>
                    }
                  >
                    <View
                      role="button"
                      class="px-2 py-1 rounded-md hover:bg-muted/60 flex-row items-center gap-1.5 transition-colors"
                      onPress={() => void openSystemPermissionSettings(item().settingsUrl)}
                    >
                      <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <Text class="text-xs font-medium text-muted-foreground">
                        {L("permissions.granted")}
                      </Text>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </If>
  );
}

import { Clipboard, Scroll, Text, View, signal } from "nsh";
import { hasUndoableBackup, isTooLargeToUndo, undoFileWrite } from "../harness/hitl";
import { tr, type I18nKey, type Locale } from "../i18n";
import { getMonoFontFamily } from "../theme";
import type { ToolCallRecord } from "../types";
import { Icon, type IconName } from "./Icon";

/** The icon, verb and object a tool call is shown with. */
export function describeToolCall(
  tc: ToolCallRecord,
  locale: Locale,
): { icon: IconName; verb: string; summary: string } {
  const L = (k: I18nKey) => tr(locale, k);
  let parsed: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(tc.args || "{}");
    if (raw && typeof raw === "object") parsed = raw as Record<string, unknown>;
  } catch {
    // non-JSON fallback
  }
  const str = (k: string) => (typeof parsed[k] === "string" ? String(parsed[k]).trim() : "");
  const shortPath = (p: string) => {
    const parts = p.split(/[/\\]/).filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
  };

  switch (tc.name) {
    case "web_search":
      return { icon: "search", verb: L("tools.webSearch"), summary: str("query") };
    case "fetch_url":
      return {
        icon: "book-open",
        verb: L("tools.fetchUrl"),
        summary: str("url").replace(/^https?:\/\//i, ""),
      };
    case "read_text_file":
      return { icon: "book-open", verb: L("tools.readFile"), summary: shortPath(str("path")) };
    case "write_text_file":
      return { icon: "pen-line", verb: L("tools.writeFile"), summary: shortPath(str("path")) };
    case "edit_file":
      return { icon: "pen-line", verb: L("tools.editFile"), summary: shortPath(str("path")) };
    case "list_directory":
      return { icon: "folder", verb: L("tools.listDir"), summary: shortPath(str("path") || ".") };
    case "run_shell":
      return { icon: "terminal", verb: L("tools.runShell"), summary: str("command") };
    case "calculate":
      return { icon: "sparkles", verb: L("tools.calculate"), summary: str("expression") };
    case "get_system_info":
      return { icon: "cpu", verb: L("tools.systemInfo"), summary: "" };
    case "read_clipboard":
      return { icon: "copy", verb: L("tools.readClipboard"), summary: "" };
    case "read_chrome_tab":
      return { icon: "book-open", verb: L("tools.readChromeTab"), summary: "" };
    case "open_app_or_url":
      return { icon: "plug", verb: L("tools.openTarget"), summary: str("target") };
    case "update_plan":
      return { icon: "sliders", verb: L("tools.updatePlan"), summary: "" };
    case "local_rag":
      return { icon: "book-open", verb: L("tools.localRag"), summary: str("summary") };
    case "search_workspace":
      return { icon: "search", verb: L("tools.searchFiles"), summary: str("query") };
    case "glob_files":
      return { icon: "search", verb: L("tools.findFiles"), summary: str("pattern") };
    case "mask_secrets":
      return { icon: "sliders", verb: L("tools.maskSecrets"), summary: str("count") };
    default: {
      const cleanName = tc.name.replace(/^(?:chrome|mcp)__/, "").replace(/_/g, " ");
      const firstVal = Object.values(parsed).find((v) => typeof v === "string" && v.trim());
      return {
        icon: tc.name.startsWith("chrome__") || tc.name.startsWith("mcp__") ? "plug" : "terminal",
        verb: cleanName,
        summary: typeof firstVal === "string" ? firstVal.trim() : "",
      };
    }
  }
}

function summarizeToolGroup(tools: ToolCallRecord[], locale: Locale, running: boolean): string {
  const count = tools.length;
  const allWeb = tools.every((t) => t.name === "web_search" || t.name === "fetch_url");
  if (running) {
    return allWeb
      ? tr(locale, "tools.searchingWeb", { count })
      : tr(locale, "tools.runningTools", { count });
  }
  return allWeb
    ? tr(locale, "tools.searchedWeb", { count })
    : tr(locale, "tools.completedSteps", { count });
}

export interface ToolActivityTimelineProps {
  messageId: string;
  tools: () => ToolCallRecord[];
  locale: () => Locale;
  running: () => boolean;
  embedded?: boolean;
  onNotice: (msg: string) => void;
}

/**
 * Grouped collapsible activity timeline for assistant tool executions.
 * Automatically expanded while streaming and quietly collapsed once complete.
 */
export function ToolActivityTimeline(props: ToolActivityTimelineProps) {
  const groupOverride = signal<boolean | null>(null);
  const expandedTools = signal<Record<string, boolean>>({});
  const undoneTools = signal<Record<string, boolean>>({});

  const groupOpen = () => {
    if (props.embedded) return true;
    const ov = groupOverride();
    return ov !== null ? ov : props.running();
  };

  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  return (
    <View class={props.embedded ? "flex-col" : "mb-3 flex-col"}>
      <If when={!props.embedded}>
        <View
          role="button"
          class="self-start px-2.5 py-1 rounded-lg hover:bg-muted/60 active:scale-95 flex-row items-center gap-2 transition-all duration-150"
          onPress={() => groupOverride.set(!groupOpen())}
        >
          <View
            class={`w-1.5 h-1.5 rounded-full ${
              props.running() ? "bg-accent" : "bg-emerald-500/80"
            }`}
          />
          <Text class="text-xs font-medium text-muted-foreground">
            {summarizeToolGroup(props.tools(), props.locale(), props.running())}
          </Text>
          <Icon name={groupOpen() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
        </View>
      </If>

      <If when={groupOpen()}>
        <View
          class={
            props.embedded
              ? "ml-1.5 pl-3 border-l border-border/75 flex-col gap-1"
              : "mt-1.5 ml-2 pl-3 border-l border-border/80 flex-col gap-1"
          }
        >
          <Each of={props.tools()} key={(tc) => tc.id}>
            {(tc) => {
              const open = () => Boolean(expandedTools()[tc().id]);
              const desc = () => describeToolCall(tc(), props.locale());
              const statusTone = () => {
                const res = tc().result ?? "";
                if (!res && props.running()) return "running";
                if (/^(Error:|Tool .* timed out|\[Denied|\[Aborted)/i.test(res.trim())) return "error";
                return "done";
              };
              const formattedArgs = () => {
                const raw = (tc().args ?? "").trim();
                if (!raw || raw === "{}") return "";
                try {
                  const obj = JSON.parse(raw) as Record<string, unknown>;
                  if (tc().name === "run_shell" && typeof obj.command === "string") {
                    return `$ ${obj.command}`;
                  }
                  return JSON.stringify(obj, null, 2).slice(0, 600);
                } catch {
                  return raw.slice(0, 600);
                }
              };
              return (
                <View class="flex-col">
                  <View class="px-2 py-1 rounded-md hover:bg-muted/50 flex-row items-center justify-between gap-2 transition-colors">
                    <View
                      role="button"
                      class="flex-row items-center gap-2 flex-1 min-w-0"
                      onPress={() =>
                        expandedTools.update((prev) => ({
                          ...prev,
                          [tc().id]: !prev[tc().id],
                        }))
                      }
                    >
                      <View
                        class={`w-1.5 h-1.5 rounded-full ${
                          statusTone() === "error"
                            ? "bg-destructive"
                            : statusTone() === "running"
                              ? "bg-accent"
                              : "bg-emerald-500/80"
                        }`}
                      />
                      <Icon name={desc().icon} size={12} tone="muted" />
                      <Text class="text-xs font-medium text-foreground">{desc().verb}</Text>
                      <If when={Boolean(desc().summary)}>
                        <Text
                          class="text-xs text-muted-foreground flex-1"
                          style={{ numberOfLines: 1 }}
                        >
                          {desc().summary}
                        </Text>
                      </If>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <If when={isTooLargeToUndo(tc().id)}>
                        <Text class="text-xs text-muted-foreground">
                          {tr(props.locale(), "tools.tooLargeToUndo")}
                        </Text>
                      </If>
                      <If
                        when={
                          (tc().name === "write_text_file" || tc().name === "edit_file") &&
                          hasUndoableBackup(tc().id) &&
                          !undoneTools()[tc().id]
                        }
                      >
                        <View
                          role="button"
                          accessibilityLabel={tr(props.locale(), "a11y.undoFileWrite")}
                          class="px-2 py-0.5 rounded-md bg-card border border-border hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() => {
                            void undoFileWrite(tc().id).then((res) => {
                              if (res.ok) {
                                undoneTools.update((prev) => ({
                                  ...prev,
                                  [tc().id]: true,
                                }));
                              }
                              const loc = props.locale();
                              const msg =
                                res.code === "restored"
                                  ? tr(loc, "changes.undoRestored", { name: res.fileName ?? "" })
                                  : res.code === "removed"
                                    ? tr(loc, "changes.undoRemoved", { name: res.fileName ?? "" })
                                    : res.code === "changed"
                                      ? tr(loc, "changes.undoChanged")
                                      : res.code === "failed"
                                        ? tr(loc, "changes.undoFailed", { error: res.error ?? "" })
                                        : tr(loc, "changes.undoNoBackup");
                              props.onNotice(msg);
                            });
                          }}
                        >
                          <Text class="text-xs font-medium text-foreground">
                            {tr(props.locale(), "common.undo")}
                          </Text>
                        </View>
                      </If>
                      <View
                        role="button"
                        accessibilityLabel={tr(props.locale(), "a11y.toggleToolDetails")}
                        class="p-1"
                        onPress={() =>
                          expandedTools.update((prev) => ({
                            ...prev,
                            [tc().id]: !prev[tc().id],
                          }))
                        }
                      >
                        <Icon
                          name={open() ? "chevron-down" : "chevron-right"}
                          size={11}
                          tone="muted"
                        />
                      </View>
                    </View>
                  </View>
                  <If when={open()}>
                    <View class="mx-2 mb-1.5 mt-0.5 px-2.5 py-2 rounded-lg bg-secondary/70 border border-border/70 flex-col gap-2">
                      <If when={Boolean(formattedArgs())}>
                        <View class="flex-col gap-0.5">
                          <Text class="text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
                            {tr(props.locale(), "tools.inputLabel")}
                          </Text>
                          <Scroll class="max-h-40">
                            <Text
                              class="text-xs leading-4 text-foreground/85"
                              style={monoFont()}
                            >
                              {formattedArgs()}
                            </Text>
                          </Scroll>
                        </View>
                      </If>
                      <View class="flex-col gap-0.5">
                        <View class="flex-row items-center justify-between">
                          <Text class="text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
                            {tr(props.locale(), "tools.outputLabel")}
                          </Text>
                          <If when={Boolean(tc().result)}>
                            <View
                              role="button"
                              class="px-1.5 py-0.5 rounded hover:bg-muted/80"
                              onPress={() => {
                                void Clipboard.writeText(tc().result ?? "").then(() => {
                                  props.onNotice(tr(props.locale(), "common.copied"));
                                });
                              }}
                            >
                              <Text class="text-xs text-muted-foreground">
                                {tr(props.locale(), "common.copy")}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Scroll class="max-h-48">
                          <Text
                            class="text-xs leading-4 text-muted-foreground"
                            style={monoFont()}
                          >
                            {(tc().result ?? "").slice(0, 1200) || "…"}
                            {(tc().result?.length ?? 0) > 1200
                              ? `\n… (${(tc().result?.length ?? 0) - 1200} chars truncated)`
                              : ""}
                          </Text>
                        </Scroll>
                      </View>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

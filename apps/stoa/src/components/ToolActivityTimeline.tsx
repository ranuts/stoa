import type { ShowNotice } from "../notice-duration";
import { Clipboard, Scroll, Text, View, computed, signal } from "nsh";
import { hasUndoableBackup, isTooLargeToUndo, undoFileWrite } from "../harness/hitl";
import { getToolDescriptor } from "../harness/tools/registry";
import { isExternalTool, toolDisplayName } from "../harness/tools/schema";
import { tr, type I18nKey, type Locale } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { getMonoFontFamily } from "../theme";
import type { ToolCallRecord } from "../types";
import { Icon, type IconName } from "./Icon";

interface StepName {
  icon: IconName;
  verbKey: I18nKey;
  /** The argument that says most about the step, where it is not one of the usual ones. */
  argKey?: string;
}

const STEP_NAMES: Array<[names: string, shown: StepName]> = [
  ["read readfile viewfile view", { icon: "book-open", verbKey: "tools.readFile" }],
  ["write writefile writetofile createfile", { icon: "pen-line", verbKey: "tools.writeFile" }],
  [
    "edit multiedit editfile notebookedit replace replacefilecontent multireplacefilecontent applypatch",
    { icon: "pen-line", verbKey: "tools.editFile" },
  ],
  ["delete deletefile", { icon: "pen-line", verbKey: "tools.deleteFile" }],
  ["move movefile", { icon: "pen-line", verbKey: "tools.moveFile" }],
  ["ls listdir listdirectory listfiles", { icon: "book-open", verbKey: "tools.listDir" }],
  ["glob findfiles findbyname", { icon: "search", verbKey: "tools.findFiles", argKey: "pattern" }],
  [
    "grep grepsearch search searchfiles searchfilecontent codebasesearch",
    { icon: "search", verbKey: "tools.searchFiles", argKey: "pattern" },
  ],
  [
    "bash shell execute execcommand runcommand runshellcommand commandexecution",
    { icon: "terminal", verbKey: "tools.runShell" },
  ],
  ["bashoutput taskoutput commandstatus", { icon: "terminal", verbKey: "tools.commandOutput" }],
  ["killshell killbash taskstop", { icon: "terminal", verbKey: "tools.stopCommand" }],
  ["websearch googlewebsearch searchweb", { icon: "search", verbKey: "tools.webSearch" }],
  ["webfetch fetch readurlcontent", { icon: "book-open", verbKey: "tools.fetchUrl" }],
  ["todowrite taskcreate taskupdate", { icon: "sliders", verbKey: "tools.updatePlan" }],
  ["exitplanmode", { icon: "sliders", verbKey: "tools.showPlan" }],
  ["task agent", { icon: "git-branch", verbKey: "tools.subtask", argKey: "description" }],
  ["skill activateskill", { icon: "sparkles", verbKey: "tools.useSkill" }],
  ["toolsearch", { icon: "plug", verbKey: "tools.findTools" }],
  ["askuser askuserquestion", { icon: "sparkles", verbKey: "tools.askUser", argKey: "question" }],
  ["publishartifact", { icon: "sparkles", verbKey: "tools.publishArtifact", argKey: "title" }],
  ["think", { icon: "sparkles", verbKey: "tools.think" }],
  ["tool other", { icon: "terminal", verbKey: "tools.anyTool" }],
];

/**
 * What the built-in tools of the subscription programs (Claude Code, Codex, Gemini, Antigravity) are
 * called here, by their name without case and separators. They only share a name with a step of
 * Stoa's own, not its permissions, so they have no descriptor in the registry.
 */
const STEP_NAME_OF = new Map(
  STEP_NAMES.flatMap(([names, shown]) => names.split(" ").map((name) => [name, shown] as const)),
);

/** The icon, verb and object a tool call is shown with; the key is null for a name of the program's own. */
export function describeToolCall(
  tc: ToolCallRecord,
  locale: Locale,
): { icon: IconName; verb: string; summary: string; verbKey: I18nKey | null } {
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

  const desc = getToolDescriptor(tc.name)?.display;
  if (desc) {
    let rawVal = desc.argKey ? str(desc.argKey) || desc.defaultArg || "" : "";
    if (!rawVal && tc.name === "sim__launch_app") {
      rawVal = str("url") || shortPath(str("appPath"));
    } else if (!rawVal && tc.name === "sim__tap" && typeof parsed.x === "number" && typeof parsed.y === "number") {
      rawVal = `(${Math.round(parsed.x * 100)}%, ${Math.round(parsed.y * 100)}%)`;
    }
    const summary = desc.shortPath
      ? shortPath(rawVal)
      : desc.stripProtocol
        ? rawVal.replace(/^https?:\/\//i, "")
        : rawVal;
    return { icon: desc.icon, verb: L(desc.verbKey), summary, verbKey: desc.verbKey };
  }
  const external = isExternalTool(tc.name);
  const known = external ? undefined : STEP_NAME_OF.get(tc.name.replace(/[ _-]/g, "").toLowerCase());
  const cleanName = isCommandTitle(tc.name)
    ? tc.name
    : (external ? toolDisplayName(tc.name) : tc.name).replace(/_/g, " ");
  const preferredKeys = [...(known?.argKey ? [known.argKey] : []), "file_path", "path", "command", "CommandLine", "query", "url", "summary"];
  let summary = "";
  for (const k of preferredKeys) {
    const val = str(k);
    if (val) {
      summary = k === "file_path" || k === "path" ? shortPath(val) : val;
      break;
    }
  }
  if (!summary) {
    const firstVal = Object.values(parsed).find((v) => typeof v === "string" && v.trim());
    summary = typeof firstVal === "string" ? firstVal.trim() : "";
  }
  return {
    icon: known?.icon ?? (external ? "plug" : "terminal"),
    verb: known ? L(known.verbKey) : cleanName,
    summary,
    verbKey: known?.verbKey ?? null,
  };
}

/** A subscription program names a step after the command it runs, which is shown exactly as it is. */
function isCommandTitle(name: string): boolean {
  return !getToolDescriptor(name) && !isExternalTool(name) && !/^[a-z][a-z0-9_]*$/i.test(name);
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
  onOpenSimulator?: () => void;
  onNotice: ShowNotice;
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
          class="self-start px-2.5 py-1 rounded-lg hover:bg-muted/60 active:scale-95 flex-row items-center gap-2 transition-colors"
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
              const desc = computed(() => describeToolCall(tc(), props.locale()));
              const statusTone = computed(() => {
                const explicit = tc().status;
                if (explicit === "error") return "error";
                if (explicit === "running") return props.running() ? "running" : "done";
                if (explicit === "done") return "done";
                const res = tc().result ?? "";
                if (!res && props.running()) return "running";
                if (/^(Error:|Tool .* timed out|\[Denied|\[Aborted)/i.test(res.trim())) return "error";
                return "done";
              });
              // Auto-expand failed tool calls until explicitly toggled; folds back automatically on recovery
              const open = computed(() => {
                const override = expandedTools()[tc().id];
                return override !== undefined ? override : statusTone() === "error";
              });
              const formattedArgs = computed(() => {
                const raw = (tc().args ?? "").trim();
                if (!raw || raw === "{}") return isCommandTitle(tc().name) ? tc().name : "";
                try {
                  const obj = JSON.parse(raw) as Record<string, unknown>;
                  if (tc().name === "run_shell" && typeof obj.command === "string") {
                    return `$ ${obj.command}`;
                  }
                  return JSON.stringify(obj, null, 2).slice(0, 600);
                } catch {
                  return raw.slice(0, 600);
                }
              });
              return (
                <View class="flex-col">
                  <View class={`px-2 ${isDesktopPlatform() ? "py-1" : "min-h-11 py-2"} rounded-md hover:bg-muted/50 flex-row items-center justify-between gap-2 transition-colors`}>
                    <View
                      role="button"
                      accessibilityLabel={`${desc().verb}${desc().summary ? ` ${desc().summary}` : ""} (${statusTone()})`}
                      accessibilityState={{ expanded: open() }}
                      class="flex-row items-center gap-2 flex-1 min-w-0"
                      onPress={() =>
                        expandedTools.update((prev) => ({
                          ...prev,
                          [tc().id]: !open(),
                        }))
                      }
                    >
                      <View
                        class={`shrink-0 w-1.5 h-1.5 rounded-full ${
                          statusTone() === "error"
                            ? "bg-destructive"
                            : statusTone() === "running"
                              ? "bg-accent"
                              : "bg-emerald-500/80"
                        }`}
                      />
                      <Icon name={desc().icon} size={12} tone="muted" />
                      <Text
                        class="text-xs font-medium text-foreground shrink min-w-0"
                        style={{ numberOfLines: 1 }}
                      >
                        {desc().verb}
                      </Text>
                      <If when={Boolean(desc().summary)}>
                        <Text
                          class="text-xs text-muted-foreground flex-1 min-w-0"
                          style={{ numberOfLines: 1 }}
                        >
                          {desc().summary}
                        </Text>
                      </If>
                    </View>
                    <View class="shrink-0 flex-row items-center gap-1.5">
                      <If when={tc().name.startsWith("sim__") && Boolean(props.onOpenSimulator)}>
                        <View
                          role="button"
                          accessibilityLabel={tr(props.locale(), "simulator.openPreview")}
                          class="px-2 py-0.5 rounded-md bg-card border border-border/80 hover:bg-muted active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() => props.onOpenSimulator?.()}
                        >
                          <Text class="text-xs font-medium text-foreground">
                            {tr(props.locale(), "simulator.openPreview")}
                          </Text>
                        </View>
                      </If>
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
                          class="px-2 py-1 rounded-md bg-card border border-border hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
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
                              props.onNotice(msg, !["restored", "removed"].includes(res.code));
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
                          <Text class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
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
                          <Text class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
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

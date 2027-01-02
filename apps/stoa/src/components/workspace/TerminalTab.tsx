import { spawn, type ChildProcess } from "process";
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { detectPlatform, safeHomedir, userProgramEnv } from "../../platform";
import { getMonoFontFamily } from "../../theme";
import { Icon } from "../Icon";

interface TerminalEntry {
  id: string;
  command: string;
  cwd: string;
  output: string;
  exitCode: number | null;
  startedAt: number;
  durationMs: number | null;
}

const MAX_ENTRIES = 30;
const MAX_OUTPUT_CHARS = 24_000;
/** Strips CSI, single-char ESC, and OSC (`\x1B]...\x07` or `\x1B]...\x1B\\`) terminal escapes. */
const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const QUICK_PRESETS =
  detectPlatform() === "windows"
    ? (["git status -sb", "bun test", "dir"] as const)
    : (["git status -sb", "bun test", "ls -la"] as const);

export function stripTerminalAnsi(raw: string): string {
  // Strip ANSI/OSC escapes and collapse carriage-return progress overwrites on a line
  const cleaned = raw.replace(ANSI_ESCAPE_RE, "");
  const crIdx = cleaned.lastIndexOf("\r");
  return crIdx >= 0 ? cleaned.slice(crIdx + 1) : cleaned;
}

function appendBounded(prev: string, chunk: string): string {
  const next = prev ? `${prev}\n${chunk}` : chunk;
  if (next.length <= MAX_OUTPUT_CHARS) return next;
  return `…\n${next.slice(next.length - MAX_OUTPUT_CHARS)}`;
}

export interface TerminalTabProps {
  locale: () => Locale;
  rootDir: () => string;
  onAskAi?: (prompt: string) => void;
}

/**
 * Integrated interactive workspace command terminal inside the Right Dock.
 * Streams live stdout/stderr via `/usr/bin/env sh -c` (or `cmd.exe /c` on Windows),
 * supports cancellation, command history, quick presets, and one-click "Ask Stoa".
 */
export function TerminalTab(props: TerminalTabProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const entries = signal<TerminalEntry[]>([]);
  const draft = signal("");
  const runningId = signal<string | null>(null);
  const history = signal<string[]>([]);
  const historyCursor = signal(-1);
  let activeChild: ChildProcess | null = null;
  let seq = 0;
  let runGen = 0;
  let disposed = false;
  let pendingChunks: string[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingEntryId: string | null = null;

  const flushPendingOutput = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingChunks.length === 0 || !pendingEntryId) return;
    const id = pendingEntryId;
    const merged = pendingChunks.join("\n");
    pendingChunks = [];
    entries.update((list) =>
      list.map((e) => (e.id === id ? { ...e, output: appendBounded(e.output, merged) } : e)),
    );
  };

  const stopRunning = () => {
    runGen++;
    flushPendingOutput();
    const child = activeChild;
    activeChild = null;
    if (child) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    const id = runningId();
    if (id) {
      runningId.set(null);
      entries.update((list) =>
        list.map((e) =>
          e.id === id && e.exitCode === null
            ? { ...e, exitCode: 130, durationMs: Date.now() - e.startedAt }
            : e,
        ),
      );
    }
  };

  cleanup(() => {
    disposed = true;
    stopRunning();
  });

  const runCommand = async (rawCmd: string) => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    if (activeChild || runningId() !== null) stopRunning();

    const myGen = ++runGen;
    const cwd = props.rootDir().trim() || safeHomedir();
    const id = `term-${Date.now()}-${++seq}`;
    const startedAt = Date.now();

    draft.set("");
    historyCursor.set(-1);
    history.update((h) => [cmd, ...h.filter((x) => x !== cmd)].slice(0, 40));
    entries.update((list) => [
      ...list.slice(-(MAX_ENTRIES - 1)),
      { id, command: cmd, cwd, output: "", exitCode: null, startedAt, durationMs: null },
    ]);
    runningId.set(id);

    const plat = detectPlatform();
    const envArgs = plat === "windows" ? [] : await userProgramEnv().catch(() => []);
    // Guard against rapid re-submit, stop, or unmount during async userProgramEnv()
    if (disposed || myGen !== runGen) return;

    let child: ChildProcess;
    try {
      child =
        plat === "windows"
          ? spawn("cmd.exe", ["/c", cmd], { cwd, lines: true })
          : spawn("/usr/bin/env", [...envArgs, "sh", "-c", cmd], { cwd, lines: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (runningId() === id) runningId.set(null);
      entries.update((list) =>
        list.map((e) =>
          e.id === id ? { ...e, output: msg, exitCode: 1, durationMs: Date.now() - startedAt } : e,
        ),
      );
      return;
    }

    if (disposed || myGen !== runGen) {
      try { child.kill(); } catch {}
      return;
    }
    activeChild = child;

    const pushLine = (line: string) => {
      const cleaned = stripTerminalAnsi(line);
      if (pendingEntryId && pendingEntryId !== id) flushPendingOutput();
      pendingEntryId = id;
      pendingChunks.push(cleaned);
      if (!flushTimer) {
        flushTimer = setTimeout(flushPendingOutput, 60);
      }
    };

    child.on("stdout", pushLine);
    child.on("stderr", pushLine);
    child.on("exit", (res) => {
      if (pendingEntryId === id) flushPendingOutput();
      if (activeChild === child) activeChild = null;
      if (runningId() === id) runningId.set(null);
      const exitCode =
        typeof res?.code === "number"
          ? res.code
          : res?.signal || res?.error
            ? 1
            : 0;
      entries.update((list) =>
        list.map((e) =>
          e.id === id
            ? { ...e, exitCode, durationMs: Date.now() - startedAt }
            : e,
        ),
      );
    });
  };

  const folderLabel = () => {
    const dir = props.rootDir().trim();
    return dir ? (dir.split(/[/\\]/).filter(Boolean).pop() ?? dir) : "~";
  };

  const monoStyle = () => (getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : undefined);

  return (
    <View class="flex-1 flex-col bg-card min-h-0">
      {/* Compact Workspace Toolbar + Presets */}
      <View class="px-3 py-2 border-b border-border/70 flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Icon name="terminal" size={13} tone="muted" />
          <Text class="text-xs font-medium text-foreground shrink min-w-0" style={{ numberOfLines: 1 }}>
            {folderLabel()}
          </Text>
          <If when={runningId() !== null}>
            <View class="px-1.5 py-0.5 rounded-full bg-accent/15 flex-row items-center gap-1 shrink-0">
              <View class="w-1.5 h-1.5 rounded-full bg-accent" />
              <Text class="text-xs font-medium text-accent dark:text-foreground">
                {L("terminalTab.running")}
              </Text>
            </View>
          </If>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <If when={entries().length > 0}>
            <View
              role="button"
              accessibilityLabel={L("terminalTab.clear")}
              class="h-6 px-2 rounded-md hover:bg-muted items-center justify-center active:scale-95 transition-all"
              onPress={() => entries.set([])}
            >
              <Text class="text-xs text-muted-foreground">{L("terminalTab.clear")}</Text>
            </View>
          </If>
        </View>
      </View>

      {/* Quick Command Presets Strip */}
      <View class="px-3 py-1.5 border-b border-border/50 flex-row items-center gap-1.5 flex-wrap">
        <Each of={QUICK_PRESETS} key={(p) => p}>
          {(preset) => (
            <View
              role="button"
              class="h-6 px-2 rounded-md bg-secondary/75 border border-border/60 hover:bg-muted items-center justify-center active:scale-95 transition-all"
              onPress={() => runCommand(preset())}
            >
              <Text class="text-xs text-foreground/85" style={monoStyle()}>
                {preset()}
              </Text>
            </View>
          )}
        </Each>
      </View>

      {/* Output Stream */}
      <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-3">
        <If
          when={entries().length > 0}
          else={
            <View class="py-10 px-4 items-center justify-center gap-2">
              <View class="w-9 h-9 rounded-xl bg-secondary border border-border/70 items-center justify-center">
                <Icon name="terminal" size={16} tone="muted" />
              </View>
              <Text class="text-xs text-muted-foreground text-center leading-5">
                {L("terminalTab.emptyHint")}
              </Text>
              <If when={!props.rootDir().trim()}>
                <Text class="text-xs text-muted-foreground/80 text-center">
                  {L("terminalTab.noWorkspace")}
                </Text>
              </If>
            </View>
          }
        >
          <Each of={entries()} key={(e) => e.id}>
            {(entry) => {
              const ok = () => entry().exitCode === 0;
              const failed = () => entry().exitCode !== null && entry().exitCode !== 0;
              return (
                <View class="rounded-xl border border-border/70 bg-secondary/40 overflow-hidden flex-col">
                  <View class="px-2.5 py-1.5 border-b border-border/50 flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <Text class="text-xs font-semibold text-accent shrink-0" style={monoStyle()}>
                        $
                      </Text>
                      <Text
                        class="text-xs font-medium text-foreground flex-1 min-w-0"
                        style={{ ...(monoStyle() ?? {}), numberOfLines: 1 }}
                      >
                        {entry().command}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5 shrink-0">
                      <If when={entry().durationMs !== null}>
                        <Text class="text-xs text-muted-foreground">
                          {`${((entry().durationMs ?? 0) / 1000).toFixed(1)}s`}
                        </Text>
                      </If>
                      <If when={entry().exitCode !== null}>
                        <View
                          class={`px-1.5 py-0.5 rounded text-xs ${
                            ok() ? "bg-emerald-500/15" : "bg-destructive/15"
                          }`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              ok() ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"
                            }`}
                          >
                            {ok()
                              ? L("terminalTab.exitOk")
                              : L("terminalTab.exitErr", { code: entry().exitCode ?? 1 })}
                          </Text>
                        </View>
                      </If>
                      <If when={Boolean(props.onAskAi) && (failed() || Boolean(entry().output.trim()))}>
                        <View
                          role="button"
                          tooltip={<Tooltip>{L("terminalTab.askAi")}</Tooltip>}
                          class="h-6 px-2 rounded-md bg-background border border-border/70 hover:bg-muted items-center justify-center active:scale-95"
                          onPress={() => {
                            const clipped = entry().output.trim().slice(-4000) || "(no output)";
                            props.onAskAi?.(
                              L("terminalTab.askAiPrompt", {
                                cmd: entry().command,
                                code: entry().exitCode ?? 0,
                                output: clipped,
                              }),
                            );
                          }}
                        >
                          <Text class="text-xs font-medium text-accent dark:text-foreground">
                            {L("terminalTab.askAi")}
                          </Text>
                        </View>
                      </If>
                    </View>
                  </View>
                  <If when={Boolean(entry().output)}>
                    <Scroll horizontal>
                      <View selectable class="p-2.5">
                        <Text class="text-xs leading-4 text-foreground/90" style={monoStyle()}>
                          {entry().output}
                        </Text>
                      </View>
                    </Scroll>
                  </If>
                </View>
              );
            }}
          </Each>
        </If>
      </Scroll>

      {/* Command Input Bar */}
      <View class="p-2.5 border-t border-border/70 bg-card flex-row items-center gap-1.5">
        <View class="flex-1 min-w-0 h-8 px-2.5 rounded-xl bg-secondary/75 border border-border/75 flex-row items-center gap-1.5">
          <Text class="text-xs font-semibold text-accent shrink-0" style={monoStyle()}>
            $
          </Text>
          <Input
            accessibilityLabel={L("terminalTab.placeholder")}
            class="flex-1 min-w-0 bg-transparent border-0 text-xs text-foreground placeholder:text-muted-foreground"
            style={monoStyle()}
            placeholder={L("terminalTab.placeholder")}
            value={draft()}
            onChange={(e) => draft.set(e.value)}
            onSubmit={() => runCommand(draft())}
            onKeyDown={(e) => {
              const hist = history();
              if (hist.length === 0) return;
              if (e.key === "ArrowUp") {
                const nextIdx = Math.min(hist.length - 1, historyCursor() + 1);
                historyCursor.set(nextIdx);
                draft.set(hist[nextIdx] ?? "");
              } else if (e.key === "ArrowDown") {
                const nextIdx = historyCursor() - 1;
                if (nextIdx < 0) {
                  historyCursor.set(-1);
                  draft.set("");
                } else {
                  historyCursor.set(nextIdx);
                  draft.set(hist[nextIdx] ?? "");
                }
              }
            }}
          />
        </View>
        <If
          when={runningId() !== null}
          else={
            <View
              role="button"
              class={`h-8 px-3 rounded-xl bg-primary items-center justify-center active:scale-95 transition-all ${
                draft().trim() ? "hover:opacity-90" : "opacity-50"
              }`}
              onPress={() => runCommand(draft())}
            >
              <Text class="text-xs font-medium text-primary-foreground">{L("terminalTab.run")}</Text>
            </View>
          }
        >
          <View
            role="button"
            class="h-8 px-3 rounded-xl bg-destructive hover:opacity-90 items-center justify-center active:scale-95 transition-all"
            onPress={stopRunning}
          >
            <Text class="text-xs font-medium text-destructive-foreground">{L("terminalTab.stop")}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

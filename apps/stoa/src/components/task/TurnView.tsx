import { wholeRequest } from "../../harness/rag";
import { cleanup, Clipboard, computed, effect, Image, keymap, signal, Text, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { stripLeakedToolCalls } from "../../harness/agent-runner";
import { commandInError } from "../../harness/error-help";
import { tr, type I18nKey, type Locale, type UiStrings } from "../../i18n";
import { friendlyModelName } from "../../inference/model-names";
import { saysHowItEnded } from "./ResultHeader";
import type { ProcessView } from "../../storage";
import { parseStreamingBlocksCached } from "../../stream-smooth";
import { simulatorDevices, simulatorFrame } from "../../simulator";
import type { TaskTurn } from "../../task-state";
import type { WorkActions } from "@stoa/core/protocol";
import type { CommitRequest } from "../../commit-request";
import type { ArtifactItem, ChatMessage } from "../../types";
import { Icon, type IconName } from "../Icon";
import { openActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { MOTION_SNAPPY_STYLE } from "../ui/Enter";
import { MarkdownBlocks } from "../MarkdownBlocks";
import { parseCompletedBlocksCached, type StreamingOverlay } from "../MessageList";
import { TurnProcessView } from "../TurnProcessView";
import { ChangedFiles } from "./ChangedFiles";
import { RunningSteps } from "./RunningSteps";

export interface TurnActions {
  onRegenerate: (msgId: string) => void;
  onEditAndBranch: (msgId: string, editedContent?: string) => void;
  onFork: (msgId: string) => void;
  onQuote: (text: string) => void;
  onSwitchVersion: (msgId: string, index: number) => void;
  onToggleSpeak: (msgId: string, text: string) => void;
  onContinue: () => void;
  onEnableWebAndRetry: (msgId: string) => void;
  onOpenModels: () => void;
  onOpenArtifact: (artifact: ArtifactItem) => void;
  onOpenSimulator?: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onToggleSources: (msgId: string, sources: NonNullable<ChatMessage["sources"]>) => void;
  onNotice: (msg: string) => void;
  /** Finds out what can be done with a reply's changes, for `workActions`. */
  onLookAtWork?: (msgId: string) => void;
  workActions?: (msgId: string) => WorkActions | null;
  onCommit?: (msgId: string, wanted: CommitRequest) => Promise<void>;
}

export interface TurnViewProps {
  t: () => UiStrings;
  locale: () => Locale;
  turn: () => TaskTurn;
  running: () => boolean;
  /** It is stopped at a question or an approval. */
  waiting?: () => boolean;
  /** The folder the conversation works in. */
  folder?: () => string;
  /** Going on is only possible from the newest reply. */
  isLast: () => boolean;
  /** Something else is generating, so nothing here can start a new reply. */
  busy: () => boolean;
  overlay: () => StreamingOverlay | null;
  speakingMsgId: () => string | null;
  processView: () => ProcessView;
  actions: TurnActions;
}

function QuietButton(props: {
  icon?: IconName;
  label: string;
  showLabel?: boolean;
  activeTone?: "emerald";
  onPress: (at?: { x: number; y: number }) => void;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      tooltip={props.showLabel ? undefined : <Tooltip>{props.label}</Tooltip>}
      class={`h-7 min-w-7 px-1.5 rounded-lg flex-row items-center justify-center gap-1.5 active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        props.activeTone === "emerald" ? "bg-emerald-500/10" : "hover:bg-muted"
      }`}
      style={MOTION_SNAPPY_STYLE}
      onPress={(e) => props.onPress(e.pagePosition)}
    >
      <If when={props.activeTone === "emerald"} else={
        <If when={props.icon !== undefined}>
          <Icon name={props.icon ?? "copy"} size={13} tone="muted" />
        </If>
      }>
        <Text class="text-xs font-semibold text-emerald-600 dark:text-emerald-400">✓</Text>
      </If>
      <If when={props.icon === undefined && !props.showLabel && props.activeTone !== "emerald"}>
        <Text class="text-xs text-muted-foreground">···</Text>
      </If>
      <If when={props.showLabel}>
        <Text
          class={`text-xs ${
            props.activeTone === "emerald"
              ? "font-medium text-emerald-600 dark:text-emerald-400"
              : "text-muted-foreground"
          }`}
        >
          {props.label}
        </Text>
      </If>
    </View>
  );
}

function Hint(props: {
  text: string;
  action: string;
  disabled?: boolean;
  onPress: () => void;
  more?: () => Array<{ label: string; onPress: () => void }>;
}) {
  return (
    <View class="mt-4 self-start pl-3.5 pr-1.5 py-1.5 rounded-r-xl bg-secondary border-l-2 border-foreground/25 flex-row items-center gap-3">
      <Text class="py-1 text-xs text-muted-foreground">{props.text}</Text>
      <If when={!props.disabled}>
        <View
          role="button"
          class="h-7 px-2.5 rounded-lg bg-primary hover:opacity-90 items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onPress}
        >
          <Text class="text-xs font-medium text-primary-foreground">{props.action}</Text>
        </View>
        <Each of={props.more?.() ?? []} key={(m) => m.label}>
          {(m) => <QuietButton label={m().label} showLabel onPress={() => m().onPress()} />}
        </Each>
      </If>
    </View>
  );
}

const inlineEditorsOpen = signal(0);

/** True while any inline user-message editor in `TurnView` is open (blocks `ApprovalCard` `⌘↵`). */
export function isInlineEditing(): boolean {
  return inlineEditorsOpen() > 0;
}

export function TurnView(props: TurnViewProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const reply = computed(() => props.turn().reply);
  const user = computed(() => props.turn().user);
  const live = computed(() => {
    if (!props.running()) return null;
    const o = props.overlay();
    return o && o.msgId === reply()?.id ? o : null;
  });
  const error = computed(() => (props.running() ? undefined : reply()?.error));
  const content = computed(() => {
    const raw = live()?.content ?? stripLeakedToolCalls(reply()?.content ?? "");
    return error() && raw === `Error: ${error()}` ? "" : raw;
  });
  const reasoning = computed(() => live()?.reasoning ?? reply()?.reasoning ?? "");
  const blocks = computed(() =>
    live()
      ? parseStreamingBlocksCached(content(), `${reply()?.id ?? "turn"}:content`)
      : parseCompletedBlocksCached(reply()?.id ?? "", content()),
  );
  const settled = computed(() => !props.running() && Boolean(reply()));
  /** Whether the reply was written while it was on screen. */
  let wasRunning = props.running();
  effect(() => {
    if (props.running()) wasRunning = true;
  });
  const processToggled = signal<boolean | null>(null);
  const reasoningToggled = signal<boolean | null>(null);
  const reasoningOpen = () => reasoningToggled() ?? props.processView() === "open";
  const copied = signal(false);
  const userCopied = signal(false);
  const editDraft = signal<string | null>(null);
  let countedEditor = false;
  effect(() => {
    const active = editDraft() !== null;
    if (active && !countedEditor) {
      countedEditor = true;
      inlineEditorsOpen.update((n) => n + 1);
    } else if (!active && countedEditor) {
      countedEditor = false;
      inlineEditorsOpen.update((n) => Math.max(0, n - 1));
    }
  });
  cleanup(() => {
    if (countedEditor) {
      countedEditor = false;
      inlineEditorsOpen.update((n) => Math.max(0, n - 1));
    }
  });

  effect(() => {
    if (!copied()) return;
    const id = setTimeout(() => copied.set(false), 1600);
    cleanup(() => clearTimeout(id));
  });

  effect(() => {
    if (!userCopied()) return;
    const id = setTimeout(() => userCopied.set(false), 1600);
    cleanup(() => clearTimeout(id));
  });

  const versionCount = computed(() => reply()?.versions?.length ?? 0);
  const versionIndex = computed(() => reply()?.activeVersionIndex ?? versionCount() - 1);

  const saveEdit = () => {
    const next = editDraft()?.trim();
    const id = user()?.id;
    editDraft.set(null);
    if (next && id) props.actions.onEditAndBranch(id, next);
  };

  const startEdit = () => editDraft.set(wholeRequest(user()?.content ?? "", reply()?.supplements));
  const editChoice = computed(() => (user() ? [{ label: L("task.editRequest"), onPress: startEdit }] : []));
  /** Redoing an earlier reply happens in a copy, so that what followed it is kept. */
  const retryLabel = computed(() => L(props.isLast() ? "task.retry" : "task.redoInNew"));
  const fixCommand = computed(() => commandInError(error() ?? ""));
  const copyFixCommand = () => {
    const cmd = fixCommand()?.command;
    if (!cmd) return;
    void Clipboard.writeText(cmd).then(() => props.actions.onNotice(L("task.commandCopied", { cmd })));
  };
  const retry = () => props.actions.onRegenerate(reply()?.id ?? "");
  const canGoOn = computed(() => props.isLast() && Boolean(content() || reply()?.toolCalls?.length));

  // Intercept Escape before the global shortcut handler so Esc exits inline edit instead of aborting a run
  effect(() => {
    if (editDraft() === null) return;
    const off = keymap.bind(
      "escape",
      () => {
        editDraft.set(null);
      },
      { when: "always", overFocused: true },
    );
    cleanup(off);
  });

  const openMore = (at?: { x: number; y: number }) => {
    const r = reply();
    if (!r) return;
    const u = user();
    const items: ActionMenuItem[] = [
      {
        id: "speak",
        icon: "volume-2",
        label: L(props.speakingMsgId() === r.id ? "voice.stopSpeaking" : "voice.speak"),
        onSelect: () => props.actions.onToggleSpeak(r.id, content()),
      },
      {
        id: "quote",
        icon: "quote",
        label: L("chatExtra.quoteReply"),
        onSelect: () => props.actions.onQuote(content()),
      },
      { type: "separator", id: "sep-branch" },
      {
        id: "branch",
        icon: "git-branch",
        label: L("task.branch"),
        onSelect: () => props.actions.onFork(r.id),
      },
      ...(u
        ? [
            {
              id: "edit",
              icon: "pen-line" as IconName,
              label: L("task.editRequest"),
              disabled: props.busy(),
              onSelect: startEdit,
            },
          ]
        : []),
    ];
    openActionMenu({ items, anchor: at });
  };

  const versionSwitcher = () => (
    <If when={versionCount() > 1}>
      <QuietButton
        icon="chevron-left"
        label={L("a11y.previousVersion")}
        onPress={() =>
          props.actions.onSwitchVersion(
            reply()?.id ?? "",
            (versionIndex() - 1 + versionCount()) % versionCount(),
          )
        }
      />
      <Text class="text-xs text-muted-foreground">
        {L("task.versionOf", { n: versionIndex() + 1, total: versionCount() })}
      </Text>
      <QuietButton
        icon="chevron-right"
        label={L("a11y.nextVersion")}
        onPress={() =>
          props.actions.onSwitchVersion(reply()?.id ?? "", (versionIndex() + 1) % versionCount())
        }
      />
    </If>
  );

  return (
    <View class="flex-col">
      <If when={Boolean(user()?.images?.length)}>
        <View class="mb-3 flex-row flex-wrap justify-end gap-2">
          <Each of={user()?.images ?? []} key={(img) => img.id}>
            {(img) => <Image src={img().dataUrl} class="w-32 h-24 rounded-xl border border-border" />}
          </Each>
        </View>
      </If>
      <If when={editDraft() !== null}>
        <View class="mb-4 rounded-2xl bg-card border border-border p-3 flex-col gap-2">
          <Input
            autoFocus
            multiline
            class="min-h-16 max-h-40 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
            value={editDraft() ?? ""}
            onChange={(e) => editDraft.set(e.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") editDraft.set(null);
              if (e.key === "Enter" && (e.modifiers.platform || e.modifiers.control)) saveEdit();
            }}
          />
          <View class="flex-row justify-end gap-2">
            <QuietButton label={L("common.cancel")} showLabel onPress={() => editDraft.set(null)} />
            <View
              role="button"
              class="h-7 px-3 rounded-lg bg-primary items-center justify-center focus-visible:ring-2 focus-visible:ring-ring"
              onPress={saveEdit}
            >
              <Text class="text-xs font-medium text-primary-foreground">{props.t().saveAndBranch}</Text>
            </View>
          </View>
        </View>
      </If>
      <If when={Boolean(user()?.content) && editDraft() === null}>
        <View class="group mb-5 self-end max-w-lg flex-row items-center gap-1.5">
          <View class="shrink-0 flex-row items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
            <QuietButton
              icon="copy"
              activeTone={userCopied() ? "emerald" : undefined}
              label={userCopied() ? L("common.copied") : L("common.copy")}
              onPress={() => {
                const txt = user()?.content ?? "";
                if (!txt) return;
                void Clipboard.writeText(txt).then(() => userCopied.set(true));
              }}
            />
            <If when={!props.busy()}>
              <QuietButton
                icon="pen-line"
                label={L("task.editRequest")}
                onPress={startEdit}
              />
            </If>
          </View>
          <View selectable class="px-4 py-2.5 rounded-2xl bg-secondary border border-border/60">
            <Text class="text-sm leading-6 text-foreground">{user()?.content ?? ""}</Text>
          </View>
        </View>
      </If>

      <If when={props.running() && Boolean(reply())}>
        <View class="mb-4">
          <RunningSteps
            locale={props.locale}
            reply={() => reply() ?? { id: "", role: "assistant", content: "" }}
            reasoning={reasoning}
            written={() => content().length}
            waiting={props.waiting}
            processView={props.processView}
            toggled={processToggled}
            onToggle={(open) => processToggled.set(open)}
          />
        </View>
      </If>
      <If when={settled()}>
        <TurnProcessView
          messageId={reply()?.id ?? ""}
          reasoning={reasoning}
          tools={() => reply()?.toolCalls ?? []}
          plan={() => reply()?.plan ?? []}
          recalledMemories={() => reply()?.recalledMemories ?? []}
          ragExcerpts={() => reply()?.ragExcerpts ?? []}
          metrics={() => reply()?.metrics}
          interrupted={() => Boolean(reply()?.interrupted)}
          running={() => false}
          locale={props.locale}
          t={props.t}
          processView={props.processView}
          toggled={processToggled}
          onToggle={(open) => processToggled.set(open)}
          reasoningExpanded={reasoningOpen}
          onToggleReasoning={() => reasoningToggled.set(!reasoningOpen())}
          onOpenArtifact={props.actions.onOpenArtifact}
          onOpenSimulator={props.actions.onOpenSimulator}
          onCopied={props.actions.onNotice}
        />
      </If>

      <Each of={reply()?.supplements ?? []} key={(s) => s.id}>
        {(added) => (
          <View selectable class="mb-5 self-end max-w-lg px-4 py-2.5 rounded-2xl bg-secondary border border-border/60">
            <Text class="text-sm leading-6 text-foreground">{added().text}</Text>
          </View>
        )}
      </Each>

      <View selectable>
        <MarkdownBlocks
          t={props.t}
          locale={props.locale}
          blocks={blocks}
          isStreaming={props.running}
          onOpenArtifact={props.actions.onOpenArtifact}
          onOpenWorkspaceFile={props.actions.onOpenFile}
        />
      </View>

      {/* Placed below streamed prose (matching Mobile) so settling never shoves text downward */}
      <If when={settled()}>
        <View class="mt-3">
          <ChangedFiles
            locale={props.locale}
            reply={reply}
            folder={props.folder}
            isNew={wasRunning}
            onOpenFile={props.actions.onOpenFile}
            onNotice={props.actions.onNotice}
            request={() => props.turn().user?.content}
            onLook={() => props.actions.onLookAtWork?.(reply()?.id ?? "")}
            workActions={() => props.actions.workActions?.(reply()?.id ?? "") ?? null}
            onCommit={(wanted) => props.actions.onCommit?.(reply()?.id ?? "", wanted) ?? Promise.resolve()}
          />
        </View>
      </If>

      <If
        when={
          Boolean(props.actions.onOpenSimulator) &&
          (reply()?.toolCalls ?? []).some((tc) => tc.name.startsWith("sim__"))
        }
      >
        <View
          role="button"
          accessibilityLabel={L("simulator.cardTitle")}
          class="mt-4 h-14 px-3.5 rounded-xl bg-secondary/70 border border-border hover:bg-muted flex-row items-center justify-between gap-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
          onPress={() => props.actions.onOpenSimulator?.()}
        >
          <View class="relative w-7 h-7 rounded-lg bg-background border border-border items-center justify-center shrink-0">
            <Icon name="monitor" size={14} tone="foreground" />
            <If when={simulatorDevices().some((d) => d.state === "booted")}>
              <View class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 border border-card" />
            </If>
          </View>
          <View class="flex-1 min-w-0 flex-col">
            <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {simulatorFrame()?.deviceName ?? L("simulator.cardTitle")}
            </Text>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {L("simulator.cardSubtitle")}
            </Text>
          </View>
          <Text class="text-xs text-muted-foreground shrink-0">{L("task.preview")}</Text>
          <Icon name="chevron-right" size={13} tone="muted" />
        </View>
      </If>

      <Each of={reply()?.artifacts ?? []} key={(a) => a.id ?? `${a.title}:${a.lang}`}>
        {(art) => (
          <View
            role="button"
            class="mt-4 h-13 px-3.5 rounded-xl bg-secondary/70 border border-border hover:bg-muted flex-row items-center justify-between gap-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.actions.onOpenArtifact(art())}
          >
            <Text class="flex-1 min-w-0 text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {art().title}
            </Text>
            <Text class="text-xs text-muted-foreground">{L("task.preview")}</Text>
            <Icon name="chevron-right" size={13} tone="muted" />
          </View>
        )}
      </Each>

      <If when={Boolean(error())}>
        <View class="mt-1 px-4 py-3 rounded-r-xl bg-secondary border-l-2 border-destructive flex-col gap-2">
          <View class="flex-col gap-0.5" selectable>
            <If when={!saysHowItEnded(reply())}>
              <Text class="text-sm font-medium text-foreground">{L("task.failed")}</Text>
            </If>
            <Text class="text-xs leading-5 text-muted-foreground">{error() ?? ""}</Text>
          </View>
          <If when={!props.busy()}>
            <View class="flex-row flex-wrap items-center gap-2">
              <View
                role="button"
                class="h-8 px-3 rounded-lg bg-primary hover:opacity-90 items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={retry}
              >
                <Text class="text-xs font-medium text-primary-foreground">{retryLabel()}</Text>
              </View>
              <If when={fixCommand() !== null}>
                <QuietButton
                  label={L(fixCommand()?.kind === "install" ? "models.cliCopyInstall" : "models.cliCopyLogin")}
                  showLabel
                  onPress={copyFixCommand}
                />
              </If>
              <If when={reply()?.errorFix === "settings"}>
                <QuietButton label={L("palette.actionModels")} showLabel onPress={props.actions.onOpenModels} />
              </If>
              <Each of={editChoice()} key={(m) => m.label}>
                {(m) => <QuietButton label={m().label} showLabel onPress={() => m().onPress()} />}
              </Each>
            </View>
          </If>
        </View>
      </If>
      <If when={settled() && !error() && (Boolean(reply()?.interrupted) || !content())}>
        <Hint
          text={L("task.stopped")}
          action={canGoOn() ? L("process.continueReply") : retryLabel()}
          disabled={props.busy()}
          onPress={() => (canGoOn() ? props.actions.onContinue() : retry())}
          more={() => [...(canGoOn() ? [{ label: retryLabel(), onPress: retry }] : []), ...editChoice()]}
        />
      </If>
      <If when={settled() && Boolean(reply()?.truncated)}>
        <Hint
          text={L("process.truncatedHint")}
          action={L("process.continueReply")}
          disabled={props.busy()}
          onPress={props.actions.onContinue}
        />
      </If>
      <If when={settled() && Boolean(reply()?.suggestWebSearchRetry)}>
        <Hint
          text={L("process.enableWebRetryHint")}
          action={L("process.enableWebAndRetry")}
          disabled={props.busy()}
          onPress={() => props.actions.onEnableWebAndRetry(reply()?.id ?? "")}
        />
      </If>

      <If when={settled() && Boolean(reply()?.routeReason)}>
        <Text class="mt-3 text-xs text-muted-foreground">
          {[friendlyModelName(reply()?.modelName ?? ""), reply()?.routeReason ?? ""].filter(Boolean).join(" · ")}
        </Text>
      </If>
      <If when={settled() && Boolean(content())}>
        <View
          class={`mt-3 -ml-1.5 flex-row flex-wrap items-center gap-0.5 transition-opacity duration-150 ${
            props.isLast() || copied() ? "opacity-100" : "opacity-55 hover:opacity-100"
          }`}
        >
          <QuietButton
            icon="copy"
            showLabel={copied()}
            activeTone={copied() ? "emerald" : undefined}
            label={copied() ? L("common.copied") : L("task.copyResult")}
            onPress={() => {
              void Clipboard.writeText(content()).then(() => copied.set(true));
            }}
          />
          <If when={!props.busy()}>
            <QuietButton
              icon="rotate-ccw"
              label={L(props.isLast() ? "task.redo" : "task.redoInNew")}
              onPress={retry}
            />
          </If>
          <If when={props.speakingMsgId() === reply()?.id}>
            <QuietButton
              icon="square"
              showLabel
              label={L("voice.stopSpeaking")}
              onPress={() => props.actions.onToggleSpeak(reply()?.id ?? "", content())}
            />
          </If>
          <If when={Boolean(reply()?.sources?.length)}>
            <QuietButton
              icon="book-open"
              showLabel
              label={`${L("task.sources")} ${reply()?.sources?.length ?? 0}`}
              onPress={() => props.actions.onToggleSources(reply()?.id ?? "", reply()?.sources ?? [])}
            />
          </If>
          {versionSwitcher()}
          <QuietButton label={L("task.more")} onPress={openMore} />
        </View>
      </If>
      {/* A redo that failed or was stopped at once has no text, but the answer before it is still there */}
      <If when={settled() && !content() && versionCount() > 1}>
        <View class="mt-3 -ml-1.5 flex-row items-center gap-0.5">{versionSwitcher()}</View>
      </If>
    </View>
  );
}

import { Clipboard, computed, keyboardFrame, safeArea, Scroll, signal, Text, View, type JSX } from "nsh";
import type { CommitRequest } from "../commit-request";
import type { WorkSheetController } from "../controllers/work-sheet";
import { tr, type I18nKey, type Locale } from "../i18n";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem } from "../types";
import { ArtifactPreview, isPreviewableArtifact } from "./ArtifactPreview";
import { Icon } from "./Icon";
import { CommitPanel } from "./task/CommitPanel";
import { DiffLines } from "./task/DiffLines";
import { GLASS_MOBILE_SHEET_IOS, GLASS_POPOVER_STYLE } from "./ui/glass";
import { isSwipeDownDismiss, Z_LAYER } from "./ui/layers";
import type { DiffComments } from "./workspace/LineComment";
import { clearComments, commentsMessage, fileComments, reviewOf, sentReviewLines } from "./workspace/review";

/** A phone's page for what a reply changed or made, and for what is to become of it. */
export function WorkSheet(props: {
  locale: () => Locale;
  sheet: WorkSheetController;
  onNotice: (msg: string) => void;
  /** The first commit message for the reply. */
  suggested?: () => string;
  onUndo?: (path?: string) => void;
  onCommit?: (wanted: CommitRequest) => void;
  onSendComments?: (text: string) => void;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const { sheet } = props;
  const artifactView = () => {
    const v = sheet.view();
    return v?.kind === "artifact" ? v.artifact : null;
  };
  /** Published again while open, it shows the new version. */
  const made = () => {
    const asked = artifactView();
    return sheet.work()?.artifacts.find((a) => (asked?.id ? a.id === asked.id : a.title === asked?.title));
  };
  const artifact = computed((): ArtifactItem | null => {
    const asked = artifactView();
    const found = made();
    if (found) return found.content === null ? null : { ...found, content: found.content };
    return asked?.content ? asked : null;
  });
  const fileCount = () => sheet.work()?.files.length ?? 0;
  const isCommit = () => sheet.view()?.kind === "commit";
  const title = () =>
    (isCommit() ? L("result.commitTitle") : artifactView()?.title) ?? (fileCount() === 1 ? L("task.fileChanged") : L("task.filesChanged", { count: fileCount() }));

  const heading = () => (sheet.status() === "ready" || artifactView() || isCommit() ? title() : L("workSheet.changes"));

  return (
    <If when={sheet.view()}>
      <View class="absolute inset-0 justify-end" style={{ zIndex: Z_LAYER.SHEET }}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel={L("common.close")}
          class="absolute inset-0 bg-black/35"
          onPress={() => sheet.close()}
        />
        <View
          class={`w-full max-w-3xl self-center rounded-t-3xl bg-card/68 dark:bg-card/74 border-t border-white/50 dark:border-white/12 shadow-2xl flex-col ${
            artifactView() ? "h-11/12" : "max-h-11/12"
          }`}
          role="dialog"
          focusable={false}
          accessible={false}
          accessibilityLabel={heading()}
          ios={GLASS_MOBILE_SHEET_IOS}
          style={{
            ...GLASS_POPOVER_STYLE,
            paddingLeft: safeArea().left,
            paddingRight: safeArea().right,
            paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 16),
          }}
          onPress={() => {}}
        >
          <View
            class="px-4 pt-2.5 pb-1 flex-col gap-1"
            onPanEnd={(e) => {
              if (!isSwipeDownDismiss(e)) return;
              sheet.close();
            }}
          >
            <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center" />
            <View class="h-11 flex-row items-center justify-between gap-3">
              <Text class="flex-1 text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {heading()}
              </Text>
              <View
                role="button"
                accessibilityLabel={L("common.close")}
                class="w-11 h-11 -mr-2.5 rounded-lg items-center justify-center hover:bg-muted active:bg-muted"
                onPress={() => sheet.close()}
              >
                <Text class="text-lg text-muted-foreground">×</Text>
              </View>
            </View>
          </View>
          <If when={sheet.status() === "ready"} else={<Waiting L={L} sheet={sheet} />}>
            <If when={artifactView()} else={
              <If when={isCommit()} else={
                <Changes
                  locale={props.locale}
                  L={L}
                  sheet={sheet}
                  suggested={props.suggested ?? (() => "")}
                  onUndo={props.onUndo}
                  onCommit={props.onCommit}
                  onSendComments={props.onSendComments}
                />
              }>
                <Commit locale={props.locale} sheet={sheet} suggested={props.suggested} onCommit={props.onCommit} />
              </If>
              }>
              <If when={artifact()} else={<Note text={L(made() ? "workSheet.tooLong" : "workSheet.failed")} />}>
                {(art) => (
                  <Artifact
                    L={L}
                    artifact={art}
                    onNotice={props.onNotice}
                    onFeedback={
                      props.onSendComments
                        ? (msg) => {
                            props.onSendComments?.(msg);
                            props.onNotice(L("artifactLoop.feedbackSent"));
                          }
                        : undefined
                    }
                  />
                )}
              </If>
            </If>
          </If>
        </View>
      </View>
    </If>
  );
}

type Translate = (k: I18nKey, p?: Record<string, string | number>) => string;

function Note(props: { text: string; children?: JSX.Element }) {
  return (
    <View class="grow items-center justify-center px-8 pt-8 pb-12 gap-3">
      <Text class="text-sm leading-5 text-muted-foreground text-center">{props.text}</Text>
      {props.children}
    </View>
  );
}

function Waiting(props: { L: Translate; sheet: WorkSheetController }) {
  const { L, sheet } = props;
  const text = () => {
    if (sheet.status() === "loading") return L("workSheet.loading");
    return sheet.status() === "offline" ? L("workSheet.offline") : L("workSheet.failed");
  };
  return (
    <Note text={text()}>
      <If when={sheet.status() === "failed"}>
        <View
          role="button"
          class="h-11 px-5 rounded-xl bg-secondary border border-border items-center justify-center active:bg-muted"
          onPress={sheet.retry}
        >
          <Text class="text-sm font-medium text-foreground">{L("task.retry")}</Text>
        </View>
      </If>
    </Note>
  );
}

function Changes(props: {
  locale: () => Locale;
  L: Translate;
  sheet: WorkSheetController;
  suggested: () => string;
  onUndo?: (path?: string) => void;
  onCommit?: (wanted: CommitRequest) => void;
  onSendComments?: (text: string) => void;
}) {
  const { L, sheet } = props;
  const actions = () => (sheet.isLocked() ? null : sheet.actions());
  const canUndo = (path: string) => Boolean(props.onUndo) && (actions()?.undoable.includes(path) ?? false);
  const sessionId = () => sheet.reply()?.sessionId ?? "";
  /** A thread can have comments on several replies, and each page sends its own. */
  const isHere = (key: string) => key.startsWith(`${sheet.reply()?.messageId ?? ""}:`);
  const comments = computed(() => reviewOf(sessionId()).comments.filter((c) => isHere(c.key)));
  const commentsOn = (file: () => { path: string; diff: string }): DiffComments | undefined =>
    props.onSendComments
      ? fileComments(sessionId(), file().path, () =>
          sentReviewLines(sheet.reply()?.messageId ?? "", file().path, file().diff),
        )
      : undefined;
  const send = () => {
    const text = commentsMessage(comments(), new Map(), props.locale());
    clearComments(sessionId(), (c) => isHere(c.key));
    props.onSendComments?.(text);
    sheet.close();
  };
  const button = (label: string, onPress: () => void, look: string) => (
    <View
      role="button"
      accessibilityState={{ disabled: sheet.isBusy() }}
      class={`h-11 rounded-lg items-center justify-center active:scale-95 transition-all ${look} ${
        sheet.isBusy() ? "opacity-40" : ""
      }`}
      onPress={() => {
        if (!sheet.isBusy()) onPress();
      }}
    >
      <Text class="text-sm font-medium text-foreground">{label}</Text>
    </View>
  );
  const files = () => sheet.work()?.files ?? [];
  const undo = (path?: string) => {
    props.onUndo?.(path);
    sheet.startUndo(path);
  };
  const isUndone = (path: string) => sheet.actions()?.undone?.includes(path) ?? false;
  const isUndoing = (path: string) => canUndo(path) && sheet.isUndoing(path);
  const askedPath = () => {
    const v = sheet.view();
    return v?.kind === "changes" ? v.path : undefined;
  };
  /** Files the user opened or closed; the asked one, or an only one, starts open. */
  const toggled = signal<Record<string, boolean>>({});
  const isOpen = (path: string) => toggled()[path] ?? (path === askedPath() || files().length === 1);
  return (
    <View class="shrink min-h-0 flex-col">
    <Scroll class="shrink" contentClass="px-4 pb-4 flex-col gap-2" keyboardShouldPersistTaps="handled">
      <Each of={files()} key={(f) => f.path}>
        {(file) => {
          const cut = () => file().path.replace(/\\/g, "/").lastIndexOf("/");
          return (
            <View class="rounded-xl border border-border overflow-hidden flex-col">
              <View
                role="button"
                accessibilityLabel={file().path}
                accessibilityState={{ expanded: isOpen(file().path) }}
                accessibilityActions={
                  files().length > 1 && canUndo(file().path) && !isUndone(file().path) && !isUndoing(file().path)
                    ? [{ name: "undo", label: L("common.undo") }]
                    : []
                }
                onAccessibilityAction={(e) => {
                  if (e.actionName === "undo" && !sheet.isBusy()) undo(file().path);
                }}
                class="min-h-16 px-3 py-2 flex-row items-center gap-2.5 hover:bg-muted/60 active:bg-muted"
                onPress={() => toggled.update((t) => ({ ...t, [file().path]: !isOpen(file().path) }))}
              >
                <Icon name={isOpen(file().path) ? "chevron-down" : "chevron-right"} size={14} tone="muted" />
                <View class="flex-1 min-w-0 flex-col">
                  <Text
                    class={`text-sm font-medium ${isUndone(file().path) ? "text-muted-foreground" : "text-foreground"}`}
                    style={{ numberOfLines: 1 }}
                  >
                    {file().path.slice(cut() + 1)}
                  </Text>
                  <If when={cut() > 0}>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {file().path.slice(0, cut())}
                    </Text>
                  </If>
                </View>
                <If
                  when={isUndone(file().path) || isUndoing(file().path)}
                  else={
                    <>
                      <LineCount lines={() => file().lines} />
                      <If when={files().length > 1 && canUndo(file().path)}>
                        {button(L("common.undo"), () => undo(file().path), "px-2 -mr-2")}
                      </If>
                    </>
                  }
                >
                  <Text class="shrink-0 text-xs text-muted-foreground">
                    {L(isUndone(file().path) ? "workSheet.undone" : "workSheet.undoing")}
                  </Text>
                </If>
              </View>
              <If when={isOpen(file().path)}>
                <View class="border-t border-border px-1 py-2 flex-col min-w-0">
                  <If when={file().diff}>
                    <DiffLines text={() => file().diff} locale={props.locale} comments={commentsOn(file)} />
                  </If>
                  <If when={file().isClipped || !file().diff}>
                    <Text class="px-2 pt-1 text-xs leading-5 text-muted-foreground">
                      {file().isClipped ? L("workSheet.clipped") : L("workSheet.noDiff")}
                    </Text>
                  </If>
                </View>
              </If>
            </View>
          );
        }}
      </Each>
      <If
        when={actions()}
        else={
          <Text class="pt-2 text-xs leading-5 text-muted-foreground text-center">
            {L(sheet.isLocked() ? "workSheet.onlyLooking" : "workSheet.undoAtComputer")}
          </Text>
        }
      >
        <View class="pt-2 flex-col">
          <CommitPanel
            locale={props.locale}
            actions={actions}
            suggested={props.suggested}
            draft={sheet.commitDraft}
            busy={sheet.isBusy}
            large
            onCommit={(wanted) => props.onCommit?.(wanted)}
            aside={() => (
              <If when={(actions()?.undoable.length ?? 0) > 0}>
                {button(
                  L(files().length === 1 ? "common.undo" : "task.undoAll"),
                  () => undo(),
                  "px-4 border border-border",
                )}
              </If>
            )}
          />
        </View>
      </If>
    </Scroll>
    <If when={comments().length > 0}>
      <View class="px-4 pt-2 pb-2 border-t border-border flex-row items-center gap-2">
        <Text class="flex-1 min-w-0 text-sm text-muted-foreground">
          {L("changes.commentCount", { count: comments().length })}
        </Text>
        <View
          role="button"
          class="h-11 px-5 rounded-xl bg-primary items-center justify-center active:opacity-85"
          onPress={send}
        >
          <Text class="text-sm font-medium text-primary-foreground">{L("changes.commentSend")}</Text>
        </View>
      </View>
    </If>
    </View>
  );
}

/** Asked for from the card of a reply, where the files are in sight already. */
function Commit(props: {
  locale: () => Locale;
  sheet: WorkSheetController;
  suggested?: () => string;
  onCommit?: (wanted: CommitRequest) => void;
}) {
  const { sheet } = props;
  const actions = () => (sheet.isLocked() ? null : sheet.actions());
  const hasPanel = () => sheet.isBusy() || Boolean(actions()?.offer || actions()?.done);
  return (
    <If when={hasPanel()} else={<Note text={tr(props.locale(), sheet.isLocked() ? "workSheet.onlyLooking" : "commit.nothing")} />}>
    <Scroll class="shrink" contentClass="px-4 pb-4 flex-col" keyboardShouldPersistTaps="handled">
      <CommitPanel
        locale={props.locale}
        actions={actions}
        suggested={props.suggested ?? (() => "")}
        draft={sheet.commitDraft}
        busy={sheet.isBusy}
        large
        onClose={sheet.close}
        onCommit={(wanted) => props.onCommit?.(wanted)}
      />
    </Scroll>
    </If>
  );
}

function LineCount(props: { lines: () => { added: number; removed: number } | undefined }) {
  return (
    <If when={props.lines()}>
      {(n) => (
        <View class="shrink-0 flex-row items-center gap-1.5">
          <If when={n().added > 0}>
            <Text class="text-xs font-medium text-emerald-700 dark:text-emerald-400">{`+${n().added}`}</Text>
          </If>
          <If when={n().removed > 0}>
            <Text class="text-xs font-medium text-red-700 dark:text-red-400">{`−${n().removed}`}</Text>
          </If>
        </View>
      )}
    </If>
  );
}

function Artifact(props: {
  L: Translate;
  artifact: () => ArtifactItem;
  onNotice: (msg: string) => void;
  onFeedback?: (msg: string) => void;
}) {
  const { L } = props;
  const canPreview = () => isPreviewableArtifact(props.artifact());
  const showsCode = signal(false);
  const copy = () =>
    void Clipboard.writeText(props.artifact().content).then(() => props.onNotice(L("common.copied")));
  const code = () => (
    <Scroll class="flex-1" contentClass="px-4 pb-6">
      <View selectable>
        <Text
          class="text-sm leading-5 text-foreground"
          style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
        >
          {props.artifact().content}
        </Text>
      </View>
    </Scroll>
  );
  const tab = (isCode: boolean, label: string) => (
    <View
      role="tab"
      accessibilityState={{ selected: showsCode() === isCode }}
      class={`h-11 px-4 rounded-md items-center justify-center ${showsCode() === isCode ? "bg-card" : ""}`}
      onPress={() => showsCode.set(isCode)}
    >
      <Text class={`text-sm ${showsCode() === isCode ? "font-medium text-foreground" : "text-muted-foreground"}`}>
        {label}
      </Text>
    </View>
  );
  return (
    <View class="flex-1 flex-col">
      <View class="px-4 pb-3 flex-row items-center justify-between">
        <If when={canPreview()} else={<View />}>
          <View role="tablist" class="p-0.5 rounded-lg bg-muted flex-row">
            {tab(false, L("workspace.previewTab"))}
            {tab(true, L("workspace.codeTab"))}
          </View>
        </If>
        <View
          role="button"
          class="h-11 px-3 rounded-lg flex-row items-center gap-1.5 hover:bg-muted active:bg-muted"
          onPress={copy}
        >
          <Icon name="copy" size={14} tone="muted" />
          <Text class="text-sm text-foreground">{L("common.copy")}</Text>
        </View>
      </View>
      <If when={canPreview() && !showsCode()} else={code()}>
        <ArtifactPreview artifact={props.artifact} onFeedback={props.onFeedback} fallback={code} />
      </If>
    </View>
  );
}

import type { ShowNotice } from "../../notice-duration";
import { computed, Scroll, Text, untracked, View } from "nsh";
import { revealPath } from "nsh/desktop";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { resolveToolPath } from "../../harness";
import { hasUndoableBackup, isEarlierTextMissing, isTooLargeToUndo, undoFileWrite } from "../../harness/hitl";
import type { ChangedFile } from "../../task-state";
import type { DeliverableFile, Session } from "../../types";
import { Icon } from "../Icon";
import { DiffLines } from "../task/DiffLines";
import { SmallButton } from "./LineComment";
import {
  clearComments,
  commentsMessage,
  fileComments,
  reviewLines,
  reviewOf,
  sessionWrites,
  setFileOpen,
  writesKey,
} from "./review";
import { pathInWorkspace } from "./path";

export interface WorkspaceChangesTabProps {
  locale: () => Locale;
  rootDir: () => string;
  deliverables: () => DeliverableFile[];
  session: () => Session | null;
  onPreviewFile: (path: string) => void;
  onNotice: ShowNotice;
  onSendComments?: (text: string) => void;
}

interface FileItem {
  sessionId: string;
  path: string;
  /** The write that Undo takes back; null for a file that is no longer among the changes. */
  toolCallId: string | null;
}

export function WorkspaceChangesTab(props: WorkspaceChangesTabProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const sessionId = () => props.session()?.id ?? "";
  const comments = () => reviewOf(sessionId()).comments;
  const key = computed(() => writesKey(props.session()));
  const writes = computed(() => {
    key();
    sessionId();
    return untracked(() => sessionWrites(props.session()));
  });
  const files = computed((): FileItem[] => {
    const id = sessionId();
    const changed = props.deliverables().map((d) => ({ sessionId: id, path: d.path, toolCallId: d.toolCallId }));
    const gone = new Set(comments().map((c) => c.path).filter((p) => !changed.some((f) => f.path === p)));
    return [...changed, ...[...gone].map((path) => ({ sessionId: id, path, toolCallId: null }))];
  });
  const send = () => {
    const text = commentsMessage(comments(), writes(), props.locale());
    clearComments(sessionId());
    props.onSendComments?.(text);
  };

  return (
    <View class="flex-1 min-h-0 flex-col">
      <Scroll class="flex-1" contentClass="p-3">
        <View class="flex-col gap-2">
          <If when={files().length === 0}>
            <View class="py-10 items-center justify-center gap-2">
              <Icon name="pen-line" size={18} tone="muted" />
              <Text class="text-xs text-muted-foreground text-center">{L("changes.empty")}</Text>
            </View>
          </If>
          <Each of={files()} key={(f) => `${f.sessionId}\n${f.path}`}>
            {(file) => (
              <ChangedFileCard
                {...props}
                file={file}
                writes={() => writes().get(file().path) ?? null}
                isOnly={() => files().length === 1}
              />
            )}
          </Each>
        </View>
      </Scroll>
      <If when={Boolean(props.onSendComments) && comments().length > 0}>
        <View class="px-3 py-2.5 border-t border-border flex-row flex-wrap items-center justify-between gap-2">
          <Text class="text-xs text-muted-foreground shrink-0">
            {L("changes.commentCount", { count: comments().length })}
          </Text>
          <View class="flex-row items-center gap-1">
            <SmallButton label={L("changes.commentClear")} onPress={() => clearComments(sessionId())} />
            <SmallButton label={L("changes.commentSend")} primary onPress={send} />
          </View>
        </View>
      </If>
    </View>
  );
}

function ChangedFileCard(
  props: WorkspaceChangesTabProps & {
    file: () => FileItem;
    writes: () => ChangedFile | null;
    isOnly: () => boolean;
  },
) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const { path, sessionId } = props.file();
  const shownPath = () => pathInWorkspace(path, props.rootDir());
  const name = () => shownPath().split("/").pop() ?? path;
  const folder = () => shownPath().slice(0, -name().length - 1);
  // Compared by value, so a write to another file does not make this diff again
  const key = computed(() =>
    (props.writes()?.writes ?? []).map((w) => `${w.id}:${hasUndoableBackup(w.id)}`).join("\n"),
  );
  const lines = computed(() => {
    key();
    return untracked(() => {
      const file = props.writes();
      return file ? reviewLines(file) : [];
    });
  });
  const text = computed(() => lines().map((l) => l.text).join("\n"));
  const count = (sign: string) => lines().filter((l) => l.key !== null && l.text.startsWith(sign)).length;
  const added = computed(() => count("+ "));
  const removed = computed(() => count("- "));
  const comments = fileComments(sessionId, path, lines);
  const commented = () => comments.list().length;
  const isOpen = () => reviewOf(sessionId).open[path] ?? props.isOnly();
  const toolCallId = () => props.file().toolCallId ?? "";
  const writeIds = computed(() => {
    const ids = (props.writes()?.writes ?? []).map((w) => w.id);
    if (ids.length > 0) return ids;
    const single = toolCallId();
    return single ? [single] : [];
  });
  const anyTooLargeToUndo = computed(() => writeIds().some((id) => isTooLargeToUndo(id)));
  const anyUndoable = computed(() => writeIds().some((id) => hasUndoableBackup(id)));
  const undoAllWrites = async () => {
    const ids = [...writeIds()].reverse();
    let lastRes: Awaited<ReturnType<typeof undoFileWrite>> = { ok: false, code: "no_backup", message: "" };
    for (const id of ids) {
      if (!hasUndoableBackup(id)) continue;
      const res = await undoFileWrite(id);
      lastRes = res;
      if (!res.ok && res.code !== "undone") break;
    }
    const loc = props.locale();
    const msg =
      lastRes.code === "restored"
        ? tr(loc, "changes.undoRestored", { name: lastRes.fileName ?? "" })
        : lastRes.code === "removed"
          ? tr(loc, "changes.undoRemoved", { name: lastRes.fileName ?? "" })
          : lastRes.code === "changed"
            ? tr(loc, "changes.undoChanged")
            : lastRes.code === "failed"
              ? tr(loc, "changes.undoFailed", { error: lastRes.error ?? "" })
              : tr(loc, "changes.undoNoBackup");
    props.onNotice(msg, !["restored", "removed"].includes(lastRes.code));
  };

  return (
    <View class="rounded-xl bg-card border border-border overflow-hidden flex-col">
      <View class="p-2.5 flex-col gap-1.5">
        <View
          role="button"
          accessibilityLabel={shownPath()}
          accessibilityState={{ expanded: isOpen() }}
          class="flex-row items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
          onPress={() => setFileOpen(sessionId, path, !isOpen())}
        >
          <Icon name={isOpen() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
          <View class="flex-1 min-w-0 flex-col">
            <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {name()}
            </Text>
            <If when={folder()}>
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                {folder()}
              </Text>
            </If>
          </View>
          <If when={commented() > 0}>
            <View class="flex-row items-center gap-1">
              <Icon name="quote" size={11} tone="muted" />
              <Text class="text-xs text-muted-foreground">{String(commented())}</Text>
            </View>
          </If>
          <If when={added() > 0}>
            <Text class="text-xs text-emerald-700 dark:text-emerald-400">{`+${added()}`}</Text>
          </If>
          <If when={removed() > 0}>
            <Text class="text-xs text-destructive">{`−${removed()}`}</Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1 pl-4">
          <SmallButton label={L("changes.preview")} onPress={() => props.onPreviewFile(path)} />
          <SmallButton
            label={L("changes.reveal")}
            onPress={() => void revealPath(resolveToolPath(path, props.rootDir() || undefined)).catch(() => undefined)}
          />
          <If when={anyTooLargeToUndo()}>
            <Text class="text-xs text-muted-foreground">{L("tools.tooLargeToUndo")}</Text>
          </If>
          <If when={anyUndoable()}>
            <SmallButton
              label={L("changes.undo")}
              onPress={() => void undoAllWrites()}
            />
          </If>
        </View>
      </View>
      <If when={isOpen() && (lines().length > 0 || commented() > 0)}>
        <View class="border-t border-border/70 py-1.5 flex-col">
          <If when={(props.writes()?.writes ?? []).some((w) => isEarlierTextMissing(w.id))}>
            <Text class="px-3 pb-1.5 text-xs text-muted-foreground">{L("changes.earlierTextMissing")}</Text>
          </If>
          <DiffLines locale={props.locale} text={text} comments={props.onSendComments ? comments : undefined} />
        </View>
      </If>
    </View>
  );
}

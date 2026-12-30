import type { WorkActions } from "@stoa/core/protocol";
import { computed, effect, signal, Text, untracked, View } from "nsh";
import { suggestedMessage, type CommitRequest } from "../../commit-request";
import { contentBeforeWrite, buildLineDiff, hasUndoableBackup, isEarlierTextKnown, isEarlierTextMissing, isTooLargeToUndo, isWriteUndone, undoFileWrite } from "../../harness/hitl";
import type { ShowNotice } from "../../notice-duration";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { changedFiles, fileEdits, type ChangedFile } from "../../task-state";
import type { ChatMessage, ToolCallRecord } from "../../types";
import { Icon } from "../Icon";
import { Enter } from "../ui/Enter";
import { pathInWorkspace } from "../workspace/path";
import { CommitPanel } from "./CommitPanel";
import { DiffLines } from "./DiffLines";
import { ResultHeader } from "./ResultHeader";

const MAX_DIFF_LINES = 40;

/** One write as a diff; an empty text has no lines, so it shows as neither added nor removed. */
export function writeDiff(w: ToolCallRecord, maxLines: number): string {
  return fileEdits(w)
    .map(({ before: replaced, after }) => {
      const before = w.name === "write_text_file" ? (contentBeforeWrite(w.id) ?? "") : replaced;
      if (!before && !after) return "";
      const diff = buildLineDiff(before, after, maxLines);
      if (before === "") return diff.replace(/^- (?:\n|$)/, "");
      return after === "" ? diff.replace(/(?:^|\n)\+ $/, "") : diff;
    })
    .filter(Boolean)
    .join("\n");
}

interface LineCount {
  added: number;
  removed: number;
}

/**
 * Every backup that changes asks for the counts again, and a diff takes a while to make. A write is
 * counted only once its earlier text is known, and a record is replaced, never changed.
 */
const lineCounts = new WeakMap<ToolCallRecord, LineCount>();

function lineCountOf(w: ToolCallRecord, diffOfWrite: (w: ToolCallRecord) => string): LineCount {
  const known = lineCounts.get(w);
  if (known) return known;
  const lines = diffOfWrite(w).split("\n");
  const count = {
    added: lines.filter((l) => l.startsWith("+ ")).length,
    removed: lines.filter((l) => l.startsWith("- ")).length,
  };
  lineCounts.set(w, count);
  return count;
}

const wholeDiff = (w: ToolCallRecord) => writeDiff(w, Infinity);

/** How many lines the files gained and lost. `diffOfWrite` gives the whole diffs where they are made already. */
export function countLines(files: ChangedFile[], diffOfWrite = wholeDiff): LineCount {
  let added = 0;
  let removed = 0;
  // Claude Code does not tell what a file held before it wrote it whole
  const isUnknown = (w: ToolCallRecord) =>
    w.name === "Write" || (w.name === "write_text_file" && !isEarlierTextKnown(w.id));
  if (files.some((f) => f.writes.some(isUnknown))) return { added, removed };
  for (const w of files.flatMap((f) => f.writes)) {
    const count = lineCountOf(w, diffOfWrite);
    added += count.added;
    removed += count.removed;
  }
  return { added, removed };
}

export const isFileUndone = (file: ChangedFile): boolean =>
  file.writes.length > 0 && file.writes.every((w) => w.undone || isWriteUndone(w.id));

function diffOf(file: ChangedFile): string {
  return file.writes.map((w) => writeDiff(w, MAX_DIFF_LINES)).filter(Boolean).join("\n");
}

/** Undoes one file's writes from the newest back, stopping at the first that cannot be undone. */
export async function undoFile(file: ChangedFile): Promise<boolean> {
  for (const w of [...file.writes].reverse()) {
    const { ok, code } = await undoFileWrite(w.id);
    if (!ok && code !== "undone") return false;
  }
  return true;
}

const nameStart = (path: string) => Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;

/** How a reply that changed files ended, with everything it changed one press away. */
export function ChangedFiles(props: {
  locale: () => Locale;
  reply: () => ChatMessage | null;
  /** The folder of the conversation, which the paths are shown within. */
  folder?: () => string;
  /** It ended just now, before the user's eyes. */
  isNew?: boolean;
  onOpenFile: (path: string) => void;
  onNotice: ShowNotice;
  /** What the user asked for, from which the commit message is made. */
  request?: () => string | undefined;
  onLook?: () => void;
  workActions?: () => WorkActions | null;
  onCommit?: (wanted: CommitRequest) => Promise<void>;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const files = computed(() => changedFiles(props.reply()));
  const lines = computed(() => countLines(files()));
  const showsFiles = signal(false);
  const openPath = signal<string | null>(null);
  const busy = signal(false);
  /** Files that are somewhere else now cannot be put back from here. */
  const canUndo = (f: ChangedFile) => !props.reply()?.filesElsewhere && f.writes.some((w) => hasUndoableBackup(w.id));
  const undoneCount = () => files().filter(isFileUndone).length;
  const isTooLarge = (f: ChangedFile) => f.writes.some((w) => isTooLargeToUndo(w.id));
  const undoable = () => files().filter(canUndo);
  const shownPath = (path: string) => (props.folder?.() ? pathInWorkspace(path, props.folder?.() ?? "") : path);
  // An old reply is only looked at when it is opened: the answer takes a few calls of git
  effect(() => {
    if (!props.isNew && !showsFiles()) return;
    props.folder?.();
    undoneCount();
    untracked(() => props.onLook?.());
  });
  const isCommitting = signal(false);
  const commit = (wanted: CommitRequest) => {
    isCommitting.set(true);
    void props.onCommit?.(wanted).finally(() => isCommitting.set(false));
  };
  const isOpen = (path: string) => openPath() === path || (openPath() === null && files()[0]?.path === path);

  const undo = async (targets: ChangedFile[]) => {
    if (busy()) return;
    busy.set(true);
    try {
      let ok = 0;
      for (const f of targets) if (await undoFile(f)) ok++;
      const failed = targets.length - ok;
      props.onNotice(
        failed > 0 ? L("task.undoPartial", { ok, failed }) : L("task.undone", { count: ok }),
        failed > 0,
      );
    } finally {
      busy.set(false);
    }
  };

  return (
    <If when={files().length > 0}>
      <Enter
        still={!props.isNew}
        class="mb-5 rounded-2xl bg-secondary border border-border/60 overflow-hidden flex-col"
      >
        <ResultHeader
          locale={props.locale}
          reply={props.reply}
          fileNames={() => files().map((f) => f.path.slice(nameStart(f.path)))}
          lines={lines}
          undoneCount={undoneCount}
          expanded={showsFiles}
          isNew={props.isNew}
          onPress={() => showsFiles.update((v) => !v)}
        />
        <If when={props.isNew || showsFiles()}>
          <CommitPanel
            locale={props.locale}
            actions={() => props.workActions?.() ?? null}
            suggested={() => suggestedMessage(props.request?.())}
            busy={isCommitting}
            onCommit={commit}
          />
        </If>
        <If when={showsFiles()}>
        <If when={undoable().length > 0}>
          <View class="px-3 pb-2.5 flex-row items-center justify-end gap-1">
            <View
              role="button"
              class="h-7 px-2.5 rounded-lg hover:bg-muted items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => void undo(undoable())}
            >
              <Text class="text-xs text-foreground">
                {files().length === 1 ? L("common.undo") : L("task.undoAll")}
              </Text>
            </View>
          </View>
        </If>
        <Each of={files()} key={(f) => f.path}>
          {(file) => (
            <View class="border-t border-border/70 bg-card flex-col">
              <View class="px-4 h-10 flex-row items-center gap-2">
                <View
                  role="button"
                  accessibilityLabel={shownPath(file().path)}
                  class="flex-1 min-w-0 flex-row items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() => openPath.set(isOpen(file().path) ? "" : file().path)}
                >
                  <Icon name={isOpen(file().path) ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
                  <View class="flex-1 min-w-0 flex-row">
                    <Text
                      class="shrink min-w-0 text-sm text-muted-foreground"
                      style={{ numberOfLines: 1, textOverflow: "ellipsis-start" }}
                    >
                      {shownPath(file().path).slice(0, nameStart(shownPath(file().path)))}
                    </Text>
                    <Text
                      class="shrink-0 max-w-full text-sm text-foreground"
                      style={{ numberOfLines: 1, textOverflow: "ellipsis-middle" }}
                    >
                      {shownPath(file().path).slice(nameStart(shownPath(file().path)))}
                    </Text>
                  </View>
                </View>
                <If when={isTooLarge(file())}>
                  <Text class="text-xs text-muted-foreground">{L("tools.tooLargeToUndo")}</Text>
                </If>
                <If when={files().length > 1 && canUndo(file())}>
                  <View
                    role="button"
                    class="h-7 px-2 rounded-md hover:bg-muted items-center justify-center focus-visible:ring-2 focus-visible:ring-ring"
                    onPress={() => void undo([file()])}
                  >
                    <Text class="text-xs text-muted-foreground">{L("common.undo")}</Text>
                  </View>
                </If>
                <View
                  role="button"
                  class="h-7 px-2 rounded-md hover:bg-muted items-center justify-center focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() => props.onOpenFile(file().path)}
                >
                  <Text class="text-xs text-muted-foreground">{L("task.openFile")}</Text>
                </View>
              </View>
              <If when={isOpen(file().path)}>
                <View class="px-3 pb-3 flex-col">
                  <If when={file().writes.some((w) => isEarlierTextMissing(w.id))}>
                    <Text class="px-1 pb-1.5 text-xs text-muted-foreground">{L("changes.earlierTextMissing")}</Text>
                  </If>
                  <DiffLines locale={props.locale} text={() => diffOf(file())} />
                </View>
              </If>
            </View>
          )}
        </Each>
        </If>
      </Enter>
    </If>
  );
}

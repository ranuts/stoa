import { Scroll, Text, View } from "nsh";
import { revealPath } from "nsh/desktop";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { resolveToolPath } from "../../harness";
import { hasUndoableBackup, undoFileWrite } from "../../hitl";
import type { DeliverableFile } from "../../types";
import { Icon } from "../Icon";

export interface WorkspaceChangesTabProps {
  locale: () => Locale;
  rootDir: () => string;
  deliverables: () => DeliverableFile[];
  onPreviewFile: (path: string) => void;
  onNotice: (msg: string) => void;
}

export function WorkspaceChangesTab(props: WorkspaceChangesTabProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <Scroll class="flex-1" contentClass="p-3">
      <View class="flex-col gap-2">
        <If when={props.deliverables().length === 0}>
          <View class="py-10 items-center justify-center gap-2">
            <Icon name="pen-line" size={18} tone="muted" />
            <Text class="text-xs text-muted-foreground text-center">
              {L("changes.empty")}
            </Text>
          </View>
        </If>
        <Each of={props.deliverables()} key={(d) => `${d.toolCallId}:${d.path}`}>
          {(item) => {
            const resolved = () => resolveToolPath(item().path, props.rootDir() || undefined);
            const shortName = () => item().path.split("/").pop() ?? item().path;
            const canUndo = () => hasUndoableBackup(item().toolCallId);
            return (
              <View class="rounded-xl bg-card border border-border p-2.5 flex-col gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text
                    class="text-xs font-medium text-foreground flex-1"
                    style={{ numberOfLines: 1 }}
                  >
                    {shortName()}
                  </Text>
                  <Text class="text-xs text-accent uppercase">{item().action}</Text>
                </View>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {item().path}
                </Text>
                <View class="flex-row items-center gap-1.5 pt-1">
                  <View
                    role="button"
                    accessibilityLabel={L("changes.preview")}
                    class="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80"
                    onPress={() => props.onPreviewFile(item().path)}
                  >
                    <Text class="text-xs text-foreground">
                      {L("changes.preview")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    accessibilityLabel={L("a11y.revealInFinder")}
                    class="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80"
                    onPress={() => {
                      try {
                        void revealPath(resolved());
                      } catch {
                        // ignore
                      }
                    }}
                  >
                    <Text class="text-xs text-foreground">Finder</Text>
                  </View>
                  <If when={canUndo()}>
                    <View
                      role="button"
                      accessibilityLabel={L("changes.undo")}
                      class="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80"
                      onPress={() => {
                        void undoFileWrite(item().toolCallId).then((res) =>
                          props.onNotice(res.message),
                        );
                      }}
                    >
                      <Text class="text-xs text-destructive">
                        {L("changes.undo")}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
    </Scroll>
  );
}

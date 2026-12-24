import * as fs from "fs/promises";
import { Scroll, Text, View, effect, signal } from "nsh";
import { revealPath } from "nsh/desktop";
import type { Locale } from "../i18n";
import { getMonoFontFamily } from "../theme";
import { Icon } from "./Icon";

export interface WorkspacePanelProps {
  locale: () => Locale;
  rootDir: () => string;
  onChooseFolder: () => void;
  onAttachFile: (fullPath: string) => void;
  onInsertMention: (fileName: string, fullPath: string) => void;
  onClose: () => void;
}

interface DirEntry {
  name: string;
  fullPath: string;
  isDir: boolean;
}

export function WorkspacePanel(props: WorkspacePanelProps) {
  const zh = () => props.locale() === "zh";
  const currentDir = signal<string>(props.rootDir());
  const entries = signal<DirEntry[]>([]);
  const previewName = signal<string>("");
  const previewText = signal<string>("");

  const loadDir = async (dir: string) => {
    if (!dir) {
      entries.set([]);
      return;
    }
    try {
      const names = await fs.readdir(dir);
      const visible = names
        .filter((n) => !n.startsWith(".") && n !== "node_modules" && n !== "dist" && n !== "target")
        .slice(0, 60);
      const list: DirEntry[] = [];
      for (const name of visible) {
        const fullPath = `${dir.replace(/\/+$/, "")}/${name}`;
        let isDir = false;
        try {
          const st = await fs.stat(fullPath);
          isDir = Boolean((st as unknown as { isDirectory?: () => boolean; type?: string }).isDirectory?.() || (st as unknown as { type?: string }).type === "directory");
        } catch {
          // ignore
        }
        list.push({ name, fullPath, isDir });
      }
      list.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
      entries.set(list);
    } catch {
      entries.set([]);
    }
  };

  effect(() => {
    const root = props.rootDir();
    currentDir.set(root);
    previewName.set("");
    previewText.set("");
    void loadDir(root);
  });

  const openFilePreview = async (entry: DirEntry) => {
    previewName.set(entry.name);
    try {
      const raw = await fs.readFile(entry.fullPath, "utf8");
      const lines = raw.split(/\r?\n/).slice(0, 50).join("\n");
      previewText.set(lines.slice(0, 2400));
    } catch {
      previewText.set(zh() ? "（二进制文件或无法预览）" : "(Binary or unreadable file)");
    }
  };

  const canGoUp = () => {
    const cur = currentDir().replace(/\/+$/, "");
    const root = props.rootDir().replace(/\/+$/, "");
    return Boolean(cur && root && cur.length > root.length && cur.startsWith(root));
  };

  const goUp = () => {
    const cur = currentDir().replace(/\/+$/, "");
    const parent = cur.slice(0, cur.lastIndexOf("/"));
    if (parent) {
      currentDir.set(parent);
      void loadDir(parent);
    }
  };

  return (
    <View class="w-[268px] bg-secondary/70 border-l border-border flex-col">
      {/* Header aligned with main top bar */}
      <View class="px-3.5 pt-10 pb-2.5 border-b border-border flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
          <Icon name="folder" size={14} tone="accent" />
          <Text class="text-[13px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
            {currentDir().split(/[/\\]/).pop() || (zh() ? "工作区" : "Workspace")}
          </Text>
        </View>
        <View class="flex-row items-center gap-1">
          <If when={Boolean(currentDir())}>
            <View
              role="button"
              class="px-2 py-1 rounded-[6px] hover:bg-muted/80 active:scale-[0.95] transition-all duration-150"
              onPress={() => {
                if (currentDir()) void revealPath(currentDir()).catch(() => undefined);
              }}
            >
              <Text class="text-[11px] text-muted-foreground">Finder</Text>
            </View>
          </If>
          <View
            role="button"
            class="px-1.5 py-0.5 rounded-[6px] hover:bg-muted/80"
            onPress={props.onClose}
          >
            <Text class="text-[13px] text-muted-foreground">×</Text>
          </View>
        </View>
      </View>

      {/* File Tree */}
      <Scroll class="flex-1 px-2 py-2">
        <If when={canGoUp()}>
          <View
            role="button"
            class="px-2.5 py-1.5 mb-0.5 rounded-[8px] hover:bg-muted/70 flex-row items-center gap-2"
            onPress={goUp}
          >
            <Icon name="folder" size={13} tone="muted" />
            <Text class="text-[12.5px] text-muted-foreground">..</Text>
          </View>
        </If>

        <Each of={entries()}>
          {(item) => (
            <View class="px-2 py-1.5 mb-0.5 rounded-[8px] hover:bg-muted/70 flex-row items-center justify-between gap-1.5">
              <View
                role="button"
                class="flex-1 min-w-0 flex-row items-center gap-2"
                onPress={() => {
                  if (item().isDir) {
                    currentDir.set(item().fullPath);
                    void loadDir(item().fullPath);
                  } else {
                    void openFilePreview(item());
                  }
                }}
              >
                <Icon
                  name={item().isDir ? "folder" : "paperclip"}
                  size={13}
                  tone={item().isDir ? "foreground" : "muted"}
                />
                <Text
                  class={`text-[12.5px] flex-1 ${
                    item().isDir ? "font-medium text-foreground" : "text-foreground"
                  }`}
                  style={{ numberOfLines: 1 }}
                >
                  {item().name}
                </Text>
              </View>
              <If when={!item().isDir}>
                <View
                  role="button"
                  class="px-1.5 py-0.5 rounded-[6px] bg-muted/80 hover:bg-muted active:scale-[0.95]"
                  onPress={() => props.onInsertMention(item().name, item().fullPath)}
                >
                  <Text class="text-[10.5px] font-medium text-foreground">@</Text>
                </View>
              </If>
            </View>
          )}
        </Each>
      </Scroll>

      {/* Live File Preview Pane */}
      <If when={Boolean(previewName())}>
        <View class="h-[190px] border-t border-border bg-background flex-col">
          <View class="px-3 py-1.5 border-b border-border flex-row items-center justify-between">
            <Text class="text-[11.5px] font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
              {previewName()}
            </Text>
            <View
              role="button"
              class="px-1.5"
              onPress={() => {
                previewName.set("");
                previewText.set("");
              }}
            >
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
          <Scroll class="flex-1 p-2.5">
            <Text
              class="text-[11px] leading-[17px] text-muted-foreground"
              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
            >
              {previewText()}
            </Text>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

import * as fs from "fs/promises";
import { spawn } from "process";
import { Clipboard, Scroll, Text, View, WebView, colorScheme, effect, signal } from "nsh";
import { FileDialog, revealPath } from "nsh/desktop";
import { hasUndoableBackup, undoFileWrite } from "../hitl";
import { tr, type I18nKey, type Locale } from "../i18n";
import { resolveToolPath } from "../harness";
import { syntaxColor, tokenizeCode } from "../syntax";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, DeliverableFile } from "../types";
import { Icon } from "./Icon";

export type RightDockTab = "files" | "changes" | "artifact";

export interface WorkspacePanelProps {
  locale: () => Locale;
  rootDir: () => string;
  activeTab: () => RightDockTab;
  onSelectTab: (tab: RightDockTab) => void;
  artifact: () => ArtifactItem | null;
  deliverables?: () => DeliverableFile[];
  jumpToFile?: () => { path: string; line?: number } | null;
  onChooseFolder: () => void;
  onAttachFile: (fullPath: string) => void;
  onInsertMention: (fileName: string, fullPath: string) => void;
  onNotice: (msg: string) => void;
  onClose: () => void;
}

interface DirEntry {
  name: string;
  fullPath: string;
  isDir: boolean;
}

function openExternalApp(appName: string, targetDir: string) {
  try {
    spawn("/usr/bin/open", ["-a", appName, targetDir], { lines: true });
  } catch {
    // ignore if app not installed
  }
}

function isPreviewableArtifact(art: ArtifactItem | null): boolean {
  if (!art) return false;
  const lang = (art.lang || "").toLowerCase();
  const title = (art.title || "").toLowerCase();
  return (
    lang === "html" ||
    lang === "htm" ||
    lang === "svg" ||
    lang === "mermaid" ||
    title.endsWith(".html") ||
    title.endsWith(".svg")
  );
}

export function buildArtifactPreviewHtml(art: ArtifactItem, dark: boolean): string {
  const lang = (art.lang || "").toLowerCase();
  const bg = dark ? "#161618" : "#ffffff";
  const fg = dark ? "#f4f4f6" : "#18181b";
  if (lang === "html" || lang === "htm") {
    return art.content;
  }
  if (lang === "svg") {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:16px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${art.content}</body></html>`;
  }
  if (lang === "mermaid") {
    const escaped = art.content
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    return `<!doctype html><html><head><meta charset="utf-8"><script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script><style>html,body{margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,sans-serif;}.mermaid{display:flex;justify-content:center;}</style></head><body><div class="mermaid">${escaped}</div><script>mermaid.initialize({startOnLoad:true,theme:"${dark ? "dark" : "default"}"});</script></body></html>`;
  }
  return `<!doctype html><html><body style="background:${bg};color:${fg};font-family:monospace;white-space:pre-wrap;padding:16px;">${art.content}</body></html>`;
}

export function WorkspacePanel(props: WorkspacePanelProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const currentDir = signal<string>(props.rootDir());
  const entries = signal<DirEntry[]>([]);
  const previewName = signal<string>("");
  const previewText = signal<string>("");
  const copiedArtifact = signal<boolean>(false);
  const artifactMode = signal<"code" | "preview">("code");

  const openArtifactInBrowser = async () => {
    const art = props.artifact();
    if (!art) return;
    try {
      const html = buildArtifactPreviewHtml(art, colorScheme() === "dark");
      const tmpPath = `/tmp/stoa-artifact-${Date.now().toString(36)}.html`;
      await fs.writeFile(tmpPath, html);
      spawn("/usr/bin/open", [tmpPath], { lines: true });
    } catch {
      // ignore
    }
  };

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
      const list = await Promise.all(
        visible.map(async (name): Promise<DirEntry> => {
          const fullPath = `${dir.replace(/\/+$/, "")}/${name}`;
          let isDir = false;
          try {
            const st = await fs.stat(fullPath);
            isDir = Boolean(
              (st as unknown as { isDirectory?: () => boolean; type?: string }).isDirectory?.() ||
                (st as unknown as { type?: string }).type === "directory",
            );
          } catch {
            // ignore
          }
          return { name, fullPath, isDir };
        }),
      );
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
      previewText.set(L("workspace.binaryPreview"));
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

  const handleSaveArtifact = async () => {
    const art = props.artifact();
    if (!art) return;
    try {
      const dest = await FileDialog.saveFile({
        title: L("workspace.saveTitle", { title: art.title }),
      });
      if (!dest) return;
      await fs.writeFile(dest, art.content);
      props.onNotice(L("workspace.savedNotice", { name: dest.split("/").pop() ?? dest }));
    } catch {
      // cancelled
    }
  };

  const previewFileAtLine = async (rawPath: string, targetLine?: number) => {
    const resolved = resolveToolPath(rawPath, props.rootDir() || undefined);
    if (!resolved) return;
    previewName.set(
      targetLine
        ? `${resolved.split("/").pop() ?? resolved}:${targetLine}`
        : (resolved.split("/").pop() ?? resolved),
    );
    try {
      const raw = await fs.readFile(resolved, "utf8");
      const allLines = raw.split(/\r?\n/);
      const startIdx = targetLine ? Math.max(0, targetLine - 8) : 0;
      const slice = allLines
        .slice(startIdx, startIdx + 55)
        .map((l, i) => {
          const ln = startIdx + i + 1;
          const marker = targetLine && ln === targetLine ? "▶ " : "  ";
          return `${marker}${ln}: ${l}`;
        })
        .join("\n");
      previewText.set(slice.slice(0, 3200));
    } catch {
      previewText.set(L("workspace.binaryPreview"));
    }
  };

  effect(() => {
    const target = props.jumpToFile?.();
    if (!target?.path) return;
    void previewFileAtLine(target.path, target.line);
  });

  return (
    <View class="w-[310px] bg-secondary/70 border-l border-border flex-col">
      {/* Header with Files | Changes | Artifact tabs (concentric R8 outer / R6 inner) */}
      <View class="px-3 pt-10 pb-2.5 border-b border-border flex-row items-center justify-between gap-2">
        <View class="p-0.5 rounded-[8px] bg-muted flex-row">
          <View
            role="button"
            class={`px-2 py-1 rounded-[6px] transition-colors ${
              props.activeTab() === "files" ? "bg-card" : ""
            }`}
            onPress={() => props.onSelectTab("files")}
          >
            <Text class="text-[11px] font-medium text-foreground">
              {L("workspace.filesTab")}
            </Text>
          </View>
          <View
            role="button"
            class={`px-2 py-1 rounded-[6px] transition-colors ${
              props.activeTab() === "changes" ? "bg-card" : ""
            }`}
            onPress={() => props.onSelectTab("changes")}
          >
            <Text class="text-[11px] font-medium text-foreground">
              {props.locale() === "zh" ? "改动" : "Changes"}
              {(props.deliverables?.() ?? []).length > 0
                ? ` (${(props.deliverables?.() ?? []).length})`
                : ""}
            </Text>
          </View>
          <View
            role="button"
            class={`px-2 py-1 rounded-[6px] transition-colors ${
              props.activeTab() === "artifact" ? "bg-card" : ""
            }`}
            onPress={() => props.onSelectTab("artifact")}
          >
            <Text class="text-[11px] font-medium text-foreground">
              {L("workspace.artifactTab")}
            </Text>
          </View>
        </View>

        <View
          role="button"
          accessibilityLabel={L("workspace.closePanel")}
          class="w-6 h-6 rounded-[6px] items-center justify-center hover:bg-muted/80"
          onPress={props.onClose}
        >
          <Text class="text-[13px] text-muted-foreground">×</Text>
        </View>
      </View>

      {/* TAB 2: DELIVERABLES / CHANGES */}
      <If when={props.activeTab() === "changes"}>
        <Scroll class="flex-1 p-3">
          <View class="flex-col gap-2">
            <If when={(props.deliverables?.() ?? []).length === 0}>
              <View class="py-10 items-center justify-center gap-2">
                <Icon name="pen-line" size={18} tone="muted" />
                <Text class="text-[12px] text-muted-foreground text-center">
                  {props.locale() === "zh"
                    ? "本会话暂未记录 Agent 修改的工作区文件"
                    : "No workspace files modified by the Agent in this session yet"}
                </Text>
              </View>
            </If>
            <Each of={props.deliverables?.() ?? []}>
              {(item) => {
                const resolved = () => resolveToolPath(item().path, props.rootDir() || undefined);
                const shortName = () => item().path.split("/").pop() ?? item().path;
                const canUndo = () => hasUndoableBackup(item().toolCallId);
                return (
                  <View class="rounded-[12px] bg-card border border-border p-2.5 flex-col gap-1.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text
                        class="text-[12px] font-medium text-foreground flex-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {shortName()}
                      </Text>
                      <Text class="text-[10px] text-accent uppercase">{item().action}</Text>
                    </View>
                    <Text class="text-[10.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {item().path}
                    </Text>
                    <View class="flex-row items-center gap-1.5 pt-1">
                      <View
                        role="button"
                        class="px-2 py-0.5 rounded-[6px] bg-muted hover:bg-muted/80"
                        onPress={() => {
                          props.onSelectTab("files");
                          void previewFileAtLine(item().path);
                        }}
                      >
                        <Text class="text-[10.5px] text-foreground">
                          {props.locale() === "zh" ? "预览" : "Preview"}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2 py-0.5 rounded-[6px] bg-muted hover:bg-muted/80"
                        onPress={() => {
                          try {
                            void revealPath(resolved());
                          } catch {
                            // ignore
                          }
                        }}
                      >
                        <Text class="text-[10.5px] text-foreground">Finder</Text>
                      </View>
                      <If when={canUndo()}>
                        <View
                          role="button"
                          class="px-2 py-0.5 rounded-[6px] bg-muted hover:bg-muted/80"
                          onPress={() => {
                            void undoFileWrite(item().toolCallId).then((res) =>
                              props.onNotice(res.message),
                            );
                          }}
                        >
                          <Text class="text-[10.5px] text-destructive">
                            {props.locale() === "zh" ? "撤销" : "Undo"}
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
      </If>

      {/* TAB 1: WORKSPACE FILES */}
      <If when={props.activeTab() === "files"}>
        <View class="flex-1 flex-col">
          {/* Open-in-App action bar */}
          <If
            when={Boolean(currentDir())}
            else={
              <View class="flex-1 items-center justify-center p-6 gap-3">
                <Icon name="folder" size={22} tone="muted" />
                <Text class="text-[12.5px] text-muted-foreground text-center">
                  {L("workspace.emptyHint")}
                </Text>
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-[10px] bg-primary active:scale-[0.97] transition-all duration-150"
                  onPress={props.onChooseFolder}
                >
                  <Text class="text-[12px] font-medium text-primary-foreground">
                    {L("workspace.chooseFolder")}
                  </Text>
                </View>
              </View>
            }
          >
            <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-1">
              <Text class="text-[12px] font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                {currentDir().split(/[/\\]/).pop()}
              </Text>
              <View class="flex-row items-center gap-1">
                <View
                  role="button"
                  class="px-2 py-0.5 rounded-[6px] bg-muted/80 hover:bg-muted active:scale-[0.95]"
                  onPress={() => void revealPath(currentDir()).catch(() => undefined)}
                >
                  <Text class="text-[10.5px] text-foreground">Finder</Text>
                </View>
                <View
                  role="button"
                  class="px-2 py-0.5 rounded-[6px] bg-muted/80 hover:bg-muted active:scale-[0.95]"
                  onPress={() => openExternalApp("Terminal", currentDir())}
                >
                  <Text class="text-[10.5px] text-foreground">Term</Text>
                </View>
                <View
                  role="button"
                  class="px-2 py-0.5 rounded-[6px] bg-muted/80 hover:bg-muted active:scale-[0.95]"
                  onPress={() => openExternalApp("Visual Studio Code", currentDir())}
                >
                  <Text class="text-[10.5px] text-foreground">Code</Text>
                </View>
              </View>
            </View>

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
                  <View selectable>
                    <Text
                      class="text-[11px] leading-[17px] text-muted-foreground"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      {previewText()}
                    </Text>
                  </View>
                </Scroll>
              </View>
            </If>
          </If>
        </View>
      </If>

      {/* TAB 2: ARTIFACT VIEWER */}
      <If when={props.activeTab() === "artifact"}>
        <View class="flex-1 flex-col bg-background">
          <If
            when={Boolean(props.artifact())}
            else={
              <View class="flex-1 items-center justify-center p-6 gap-2">
                <Icon name="book-open" size={20} tone="muted" />
                <Text class="text-[12.5px] text-muted-foreground text-center">
                  {L("workspace.artifactEmptyHint")}
                </Text>
              </View>
            }
          >
            <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-2 bg-secondary/50">
              <Text class="text-[12px] font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                {props.artifact()?.title ?? ""}
              </Text>
              <View class="flex-row items-center gap-1.5">
                <If when={isPreviewableArtifact(props.artifact())}>
                  <View class="p-0.5 rounded-[7px] bg-muted flex-row">
                    <View
                      role="button"
                      class={`px-2 py-0.5 rounded-[5px] ${
                        artifactMode() === "code" ? "bg-card shadow-xs" : ""
                      }`}
                      onPress={() => artifactMode.set("code")}
                    >
                      <Text class="text-[10.5px] font-medium text-foreground">
                        {L("workspace.codeTab")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      class={`px-2 py-0.5 rounded-[5px] ${
                        artifactMode() === "preview" ? "bg-card shadow-xs" : ""
                      }`}
                      onPress={() => artifactMode.set("preview")}
                    >
                      <Text class="text-[10.5px] font-medium text-foreground">
                        {L("workspace.previewTab")}
                      </Text>
                    </View>
                  </View>
                </If>
                <View
                  role="button"
                  class={`px-2 py-1 rounded-[6px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
                    copiedArtifact() ? "bg-primary/10" : "bg-muted hover:bg-muted/80"
                  }`}
                  onPress={() => {
                    const art = props.artifact();
                    if (art) {
                      void Clipboard.writeText(art.content).then(() => {
                        copiedArtifact.set(true);
                        setTimeout(() => copiedArtifact.set(false), 1600);
                      });
                    }
                  }}
                >
                  <If when={copiedArtifact()}>
                    <Text class="text-[11px] font-semibold text-accent">✓</Text>
                  </If>
                  <Text
                    class={`text-[11px] transition-colors ${
                      copiedArtifact() ? "text-accent font-medium" : "text-foreground"
                    }`}
                  >
                    {copiedArtifact() ? L("common.copied") : L("common.copy")}
                  </Text>
                </View>
                <View
                  role="button"
                  class="px-2 py-1 rounded-[6px] bg-primary active:scale-[0.95]"
                  onPress={() => void handleSaveArtifact()}
                >
                  <Text class="text-[11px] font-medium text-primary-foreground">
                    {L("workspace.saveBtn")}
                  </Text>
                </View>
              </View>
            </View>
            <If
              when={artifactMode() === "preview" && isPreviewableArtifact(props.artifact())}
              else={
                <Scroll class="flex-1 p-3.5">
                  <View selectable>
                    <Text
                      class="text-[12.5px] leading-[19px]"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      <Each
                        of={tokenizeCode(
                          props.artifact()?.content ?? "",
                          props.artifact()?.lang ?? "text",
                        )}
                      >
                        {(tok) => (
                          <Text
                            style={{
                              color: syntaxColor(tok().kind, colorScheme() === "dark"),
                            }}
                          >
                            {tok().text}
                          </Text>
                        )}
                      </Each>
                    </Text>
                  </View>
                </Scroll>
              }
            >
              <View class="flex-1 flex-col">
                <If
                  when={WebView.available()}
                  else={
                    <View class="flex-1 items-center justify-center p-6 gap-2.5">
                      <Text class="text-[12px] text-muted-foreground text-center">
                        {props.artifact()?.title ?? ""}
                      </Text>
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-lg bg-primary active:scale-[0.96]"
                        onPress={() => void openArtifactInBrowser()}
                      >
                        <Text class="text-[11.5px] font-medium text-primary-foreground">
                          {L("workspace.openBrowser")}
                        </Text>
                      </View>
                    </View>
                  }
                >
                  <WebView
                    class="flex-1 w-full"
                    html={
                      props.artifact()
                        ? buildArtifactPreviewHtml(props.artifact()!, colorScheme() === "dark")
                        : ""
                    }
                  />
                </If>
              </View>
            </If>
          </If>
        </View>
      </If>
    </View>
  );
}

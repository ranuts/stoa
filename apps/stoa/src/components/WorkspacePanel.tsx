import type { ShowNotice } from "../notice-duration";
import * as fs from "fs/promises";
import os from "os";
import { batch, Clipboard, Scroll, Text, View, cleanup, colorScheme, computed, effect, signal } from "nsh";
import { FileDialog, revealPath } from "nsh/desktop";
import { tr, type I18nKey, type Locale } from "../i18n";
import { listLocalDevPorts, type LocalDevPort } from "../dev-ports";
import { resolveToolPath } from "../harness";
import { detectPlatform, isDesktopPlatform, openInSystemApp, safeHomedir } from "../platform";
import { bootSimulatorDevice, launchOnSimulator, simulatorDevices } from "../simulator";
import { syntaxColor, tokenizeCode } from "../syntax";
import { getMonoFontFamily } from "../theme";
import { type DirEntry, type FilePart, filePart, listFolder } from "../workspace-files";
import type { ArtifactItem, DeliverableFile, Session } from "../types";
import { ArtifactPreview, buildArtifactPreviewHtml, isPreviewableArtifact } from "./ArtifactPreview";
import { Icon } from "./Icon";
import { GLASS_PILL_STYLE, SPRING_TRANSITION_STYLE, glassActiveRowClass, glassClusterClass, glassDockCardClass, titleBarInsets } from "./ui/glass";
import { WorkspaceChangesTab } from "./workspace/ChangesTab";
import { SimulatorTab } from "./workspace/SimulatorTab";
import { TerminalTab } from "./workspace/TerminalTab";
import { WebPreviewTab } from "./workspace/WebPreviewTab";

export type RightDockTab = "files" | "changes" | "preview" | "terminal" | "artifact" | "simulator";

export interface WorkspacePanelProps {
  locale: () => Locale;
  rootDir: () => string;
  activeTab: () => RightDockTab;
  onSelectTab: (tab: RightDockTab) => void;
  artifact: () => ArtifactItem | null;
  deliverables?: () => DeliverableFile[];
  /** The conversation whose changes are listed. */
  session?: () => Session;
  /** Gets the comments on the changes as one message; without it lines cannot be commented. */
  onSendComments?: (text: string) => void;
  /** Optional dynamic width in points from drag-to-resize. */
  dockWidth?: () => number;
  /** Optional local URL pushed into the inline Web Preview tab. */
  previewUrl?: () => string;
  onOpenPreviewUrl?: (url: string) => void;
  jumpToFile?: () => { path: string; line?: number } | null;
  onConsumeJumpToFile?: () => void;
  simulatorEnabled?: () => boolean;
  onToggleSimulator?: () => void;
  onChooseFolder: () => void;
  onInsertMention: (fileName: string, fullPath: string) => void;
  onNotice: ShowNotice;
  onClose: () => void;
}

export function WorkspacePanel(props: WorkspacePanelProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const currentDir = signal<string>(props.rootDir());
  const entries = signal<DirEntry[]>([]);
  const moreEntries = signal<number>(0);
  const previewName = signal<string>("");
  const previewText = signal<string>("");
  const previewNote = signal<string>("");
  const copiedArtifact = signal<boolean>(false);
  const artifactMode = signal<"code" | "preview">("preview");
  const selectedArtifactVer = signal<number | null>(null);

  effect(() => {
    const art = props.artifact();
    if (!art) return;
    selectedArtifactVer.set(art.version ?? null);
    if (isPreviewableArtifact(art)) {
      artifactMode.set("preview");
    } else {
      artifactMode.set("code");
    }
  });

  const activeArtifactContent = computed(() => {
    const art = props.artifact();
    if (!art) return "";
    const ver = selectedArtifactVer();
    if (ver && art.versions && art.versions.length > 0) {
      const hit = art.versions.find((v) => v.version === ver);
      if (hit) return hit.content;
    }
    return art.content;
  });

  const wideDock = signal(false);
  const artifactViewport = signal<"desktop" | "tablet" | "mobile">("desktop");
  const artifactAnnotate = signal(false);
  const devPorts = signal<LocalDevPort[]>([]);
  const terminalMounted = signal(false);
  const previewMounted = signal(false);
  const platform = detectPlatform();

  effect(() => {
    const tab = props.activeTab();
    if (tab === "terminal") terminalMounted.set(true);
    if (tab === "preview") previewMounted.set(true);
  });

  const refreshDevPorts = () => {
    if (!isDesktopPlatform()) return;
    void listLocalDevPorts().then((list) => devPorts.set(list)).catch(() => undefined);
  };

  effect(() => {
    if (props.activeTab() === "files") refreshDevPorts();
  });

  const openArtifactInBrowser = async () => {
    const art = props.artifact();
    if (!art || !isDesktopPlatform()) return;
    try {
      const html = buildArtifactPreviewHtml(
        { ...art, content: activeArtifactContent() },
        colorScheme() === "dark",
      );
      const sep = detectPlatform() === "windows" ? "\\" : "/";
      const baseDir = process.dataDir
        ? `${process.dataDir}${sep}artifacts-preview`
        : `${detectPlatform() === "windows" ? `${safeHomedir() || "C:\\Windows"}\\AppData\\Local\\Temp` : "/tmp"}${sep}stoa-artifacts-${Date.now().toString(36)}`;
      await fs.mkdir(baseDir, { recursive: true, mode: 0o700 });
      // Prune stale preview HTML files so repeated opens don't leak disk space
      try {
        const existing = await fs.readdir(baseDir);
        const htmlFiles = existing.filter((f) => f.startsWith("artifact-") && f.endsWith(".html"));
        if (htmlFiles.length > 12) {
          const withStats = await Promise.all(
            htmlFiles.map(async (f) => ({
              f,
              mtime: (await fs.stat(`${baseDir}${sep}${f}`).catch(() => null))?.mtimeMs ?? 0,
            })),
          );
          withStats.sort((a, b) => a.mtime - b.mtime);
          for (const old of withStats.slice(0, withStats.length - 10)) {
            await fs.unlink(`${baseDir}${sep}${old.f}`).catch(() => undefined);
          }
        }
      } catch {
        // best-effort cleanup
      }
      const randBytes = new Uint8Array(8);
      crypto.getRandomValues(randBytes);
      const randHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, "0")).join("");
      const tmpPath = `${baseDir}${sep}artifact-${randHex}.html`;
      await fs.writeFile(tmpPath, html);
      openInSystemApp("browser", tmpPath);
    } catch {
      // ignore
    }
  };

  let loadDirSeq = 0;
  let previewSeq = 0;
  let copyArtifactTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    cleanup(() => {
      if (copyArtifactTimer) {
        clearTimeout(copyArtifactTimer);
        copyArtifactTimer = null;
      }
    });
  });

  const loadDir = async (dir: string) => {
    const seq = ++loadDirSeq;
    if (!dir) {
      entries.set([]);
      moreEntries.set(0);
      return;
    }
    try {
      const listed = await listFolder(dir);
      if (seq !== loadDirSeq) return;
      batch(() => {
        entries.set(listed.entries);
        moreEntries.set(listed.more);
      });
    } catch {
      if (seq !== loadDirSeq) return;
      entries.set([]);
      moreEntries.set(0);
    }
  };

  effect(() => {
    const root = props.rootDir();
    previewSeq++;
    batch(() => {
      currentDir.set(root);
      previewName.set("");
      previewText.set("");
      previewNote.set("");
    });
    void loadDir(root);
  });

  const showPart = (part: FilePart, text: string) => {
    batch(() => {
      previewText.set(text);
      const notes: string[] = [];
      if (part.from > 1 || part.to < part.total) {
        notes.push(L("workspace.previewPart", { from: part.from, to: part.to, total: part.total }));
      }
      if (part.isLineCut) {
        notes.push(L("workspace.previewLineCut", { line: part.from, count: part.lines[0].length }));
      }
      previewNote.set(notes.join(" · "));
    });
  };

  const MAX_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB cap so huge logs/bundles never freeze or OOM preview

  const openFilePreview = async (entry: DirEntry) => {
    const seq = ++previewSeq;
    previewName.set(entry.name);
    previewNote.set("");
    try {
      const st = await fs.stat(entry.fullPath).catch(() => null);
      if (seq !== previewSeq) return;
      if (st && st.size > MAX_PREVIEW_BYTES) {
        previewText.set(L("workspace.binaryPreview"));
        previewNote.set(`${(st.size / (1024 * 1024)).toFixed(1)} MB`);
        return;
      }
      const raw = await fs.readFile(entry.fullPath, "utf8");
      if (seq !== previewSeq) return;
      const part = filePart(raw);
      showPart(part, part.lines.join("\n"));
    } catch {
      if (seq === previewSeq) previewText.set(L("workspace.binaryPreview"));
    }
  };

  const trimTrailingSep = (p: string) =>
    /^[A-Za-z]:[\\/]*$/.test(p) ? `${p.slice(0, 2)}${p.includes("\\") ? "\\" : "/"}` : p.replace(/[/\\]+$/, "");

  const canGoUp = () => {
    const cur = trimTrailingSep(currentDir()).replaceAll("\\", "/");
    const root = trimTrailingSep(props.rootDir()).replaceAll("\\", "/");
    const isWin = /^[A-Za-z]:\//.test(cur) || /^[A-Za-z]:\//.test(root);
    const a = isWin ? cur.toLowerCase() : cur;
    const b = isWin ? root.toLowerCase() : root;
    return Boolean(a && b && a.length > b.length && a.startsWith(b));
  };

  const goUp = () => {
    const cur = trimTrailingSep(currentDir());
    const lastSep = Math.max(cur.lastIndexOf("/"), cur.lastIndexOf("\\"));
    if (lastSep <= 0) return;
    let parent = cur.slice(0, lastSep);
    if (/^[A-Za-z]:$/.test(parent)) parent += cur[lastSep];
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
      await fs.writeFile(dest, activeArtifactContent());
      props.onNotice(L("workspace.savedNotice", { name: dest.split(/[/\\]/).pop() ?? dest }));
    } catch (err) {
      props.onNotice(
        L("workspace.saveFailed", { error: err instanceof Error ? err.message : String(err) }),
        true,
      );
    }
  };

  const previewFileAtLine = async (rawPath: string, targetLine?: number) => {
    const resolved = resolveToolPath(rawPath, props.rootDir() || undefined);
    if (!resolved) return;
    const seq = ++previewSeq;
    const baseName = resolved.split(/[/\\]/).pop() ?? resolved;
    previewName.set(targetLine ? `${baseName}:${targetLine}` : baseName);
    previewNote.set("");
    try {
      const st = await fs.stat(resolved).catch(() => null);
      if (seq !== previewSeq) return;
      if (st && st.size > MAX_PREVIEW_BYTES) {
        previewText.set(L("workspace.binaryPreview"));
        previewNote.set(`${(st.size / (1024 * 1024)).toFixed(1)} MB`);
        return;
      }
      const raw = await fs.readFile(resolved, "utf8");
      if (seq !== previewSeq) return;
      const part = filePart(raw, targetLine ? targetLine - 7 : 1);
      const numbered = part.lines.map((l, i) => {
        const ln = part.from + i;
        return `${ln === targetLine ? "▶ " : "  "}${ln}: ${l}`;
      });
      showPart(part, numbered.join("\n"));
    } catch {
      if (seq === previewSeq) previewText.set(L("workspace.binaryPreview"));
    }
  };

  const previewLang = computed(() => {
    const name = previewName().replace(/:\d+$/, "");
    const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() ?? "" : "";
    return ext || "text";
  });
  const previewTokens = computed(() => {
    if (props.activeTab() !== "files" || !previewText()) return [];
    return tokenizeCode(previewText(), previewLang());
  });

  const artifactTokens = computed(() => {
    if (props.activeTab() !== "artifact" || artifactMode() !== "code") return [];
    return tokenizeCode(activeArtifactContent(), props.artifact()?.lang ?? "text");
  });

  effect(() => {
    const target = props.jumpToFile?.();
    if (!target?.path) return;
    void previewFileAtLine(target.path, target.line);
    props.onConsumeJumpToFile?.();
  });

  let lastCustomDockWidth = props.dockWidth?.();
  effect(() => {
    const custom = props.dockWidth?.();
    if (custom !== undefined && custom !== lastCustomDockWidth) {
      lastCustomDockWidth = custom;
      if (wideDock()) wideDock.set(false);
    }
  });

  const dockWidthStyle = () => {
    const custom = props.dockWidth?.();
    if (wideDock()) return { ...SPRING_TRANSITION_STYLE, width: Math.max(custom ?? 560, 560) };
    if (custom) return { width: custom };
    return SPRING_TRANSITION_STYLE;
  };

  const mac = platform === "macos";

  const tabClass = (active: boolean) =>
    mac
      ? `h-7 px-2.5 rounded-xl items-center justify-center transition-colors shrink-0 ${
          active
            ? glassActiveRowClass(platform)
            : "border border-transparent hover:bg-background/30 dark:hover:bg-white/8"
        }`
      : `h-11 px-2 border-b-2 items-center justify-center transition-colors shrink-0 ${
          active
            ? "border-foreground"
            : "border-transparent hover:bg-muted/50"
        }`;

  const tabTextClass = (active: boolean) =>
    `text-xs ${
      active
        ? "font-semibold text-foreground"
        : mac
          ? "font-medium text-foreground/70"
          : "font-medium text-muted-foreground"
    }`;

  return (
    <View
      class={`${props.dockWidth ? "shrink-0" : wideDock() ? "w-full max-w-xl" : "w-96"} flex-col ${
        mac ? "bg-transparent pr-2 pb-1" : "bg-sidebar"
      }`}
      style={dockWidthStyle()}
    >
      {/* Unified h-11 top chrome aligned with traffic lights & Windows/Linux caption buttons */}
      <View
        desktop={{ windowDrag: true }}
        class={`h-11 flex-row items-center justify-between gap-1 ${
          mac ? "pl-1" : "pl-2 border-l border-border"
        }`}
        style={{ paddingRight: Math.max(mac ? 2 : 8, titleBarInsets().right) }}
      >
        <Scroll horizontal class="flex-1 min-w-0">
          <View
            role="tablist"
            class="h-11 flex-row items-center gap-0.5"
          >
            <View
              role="tab"
              accessibilityState={{ selected: props.activeTab() === "files" }}
              class={tabClass(props.activeTab() === "files")}
              style={mac && props.activeTab() === "files" ? GLASS_PILL_STYLE : undefined}
              onPress={() => props.onSelectTab("files")}
            >
              <Text class={tabTextClass(props.activeTab() === "files")}>
                {L("workspace.filesTab")}
              </Text>
            </View>
            <View
              role="tab"
              accessibilityState={{ selected: props.activeTab() === "changes" }}
              class={tabClass(props.activeTab() === "changes")}
              style={mac && props.activeTab() === "changes" ? GLASS_PILL_STYLE : undefined}
              onPress={() => props.onSelectTab("changes")}
            >
              <Text class={tabTextClass(props.activeTab() === "changes")}>
                {L("changes.tab")}
                {(props.deliverables?.() ?? []).length > 0
                  ? ` (${(props.deliverables?.() ?? []).length})`
                  : ""}
              </Text>
            </View>
            <If when={isDesktopPlatform()}>
              <View
                role="tab"
                accessibilityState={{ selected: props.activeTab() === "preview" }}
                class={tabClass(props.activeTab() === "preview")}
                style={mac && props.activeTab() === "preview" ? GLASS_PILL_STYLE : undefined}
                onPress={() => props.onSelectTab("preview")}
              >
                <Text class={tabTextClass(props.activeTab() === "preview")}>
                  {L("desktopShell.previewTab")}
                </Text>
              </View>
              <View
                role="tab"
                accessibilityState={{ selected: props.activeTab() === "terminal" }}
                class={tabClass(props.activeTab() === "terminal")}
                style={mac && props.activeTab() === "terminal" ? GLASS_PILL_STYLE : undefined}
                onPress={() => props.onSelectTab("terminal")}
              >
                <Text class={tabTextClass(props.activeTab() === "terminal")}>
                  {L("desktopShell.terminalTab")}
                </Text>
              </View>
            </If>
            <View
              role="tab"
              accessibilityState={{ selected: props.activeTab() === "artifact" }}
              class={tabClass(props.activeTab() === "artifact")}
              style={mac && props.activeTab() === "artifact" ? GLASS_PILL_STYLE : undefined}
              onPress={() => props.onSelectTab("artifact")}
            >
              <Text class={tabTextClass(props.activeTab() === "artifact")}>
                {L("workspace.artifactTab")}
              </Text>
            </View>
            <If when={isDesktopPlatform()}>
              <View
                role="tab"
                accessibilityState={{ selected: props.activeTab() === "simulator" }}
                class={tabClass(props.activeTab() === "simulator")}
                style={mac && props.activeTab() === "simulator" ? GLASS_PILL_STYLE : undefined}
                onPress={() => props.onSelectTab("simulator")}
              >
                <Text class={tabTextClass(props.activeTab() === "simulator")}>
                  {L("simulator.tab")}
                </Text>
              </View>
            </If>
          </View>
        </Scroll>

        <View
          class={`h-8 px-0.5 rounded-xl flex-row items-center gap-0.5 shrink-0 ${glassClusterClass(platform)}`}
          style={mac ? GLASS_PILL_STYLE : undefined}
        >
          <View
            role="button"
            accessibilityLabel={wideDock() ? L("workspace.collapseDock") : L("workspace.expandDock")}
            class="w-7 h-7 rounded-lg items-center justify-center hover:bg-background/45 dark:hover:bg-white/10 active:scale-95 transition-colors"
            onPress={() => wideDock.update((v) => !v)}
          >
            <Icon
              name={wideDock() ? "chevron-right" : "chevron-left"}
              size={13}
              tone="muted"
            />
          </View>
          <View
            role="button"
            accessibilityLabel={L("workspace.closePanel")}
            class="w-7 h-7 rounded-lg items-center justify-center hover:bg-background/45 dark:hover:bg-white/10 active:scale-95 transition-colors"
            onPress={props.onClose}
          >
            <Text class="text-sm text-muted-foreground">×</Text>
          </View>
        </View>
      </View>

      {/* Floating Elevated Right Dock Card (flush top y=44px & bottom above StatusStrip with center canvas) */}
      <View class={`flex-1 min-h-0 flex-col ${glassDockCardClass(platform)}`}>

      {/* TAB 2: DELIVERABLES / CHANGES */}
      <If when={props.activeTab() === "changes"}>
        <WorkspaceChangesTab
          locale={props.locale}
          rootDir={props.rootDir}
          deliverables={() => props.deliverables?.() ?? []}
          session={() => props.session?.() ?? null}
          onSendComments={props.onSendComments}
          onPreviewFile={(path) => {
            props.onSelectTab("files");
            void previewFileAtLine(path);
          }}
          onNotice={props.onNotice}
        />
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
                <Text class="text-sm text-muted-foreground text-center">
                  {L("workspace.emptyHint")}
                </Text>
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-xl bg-primary active:scale-95 transition-colors duration-150"
                  onPress={props.onChooseFolder}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {L("workspace.chooseFolder")}
                  </Text>
                </View>
              </View>
            }
          >
            <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-1">
              <Text class="text-xs font-medium text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                {currentDir().split(/[/\\]/).filter(Boolean).pop() ?? currentDir()}
              </Text>
              <If when={isDesktopPlatform()}>
                <View class="flex-row items-center gap-1 shrink-0">
                  <View
                    role="button"
                    class="px-2 py-0.5 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
                    onPress={() => void revealPath(currentDir()).catch(() => openInSystemApp("file-manager", currentDir()))}
                  >
                    <Text class="text-xs text-foreground">
                      {detectPlatform() === "macos" ? "Finder" : detectPlatform() === "windows" ? "Explorer" : "Files"}
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2 py-0.5 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
                    onPress={() => openInSystemApp("terminal", currentDir())}
                  >
                    <Text class="text-xs text-foreground">{L("workspace.terminal")}</Text>
                  </View>
                  <View
                    role="button"
                    class="px-2 py-0.5 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
                    onPress={() => openInSystemApp("editor", currentDir())}
                  >
                    <Text class="text-xs text-foreground">Code</Text>
                  </View>
                </View>
              </If>
            </View>

            <Scroll class="flex-1" contentClass="px-2 py-2">
              <If when={canGoUp()}>
                <View
                  role="button"
                  class="px-2.5 py-1.5 mb-0.5 rounded-lg hover:bg-muted/70 flex-row items-center gap-2"
                  onPress={goUp}
                >
                  <Icon name="folder" size={13} tone="muted" />
                  <Text class="text-sm text-muted-foreground">..</Text>
                </View>
              </If>

              <Each of={entries()} key={(e) => e.fullPath}>
                {(item) => (
                  <View class="px-2 py-1.5 mb-0.5 rounded-lg hover:bg-muted/70 flex-row items-center justify-between gap-1.5">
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
                        class={`text-sm flex-1 min-w-0 ${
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
                        accessibilityLabel={L("a11y.mentionFile")}
                        class="shrink-0 px-1.5 py-0.5 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
                        onPress={() => props.onInsertMention(item().name, item().fullPath)}
                      >
                        <Text class="text-xs font-medium text-foreground">@</Text>
                      </View>
                    </If>
                  </View>
                )}
              </Each>
              <If when={moreEntries() > 0}>
                <Text class="px-2 py-1.5 text-xs text-muted-foreground">
                  {L("workspace.moreEntries", { count: moreEntries() })}
                </Text>
              </If>
            </Scroll>
          </If>

          <If when={Boolean(previewName())}>
            <View class="h-48 border-t border-border bg-background flex-col">
              <View class="px-3 py-1.5 border-b border-border flex-row items-center justify-between gap-2">
                <Text class="text-xs font-medium text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                  {previewName()}
                </Text>
                <View
                  role="button"
                  accessibilityLabel={L("a11y.closePreview")}
                  class="shrink-0 px-1.5"
                  onPress={() => {
                    previewSeq++;
                    props.onConsumeJumpToFile?.();
                    batch(() => {
                      previewName.set("");
                      previewText.set("");
                      previewNote.set("");
                    });
                  }}
                >
                  <Text class="text-xs text-muted-foreground">×</Text>
                </View>
              </View>
              <If when={Boolean(previewNote())}>
                <Text class="px-3 py-1 text-xs text-muted-foreground border-b border-border">
                  {previewNote()}
                </Text>
              </If>
              <Scroll class="flex-1" contentClass="p-2.5">
                <Scroll horizontal>
                  <View selectable>
                    <Text
                      class="text-xs leading-4 text-foreground"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      <Each of={previewTokens()} key="index">
                        {(tok) => (
                          <Text style={{ color: syntaxColor(tok().kind, colorScheme() === "dark") }}>
                            {tok().text}
                          </Text>
                        )}
                      </Each>
                    </Text>
                  </View>
                </Scroll>
              </Scroll>
            </View>
          </If>

          {/* Zero-probe Local Dev Servers Strip (isolated origin: opens in Browser or Simulator) */}
          <If when={isDesktopPlatform() && devPorts().length > 0}>
            <View class="px-3 py-2 border-t border-border/70 bg-secondary/45 flex-col gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs font-medium text-muted-foreground">{L("devPorts.title")}</Text>
                <View
                  role="button"
                  accessibilityLabel={L("devPorts.refresh")}
                  class="w-5 h-5 rounded-md hover:bg-muted items-center justify-center active:scale-95"
                  onPress={refreshDevPorts}
                >
                  <Icon name="rotate-ccw" size={10} tone="muted" />
                </View>
              </View>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Each of={devPorts().slice(0, 6)} key={(p) => String(p.port)}>
                  {(portItem) => (
                    <View class="rounded-lg bg-card border border-border/80 flex-row items-center overflow-hidden">
                      <View
                        role="button"
                        class="px-2 py-1 hover:bg-muted flex-row items-center gap-1.5 active:scale-95"
                        onPress={() => {
                          if (props.onOpenPreviewUrl) {
                            props.onOpenPreviewUrl(portItem().url);
                            props.onSelectTab("preview");
                          } else {
                            openInSystemApp("browser", portItem().url);
                          }
                        }}
                      >
                        <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        <Text class="text-xs font-medium text-foreground">
                          {`${portItem().process}:${portItem().port}`}
                        </Text>
                      </View>
                      <View
                        role="button"
                        accessibilityLabel={L("devPorts.openInSimulator")}
                        class="px-1.5 py-1 border-l border-border/70 hover:bg-muted items-center justify-center active:scale-95"
                        onPress={() => {
                          const targetUrl = portItem().url;
                          const port = portItem().port;
                          props.onSelectTab("simulator");
                          void (async () => {
                            const hasBooted = simulatorDevices().some((d) => d.state === "booted");
                            if (!hasBooted) {
                              await bootSimulatorDevice();
                            }
                            await launchOnSimulator({ url: targetUrl, source: "user" });
                            props.onNotice(L("devPorts.openedInSimulator", { port }));
                          })().catch((err) =>
                            props.onNotice(err instanceof Error ? err.message : String(err), true),
                          );
                        }}
                      >
                        <Icon name="monitor" size={11} tone="muted" />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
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
                <Text class="text-sm text-muted-foreground text-center">
                  {L("workspace.artifactEmptyHint")}
                </Text>
              </View>
            }
          >
            <View class="px-3 py-2 border-b border-border flex-col gap-1.5 bg-secondary/50">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs font-medium text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                  {props.artifact()?.title ?? ""}
                </Text>
                <If when={(props.artifact()?.versions?.length ?? 0) > 1}>
                  <View class="shrink-0 flex-row items-center gap-0.5 px-1 py-0.5 rounded-md bg-muted">
                    <View
                      role="button"
                      accessibilityLabel={L("a11y.previousArtifactVersion")}
                      class="px-0.5 hover:opacity-75"
                      onPress={() => {
                        const vers = props.artifact()?.versions ?? [];
                        if (vers.length < 2) return;
                        const cur = selectedArtifactVer() ?? vers[vers.length - 1].version;
                        const idx = vers.findIndex((v) => v.version === cur);
                        const prev = vers[(idx - 1 + vers.length) % vers.length];
                        selectedArtifactVer.set(prev.version);
                      }}
                    >
                      <Icon name="chevron-left" size={11} tone="muted" />
                    </View>
                    <Text class="text-xs font-medium text-accent dark:text-foreground px-0.5">
                      v{selectedArtifactVer() ?? props.artifact()?.version ?? 1}/
                      {props.artifact()?.versions?.length ?? 1}
                    </Text>
                    <View
                      role="button"
                      accessibilityLabel={L("a11y.nextArtifactVersion")}
                      class="px-0.5 hover:opacity-75"
                      onPress={() => {
                        const vers = props.artifact()?.versions ?? [];
                        if (vers.length < 2) return;
                        const cur = selectedArtifactVer() ?? vers[vers.length - 1].version;
                        const idx = vers.findIndex((v) => v.version === cur);
                        const next = vers[(idx + 1) % vers.length];
                        selectedArtifactVer.set(next.version);
                      }}
                    >
                      <Icon name="chevron-right" size={11} tone="muted" />
                    </View>
                  </View>
                </If>
              </View>
              <View class="flex-row items-center justify-between gap-1.5">
                <If when={isPreviewableArtifact(props.artifact())}>
                  <View role="tablist" class="p-0.5 rounded-md bg-muted flex-row">
                    <View
                      role="tab"
                      accessibilityState={{ selected: artifactMode() === "code" }}
                      class={`px-2 py-0.5 rounded-md ${
                        artifactMode() === "code" ? "bg-card shadow-xs" : ""
                      }`}
                      onPress={() => artifactMode.set("code")}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {L("workspace.codeTab")}
                      </Text>
                    </View>
                    <View
                      role="tab"
                      accessibilityState={{ selected: artifactMode() === "preview" }}
                      class={`px-2 py-0.5 rounded-md ${
                        artifactMode() === "preview" ? "bg-card shadow-xs" : ""
                      }`}
                      onPress={() => artifactMode.set("preview")}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {L("workspace.previewTab")}
                      </Text>
                    </View>
                  </View>
                </If>
                <If when={isPreviewableArtifact(props.artifact()) && artifactMode() === "preview"}>
                  <View class="flex-row items-center gap-1.5">
                    <View
                      role="button"
                      accessibilityState={{ selected: artifactAnnotate() }}
                      class={`px-2 py-0.5 rounded-md flex-row items-center gap-1 active:scale-95 transition-all ${
                        artifactAnnotate()
                          ? "bg-accent/20 border border-accent/40"
                          : "bg-muted hover:bg-muted/80 border border-transparent"
                      }`}
                      onPress={() => artifactAnnotate.update((v) => !v)}
                    >
                      <Icon name="pen-line" size={11} tone={artifactAnnotate() ? "accent" : "muted"} />
                      <Text
                        class={`text-xs font-medium ${
                          artifactAnnotate() ? "text-accent dark:text-foreground" : "text-foreground"
                        }`}
                      >
                        {L("artifactLoop.annotate")}
                      </Text>
                    </View>
                    <View class="p-0.5 rounded-md bg-muted flex-row items-center">
                      <Each of={["desktop", "tablet", "mobile"] as const} key={(v) => v}>
                        {(vp) => (
                          <View
                            role="button"
                            class={`px-1.5 py-0.5 rounded ${
                              artifactViewport() === vp() ? "bg-card shadow-xs" : ""
                            }`}
                            onPress={() => artifactViewport.set(vp())}
                          >
                            <Text class="text-xs text-foreground">
                              {vp() === "desktop"
                                ? L("desktopShell.viewportDesktop")
                                : vp() === "tablet"
                                  ? L("desktopShell.viewportTablet")
                                  : L("desktopShell.viewportMobile")}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>
                <View
                  role="button"
                  class={`px-2 py-1 rounded-md flex-row items-center gap-1 active:scale-95 transition-all duration-150 ${
                    copiedArtifact() ? "bg-primary/10" : "bg-muted hover:bg-muted/80"
                  }`}
                  onPress={() => {
                    const art = props.artifact();
                    if (art) {
                      void Clipboard.writeText(activeArtifactContent()).then(() => {
                        copiedArtifact.set(true);
                        if (copyArtifactTimer) clearTimeout(copyArtifactTimer);
                        copyArtifactTimer = setTimeout(() => {
                          copiedArtifact.set(false);
                          copyArtifactTimer = null;
                        }, 1600);
                      });
                    }
                  }}
                >
                  <If when={copiedArtifact()}>
                    <Text class="text-xs font-semibold text-accent">✓</Text>
                  </If>
                  <Text
                    class={`text-xs transition-colors ${
                      copiedArtifact() ? "text-accent font-medium" : "text-foreground"
                    }`}
                  >
                    {copiedArtifact() ? L("common.copied") : L("common.copy")}
                  </Text>
                </View>
                <View
                  role="button"
                  class="px-2 py-1 rounded-md bg-primary active:scale-95"
                  onPress={() => void handleSaveArtifact()}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {L("workspace.saveBtn")}
                  </Text>
                </View>
              </View>
            </View>
            <If
              when={artifactMode() === "preview" && isPreviewableArtifact(props.artifact())}
              else={
                <Scroll class="flex-1" contentClass="p-3.5">
                  <View selectable>
                    <Text
                      class="text-sm leading-5"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      <Each of={artifactTokens()} key="index">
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
              <View class={`flex-1 flex-col items-center ${artifactViewport() === "desktop" ? "" : "p-3 bg-secondary/40"}`}>
                <View
                  class={
                    artifactViewport() === "mobile"
                      ? "w-96 max-w-full flex-1 rounded-2xl border border-border shadow-md overflow-hidden bg-background"
                      : artifactViewport() === "tablet"
                        ? "w-full max-w-3xl flex-1 rounded-2xl border border-border shadow-sm overflow-hidden bg-background"
                        : "w-full flex-1 flex-col"
                  }
                >
                <ArtifactPreview
                  artifact={() => ({
                    title: props.artifact()?.title ?? "",
                    lang: props.artifact()?.lang ?? "",
                    content: activeArtifactContent(),
                  })}
                  annotate={artifactAnnotate}
                  onFeedback={(msg) => {
                    artifactAnnotate.set(false);
                    props.onSendComments?.(msg);
                    props.onNotice(L("artifactLoop.feedbackSent"));
                  }}
                  fallback={() => (
                    <View class="flex-1 items-center justify-center p-6 gap-2.5">
                      <Text class="text-xs text-muted-foreground text-center">
                        {props.artifact()?.title ?? ""}
                      </Text>
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-lg bg-primary active:scale-95"
                        onPress={() => void openArtifactInBrowser()}
                      >
                        <Text class="text-xs font-medium text-primary-foreground">
                          {L("workspace.openBrowser")}
                        </Text>
                      </View>
                    </View>
                  )}
                />
                </View>
              </View>
            </If>
          </If>
        </View>
      </If>
      {/* TAB 3: LIVE LOCAL WEB PREVIEW (kept mounted once opened so URL/page state survives tab switches) */}
      <If when={previewMounted() && isDesktopPlatform()}>
        <View
          class="flex-1 flex-col min-h-0"
          style={props.activeTab() === "preview" ? undefined : { display: "none" }}
        >
          <WebPreviewTab
            locale={props.locale}
            initialUrl={props.previewUrl}
            onOpenSimulatorTab={() => props.onSelectTab("simulator")}
            onNotice={props.onNotice}
          />
        </View>
      </If>
      {/* TAB 4: INTEGRATED WORKSPACE TERMINAL (kept mounted once opened so running builds & scrollback survive tab switches) */}
      <If when={terminalMounted() && isDesktopPlatform()}>
        <View
          class="flex-1 flex-col min-h-0"
          style={props.activeTab() === "terminal" ? undefined : { display: "none" }}
        >
          <TerminalTab
            locale={props.locale}
            rootDir={props.rootDir}
            onAskAi={props.onSendComments}
          />
        </View>
      </If>
      {/* TAB 5: WYSIWYG SIMULATOR */}
      <If when={props.activeTab() === "simulator" && isDesktopPlatform()}>
        <SimulatorTab
          locale={props.locale}
          simulatorEnabled={() => props.simulatorEnabled?.() ?? true}
          onToggleSimulator={() => props.onToggleSimulator?.()}
          onNotice={props.onNotice}
        />
      </If>
      </View>
    </View>
  );
}

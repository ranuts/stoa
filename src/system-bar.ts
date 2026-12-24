import { Menu, Tray, Window, type MenuItem } from "nsh/desktop";
import trayIcon from "../assets/tray-icon.svg";
import type { Locale } from "./i18n";
import type { ThemePreference } from "./theme";

export interface SystemBarState {
  locale: Locale;
  themePref: ThemePreference;
  shortcutLabel: string;
  runningModelName: string | null;
  isGenerating: boolean;
  enableThinking: boolean;
  autoRoute: boolean;
  localRag: boolean;
  ecoMode: boolean;
  gatewayRunning: boolean;
  onNewThread: () => void;
  onExportMarkdown: () => void;
  onOpenQuickAsk: () => void;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenEngine: () => void;
  onSetTheme: (pref: ThemePreference) => void;
  onSetLocale: (loc: Locale) => void;
  onToggleThinking: () => void;
  onToggleAutoRoute: () => void;
  onToggleLocalRag: () => void;
  onToggleEcoMode: () => void;
  onSaveKv: () => void;
  onLoadKv: () => void;
  onToggleGateway: () => void;
  onStopEngine: () => void;
  onCheckUpdates: () => void;
}

/**
 * Syncs native macOS / desktop System Bar integrations:
 * 1. Application Menu Bar (Stoa / File / Edit / View / Engine / Window) with SF Symbols & shortcuts
 * 2. macOS Status Bar Tray (monochrome template SVG icon + live status + quick controls)
 * 3. macOS Dock right-click menu
 */
export function syncSystemBars(s: SystemBarState): void {
  const zh = s.locale === "zh";

  const appMenu: MenuItem[] = [
    {
      label: "Stoa",
      submenu: [
        { role: "about" },
        {
          label: zh ? "检查更新…" : "Check for Updates…",
          symbol: "arrow.triangle.2.circlepath",
          onSelect: s.onCheckUpdates,
        },
        { type: "separator" },
        {
          label: zh ? "引擎与偏好设置…" : "Settings…",
          shortcut: "mod+,",
          symbol: "gearshape",
          onSelect: s.onOpenEngine,
        },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: zh ? "文件" : "File",
      submenu: [
        {
          label: zh ? "新建对话" : "New Thread",
          shortcut: "mod+n",
          symbol: "square.and.pencil",
          onSelect: s.onNewThread,
        },
        {
          label: zh ? "快捷提问" : "Quick Ask",
          shortcut: "mod+shift+k",
          symbol: "bolt.fill",
          onSelect: s.onOpenQuickAsk,
        },
        { type: "separator" },
        {
          label: zh ? "导出当前对话为 Markdown" : "Export Thread as Markdown",
          shortcut: "mod+e",
          symbol: "square.and.arrow.up",
          onSelect: s.onExportMarkdown,
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: zh ? "编辑" : "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: zh ? "视图" : "View",
      submenu: [
        {
          label: zh ? "显示 / 隐藏侧边栏" : "Toggle Sidebar",
          shortcut: "mod+\\",
          symbol: "sidebar.left",
          onSelect: s.onToggleSidebar,
        },
        {
          label: zh ? "本地模型面板" : "Local Models Drawer",
          shortcut: "mod+m",
          symbol: "cpu",
          onSelect: s.onOpenModels,
        },
        {
          label: zh ? "引擎与调优面板" : "Engine & Tuning Drawer",
          symbol: "slider.horizontal.3",
          onSelect: s.onOpenEngine,
        },
        { type: "separator" },
        {
          label: zh ? "外观主题" : "Appearance",
          symbol: "circle.lefthalf.filled",
          submenu: [
            {
              label: zh ? "跟随系统" : "Auto (System)",
              checked: s.themePref === "system",
              onSelect: () => s.onSetTheme("system"),
            },
            {
              label: zh ? "浅色" : "Light",
              checked: s.themePref === "light",
              onSelect: () => s.onSetTheme("light"),
            },
            {
              label: zh ? "深色" : "Dark",
              checked: s.themePref === "dark",
              onSelect: () => s.onSetTheme("dark"),
            },
          ],
        },
        {
          label: zh ? "语言 / Language" : "Language / 语言",
          symbol: "globe",
          submenu: [
            {
              label: "English",
              checked: s.locale === "en",
              onSelect: () => s.onSetLocale("en"),
            },
            {
              label: "简体中文",
              checked: s.locale === "zh",
              onSelect: () => s.onSetLocale("zh"),
            },
          ],
        },
        { type: "separator" },
        { role: "toggleFullScreen" },
      ],
    },
    {
      label: zh ? "引擎" : "Engine",
      submenu: [
        {
          label: zh ? "深度思考模式 (Thinking)" : "Thinking Mode",
          shortcut: "mod+t",
          symbol: "sparkles",
          checked: s.enableThinking,
          onSelect: s.onToggleThinking,
        },
        {
          label: zh ? "智能路由 (Auto-Route)" : "Auto-Route",
          checked: s.autoRoute,
          onSelect: s.onToggleAutoRoute,
        },
        {
          label: zh ? "本地文档 RAG" : "Local File RAG",
          checked: s.localRag,
          onSelect: s.onToggleLocalRag,
        },
        {
          label: zh ? "电池静音模式 (Eco)" : "Eco Battery Mode",
          checked: s.ecoMode,
          onSelect: s.onToggleEcoMode,
        },
        { type: "separator" },
        {
          label: zh ? "保存 KV Slot 到 SSD" : "Save KV Slot to SSD",
          symbol: "externaldrive.badge.plus",
          onSelect: s.onSaveKv,
        },
        {
          label: zh ? "从 SSD 恢复 KV Slot" : "Restore KV Slot from SSD",
          symbol: "externaldrive.badge.checkmark",
          onSelect: s.onLoadKv,
        },
        { type: "separator" },
        {
          label: zh ? "本地 AI 网关 (:11435)" : "Local AI Gateway (:11435)",
          symbol: "network",
          checked: s.gatewayRunning,
          onSelect: s.onToggleGateway,
        },
        {
          label: zh ? "停止本地引擎释放内存" : "Stop Local Engine (Free RAM)",
          symbol: "stop.circle",
          disabled: !s.runningModelName,
          onSelect: s.onStopEngine,
        },
      ],
    },
    {
      label: zh ? "窗口" : "Window",
      submenu: [
        {
          label: zh ? "显示主窗口" : "Show Main Window",
          onSelect: () => Window.get("main")?.focus(),
        },
        { role: "minimize" },
        { role: "zoom" },
      ],
    },
  ];

  const trayMenu: MenuItem[] = [
    {
      label: s.runningModelName
        ? `${s.isGenerating ? "● " : ""}${s.runningModelName}`
        : zh
          ? "本地引擎空闲（零内存占用）"
          : "Local Engine Idle (0 RAM)",
      disabled: true,
    },
    { type: "separator" },
    {
      label: zh ? `快捷提问 (${s.shortcutLabel})` : `Quick Ask (${s.shortcutLabel})`,
      symbol: "bolt.fill",
      onSelect: s.onOpenQuickAsk,
    },
    {
      label: zh ? "新建对话" : "New Thread",
      symbol: "square.and.pencil",
      onSelect: () => {
        s.onNewThread();
        Window.get("main")?.focus();
      },
    },
    {
      label: zh ? "显示主窗口" : "Show Main Window",
      symbol: "macwindow",
      onSelect: () => Window.get("main")?.focus(),
    },
    { type: "separator" },
    {
      label: zh ? "电池静音模式 (Eco)" : "Eco Battery Mode",
      checked: s.ecoMode,
      onSelect: s.onToggleEcoMode,
    },
    {
      label: zh ? "本地 AI 网关 (:11435)" : "Local AI Gateway (:11435)",
      checked: s.gatewayRunning,
      onSelect: s.onToggleGateway,
    },
    {
      label: zh ? "停止本地引擎释放内存" : "Stop Local Engine (Free RAM)",
      symbol: "stop.circle",
      disabled: !s.runningModelName,
      onSelect: s.onStopEngine,
    },
    { type: "separator" },
    { role: "quit" },
  ];

  const dockMenu: MenuItem[] = [
    {
      label: zh ? "新建对话" : "New Thread",
      onSelect: () => {
        s.onNewThread();
        Window.get("main")?.focus();
      },
    },
    {
      label: zh ? `快捷提问 (${s.shortcutLabel})` : `Quick Ask (${s.shortcutLabel})`,
      onSelect: s.onOpenQuickAsk,
    },
    {
      label: zh ? "停止本地引擎" : "Stop Local Engine",
      disabled: !s.runningModelName,
      onSelect: s.onStopEngine,
    },
  ];

  try {
    Menu.setApplicationMenu(appMenu);
  } catch {
    // Headless test runner
  }
  try {
    Menu.setDockMenu(dockMenu);
  } catch {
    // Non-macOS or headless test runner
  }
  try {
    const titleRuns = s.isGenerating
      ? [{ text: " ●", color: "#0a6cff" }]
      : s.runningModelName
        ? [{ text: ` ${s.runningModelName}` }]
        : [];
    Tray.set({
      icon: trayIcon,
      tooltip: s.runningModelName ? `Stoa · ${s.runningModelName}` : "Stoa",
      title: titleRuns,
      menu: trayMenu,
    });
  } catch {
    // Tray unavailable in headless test runner
  }
}

export function clearSystemBars(): void {
  try {
    Tray.set(null);
    Menu.setDockMenu(null);
  } catch {
    // ignore
  }
}

import { Menu, Tray, Window, type MenuItem } from "nsh/desktop";
import trayIcon from "../assets/tray-icon.svg";
import type { Locale } from "./i18n";

export interface SystemBarState {
  locale: Locale;
  shortcutLabel: string;
  runningModelName: string | null;
  isGenerating: boolean;
  enableThinking: boolean;
  onNewThread: () => void;
  onExportMarkdown: () => void;
  onOpenQuickAsk: () => void;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenEngine: () => void;
  onToggleThinking: () => void;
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
          onSelect: s.onCheckUpdates,
        },
        { type: "separator" },
        {
          label: zh ? "设置…" : "Settings…",
          shortcut: "mod+,",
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
          label: zh ? "新建对话" : "New Conversation",
          shortcut: "mod+n",
          onSelect: s.onNewThread,
        },
        {
          label: zh ? "快捷提问" : "Quick Ask",
          shortcut: "mod+shift+k",
          onSelect: s.onOpenQuickAsk,
        },
        { type: "separator" },
        {
          label: zh ? "导出当前对话为 Markdown" : "Export Conversation as Markdown",
          shortcut: "mod+e",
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
          onSelect: s.onToggleSidebar,
        },
        {
          label: zh ? "本地模型面板" : "Local Models Drawer",
          shortcut: "mod+shift+m",
          onSelect: s.onOpenModels,
        },
        { type: "separator" },
        { role: "toggleFullScreen" },
      ],
    },
    {
      label: zh ? "引擎" : "Engine",
      submenu: [
        {
          label: zh ? "深度思考" : "Thinking",
          shortcut: "mod+t",
          checked: s.enableThinking,
          onSelect: s.onToggleThinking,
        },
        {
          label: zh ? "停止本地引擎释放内存" : "Stop Local Engine (Free RAM)",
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
      onSelect: s.onOpenQuickAsk,
    },
    {
      label: zh ? "新建对话" : "New Conversation",
      onSelect: () => {
        s.onNewThread();
        Window.get("main")?.focus();
      },
    },
    {
      label: zh ? "显示主窗口" : "Show Main Window",
      onSelect: () => Window.get("main")?.focus(),
    },
    { type: "separator" },
    {
      label: zh ? "停止本地引擎释放内存" : "Stop Local Engine (Free RAM)",
      disabled: !s.runningModelName,
      onSelect: s.onStopEngine,
    },
    { type: "separator" },
    { role: "quit" },
  ];

  const dockMenu: MenuItem[] = [
    {
      label: zh ? "新建对话" : "New Conversation",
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

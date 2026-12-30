import { disconnectAllRegistryStdio } from "./mcp-registry";
import { Notifications, UrlScheme } from "nsh";
import { Application, GlobalShortcut, Window } from "nsh/desktop";
import { shutdownAllAcpClients } from "./acp-client";
import { cancelActiveDownload, stopManagedEngine } from "./inference/engine";
import { stopLocalGateway } from "./gateway";
import { disconnectChromeMcp } from "./mcp-stdio";
import { mountFileFromPath, type AttachedDocument } from "./harness/rag";
import { clearSystemBars } from "./system-bar";
import { parseStoaUrl } from "./url-handler";

export interface DesktopBridgeHandlers {
  onQuit: () => Promise<void>;
  onReopen: () => void;
  onToggleQuickAsk: () => void;
  onOpenQuickAsk: () => void;
  onNewThread: () => void;
  onAskQuery: (query: string) => void;
  onImportGguf: (filePath: string) => Promise<void>;
  onMountFiles: (docs: AttachedDocument[]) => void;
  onUnreadFiles: (names: string[]) => void;
}

/**
 * Registers macOS/desktop OS-level hooks: Dock reopen, global shortcut,
 * `stoa://` URL scheme, Finder Open Files, and Notification press.
 * Returns a cleanup disposer that unregisters hooks and stops background daemons.
 */
export function registerDesktopBridge(handlers: DesktopBridgeHandlers): () => void {
  const shortcut = "mod+shift+k";
  let unsubUrl: (() => void) | undefined;
  let unsubFiles: (() => void) | undefined;
  let unsubNotif: (() => void) | undefined;
  let unsubReopen: (() => void) | undefined;
  let unsubQuit: (() => void) | undefined;

  try {
    unsubReopen = Application.on("reopen", () => {
      handlers.onReopen();
    });
  } catch {
    // ignore in headless test runner
  }

  try {
    // The system waits 200 ms at most for the returned promise
    unsubQuit = Application.on("quit", () => {
      // What waited for a reply that ends now must not start
      shutdownAllAcpClients(true);
      return handlers.onQuit();
    });
  } catch {
    // ignore in headless test runner
  }

  try {
    void GlobalShortcut.register(shortcut, () => {
      handlers.onToggleQuickAsk();
    });
  } catch {
    // ignore in headless test runner
  }

  try {
    unsubUrl = UrlScheme.on("open", (e) => {
      const parsed = parseStoaUrl(e.url);
      if (parsed.action === "quick-ask") {
        handlers.onOpenQuickAsk();
      } else if (parsed.action === "new") {
        handlers.onNewThread();
        Window.get("main")?.focus();
      } else if (parsed.action === "ask") {
        Window.get("main")?.focus();
        if (parsed.query) handlers.onAskQuery(parsed.query);
      }
    });
  } catch {
    // ignore in headless test runner
  }

  try {
    unsubFiles = Application.on("openFiles", (e) => {
      void (async () => {
        const mounted: AttachedDocument[] = [];
        const unread: string[] = [];
        for (const filePath of e.paths) {
          if (filePath.toLowerCase().endsWith(".gguf")) {
            await handlers.onImportGguf(filePath);
            continue;
          }
          const doc = await mountFileFromPath(filePath);
          if (doc) mounted.push(doc);
          else unread.push(filePath.split(/[/\\]/).pop() ?? filePath);
        }
        if (mounted.length > 0) {
          handlers.onMountFiles(mounted);
          Window.get("main")?.focus();
        }
        if (unread.length > 0) handlers.onUnreadFiles(unread);
      })();
    });
  } catch {
    // ignore in headless test runner
  }

  try {
    unsubNotif = Notifications.on("press", () => {
      Window.get("main")?.focus();
    });
  } catch {
    // ignore in headless test runner
  }

  return () => {
    unsubUrl?.();
    unsubFiles?.();
    unsubNotif?.();
    unsubReopen?.();
    unsubQuit?.();
    try {
      void GlobalShortcut.unregister(shortcut);
    } catch {
      // ignore
    }
    clearSystemBars();
    shutdownAllAcpClients();
    disconnectChromeMcp();
    disconnectAllRegistryStdio();
    stopLocalGateway();
    cancelActiveDownload();
    stopManagedEngine();
  };
}

/** Formats raw GGUF/HuggingFace model IDs into concise UI display names. */
export function cleanModelDisplayName(raw: string): string {
  const base = (raw.split("/").pop() ?? raw)
    .replace(/\.gguf$/i, "")
    .replace(/-GGUF$/i, "")
    .replace(/-(UD-)?Q\d+_K_[A-Z0-9]+$/i, "")
    .replace(/-IQ\d+_[A-Z]+$/i, "")
    .replace(/-Q\d+_\d+$/i, "")
    .replace(/^unsloth_/i, "");
  return base.length > 26 ? `${base.slice(0, 25)}…` : base;
}

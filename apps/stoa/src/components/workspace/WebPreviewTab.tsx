import { effect, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { listLocalDevPorts, type LocalDevPort } from "../../dev-ports";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ShowNotice } from "../../notice-duration";
import { openInSystemApp } from "../../platform";
import { bootSimulatorDevice, launchOnSimulator, simulatorDevices } from "../../simulator";
import { Icon } from "../Icon";

type PreviewViewport = "desktop" | "tablet" | "mobile";

/** Stoa's own internal loopback ports that inline WebPreview must never load. */
const STOA_INTERNAL_PREVIEW_PORTS = new Set([11435, 8178, 9222, 11434]);

/** Security boundary: inline WebPreview only permits local loopback dev servers (never Stoa's own internal ports). */
export function normalizeLocalPreviewUrl(raw: string, blockedPorts?: ReadonlySet<number>): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const isLoopback =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost");
    if (!isLoopback) return null;
    const portNum = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : parsed.protocol === "https:"
        ? 443
        : 80;
    if (STOA_INTERNAL_PREVIEW_PORTS.has(portNum) || blockedPorts?.has(portNum)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export interface WebPreviewTabProps {
  locale: () => Locale;
  initialUrl?: () => string;
  onOpenSimulatorTab: () => void;
  onNotice: ShowNotice;
}

/**
 * Live inline localhost Web Preview (Claude Desktop / Cursor Preview style)
 * with auto-discovered dev server pills, Desktop/Tablet/Mobile viewport switcher,
 * and graceful fallback when running on an older binary without localhost webview grant.
 */
export function WebPreviewTab(props: WebPreviewTabProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const devPorts = signal<LocalDevPort[]>([]);
  const activeUrl = signal<string>("");
  const urlDraft = signal<string>("");
  const viewport = signal<PreviewViewport>("desktop");
  const webviewReady = signal<boolean | null>(null);
  const accessBlocked = signal<boolean>(false);
  let webRef: WebViewRef | undefined;

  void WebView.available().then(
    (ok) => webviewReady.set(ok),
    () => webviewReady.set(false),
  );

  const scanPorts = () => {
    void listLocalDevPorts()
      .then((list) => {
        devPorts.set(list);
        if (!activeUrl() && list.length > 0) {
          activeUrl.set(list[0].url);
          urlDraft.set(list[0].url);
        }
      })
      .catch(() => undefined);
  };

  effect(() => {
    const incoming = props.initialUrl?.() ?? "";
    if (incoming) {
      const ok = normalizeLocalPreviewUrl(incoming);
      if (ok) {
        accessBlocked.set(false);
        activeUrl.set(ok);
        urlDraft.set(ok);
      }
    }
  });

  effect(() => {
    scanPorts();
  });

  const navigateTo = (raw: string) => {
    const ok = normalizeLocalPreviewUrl(raw);
    if (!ok) {
      props.onNotice(L("webPreview.onlyLocalhost"), true);
      return;
    }
    accessBlocked.set(false);
    activeUrl.set(ok);
    urlDraft.set(ok);
  };

  const activeAllowedHosts = () => {
    try {
      if (!activeUrl()) return [];
      const h = new URL(activeUrl()).hostname.toLowerCase();
      return h === "[::1]" ? ["::1", "[::1]"] : [h];
    } catch {
      return [];
    }
  };

  const openInSim = () => {
    const target = activeUrl();
    if (!target) return;
    props.onOpenSimulatorTab();
    void (async () => {
      const hasBooted = simulatorDevices().some((d) => d.state === "booted");
      if (!hasBooted) await bootSimulatorDevice();
      await launchOnSimulator({ url: target, source: "user" });
      const port = Number(new URL(target).port || 80);
      props.onNotice(L("devPorts.openedInSimulator", { port }));
    })().catch((err) => props.onNotice(err instanceof Error ? err.message : String(err), true));
  };

  const frameClass = () => {
    const vp = viewport();
    if (vp === "mobile") return "w-96 max-w-full flex-1 rounded-2xl border border-border shadow-md overflow-hidden bg-background";
    if (vp === "tablet") return "w-full max-w-3xl flex-1 rounded-2xl border border-border shadow-sm overflow-hidden bg-background";
    return "w-full flex-1 bg-background";
  };

  return (
    <View class="flex-1 flex-col bg-card min-h-0">
      {/* URL Bar + Controls */}
      <View class="px-3 py-2 border-b border-border/70 flex-col gap-2">
        <View class="flex-row items-center gap-1.5">
          <View class="flex-1 min-w-0 h-8 px-2.5 rounded-xl bg-secondary/75 border border-border/75 flex-row items-center gap-1.5">
            <View class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
            <Input
              accessibilityLabel={L("webPreview.urlPlaceholder")}
              class="flex-1 min-w-0 bg-transparent border-0 text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("webPreview.urlPlaceholder")}
              value={urlDraft()}
              onChange={(e) => urlDraft.set(e.value)}
              onSubmit={() => navigateTo(urlDraft())}
            />
          </View>
          <View
            role="button"
            accessibilityLabel={L("webPreview.reload")}
            tooltip={<Tooltip>{L("webPreview.reload")}</Tooltip>}
            class="w-7 h-7 rounded-lg hover:bg-muted items-center justify-center active:scale-95 transition-all shrink-0"
            onPress={() => {
              if (activeUrl()) webRef?.reload();
              else scanPorts();
            }}
          >
            <Icon name="rotate-ccw" size={13} tone="muted" />
          </View>
          <If when={Boolean(activeUrl())}>
            <View
              role="button"
              accessibilityLabel={L("webPreview.openBrowser")}
              tooltip={<Tooltip>{L("webPreview.openBrowser")}</Tooltip>}
              class="w-7 h-7 rounded-lg hover:bg-muted items-center justify-center active:scale-95 transition-all shrink-0"
              onPress={() => openInSystemApp("browser", activeUrl())}
            >
              <Icon name="share" size={13} tone="muted" />
            </View>
          </If>
        </View>

        {/* Dev Server Chips + Responsive Viewport Toggle */}
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <View class="flex-row items-center gap-1 flex-wrap flex-1 min-w-0">
            <Each of={devPorts().slice(0, 4)} key={(p) => String(p.port)}>
              {(portItem) => {
                const selected = () => activeUrl().startsWith(portItem().url);
                return (
                  <View
                    role="button"
                    class={`h-6 px-2 rounded-lg border flex-row items-center gap-1 active:scale-95 transition-all ${
                      selected()
                        ? "bg-background border-border shadow-xs"
                        : "bg-secondary/60 border-transparent hover:bg-muted"
                    }`}
                    onPress={() => navigateTo(portItem().url)}
                  >
                    <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <Text class="text-xs font-medium text-foreground">
                      {`:${portItem().port}`}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <View class="p-0.5 rounded-lg bg-muted flex-row items-center shrink-0">
            <Each of={["desktop", "tablet", "mobile"] as const} key={(v) => v}>
              {(vp) => (
                <View
                  role="button"
                  class={`h-6 px-2 rounded-md items-center justify-center transition-colors ${
                    viewport() === vp() ? "bg-background shadow-xs" : ""
                  }`}
                  onPress={() => viewport.set(vp())}
                >
                  <Text
                    class={`text-xs ${
                      viewport() === vp() ? "font-medium text-foreground" : "text-muted-foreground"
                    }`}
                  >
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
      </View>

      {/* Preview Stage */}
      <If
        when={Boolean(activeUrl())}
        else={
          <View class="flex-1 items-center justify-center p-6 gap-3">
            <View class="w-10 h-10 rounded-2xl bg-secondary border border-border/70 items-center justify-center">
              <Icon name="monitor" size={18} tone="muted" />
            </View>
            <Text class="text-xs text-muted-foreground text-center leading-5 max-w-xs">
              {L("webPreview.noServers")}
            </Text>
            <View
              role="button"
              class="h-8 px-3 rounded-xl bg-secondary border border-border hover:bg-muted items-center justify-center active:scale-95"
              onPress={scanPorts}
            >
              <Text class="text-xs font-medium text-foreground">{L("devPorts.refresh")}</Text>
            </View>
          </View>
        }
      >
        <If
          when={webviewReady() !== false && !accessBlocked()}
          else={
            <View class="flex-1 items-center justify-center p-6 gap-3">
              <Text class="text-xs text-muted-foreground text-center leading-5 max-w-xs">
                {L("webPreview.blockedNotice")}
              </Text>
              <Text class="text-xs font-medium text-foreground">{activeUrl()}</Text>
              <View class="flex-row items-center gap-2">
                <View
                  role="button"
                  class="h-8 px-3 rounded-xl bg-primary items-center justify-center active:scale-95 hover:opacity-90"
                  onPress={() => openInSystemApp("browser", activeUrl())}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {L("webPreview.openBrowser")}
                  </Text>
                </View>
                <View
                  role="button"
                  class="h-8 px-3 rounded-xl bg-secondary border border-border hover:bg-muted items-center justify-center active:scale-95"
                  onPress={openInSim}
                >
                  <Text class="text-xs font-medium text-foreground">
                    {L("webPreview.openSimulator")}
                  </Text>
                </View>
              </View>
            </View>
          }
        >
          <View class={`flex-1 min-h-0 items-center ${viewport() === "desktop" ? "" : "p-3 bg-secondary/40"}`}>
            <View class={frameClass()}>
              <If when={webviewReady() === true}>
                <WebView
                  ref={(r: WebViewRef) => {
                    webRef = r;
                  }}
                  class="flex-1 w-full"
                  src={activeUrl()}
                  allowNavigation={activeAllowedHosts()}
                  incognito
                  onError={(e) => {
                    if (
                      e.code === "ERR_ACCESS_DENIED" ||
                      e.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM"
                    ) {
                      accessBlocked.set(true);
                    }
                  }}
                />
              </If>
            </View>
          </View>
        </If>
      </If>
    </View>
  );
}

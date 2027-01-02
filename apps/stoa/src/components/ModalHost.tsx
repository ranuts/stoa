import { batch, safeArea, Scroll, Text, View } from "nsh";
import { CLOUD_PROVIDERS } from "../inference/cloud-presets";
import type { RemoteBridgeController } from "../controllers/remote-bridge";
import { tr } from "../i18n";
import { detectPlatform, isMobilePlatform } from "../platform";
import { QuickAskPanel } from "../QuickAsk";
import { nextId, openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";
import type { ChatMessage, Session } from "../types";
import { AskSheet } from "./AskSheet";
import { ShortcutsCard } from "./settings/ShortcutsCard";
import { CommandPalette } from "./CommandPalette";
import { CompareModal, type CompareModelOption } from "./CompareModal";
import type { SettingsTab } from "./EngineDrawer";
import { Icon } from "./Icon";
import { NotificationCenterModal } from "./NotificationCenterModal";
import { RemoteScreenModal } from "./RemoteScreenModal";
import { WebSetupModal } from "./WebSetupModal";
import { ActionMenuHost } from "./ui/ActionMenu";
import { Z_LAYER } from "./ui/layers";
import { OverlayModal } from "./ui/OverlayModal";

export interface ModalHostProps {
  desktop: boolean;
  store: AppStore;
  remoteBridge: RemoteBridgeController;
  notificationsOpen: () => boolean;
  setNotificationsOpen: (open: boolean) => void;
  openDrawer: (tab: SettingsTab) => void;
  onSelectSession: (id: string, messageId?: string) => void;
  onHandOver: (text: string) => void;
  hasTerminal: () => boolean;
  onToggleWeb: () => void;
  isWebSearchOn: () => boolean;
  onOpenTerminal: () => void;
  focusComposer: () => void;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  showNotice: (msg: string) => void;
}

/**
 * Centralized overlay & modal host extracted from App.tsx:
 * QuickAsk, File Drop Overlay, Command Palette, HITL Modals, Compare Arena,
 * Remote Screen, Notification Center, Mobile Device Switcher, and Toast.
 */
export function ModalHost(props: ModalHostProps) {
  const {
    desktop,
    store,
    remoteBridge,
    openDrawer,
    onSelectSession,
    onHandOver,
    focusComposer,
    updateSession,
    showNotice,
  } = props;

  return (
    <>
      <If when={desktop}>
        <QuickAskPanel
          t={store.t}
          locale={store.locale}
          open={store.quickAskOpen}
          onClose={() => store.quickAskOpen.set(false)}
          route={store.routeTarget}
          baseUrl={store.baseUrl}
          cloud={store.cloudConfig}
          modelName={store.currentModelDisplay}
        />
      </If>

      <If when={store.isFileDragOver()}>
        <View
          class="absolute inset-0 items-center justify-center p-8 bg-accent/10"
          style={{ zIndex: Z_LAYER.FILE_DROP }}
        >
          <View class="px-6 py-4 rounded-3xl bg-card border-2 border-accent shadow-lg items-center gap-2">
            <Icon name="paperclip" size={22} tone="accent" />
            <Text class="text-sm font-medium text-foreground">{store.t().dropFilesHint}</Text>
          </View>
        </View>
      </If>

      <If when={store.searchOpen()}>
        <CommandPalette
          t={store.t}
          locale={store.locale}
          sessions={store.sessions}
          activeSessionId={store.activeSessionId}
          onSelectSession={onSelectSession}
          onHandOver={onHandOver}
          onNewThread={() => {
            openOrCreateEmptyThread(store);
            focusComposer();
          }}
          onOpenModels={() => openDrawer("models")}
          onToggleWeb={props.onToggleWeb}
          isWebSearchOn={props.isWebSearchOn}
          hiddenThreads={store.remoteHiddenThreads}
          waitingIds={() => store.taskActivity().needsUserIds}
          onOpenSettings={() => openDrawer("general")}
          hasTerminal={props.hasTerminal}
          onOpenTerminal={props.onOpenTerminal}
          onClose={() => store.searchOpen.set(false)}
        />
      </If>

      <If
        when={!store.asksInPage() && Boolean(store.pendingApproval() ?? store.pendingAskUser())}
      >
        <AskSheet
          locale={store.locale}
          approval={store.pendingApproval}
          question={store.pendingAskUser}
        />
      </If>

      <If when={store.shortcutsOpen()}>
        <OverlayModal
          zIndex={Z_LAYER.MODAL}
          containerClass="p-6"
          dismissLabel={tr(store.locale(), "common.close")}
          onDismiss={() => store.shortcutsOpen.set(false)}
        >
          <View
            role="dialog"
            accessibilityLabel={tr(store.locale(), "shortcuts.title")}
            focusable={false}
            accessible={false}
            class="w-full max-w-md max-h-full rounded-2xl bg-background border border-border shadow-2xl overflow-hidden"
            onPress={() => {}}
          >
            <Scroll class="w-full max-h-full" contentClass="p-4">
              <ShortcutsCard locale={store.locale} isMac={detectPlatform() === "macos"} />
            </Scroll>
          </View>
        </OverlayModal>
      </If>

      <If when={Boolean(store.pendingWebSetup())}>
        <WebSetupModal locale={store.locale} pending={store.pendingWebSetup} />
      </If>

      <If when={store.compareModalPrompt() !== null}>
        <CompareModal
          open={() => store.compareModalPrompt() !== null}
          locale={store.locale}
          initialPrompt={() => store.compareModalPrompt() ?? ""}
          systemPrompt={() => store.customSystemPrompt().trim() || store.systemPrompt()}
          options={() => {
            const list: CompareModelOption[] = [];
            if (desktop && (store.status().state === "online" || Boolean(store.runningModelId()))) {
              const activeLocalId = store.runningModelId() || store.lastModelId();
              const localName =
                store.allModels().find((m) => m.id === activeLocalId)?.name ??
                tr(store.locale(), "common.local");
              list.push({
                id: "local-active",
                label: `${tr(store.locale(), "common.local")} · ${localName}`,
                route: "local",
                baseUrl: store.baseUrl(),
              });
            }
            const keys = store.cloudProviderKeys();
            const urls = store.cloudProviderUrls();
            const models = store.cloudProviderModels();
            for (const prov of CLOUD_PROVIDERS) {
              const key = (keys[prov.id] ?? "").trim();
              const customUrl = (urls[prov.id] ?? "").trim();
              const url = (customUrl || prov.baseUrl).trim();
              if (!key && !prov.isCustom && !(prov.allowEmptyKey && customUrl)) continue;
              if (!url || url.toLowerCase().startsWith("cli://")) continue;
              const provModels = models[prov.id]?.length ? models[prov.id] : prov.models;
              for (const m of provModels.slice(0, 2)) {
                list.push({
                  id: `${prov.id}:${m}`,
                  label: `${prov.label} · ${m}`,
                  route: "cloud",
                  baseUrl: url,
                  apiKey: key || undefined,
                  modelId: m,
                  protocol: prov.capabilities.protocol,
                });
              }
            }
            return list;
          }}
          onAdopt={(prompt, content, modelLabel) => {
            const active = store.activeSession();
            const userMsg: ChatMessage = { id: nextId("msg"), role: "user", content: prompt };
            const assistantMsg: ChatMessage = {
              id: nextId("msg"),
              role: "assistant",
              content,
              modelName: modelLabel,
            };
            updateSession(active.id, (s) => ({
              ...s,
              updatedAt: Date.now(),
              messages: [...s.messages, userMsg, assistantMsg],
            }));
            showNotice(tr(store.locale(), "compare.adoptedNotice", { model: modelLabel }));
          }}
          onClose={() => store.compareModalPrompt.set(null)}
        />
      </If>

      <If when={!desktop && remoteBridge.remoteScreenOpen()}>
        <RemoteScreenModal
          open={remoteBridge.remoteScreenOpen}
          locale={store.locale}
          remoteConfig={store.remoteDesktop}
          remoteConnected={store.remoteConnected}
          remoteRttMs={store.remoteRttMs}
          hostCapabilities={store.remoteHostCapabilities}
          onRetryConnection={remoteBridge.retryRemoteConnection}
          onClose={() => remoteBridge.remoteScreenOpen.set(false)}
          onNotice={showNotice}
        />
      </If>

      <If when={props.notificationsOpen()}>
        <NotificationCenterModal
          open={props.notificationsOpen}
          desktop={desktop}
          locale={store.locale}
          onSelectSession={(id) => {
            if (store.sessions().some((s) => s.id === id)) onSelectSession(id);
          }}
          onClose={() => props.setNotificationsOpen(false)}
          onNotice={showNotice}
        />
      </If>

      <ActionMenuHost locale={store.locale} />

      {/* Notices, clear of the composer; on a phone over the title and between its buttons.
          The offer to undo stays for a while */}
      <If when={Boolean(store.notice()) || Boolean(store.undoOffer())}>
        <View
          class={`absolute flex-col gap-2 ${
            desktop
              ? "top-14 right-5 items-end"
              : store.noticeAction()
                ? "left-4 right-4 items-center"
                : "left-14 right-14 items-center"
          }`}
          style={{
            zIndex: Z_LAYER.TOAST,
            pointerEvents: "box-none",
            ...(!desktop ? { top: Math.max(safeArea().top, 12) } : {}),
          }}
        >
          <If when={Boolean(store.undoOffer())}>
            <View class={NOTICE_WIDTH} role="status" accessibilityLiveRegion="polite">
              <View class={NOTICE_CLASS}>
                <NoticeText text={() => store.undoOffer()?.text ?? ""} />
                <View
                  role="button"
                  class={`${desktop ? "py-1" : "min-h-11 -my-2 justify-center"} px-2 rounded-md hover:opacity-80 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring`}
                  onPress={() => store.undoOffer()?.undo()}
                >
                  <Text class="text-xs leading-4 font-semibold text-background underline">
                    {tr(store.locale(), "notices.undo")}
                  </Text>
                </View>
              </View>
            </View>
          </If>
          <If when={Boolean(store.notice())}>
            <NoticeCard
              text={store.notice}
              isFailure={store.isNoticeFailure}
              action={store.noticeAction}
              onPress={() => {
                batch(() => {
                  store.notice.set("");
                  store.noticeAction.set(null);
                });
              }}
            />
          </If>
        </View>
      </If>
    </>
  );
}

/** On a phone it covers the title below it whole. */
const NOTICE_CLASS = `px-3.5 py-2 rounded-xl bg-foreground shadow-lg flex-row items-center gap-2 ${
  isMobilePlatform() ? "min-h-11 justify-center" : "max-w-sm"
}`;
const NOTICE_WIDTH = isMobilePlatform() ? "w-full max-w-sm" : "max-w-full";

export function NoticeCard(props: {
  text: () => string;
  isFailure?: () => boolean;
  action?: () => { label: string; onPress: () => void } | null;
  onPress: () => void;
}) {
  return (
    <View
      class={NOTICE_WIDTH}
      role={props.isFailure?.() ? "alert" : "status"}
      accessibilityLiveRegion={props.isFailure?.() ? "assertive" : "polite"}
    >
      <View class={NOTICE_CLASS}>
        <View
          role="button"
          class="flex-1 min-w-0 flex-row items-center gap-2 active:opacity-80 transition-opacity"
          onPress={props.onPress}
        >
          <NoticeText text={props.text} isFailure={props.isFailure} />
        </View>
        <If when={Boolean(props.action?.())}>
          <View
            role="button"
            class={`${isMobilePlatform() ? "min-h-11 -my-2 justify-center" : "py-1"} px-2 rounded-md hover:opacity-80 active:scale-95 shrink-0`}
            onPress={() => {
              const act = props.action?.();
              props.onPress();
              act?.onPress();
            }}
          >
            <Text class="text-xs leading-4 font-semibold text-background underline">
              {props.action?.()?.label ?? ""}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}

function NoticeText(props: { text: () => string; isFailure?: () => boolean }) {
  return (
    <>
      <If when={props.isFailure?.()}>
        <View class="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
      </If>
      <Scroll class="shrink min-w-0 max-h-60">
        <Text class="text-xs leading-4 font-medium text-background">{props.text()}</Text>
      </Scroll>
    </>
  );
}

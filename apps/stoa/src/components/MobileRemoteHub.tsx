import { computed, effect, keyboardFrame, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { friendlyModelName } from "../inference/model-names";
import { formatDisplayRemoteHost, type RemoteDesktopConfig } from "../remote-client";
import { cliModeName } from "./permission-text";
import { PageHeader } from "./PageHeader";
import { Icon } from "./Icon";
import { PairComputerForm } from "./PairComputerForm";
import { ConfirmActionButton } from "./settings/shared";
import { openActionMenu, type ActionMenuItem } from "./ui/ActionMenu";
import { Z_LAYER } from "./ui/layers";

export interface MobileRemoteHubProps {
  locale: () => Locale;
  devices: () => RemoteDesktopConfig[];
  activeDevice: () => RemoteDesktopConfig | null;
  connected: () => boolean;
  rttMs?: () => number | null;
  lastError?: () => string;
  /** The thread that waits for an answer, by title. */
  waitingTitle: () => string | null;
  modelName?: () => string;
  autoRoute?: () => boolean;
  workspaceDir?: () => string;
  permissionMode?: () => "readonly" | "ask" | "auto";
  /** "Look only" was set at the computer, so it cannot be lifted here. */
  permissionLocked?: () => boolean;
  cliPermission?: () => { name: string; mode: string } | null;
  onOpenModelPicker?: () => void;
  /** "auto" can only be turned on at the computer itself. */
  onSetPermission?: (mode: "readonly" | "ask") => void;
  /** Whether the link was a pairing link. */
  onPairDesktop: (rawLink: string) => boolean;
  onPairByPin?: (hostOrIp: string, pin: string) => Promise<boolean>;
  onRetryConnection?: () => void;
  onSelectDevice: (id: string) => void;
  onRenameDevice?: (id: string, name: string) => void;
  onUnpairDevice: (id?: string) => void;
  screenSupported?: () => boolean;
  onOpenRemoteScreen: () => void;
  onShowWaiting: () => void;
  onBack: () => void;
  onNotice: (msg: string) => void;
  autoExpandManual?: () => boolean;
  onConsumeAutoExpandManual?: () => void;
}

/** The phone's page about its computer: connect one, see whether it answers, open its screen. */
export function MobileRemoteHub(props: MobileRemoteHubProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const modelName = () => friendlyModelName(props.modelName?.() ?? "");
  const otherWaysOpen = signal(false);
  const showAddForm = signal(false);
  const editingDeviceId = signal<string | null>(null);
  const nameDraft = signal("");

  const startRename = (id: string, currentName: string) => {
    editingDeviceId.set(id);
    nameDraft.set(currentName);
  };

  const commitRename = (id: string) => {
    const next = nameDraft().trim();
    editingDeviceId.set(null);
    if (next) props.onRenameDevice?.(id, next);
  };

  const renderRenameRow = (id: string) => (
    <View class="flex-row items-center gap-2 pt-2">
      <Input
        autoFocus
        accessibilityLabel={L("remote.renamePlaceholder")}
        class="flex-1 min-w-0 h-11 px-3 rounded-xl bg-secondary border border-input text-sm text-foreground placeholder:text-muted-foreground"
        placeholder={L("remote.renamePlaceholder")}
        value={nameDraft()}
        onChange={(e) => nameDraft.set(e.value)}
        onSubmit={() => commitRename(id)}
      />
      <View
        role="button"
        class="h-11 px-3.5 rounded-xl bg-primary items-center justify-center active:opacity-85"
        onPress={() => commitRename(id)}
      >
        <Text class="text-xs font-medium text-primary-foreground">{L("settings.relaySave")}</Text>
      </View>
      <View
        role="button"
        class="h-11 px-3 rounded-xl bg-secondary items-center justify-center active:opacity-85"
        onPress={() => editingDeviceId.set(null)}
      >
        <Text class="text-xs font-medium text-muted-foreground">{L("common.cancel")}</Text>
      </View>
    </View>
  );

  effect(() => {
    if (props.autoExpandManual?.()) {
      otherWaysOpen.set(true);
      if (props.devices().length > 0) showAddForm.set(true);
      props.onConsumeAutoExpandManual?.();
    }
  });

  const activeInfo = () => {
    const dev = props.activeDevice();
    return dev ? formatDisplayRemoteHost(dev.url) : null;
  };

  const otherDevices = computed(() => {
    const activeId = props.activeDevice()?.id;
    return props.devices().filter((d) => d.id !== activeId);
  });

  const permLabel = () => {
    const cli = props.cliPermission?.();
    if (cli) return cli.mode ? `${cli.name} · ${cliModeName(props.locale(), cli.mode)}` : cli.name;
    const m = props.permissionMode?.() ?? "ask";
    if (m === "readonly") return L("composer.permReadonlyTitle");
    if (m === "auto") return L("composer.permAutoTitle");
    return L("composer.permAskTitle");
  };

  const pickPermission = () => {
    const cli = props.cliPermission?.();
    if (cli) return props.onNotice(L("mobileHub.permissionAtComputer", { name: cli.name }));
    const current = props.permissionMode?.() ?? "ask";
    const mode = (id: "ask" | "readonly", label: I18nKey, note: I18nKey, disabled = false): ActionMenuItem => ({
      id,
      label: L(label),
      note: L(note),
      checked: current === id,
      disabled,
      onSelect: () => {
        if (current !== id) props.onSetPermission?.(id);
      },
    });
    const isLocked = props.permissionLocked?.() ?? false;
    openActionMenu({
      title: L("mobileHub.cardPermission"),
      items: [
        mode("ask", "composer.permAskTitle", isLocked ? "remoteProblem.permissionLocked" : "composer.permAskDesc", isLocked),
        {
          id: "auto",
          label: L("composer.permAutoTitle"),
          note: L("mobileHub.permAutoAtComputer"),
          checked: current === "auto",
          disabled: true,
          onSelect: () => {},
        },
        mode("readonly", "composer.permReadonlyTitle", "composer.permReadonlyDesc"),
      ],
    });
  };

  const status = () => {
    if (props.connected()) {
      const info = activeInfo();
      const rtt = props.rttMs?.();
      return [
        L("remote.online"),
        info ? (info.isRelay ? L("remote.viaRelay") : "Wi-Fi") : "",
        typeof rtt === "number" && rtt > 0 ? `${Math.round(rtt)}ms` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    return L(props.lastError?.() ? "remote.cannotReach" : "remote.connecting");
  };

  const renderRow = (label: string, value: () => string, onPress: () => void) => (
    <View
      role="button"
      class="px-4 min-h-12 flex-row items-center gap-3 active:bg-muted transition-colors border-b border-border/50"
      onPress={() => onPress()}
    >
      <Text class="text-sm text-muted-foreground shrink-0">{label}</Text>
      <Text class="flex-1 min-w-0 text-sm text-foreground text-right" style={{ numberOfLines: 1 }}>
        {value()}
      </Text>
      <Icon name="chevron-right" size={13} tone="muted" />
    </View>
  );

  const renderPairingForm = (closable = false) => (
    <View class="w-full rounded-2xl bg-secondary border border-border/60 p-5 flex-col gap-2">
      <If when={closable}>
        <View
          role="button"
          class="self-end h-11 px-4 rounded-full bg-secondary items-center justify-center active:scale-95"
          onPress={() => showAddForm.set(false)}
        >
          <Text class="text-sm font-medium text-muted-foreground">{L("common.cancel")}</Text>
        </View>
      </If>
      {/* Remounted when "enter a link" is asked for, so it starts opened */}
      <Each of={[otherWaysOpen()]} key={(open) => String(open)}>
        {(open) => (
          <PairComputerForm
            locale={props.locale}
            otherWaysOpen={open()}
            onPairLink={props.onPairDesktop}
            onPairByPin={props.onPairByPin}
            onNotice={props.onNotice}
            onDone={() => showAddForm.set(false)}
          />
        )}
      </Each>
    </View>
  );

  return (
    <View
      class="absolute inset-0 flex-col bg-background"
      style={{
        zIndex: Z_LAYER.PAGE,
        paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom),
        paddingLeft: safeArea().left,
        paddingRight: safeArea().right,
      }}
      onPanEnd={(e) => {
        if (!e.cancelled && e.origin.x < 44 && e.translation.x > 64 && Math.abs(e.translation.x) > Math.abs(e.translation.y) * 1.3) {
          props.onBack();
        }
      }}
    >
      <View class="px-3 pb-1.5" style={{ paddingTop: Math.max(safeArea().top, 12) }}>
        <PageHeader
          title={() => L("mobileNav.remoteTitle")}
          backLabel={() => L("settings.backToChat")}
          onBack={props.onBack}
        />
      </View>

      <Scroll keyboardShouldPersistTaps="handled" class="flex-1" contentClass="px-4 pt-2 pb-8 flex-col gap-4">
        <If when={props.waitingTitle() !== null}>
          <View
            role="button"
            class="w-full min-h-12 rounded-r-xl bg-secondary border-l-2 border-amber-500 px-4 py-3 flex-row items-center gap-3 active:opacity-85"
            onPress={() => props.onShowWaiting()}
          >
            <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
              {L("task.waitingElsewhere", { title: props.waitingTitle() ?? "" })}
            </Text>
            <Icon name="chevron-right" size={15} tone="foreground" />
          </View>
        </If>

        <If
          when={props.devices().length > 0}
          else={
            renderPairingForm(false)
          }
        >
          {/* The computer in use (single flat surface, zero nested inner cards) */}
          <View class="w-full rounded-2xl bg-secondary border border-border/60 p-4 flex-col gap-4">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-3 flex-1 min-w-0">
                <View
                  class={`w-11 h-11 rounded-2xl items-center justify-center shrink-0 ${
                    props.connected() ? "bg-emerald-500/15" : "bg-amber-500/15"
                  }`}
                >
                  <Icon
                    name="monitor"
                    size={20}
                    tone={props.connected() ? "foreground" : "muted"}
                  />
                </View>
                <View class="flex-1 min-w-0">
                  <Text class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                    {props.activeDevice()?.name ?? L("mobileNav.remoteTitle")}
                  </Text>
                  <View class="flex-row items-center gap-1.5 mt-0.5">
                    <View
                      class={`w-2 h-2 rounded-full ${
                        props.connected() ? "bg-emerald-500" : "bg-amber-500"
                      }`}
                    />
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {status()}
                    </Text>
                  </View>
                </View>
              </View>
              <View class="flex-row items-center gap-1 shrink-0">
                <If when={Boolean(props.onRenameDevice) && Boolean(props.activeDevice())}>
                  <View
                    role="button"
                    accessibilityLabel={L("remote.renameDevice")}
                    class="w-11 h-11 rounded-xl items-center justify-center active:bg-muted transition-colors"
                    onPress={() => {
                      const d = props.activeDevice();
                      if (d) startRename(d.id, d.name);
                    }}
                  >
                    <Icon name="pen-line" size={15} tone="muted" />
                  </View>
                </If>
                <ConfirmActionButton
                  label={L("common.delete")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={() => props.onUnpairDevice(props.activeDevice()?.id)}
                />
              </View>
            </View>
            <If when={Boolean(props.activeDevice()) && editingDeviceId() === props.activeDevice()?.id}>
              {renderRenameRow(props.activeDevice()!.id)}
            </If>

            {/* Why it does not answer, or what it is set to */}
            <If
              when={props.connected()}
              else={
                <View class="w-full border-t border-border/60 pt-3.5 flex-col gap-3">
                  <If when={Boolean(props.lastError?.())}>
                    <Text class="text-xs text-muted-foreground leading-5">{props.lastError?.() ?? ""}</Text>
                  </If>
                  <View class="flex-row items-center gap-2">
                    <If when={Boolean(props.onRetryConnection)}>
                      <View
                        role="button"
                        class="flex-1 h-11 rounded-xl bg-primary items-center justify-center active:opacity-85"
                        onPress={() => props.onRetryConnection?.()}
                      >
                        <Text class="text-sm font-semibold text-primary-foreground">
                          {L("mobileNav.retryNowBtn")}
                        </Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      class="flex-1 h-11 rounded-xl bg-background border border-border items-center justify-center active:bg-muted"
                      onPress={() => showAddForm.update((v) => !v)}
                    >
                      <Text class="text-sm font-medium text-foreground">
                        {L("mobileNav.repairBtn")}
                      </Text>
                    </View>
                  </View>
                </View>
              }
            >
              <View class="flex-col gap-3 border-t border-border/60 pt-1">
                <View class="flex-col">
                  {renderRow(
                    L("mobileHub.cardModel"),
                    () =>
                      props.autoRoute?.()
                        ? modelName()
                          ? `${L("task.runsAuto")} · ${modelName()}`
                          : L("task.runsAuto")
                        : modelName() || "—",
                    () => props.onOpenModelPicker?.(),
                  )}
                  {renderRow(L("mobileHub.cardPermission"), permLabel, pickPermission)}
                  <View class="px-4 min-h-12 py-2 flex-row items-center gap-3">
                    <Text class="text-sm text-muted-foreground shrink-0">{L("mobileHub.cardWorkspace")}</Text>
                    <Text class="flex-1 min-w-0 text-sm text-foreground text-right" style={{ numberOfLines: 3 }}>
                      {(props.workspaceDir?.() ?? "").trim() || L("mobileHub.noWorkspace")}
                    </Text>
                  </View>
                </View>

                <If when={props.screenSupported ? props.screenSupported() : true}>
                  <View
                    role="button"
                    class="w-full h-12 rounded-xl bg-primary flex-row items-center justify-center gap-2 active:opacity-85 transition-colors"
                    onPress={() => props.onOpenRemoteScreen()}
                  >
                    <Icon name="monitor" size={16} tone="primary-foreground" />
                    <Text class="text-sm font-semibold text-primary-foreground">
                      {L("mobileHub.openRemoteScreenBtn")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>

          </View>

          {/* Other paired computers */}
          <If when={otherDevices().length > 0}>
            <View class="flex-col gap-1.5">
              <Text class="px-2 text-xs font-medium text-muted-foreground">
                {L("mobileNav.pairedDevicesLabel")}
              </Text>
              <View class="rounded-2xl bg-secondary border border-border/60 overflow-hidden">
                <Each of={otherDevices()} key={(d) => d.id}>
                  {(dev, idx) => {
                    const info = () => formatDisplayRemoteHost(dev().url);
                    return (
                      <View
                        class={`px-4 py-2.5 flex-col ${
                          idx() < otherDevices().length - 1 ? "border-b border-border/50" : ""
                        }`}
                      >
                        <View class="min-h-11 flex-row items-center justify-between gap-2">
                          <View
                            role="button"
                            class="flex-1 min-w-0 min-h-11 flex-row items-center gap-2.5"
                            onPress={() => props.onSelectDevice(dev().id)}
                          >
                            <View class="w-2 h-2 rounded-full bg-muted-foreground/40 shrink-0" />
                            <View class="flex-1 min-w-0">
                              <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                                {dev().name}
                              </Text>
                              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                                {info().isRelay ? L("remote.viaRelay") : `Wi-Fi · ${info().host}`}
                              </Text>
                            </View>
                          </View>
                          <View class="flex-row items-center gap-1 shrink-0">
                            <If when={Boolean(props.onRenameDevice)}>
                              <View
                                role="button"
                                accessibilityLabel={L("remote.renameDevice")}
                                class="w-11 h-11 rounded-xl items-center justify-center active:bg-muted transition-colors"
                                onPress={() => startRename(dev().id, dev().name)}
                              >
                                <Icon name="pen-line" size={14} tone="muted" />
                              </View>
                            </If>
                            <ConfirmActionButton
                              label={L("common.delete")}
                              confirmLabel={L("common.deleteShort")}
                              onConfirm={() => props.onUnpairDevice(dev().id)}
                            />
                          </View>
                        </View>
                        <If when={editingDeviceId() === dev().id}>
                          {renderRenameRow(dev().id)}
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>

          {/* Add or re-pair */}
          <If
            when={showAddForm()}
            else={
              <View
                role="button"
                class="w-full h-11 rounded-full bg-card border border-border/70 items-center justify-center active:bg-muted transition-all"
                onPress={() => showAddForm.set(true)}
              >
                <Text class="text-sm font-medium text-foreground">
                  {L("remote.addAnotherDesktop")}
                </Text>
              </View>
            }
          >
            {renderPairingForm(true)}
          </If>
        </If>
      </Scroll>
    </View>
  );
}

import { effect, signal, Text, View } from "nsh";
import { revealPath } from "nsh/desktop";
import { tr, type I18nKey } from "../../i18n";
import { appNotifications, clearAllNotifications } from "../../notifications";
import {
  clearAllStoredCredentials,
  clearPartialDownloads,
  clearRuntimeBinaries,
  clearRuntimeCaches,
  deleteLocalModelFile,
  formatBytes,
  inspectStorageUsage,
  inspectStoredCredentials,
  summarizeExternalModelCaches,
  type ExternalCacheGroup,
  type StorageUsageReport,
  type StoredCredentialEntry,
} from "../../storage-maintenance";
import { getMonoFontFamily } from "../../theme";
import { ConfirmActionButton, SectionLabel, type SettingsModalProps } from "./shared";

/**
 * Self-contained Local Storage, Cache Cleanup, Model/Runtime Management,
 * Thread Backup/Restore, External Cache summary & Keychain Credentials card.
 */
export function StorageCard(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const storageUsage = signal<StorageUsageReport | null>(null);
  const externalCaches = signal<ExternalCacheGroup[]>([]);
  const storedCreds = signal<StoredCredentialEntry[]>([]);
  const modelsListOpen = signal(false);
  const storageBusy = signal(false);

  const monoStyle = () => (getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {});

  const refreshStorageUsage = () => {
    storageBusy.set(true);
    const jobs: [
      Promise<StorageUsageReport | null>,
      Promise<ExternalCacheGroup[]>,
      Promise<StoredCredentialEntry[]>,
    ] = [
      props.desktop ? inspectStorageUsage() : Promise.resolve(null),
      props.desktop ? summarizeExternalModelCaches(props.externalGgufs()) : Promise.resolve([]),
      inspectStoredCredentials(),
    ];
    void Promise.all(jobs)
      .then(([report, ext, creds]) => {
        if (report) storageUsage.set(report);
        externalCaches.set(ext);
        storedCreds.set(creds);
      })
      .finally(() => {
        storageBusy.set(false);
      });
  };

  effect(() => {
    refreshStorageUsage();
  });

  const handleClearRuntimeCaches = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearRuntimeCaches()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedCacheNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearPartialDownloads = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearPartialDownloads()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedPartialsNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleDeleteLocalModel = (filePath: string, name: string) => {
    if (storageBusy()) return;
    if (props.runningModelId()) props.onStopEngine();
    storageBusy.set(true);
    void deleteLocalModelFile(filePath)
      .then((res) => {
        if (res.ok) {
          props.onNotice(
            L("storage.deletedModelNotice", { name, size: formatBytes(res.freedBytes) }),
          );
          props.onScanExternalGgufs();
        } else if (res.error) {
          props.onNotice(res.error);
        }
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearRuntimeBinaries = () => {
    if (storageBusy()) return;
    if (props.runningModelId()) props.onStopEngine();
    storageBusy.set(true);
    void clearRuntimeBinaries()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedRuntimeNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearAllCredentials = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearAllStoredCredentials()
      .then((count) => {
        props.onCredentialsCleared?.();
        props.onNotice(L("storage.clearedCredsNotice", { count }));
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  return (
    <View class="flex-col gap-1.5">
      <View class="flex-row items-center justify-between">
        <SectionLabel title={L("storage.sectionTitle")} />
        <If when={props.desktop && Boolean(storageUsage())}>
          <Text class="text-xs text-muted-foreground" style={monoStyle()}>
            {L("storage.totalLabel", { size: formatBytes(storageUsage()?.totalBytes ?? 0) })}
          </Text>
        </If>
      </View>
      <View class="rounded-xl bg-card border border-border/80">
        <If when={props.desktop}>
          <View class="px-4 py-3.5 flex-col gap-3">
            <Text class="text-xs text-muted-foreground leading-4">{L("storage.desktopDesc")}</Text>

            <View class="rounded-lg bg-secondary/60 border border-border/60 px-3 py-2 flex-col gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-foreground">{L("storage.kvSlots")}</Text>
                <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                  {formatBytes(storageUsage()?.kvSlotsBytes ?? 0)} · {storageUsage()?.kvSlotsCount ?? 0}
                </Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-foreground">{L("storage.tempCache")}</Text>
                <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                  {formatBytes(storageUsage()?.tempCacheBytes ?? 0)} · {storageUsage()?.tempCacheCount ?? 0}
                </Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-foreground">{L("storage.partialDownloads")}</Text>
                <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                  {formatBytes(storageUsage()?.partialDownloadsBytes ?? 0)} · {storageUsage()?.partialDownloadsCount ?? 0}
                </Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-foreground">{L("storage.runtimeBinaries")}</Text>
                <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                  {formatBytes(storageUsage()?.runtimeBytes ?? 0)} · {storageUsage()?.runtimeCount ?? 0}
                </Text>
              </View>
              <View class="h-px bg-border/60 my-0.5" />
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-muted-foreground">{L("storage.threadsData")}</Text>
                <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                  {formatBytes(storageUsage()?.threadsBytes ?? 0)} · {storageUsage()?.threadsCount ?? 0}
                </Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-muted-foreground">{L("storage.modelsData")}</Text>
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                    {formatBytes(storageUsage()?.modelsBytes ?? 0)} · {storageUsage()?.modelsCount ?? 0}
                  </Text>
                  <If when={(storageUsage()?.modelFiles.length ?? 0) > 0}>
                    <View
                      role="button"
                      class="px-1.5 py-0.5 rounded bg-card border border-border/80 hover:bg-muted active:scale-95"
                      onPress={() => modelsListOpen.update((v) => !v)}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {modelsListOpen() ? L("storage.hideModelsBtn") : L("storage.manageModelsBtn")}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>
            </View>

            {/* Expandable Per-Model Delete List (GGUF + Whisper) */}
            <If when={modelsListOpen() && (storageUsage()?.modelFiles.length ?? 0) > 0}>
              <View class="rounded-lg bg-secondary/40 border border-border/60 p-2 flex-col gap-1.5">
                <Each of={storageUsage()?.modelFiles ?? []} key={(m) => m.path}>
                  {(m) => (
                    <View class="flex-row items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-card/70 border border-border/40">
                      <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                        <View class="px-1.5 py-0.5 rounded bg-secondary">
                          <Text class="text-xs font-medium text-muted-foreground">
                            {m().kind === "whisper" ? "Whisper" : "GGUF"}
                          </Text>
                        </View>
                        <Text class="text-xs text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                          {m().name}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-2 shrink-0">
                        <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                          {formatBytes(m().size)}
                        </Text>
                        <ConfirmActionButton
                          label={L("common.delete")}
                          confirmLabel={L("common.deleteShort")}
                          onConfirm={() => handleDeleteLocalModel(m().path, m().name)}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            {/* Action Row */}
            <View class="flex-row flex-wrap items-center gap-1.5">
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
                onPress={handleClearRuntimeCaches}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {storageBusy() ? L("storage.working") : L("storage.clearCachesBtn")}
                </Text>
              </View>
              <If when={(storageUsage()?.partialDownloadsCount ?? 0) > 0}>
                <ConfirmActionButton
                  label={L("storage.clearPartialsBtn")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={handleClearPartialDownloads}
                />
              </If>
              <If when={(storageUsage()?.runtimeCount ?? 0) > 0}>
                <ConfirmActionButton
                  label={L("storage.clearRuntimeBtn")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={handleClearRuntimeBinaries}
                />
              </If>
              <If when={Boolean(props.onExportThreadsBackup)}>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                  onPress={props.onExportThreadsBackup}
                >
                  <Text class="text-xs font-medium text-foreground">
                    {L("storage.backupThreadsBtn")}
                  </Text>
                </View>
              </If>
              <If when={Boolean(props.onImportThreadsBackup)}>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                  onPress={props.onImportThreadsBackup}
                >
                  <Text class="text-xs font-medium text-foreground">
                    {L("storage.importThreadsBtn")}
                  </Text>
                </View>
              </If>
              <If when={Boolean(props.onPruneOldThreads)}>
                <ConfirmActionButton
                  label={L("storage.pruneOldThreadsBtn")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={() => props.onPruneOldThreads?.()}
                />
              </If>
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                onPress={refreshStorageUsage}
              >
                <Text class="text-xs font-medium text-foreground">{L("storage.refreshBtn")}</Text>
              </View>
              <If when={Boolean(storageUsage()?.dataDir)}>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                  onPress={() => {
                    const dir = storageUsage()?.dataDir;
                    if (dir) void revealPath(dir).catch(() => undefined);
                  }}
                >
                  <Text class="text-xs font-medium text-muted-foreground">
                    {L("storage.openFolderBtn")}
                  </Text>
                </View>
              </If>
            </View>

            {/* Read-Only External Shared Model Caches */}
            <If when={externalCaches().length > 0}>
              <View class="pt-2 border-t border-border/60 flex-col gap-1">
                <Text class="text-xs font-medium text-muted-foreground">
                  {L("storage.externalCachesTitle")}
                </Text>
                <Each of={externalCaches()} key={(g) => g.source}>
                  {(g) => (
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs text-foreground/85">{g().source}</Text>
                      <Text class="text-xs text-muted-foreground" style={monoStyle()}>
                        {formatBytes(g().bytes)} · {g().count}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>

        <If when={!props.desktop}>
          <View class="px-4 py-3.5 flex-col gap-2.5">
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 min-w-0">
                <Text class="text-sm font-medium text-foreground">
                  {L("storage.mobileCacheTitle")}
                </Text>
                <Text class="text-xs text-muted-foreground mt-0.5">
                  {L("storage.mobileCacheDesc", { count: appNotifications().length })}
                </Text>
              </View>
              <ConfirmActionButton
                label={L("storage.clearCachesBtn")}
                confirmLabel={L("common.deleteShort")}
                onConfirm={() => {
                  clearAllNotifications();
                  props.onNotice(L("storage.mobileClearedNotice"));
                }}
              />
            </View>
            <If when={Boolean(props.onExportThreadsBackup) || Boolean(props.onImportThreadsBackup)}>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <If when={Boolean(props.onExportThreadsBackup)}>
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 active:scale-95"
                    onPress={props.onExportThreadsBackup}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("storage.backupThreadsBtn")}
                    </Text>
                  </View>
                </If>
                <If when={Boolean(props.onImportThreadsBackup)}>
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 active:scale-95"
                    onPress={props.onImportThreadsBackup}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("storage.importThreadsBtn")}
                    </Text>
                  </View>
                </If>
                <If when={Boolean(props.onPruneOldThreads)}>
                  <ConfirmActionButton
                    label={L("storage.pruneOldThreadsBtn")}
                    confirmLabel={L("common.deleteShort")}
                    onConfirm={() => props.onPruneOldThreads?.()}
                  />
                </If>
              </View>
            </If>
          </View>
        </If>

        {/* Stored Credentials Inventory & Sign-Out All (all platforms) */}
        <View class="px-4 py-3 border-t border-border/60 flex-col gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 min-w-0">
              <Text class="text-xs font-medium text-foreground">
                {L("storage.credentialsTitle")}
              </Text>
              <Text class="text-xs text-muted-foreground mt-0.5">
                {storedCreds().length > 0
                  ? L("storage.credentialsCount", { count: storedCreds().length })
                  : L("storage.credentialsEmpty")}
              </Text>
            </View>
            <If when={storedCreds().length > 0}>
              <ConfirmActionButton
                label={L("storage.clearCredsBtn")}
                confirmLabel={L("common.deleteShort")}
                onConfirm={handleClearAllCredentials}
              />
            </If>
          </View>
          <If when={storedCreds().length > 0}>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={storedCreds()} key={(c) => c.id}>
                {(c) => (
                  <View class="px-2 py-0.5 rounded-full bg-secondary border border-border/60">
                    <Text class="text-xs text-foreground/85">{c().label}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

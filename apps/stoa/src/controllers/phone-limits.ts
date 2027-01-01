import { type CliAgentId, cliOnlyLooks, isInsideHome } from "../cli-backend";
import { safeHomedir } from "../platform";
import type { AppStore } from "../store/useAppStore";

/** Whether a CLI, or with null an API or local model, may only look, in a way that a phone cannot lift. */
const isHeldToLooking = (store: AppStore, cli: CliAgentId | null): boolean =>
  cli ? cliOnlyLooks(cli, store.cliModes()[cli]) : isReadonlyLocked(store);

/** While the computer only looks, a phone may not choose a model that could change something. */
export const mayPhoneChoose = (store: AppStore, cli: CliAgentId | null): boolean =>
  !isHeldToLooking(store, store.cliPermission()?.id ?? null) || isHeldToLooking(store, cli);

/** Read-only that was set at the computer is only lifted there. */
export const isReadonlyLocked = (store: AppStore): boolean =>
  store.permissionMode() === "readonly" && !store.isReadonlyFromPhone();

const MAX_PHONE_FOLDERS = 12;

/** The folders a phone may choose from: those worked in here before, the one used last first. */
export function phoneFolders(store: AppStore, homeDir = safeHomedir()): string[] {
  if (!homeDir) return [];
  const used = [...store.sessions()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map((s) => s.workspaceDir);
  return [...new Set([store.workspaceDir(), ...used])]
    .filter((dir): dir is string => Boolean(dir) && isInsideHome(dir ?? "", homeDir))
    .slice(0, MAX_PHONE_FOLDERS);
}

/** Whether a phone may have been offered this folder, which newer ones can have pushed off the list since. */
export const isPhoneFolder = (store: AppStore, dir: string, homeDir = safeHomedir()): boolean =>
  Boolean(homeDir) &&
  isInsideHome(dir, homeDir) &&
  (dir === store.workspaceDir() || store.sessions().some((s) => s.workspaceDir === dir));

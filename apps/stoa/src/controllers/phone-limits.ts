import { type CliAgentId, cliOnlyLooks } from "../cli-backend";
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

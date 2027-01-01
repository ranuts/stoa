import { effect, untracked } from "nsh";
import type { AppStore } from "../store/useAppStore";

/**
 * Tells the store whether something covers the conversation, so that a request which comes meanwhile is
 * shown above it. One the page or the list of conversations has shown already is not raised again.
 * `mayHide` is for what no request is shown above, but which may keep it from being seen.
 */
export function trackAskCover(store: AppStore, isCovered: () => boolean, mayHide: () => boolean) {
  effect(() => {
    const covered = isCovered();
    store.overlayActive.set(covered);
    const ask = store.pendingApproval() ?? store.pendingAskUser();
    if (!ask || covered || mayHide() || untracked(store.shownAskIds).includes(ask.id)) return;
    store.shownAskIds.update((ids) => [...ids.slice(-99), ask.id]);
  });
}

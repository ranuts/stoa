import { effect } from "nsh";
import { expect, test } from "nsh/test";
import { createAppStore, trackPersistedStoreSignals } from "../store/useAppStore";

test("trackPersistedStoreSignals triggers reactive watchers on persisted signal changes without full snapshots", () => {
  const store = createAppStore(false);
  let runs = 0;
  effect(() => {
    trackPersistedStoreSignals(store);
    runs++;
  });
  expect(runs).toBe(1);
  // Composer draft typing persists via lightweight saveDraftsOnly without triggering full index.json saves
  store.draft.set("hello");
  expect(runs).toBe(1);
  store.temperature.set(0.5);
  expect(runs).toBe(2);
  store.workspaceDir.set("/tmp/demo");
  expect(runs).toBe(3);
  // Transient UI-only signals must not trigger persistence
  store.searchOpen.set(true);
  expect(runs).toBe(3);
});

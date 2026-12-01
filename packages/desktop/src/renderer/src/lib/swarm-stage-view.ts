import { useSyncExternalStore } from "react";

export type SwarmStageView = "board" | "lanes" | "constellation";

const STORAGE_KEY = "omp-ui:swarm-stage-view";

interface ViewStore {
  view: SwarmStageView;
  listeners: Set<() => void>;
}

let store: ViewStore | null = null;

function readSaved(): SwarmStageView {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "board" || saved === "lanes" || saved === "constellation") return saved;
  } catch {
    // Storage unavailable: fallback applies.
  }
  return "board";
}

function getStore(): ViewStore {
  if (store === null) {
    store = { view: readSaved(), listeners: new Set() };
  }
  return store;
}

export function useSwarmStageView(): SwarmStageView {
  const s = getStore();
  return useSyncExternalStore(
    (cb) => {
      s.listeners.add(cb);
      return () => s.listeners.delete(cb);
    },
    () => s.view,
  );
}

export function setSwarmStageView(next: SwarmStageView): void {
  const s = getStore();
  if (next === s.view) return;
  s.view = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Persisting is best-effort; in-memory value still applies.
  }
  for (const cb of s.listeners) cb();
}

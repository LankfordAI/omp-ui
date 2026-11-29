import { useSyncExternalStore } from "react";

/**
 * Inspector rail Session pane block order (#1424): the user's arrangement of
 * the pane's blocks. A view preference, not session state, so it lives
 * outside the store and outside the version-gated DesktopViewStateV1
 * snapshot — its own localStorage key (the sidebar-section-open reasoning).
 *
 * The stored blob is a JSON array, written only when the order differs from
 * the default, so Reset = delete one key. Parse accepts *only* a permutation
 * of {@link SESSION_PANE_BLOCKS} — same set, each exactly once; anything else
 * (a legacy shorter array, duplicates, unknown ids, broken JSON) falls back
 * to the default order.
 */

export const SESSION_PANE_BLOCKS = [
  "context", "stats", "model", "session", "queue", "notes", "voice",
] as const;

export type SessionPaneBlock = (typeof SESSION_PANE_BLOCKS)[number];

export const DEFAULT_SESSION_PANE_ORDER: readonly SessionPaneBlock[] = SESSION_PANE_BLOCKS;

const STORAGE_KEY = "omp-ui.inspectorSessionOrder.v1";

/** Drag payload MIME for block drag-to-arrange (plain HTML5 DnD, no library). */
export const INSPECTOR_BLOCK_MIME = "application/x-omp-ui-inspector-block";

export function isSessionPaneBlock(value: string): value is SessionPaneBlock {
  return (SESSION_PANE_BLOCKS as readonly string[]).includes(value);
}

function isPermutation(value: unknown): value is SessionPaneBlock[] {
  if (!Array.isArray(value) || value.length !== SESSION_PANE_BLOCKS.length) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !isSessionPaneBlock(entry)) return false;
    if (seen.has(entry)) return false;
    seen.add(entry);
  }
  return true;
}

function load(): readonly SessionPaneBlock[] {
  return parseInspectorSessionOrder(readStoredRaw());
}

function readStoredRaw(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Parse + validate: only a full permutation of SESSION_PANE_BLOCKS; anything else falls back to the default. */
export function parseInspectorSessionOrder(raw: string | null): readonly SessionPaneBlock[] {
  if (raw === null) return DEFAULT_SESSION_PANE_ORDER;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_SESSION_PANE_ORDER;
  }
  return isPermutation(parsed) ? [...parsed] : DEFAULT_SESSION_PANE_ORDER;
}

let order: readonly SessionPaneBlock[] = load();
const listeners = new Set<() => void>();

function emit(): void {
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function equalsDefault(candidate: readonly SessionPaneBlock[]): boolean {
  return candidate.every((id, index) => id === DEFAULT_SESSION_PANE_ORDER[index]);
}

/** The pane's current block order; identity is stable until the order changes. */
export function useInspectorSessionOrder(): readonly SessionPaneBlock[] {
  return useSyncExternalStore(subscribe, () => order);
}

export function setInspectorSessionOrder(next: readonly SessionPaneBlock[]): void {
  if (!isPermutation(next)) return;
  order = [...next];
  try {
    if (equalsDefault(order)) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Persisting is best-effort; the in-memory value still applies.
  }
  emit();
}

export function resetInspectorSessionOrder(): void {
  order = DEFAULT_SESSION_PANE_ORDER;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: the in-memory reset still applies.
  }
  emit();
}

export function inspectorSessionOrderIsDefault(): boolean {
  return equalsDefault(order);
}

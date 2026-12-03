import { useSyncExternalStore } from "react";
import type { TranscriptStyle } from "@omp-ui/core/types";

/**
 * Native transcript presentation styles (issue #1487).
 *
 * The store syncs the persisted `transcriptStyle` setting from the backend and
 * calls `applyTranscriptStyle` on changes, while the mirror below lets the
 * renderer paint the chosen style on its very first frame before the initial
 * backend snapshot resolves.
 */

export const TRANSCRIPT_STYLES: readonly TranscriptStyle[] = ["clean", "detailed"];

export const DEFAULT_TRANSCRIPT_STYLE_ID: TranscriptStyle = "clean";

/**
 * Mirror of the store's `transcriptStyle`. The renderer needs the presentation
 * mode before the first backend round-trip resolves, so localStorage — not the
 * backend — is the read path here.
 */
const KEY = "omp-ui.transcriptStyle";

/** Unknown id (older/newer host, hand-edited storage) degrades, never throws. */
export function resolveTranscriptStyle(id: string | undefined): TranscriptStyle {
  return id === "detailed" ? "detailed" : DEFAULT_TRANSCRIPT_STYLE_ID;
}

let current: TranscriptStyle = DEFAULT_TRANSCRIPT_STYLE_ID;
const listeners = new Set<() => void>();

/**
 * The single runtime writer. Guarded like `applyTranscriptWidth`: the store
 * calls this during its own boot, and the store's tests run in vitest's node
 * environment with no `document` and no `localStorage`.
 */
export function applyTranscriptStyle(style: TranscriptStyle): void {
  current = style;

  if (typeof document !== "undefined") {
    document.documentElement.dataset.transcriptStyle = style;
  }

  try {
    window.localStorage.setItem(KEY, style);
  } catch {
    // Storage unavailable (or no DOM at all): the style still applies.
  }

  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The applied style id — lets a caller skip a redundant re-apply. */
export function currentTranscriptStyleId(): TranscriptStyle {
  return current;
}

/** Current transcript style, live across every consumer. */
export function useTranscriptStyle(): TranscriptStyle {
  return useSyncExternalStore(subscribe, () => current);
}

// Boot from the persisted mirror so the first frame paints with the chosen
// style, well before the store's first backend round-trip resolves.
try {
  applyTranscriptStyle(resolveTranscriptStyle(window.localStorage.getItem(KEY) ?? undefined));
} catch {
  // No storage (or no DOM): the default is already applied.
}

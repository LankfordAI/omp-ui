/**
 * The native transcript renders a bounded tail window of render items
 * (issue #867, ADR-0057): DOM cost scales with the window, never with how long
 * a live tab has run. `frozenStart` null means follow mode.
 */
export const TRANSCRIPT_WINDOW_ROWS = 150;
/** Items one "load older" adds above the window. */
export const TRANSCRIPT_WINDOW_STEP = 150;
/** Items kept above a revealed target so it does not sit at the very top. */
export const TRANSCRIPT_REVEAL_CONTEXT = 20;
/** Minimum distance from the top, in px, that loads older items while reading. */
export const LOAD_OLDER_TRIGGER_PX = 600;
/** Max synchronous layout-effect backfill iterations before deferring to rAF. */
export const MAX_SYNC_AUTOFILL_STEPS = 8;

/** First rendered index for a transcript of `length` items. */
export function windowStart(
  length: number,
  frozenStart: number | null,
  windowRows: number = TRANSCRIPT_WINDOW_ROWS,
): number {
  const effectiveRows = Math.max(TRANSCRIPT_WINDOW_ROWS, windowRows);
  const tail = Math.max(0, length - effectiveRows);
  return frozenStart === null ? tail : Math.min(frozenStart, tail);
}

/** Distance from the top, in px, that triggers loading older items. */
export function scrollTriggerPx(clientHeight: number): number {
  return Math.max(LOAD_OLDER_TRIGGER_PX, clientHeight);
}

/**
 * Pure headroom check after DOM commit or resize:
 * - Never fires when `start <= 0` or `clientHeight <= 0` (hidden tab).
 * - Viewport starvation (`scrollHeight < clientHeight + buffer`) always fills.
 * - Reading continuation (`checkTopEdge`) fills while `scrollTop <= buffer`.
 */
export function needsHeadroomFill(params: {
  start: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  checkTopEdge: boolean;
}): boolean {
  if (params.start <= 0 || params.clientHeight <= 0) return false;
  const buffer = scrollTriggerPx(params.clientHeight);
  if (params.scrollHeight < params.clientHeight + buffer) return true;
  return params.checkTopEdge && params.scrollTop <= buffer;
}

/** Escalating step size: 150, 150, 300, 600, 1200, 2400 (capped). */
export function nextFillStep(consecutiveSteps: number): number {
  const shift = Math.max(0, Math.min(4, consecutiveSteps - 1));
  return TRANSCRIPT_WINDOW_STEP << shift;
}


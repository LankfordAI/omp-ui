// The context-breakdown wire contract. Pure — zero imports — because the
// renderer imports it directly via the @omp-ui/core/context-breakdown subpath,
// exactly like limits.ts. The generating half (which writes the extension
// file) lives in context-breakdown-extension.ts and consumes these same
// constants, so the two sides of the channel can never drift.

/**
 * `setStatus` key carrying the JSON per-category context breakdown. Routed,
 * never rendered raw.
 *
 * omp's rpc surface reports only the single context usage figure the gauge
 * ring reads (issue #1611). The extension context's
 * `ctx.getContextBreakdown()` — omp ≥ 19.4.7, upstream #14208 — is the same
 * readout the status line and the ACP `/context` report use; the generated
 * extension publishes its reduced view over this key.
 */
export const CONTEXT_BREAKDOWN_STATUS_KEY = "omp-ui:contextBreakdown";

/** Slash command the renderer sends to pull a fresh context breakdown. */
export const CONTEXT_BREAKDOWN_COMMAND = "omp-ui-context-breakdown";

/**
 * One coarse context category (omp ≥ 19.4.7 keeps this split stable):
 * `systemPrompt`, `systemTools`, `systemContext`, `instructionFiles`,
 * `skills`, `messages`, whose tokens sum to `usedTokens`. The wire carries
 * omp's own labels; unknown ids from a future omp pass through with them.
 */
export interface ContextBreakdownCategory {
  /** Stable category id from omp; the label when omp reports no id. */
  id: string;
  /** omp's display label for the category ("System prompt", …). */
  label: string;
  /** Tokens attributed to this category; always ≥ 0. */
  tokens: number;
}

/**
 * The stable context-breakdown wire view. `categories` sums to `usedTokens`;
 * `freeTokens` and `autoCompactBufferTokens` fill out the window beside it.
 */
export interface ContextBreakdownView {
  /** True when the extension reached the session and read a breakdown. */
  available: boolean;
  /** Populated when the extension could not read omp's surface. */
  unavailable?: string;
  categories: ContextBreakdownCategory[];
  usedTokens: number;
  freeTokens: number;
  /** Tokens auto-compaction keeps in reserve (omp's own figure). */
  autoCompactBufferTokens: number;
  /** Provider context window in tokens; 0 when unknown. */
  contextWindow: number;
  /** Where auto-compaction fires, in tokens; null when compaction is off. */
  thresholdTokens: number | null;
  /** Estimated snapcompact wire savings; null while the feature is off. */
  snapcompactSavedTokens: number | null;
  /** Snapcompact archive images included in the request behind the last reply (omp 19.8.16+). */
  archiveFrames?: number;
  /** "server" when the last reply's usage reports authoritative server-measured
   *  occupancy on omp >= 19.8.12, "estimate" when it explicitly reports a
   *  local estimate, absent when the harness exposes no source information. */
  occupancySource?: "server" | "estimate";
  /** Anchored server occupancy from the last reply; present only when
   *  occupancySource === "server". Not a live total. */
  serverMeasuredTokens?: number;
  /** Wall-clock ms of the snapshot; the HUD renders staleness from this. */
  fetchedAtMs: number;
}

/** Parses the JSON published on {@link CONTEXT_BREAKDOWN_STATUS_KEY}; null when malformed. */
export function parseContextBreakdown(text: string | undefined): ContextBreakdownView | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record.available !== true) {
    // An unavailable publisher still carries the reason to show.
    if (typeof record.unavailable === "string") {
      return {
        available: false,
        unavailable: record.unavailable,
        categories: [],
        usedTokens: 0,
        freeTokens: 0,
        autoCompactBufferTokens: 0,
        contextWindow: 0,
        thresholdTokens: null,
        snapcompactSavedTokens: null,
        fetchedAtMs: 0,
      };
    }
    return null;
  }
  const rawCategories = Array.isArray(record.categories) ? record.categories : [];
  const categories: ContextBreakdownCategory[] = [];
  for (const entry of rawCategories) {
    if (entry === null || typeof entry !== "object") continue;
    const category = entry as Record<string, unknown>;
    if (typeof category.label !== "string" || category.label.trim() === "") continue;
    categories.push({
      id: typeof category.id === "string" && category.id !== "" ? category.id : category.label,
      label: category.label,
      tokens:
        typeof category.tokens === "number" && Number.isFinite(category.tokens)
          ? Math.max(0, Math.floor(category.tokens))
          : 0,
    });
  }
  const occupancySource =
    record.occupancySource === "server" || record.occupancySource === "estimate"
      ? record.occupancySource
      : undefined;
  const serverMeasuredTokens =
    typeof record.serverMeasuredTokens === "number" &&
    Number.isFinite(record.serverMeasuredTokens) &&
    record.serverMeasuredTokens > 0
      ? Math.floor(record.serverMeasuredTokens)
      : undefined;
  const archiveFrames =
    typeof record.archiveFrames === "number" &&
    Number.isFinite(record.archiveFrames) &&
    record.archiveFrames > 0
      ? Math.floor(record.archiveFrames)
      : undefined;
  return {
    available: true,
    categories,
    usedTokens: num(record.usedTokens),
    freeTokens: num(record.freeTokens),
    autoCompactBufferTokens: num(record.autoCompactBufferTokens),
    contextWindow: num(record.contextWindow),
    thresholdTokens:
      typeof record.thresholdTokens === "number" && Number.isFinite(record.thresholdTokens)
        ? Math.max(0, Math.floor(record.thresholdTokens))
        : null,
    snapcompactSavedTokens:
      typeof record.snapcompactSavedTokens === "number" && Number.isFinite(record.snapcompactSavedTokens)
        ? Math.max(0, Math.floor(record.snapcompactSavedTokens))
        : null,
    ...(occupancySource !== undefined ? { occupancySource } : {}),
    ...(occupancySource === "server" && serverMeasuredTokens !== undefined ? { serverMeasuredTokens } : {}),
    ...(archiveFrames !== undefined ? { archiveFrames } : {}),
    fetchedAtMs: num(record.fetchedAtMs),
  };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

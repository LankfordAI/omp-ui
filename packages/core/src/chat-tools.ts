import { TOOL_ENABLED_KEYS } from "./omp-capability-keys";
import type { ScopedCapabilitiesResult } from "./types";

/**
 * Chat-scope tool enablement (issue #1579). Chats (ADR-0059) have no project
 * directory, so their per-tool gates live in the omp-ui registry as a
 * tool → boolean map and ride into every chat spawn/resume through the
 * `--config` overlay `writeChatOverlay` produces. These helpers fold that map
 * into the global capability catalog for display, and keep the stored map
 * internally consistent across tools that share one settings gate.
 */

export interface ChatToolRows {
  /** Global-scope catalog with chat overrides folded into `enabled`. */
  result: ScopedCapabilitiesResult;
  /** Tool → explicit override, as stored (already gate-key collapsed). */
  overrides: Record<string, boolean>;
}

/** One chat tool gate flip (issue #1579). */
export interface ChatToolOverrideRequest {
  tool: string;
  enabled: boolean;
}

/** Drop one chat tool override back to the global value (issue #1579). */
export interface ChatToolClearRequest {
  tool: string;
}

/**
 * Collapse sibling tools sharing one gate key (the `checkpoint`/`rewind` pair)
 * so the map can never disagree with itself: when both appear, the entry whose
 * tool comes first in `TOOL_ENABLED_KEYS` wins. Entries for tools not in the
 * table are kept verbatim — they stay inert (the overlay writer drops unknown
 * names), and an omp downgrade that re-publishes them restores their effect.
 */
export function normalizeChatToolOverrides(
  raw: Record<string, boolean>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  // gate key → index in TOOL_ENABLED_KEYS of the entry currently winning it.
  const claimed = new Map<string, number>();
  for (const [tool, value] of Object.entries(raw)) {
    const index = TOOL_ENABLED_KEYS.findIndex((gate) => gate.tool === tool);
    if (index < 0) {
      out[tool] = value;
      continue;
    }
    const gate = TOOL_ENABLED_KEYS[index];
    if (gate === undefined) continue;
    const holder = claimed.get(gate.key);
    if (holder !== undefined && holder <= index) continue;
    // Drop any sibling this entry displaces, then claim the key.
    for (const other of Object.keys(out)) {
      const otherGate = TOOL_ENABLED_KEYS.find((gateRow) => gateRow.tool === other);
      if (otherGate !== undefined && otherGate.key === gate.key) delete out[other];
    }
    claimed.set(gate.key, index);
    out[tool] = value;
  }
  return out;
}

/**
 * Return the map with `tool` (and every tool sharing its gate key) set to
 * `enabled`. Toggling `checkpoint` also writes `rewind`: the pair shares one
 * settings key, and the overlay would otherwise have to guess which entry
 * wins. Unknown tools throw — nothing unnamed ever enters the registry.
 */
export function withChatToolOverride(
  raw: Record<string, boolean>,
  tool: string,
  enabled: boolean,
): Record<string, boolean> {
  const gate = TOOL_ENABLED_KEYS.find((row) => row.tool === tool);
  if (gate === undefined) throw new Error(`refusing to toggle unknown tool gate: ${tool}`);
  const next = withoutChatToolOverride(raw, tool);
  for (const row of TOOL_ENABLED_KEYS) {
    if (row.key === gate.key) next[row.tool] = enabled;
  }
  return next;
}

/** Return the map with `tool` and its gate-key siblings deleted (fallback to global). */
export function withoutChatToolOverride(
  raw: Record<string, boolean>,
  tool: string,
): Record<string, boolean> {
  const gate = TOOL_ENABLED_KEYS.find((row) => row.tool === tool);
  if (gate === undefined) throw new Error(`refusing to toggle unknown tool gate: ${tool}`);
  const next: Record<string, boolean> = {};
  for (const [name, value] of Object.entries(raw)) {
    const row = TOOL_ENABLED_KEYS.find((candidate) => candidate.tool === name);
    if (row !== undefined && row.key === gate.key) continue;
    next[name] = value;
  }
  return next;
}

/**
 * Fold the chat overrides into a global catalog for display: an overridden
 * row shows its stored boolean regardless of the global layer. Rows are
 * otherwise untouched (the layer badge keeps naming where the global value
 * comes from; the renderer flags overridden rows from `overrides` itself).
 */
export function applyChatToolOverrides(
  globalCatalog: ScopedCapabilitiesResult,
  overrides: Record<string, boolean>,
): ScopedCapabilitiesResult {
  if (globalCatalog.tools.status !== "available") return globalCatalog;
  const tools = globalCatalog.tools.items.map((row) =>
    Object.prototype.hasOwnProperty.call(overrides, row.tool)
      ? { ...row, enabled: overrides[row.tool] ?? null }
      : row,
  );
  return { ...globalCatalog, tools: { ...globalCatalog.tools, items: tools } };
}

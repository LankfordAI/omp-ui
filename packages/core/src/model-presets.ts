// Pure RPC saved model presets contract (omp 19.9.0, issue #1990). Zero
// Node/Electron imports so both main (`native-share.ts`) and renderer
// (`frame-reduction.ts`, `ModelPresetControl`, `SessionHud`, `CardHome`) share
// the exact same version gate and parser.

import { compareVersions } from "./semver";

export const MODEL_PRESETS_MIN_OMP = "19.9.0";

export interface ModelPresetsState {
  names: string[];
  active: string | null;
}

/** True when the owning tab's omp version is known to support model presets. */
export function supportsModelPresets(version: string | null): boolean {
  if (version === null) return false;
  return compareVersions(version, MODEL_PRESETS_MIN_OMP) >= 0;
}

/**
 * Parse a `modelPresets` snapshot object from `get_state`.
 * - Accepts an array of nonblank strings, deduplicated in reported order.
 * - Keeps hand-edited names verbatim as text (no normalization).
 * - Accepts only a string or null for `active`; an active name outside the
 *   deduplicated `names` list displays as `null`.
 * - An empty `names` array is a valid snapshot.
 */
export function parseModelPresetsState(value: unknown): ModelPresetsState | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (!Array.isArray(obj.names)) return null;

  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of obj.names) {
    if (typeof item !== "string") continue;
    if (item.trim().length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    names.push(item);
  }

  let active: string | null = null;
  if (obj.active === null) {
    active = null;
  } else if (typeof obj.active === "string") {
    active = seen.has(obj.active) ? obj.active : null;
  } else {
    return null;
  }

  return { names, active };
}

/**
 * Extract `modelPresets` from a full `get_state` response frame.
 * - Returns `undefined` for unrelated or failed frames.
 * - For a successful `response` / `get_state` frame, returns the parsed
 *   snapshot, or `null` when missing or invalid (clearing stale state).
 */
export function modelPresetsStateFromFrame(
  frame: unknown,
): ModelPresetsState | null | undefined {
  if (frame === null || typeof frame !== "object") return undefined;
  const f = frame as Record<string, unknown>;
  if (f.type !== "response" || f.command !== "get_state") return undefined;
  if (f.success !== true) return undefined;
  const data = f.data;
  if (data === null || typeof data !== "object") return null;
  return parseModelPresetsState((data as Record<string, unknown>).modelPresets);
}

/** Structural equality for skipping no-op store patches. */
export function modelPresetsEqual(
  a: ModelPresetsState | null,
  b: ModelPresetsState | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.active !== b.active) return false;
  if (a.names.length !== b.names.length) return false;
  for (let i = 0; i < a.names.length; i++) {
    if (a.names[i] !== b.names[i]) return false;
  }
  return true;
}

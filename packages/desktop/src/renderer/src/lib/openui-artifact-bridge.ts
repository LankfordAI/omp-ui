import type { ArtifactJson, ArtifactJsonObject } from "@omp-ui/core/artifacts";
import type { OpenUiToolProvider } from "../components/OpenUiSurface";

const ARTIFACT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Converts ArtifactDataSnapshot.userState (artifact keys without leading `$`)
 * into OpenUI's `$`-prefixed initialState map.
 */
export function artifactStateToOpenUiInitialState(
  userState: ArtifactJsonObject | null | undefined,
): Record<string, unknown> | undefined {
  if (!userState) return undefined;
  const entries = Object.entries(userState);
  if (entries.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (!ARTIFACT_KEY_RE.test(key) || UNSAFE_KEYS.has(key)) continue;
    out[`$${key}`] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Computes a minimal CAS state patch (`set` / `remove`) from an OpenUI
 * `onStateUpdate` snapshot relative to the last persisted `ArtifactJsonObject`.
 *
 * Contract verified against `@openuidev/react-lang` (`useOpenUIState`):
 * `onStateUpdate` always receives `store.getSnapshot()` — the full reactive
 * store map initialized with every `$`-prefixed key from `initialState` (even
 * keys not referenced by `$`-bindings) plus all declared `$` state variables.
 * Absent keys are therefore genuine removals (or non-`$` keys filtered out
 * here), while non-JSON values (`undefined`, functions, symbols) are skipped.
 * Only `$`-prefixed reactive variables whose stripped key is a valid artifact
 * key are persisted.
 */
export function diffOpenUiStateToArtifactPatch(
  nextState: Record<string, unknown>,
  previousState: ArtifactJsonObject,
): { set: ArtifactJsonObject; remove: string[]; nextPersisted: ArtifactJsonObject } | null {
  const candidate: ArtifactJsonObject = {};
  for (const [rawKey, rawValue] of Object.entries(nextState)) {
    if (!rawKey.startsWith("$")) continue;
    const key = rawKey.slice(1);
    if (!ARTIFACT_KEY_RE.test(key) || UNSAFE_KEYS.has(key)) continue;
    if (rawValue === undefined || typeof rawValue === "function" || typeof rawValue === "symbol") continue;
    try {
      const normalized = JSON.parse(JSON.stringify(rawValue)) as ArtifactJson;
      candidate[key] = normalized;
    } catch {
      // Skip non-JSON-serializable values.
    }
  }

  const set: ArtifactJsonObject = {};
  const remove: string[] = [];
  let changed = false;

  for (const [key, value] of Object.entries(candidate)) {
    if (!Object.hasOwn(previousState, key) || JSON.stringify(previousState[key]) !== JSON.stringify(value)) {
      set[key] = value;
      changed = true;
    }
  }
  for (const key of Object.keys(previousState)) {
    if (!Object.hasOwn(candidate, key)) {
      remove.push(key);
      changed = true;
    }
  }

  if (!changed) return null;
  return { set, remove, nextPersisted: candidate };
}

/**
 * Builds a strictly read-only local `toolProvider` exposing only the snapshot's
 * stored datasets to OpenUI `Query("<datasetId>", {}, default)` statements.
 */
export function buildOpenUiDatasetToolProvider(
  datasets: Record<string, ArtifactJson> | null | undefined,
): OpenUiToolProvider | null {
  if (!datasets) return null;
  const entries = Object.entries(datasets);
  if (entries.length === 0) return null;
  const provider: OpenUiToolProvider = {};
  for (const [id, value] of entries) {
    if (!ARTIFACT_KEY_RE.test(id) || UNSAFE_KEYS.has(id)) continue;
    provider[id] = async () => value;
  }
  return Object.keys(provider).length > 0 ? provider : null;
}

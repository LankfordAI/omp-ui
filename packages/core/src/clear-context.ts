import { compareVersions } from "./semver";

/**
 * omp 19.3 added the `clear_context` rpc command (upstream PR #20355,
 * docs/rpc.md): reset the model's working context in place — session id,
 * title, model, settings and transcript file are kept; the transcript gains a
 * reset boundary and extensions receive `session_clear`. Older binaries have
 * no such verb, so the renderer hides the action below it.
 */
export const CLEAR_CONTEXT_MIN_OMP = "19.3.0";

/** Unknown version is unsupported: an older omp has no clear_context verb. */
export function supportsClearContext(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, CLEAR_CONTEXT_MIN_OMP) >= 0;
}

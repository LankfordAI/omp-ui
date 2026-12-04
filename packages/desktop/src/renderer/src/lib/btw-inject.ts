import { compareVersions } from "@omp-ui/core/semver";

/** omp's rpc-ui gained `btw.inject` in 18.16.0 (upstream can1357/oh-my-pi#17618). */
export const BTW_INJECT_MIN_OMP = "18.16.0";

/**
 * omp 19.4.3 added the `inject` option to the RPC `btw` command and a
 * top-level `inject` field on the completed `btw_record` frame carrying the
 * server-parsed steering prompt (upstream can1357/oh-my-pi#21389, issue #1578).
 * Not registered against `MIN_SUPPORTED_OMP`: below 19.4.3 omp-ui keeps the
 * client-side `splitBtwInject` path without passing `inject: true` on `btw`.
 */
export const BTW_NATIVE_INJECT_MIN_OMP = "19.4.3";

/** Unknown version hides the feature: an older omp never drafts `<inject>`
 *  blocks and renders none, so the affordance needs 18.16. */
export function supportsBtwInject(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, BTW_INJECT_MIN_OMP) >= 0;
}

/**
 * True when omp accepts `inject: true` on the RPC `btw` command and emits the
 * parsed steering prompt in `btw_record.inject` (omp ≥ 19.4.3). Unknown
 * version stays false so older binaries never receive the new option.
 */
export function supportsNativeBtwInject(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, BTW_NATIVE_INJECT_MIN_OMP) >= 0;
}

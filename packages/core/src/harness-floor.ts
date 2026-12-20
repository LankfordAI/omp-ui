/**
 * The oldest omp harness this release supports. The floor covers every
 * per-feature `*_MIN_OMP` gate and may rise to retire old-harness behavior.
 * Below it, the launch check auto-upgrades.
 *
 * Lives in its own module so renderer surfaces can import the floor without
 * the barrel's Node-only update machinery; omp-update re-exports it, so
 * `@omp-ui/core` stays a valid path for main-process callers.
 *
 * CI proves only the pinned current harness (.github/workflows/check.yml);
 * bump this floor in the same change that adopts a newer omp's features.
 * 19.8.6 is adopted with the omp v19.8.3–v19.8.6 parity ports (#1835–#1839,
 * #1843, #1853): `providers.deltaTunnel` rename, 19.8.3 settings rows, native
 * RPC plan mode, 19.8.3 `get_state` fields, SubQ provider,
 * `paste.autoFileThreshold`, `live.idleStopMinutes`, `task.promptCacheFanout`,
 * and `display.requestStatusDelaySeconds`.
 */
export const MIN_SUPPORTED_OMP = "19.8.6";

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
 * 19.6.1 is adopted with the omp v19.6.x ports already in-tree — precise
 * mode (#1747), `display.usage.*` usage lines (#1749), and the stall
 * watchdog key (#1753) — and retires `out://`: its support window ends at
 * 19.6.1 (#1751), so no supported harness pins `out.enabled` anymore.
 */
export const MIN_SUPPORTED_OMP = "19.6.1";

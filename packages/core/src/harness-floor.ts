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
 * 19.9.1 is adopted with the omp v19.9.0/19.9.1 feature ports (#1989, #1990,
 * #1991, #1992, #2004, #2005, #2006): unified `media.enabled` / `media`
 * approval subject, saved model presets, eval media results, hosted model
 * discovery/job collection, Anthropic Fast served-tier reporting and per-model
 * Responses compatibility overrides.
 */
export const MIN_SUPPORTED_OMP = "19.9.1";

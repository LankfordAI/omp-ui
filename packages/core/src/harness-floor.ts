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
 * 19.5.0 is adopted with the omp v19.5.0 triage (issue #1717) ports —
 * `providers.anthropic.dumpRefusals` and `providers.webSearchProviderChoice`
 * settings rows (#1719), composer integration mentions (#1720), and retired
 * `relocateForeignReasoning` (#1721) — so every supported harness has them.
 */
export const MIN_SUPPORTED_OMP = "19.5.0";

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
 * 19.8.11 is adopted with the omp v19.8.7–v19.8.11 feature ports (#1895):
 * Sarvam, Neuralwatt, and Fireworks Nexus providers, `task.capEffortAtParent`,
 * `tools.agentCursorStyle`, `thinkingTitles`, `modelRoleStorage`, Grok Voice
 * 3.0 (`live.model`), RPC `todo_updated`, `/loop`, RPC-native `/goal`, and
 * mid-turn aside folding, parking, and actionable `/btw` steers.
 */
export const MIN_SUPPORTED_OMP = "19.8.11";

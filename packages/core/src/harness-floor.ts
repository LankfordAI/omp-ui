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
 * 19.4.9 requires 19.4's `toolCommandPromptDelivery` in `agent-session.ts`
 * so `before_agent_start` system-prompt appending preserves the tool-command catalog.
 */
export const MIN_SUPPORTED_OMP = "19.4.9";

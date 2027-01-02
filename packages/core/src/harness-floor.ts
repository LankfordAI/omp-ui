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
 * 19.9.2 is adopted with the omp v19.9.2 feature ports (#2029–#2037, #2038):
 * live RPC runtime controls (`set_paused`, `set_sleep_prevention`, advisor
 * reviewing state), paged entry and message history (`get_entries`,
 * `get_messages_page`), session local file browsing, forge mentions, `/tan`
 * and `/plan-review`, Council broker approval correlation, Side question
 * thinking streaming, and full-resolution tool image originals.
 */
export const MIN_SUPPORTED_OMP = "19.9.2";

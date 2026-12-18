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
 * 19.8.2 is adopted with the omp v19.7.1–v19.8.2 parity ports (#1814–#1818,
 * #1820–#1821, #1825, #1827–#1829): `/reload` / `/reload keep`, Antigravity/
 * Stencil/Tools/Input/MCP settings rows, `modelRoles.speech` TTS catalog,
 * attached approval cards, pasted leading-`!` guard, audio prompt attachments,
 * curated Stencil OAuth + `pricingStatus`, `btw-inject` / `steeringTarget:
 * aside`, and Stencil Cloud live voice.
 */
export const MIN_SUPPORTED_OMP = "19.8.2";

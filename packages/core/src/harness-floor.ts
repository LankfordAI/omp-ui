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
 * 19.7.0 is adopted with the omp v19.7.0 ports already in-tree — settings rows
 * for the new live-device, Gemini streaming, image-eviction, agent-cursor, and
 * immediate tool-change keys (#1765), and the reload-live-sessions `/refresh`
 * follow-up (#1766) — so every supported harness carries them. The earlier
 * 19.6.1 floor's `out://` retirement still holds: no supported harness pins
 * `out.enabled`.
 */
export const MIN_SUPPORTED_OMP = "19.7.0";

/**
 * The advisor catch-up wait (omp 19.4.10, issue #1667): the primary loop parks
 * at a turn boundary until its reviewers catch up, announcing the park with
 * `advisor_catchup_start` (`advisors`: the named advisors waited on — the
 * roster-less default advisor is not listed, so the array may be empty) and
 * releasing it with `advisor_catchup_end` (upstream
 * `session/session-advisors.ts`, docs/rpc.md).
 *
 * Pure — zero runtime imports, like `run-end`/`stream-activity` — so every
 * surface names the same wait with one definition.
 */

/** Ids the wait label lists before collapsing the rest to `+N` (mirrors upstream's working row). */
const LISTED_IDS = 3;

function describeWaitedIds(ids: readonly string[]): string | undefined {
  if (ids.length === 0) return undefined;
  if (ids.length === 1) return `advisor ${ids[0]}`;
  const listed = ids.slice(0, LISTED_IDS).join(", ");
  const more = ids.length > LISTED_IDS ? ` +${ids.length - LISTED_IDS}` : "";
  return `${ids.length} advisors: ${listed}${more}`;
}

/**
 * The working-row text while the run is parked on advisor review — upstream's
 * own copy (`formatAdvisorWaitLabel`, omp 19.4.10), so the omp TUI and the
 * omp-ui HUD name the wait identically. An empty list is the default advisor
 * waiting: it has no roster name, so nothing is named.
 */
export function formatAdvisorCatchupLabel(advisors: readonly string[]): string {
  const named = describeWaitedIds(advisors);
  return named ? `Waiting for review by ${named}` : "Waiting for advisor review";
}

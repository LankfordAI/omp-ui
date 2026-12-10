import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { DISPLAY_STEP_SUMMARIES_SETTING_GROUP } from "@omp-ui/core/omp-settings-keys";
import { Label } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";

/**
 * The omp page's "Step summaries" section (issue #1689): the boolean row for
 * `display.stepSummaries` (published since omp 19.4.11), which makes omp's
 * `tiny` model role caption each tool-calling step in one plain-English line
 * above its usage row — a billed side request per step, and the captions
 * render in omp's interactive TUI only. The row is listed only while
 * `display.showTokenUsage` reads true, mirroring omp's own
 * `condition: "tokenUsageShown"` listing rule (upstream v19.4.11
 * modes/settings.ts): a caption sits on the usage row that key shows, so an
 * off value leaves nothing to caption above. An omp that predates either key
 * publishes it, and the missing snapshot entry hides the row (a pre-19.4.11
 * binary has no step-summaries entry at all).
 */
export function StepSummariesSection({
  tokenUsageEntry,
  stepSummariesEntry,
  pendingKey,
  commit,
}: {
  /** The display.showTokenUsage snapshot entry; undefined when omp predates it. */
  tokenUsageEntry: OmpSettingEntry | undefined;
  /** The display.stepSummaries snapshot entry; undefined when omp predates it (pre-19.4.11). */
  stepSummariesEntry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  if (stepSummariesEntry === undefined || tokenUsageEntry?.value !== true) return null;

  return (
    <section className="px-4 pt-3">
      <Label>{DISPLAY_STEP_SUMMARIES_SETTING_GROUP.title}</Label>
      <div className="mt-1 divide-y divide-line-soft">
        <Row
          title={stepSummariesEntry.key}
          hint="Captions each tool-calling step with one plain-English line above its usage row, written by the tiny model role from the step's text, tool calls, and results (never your request or the thinking). Each caption is a billed request that may go to another provider unless models.offline is on. The captions show in omp's interactive TUI — PTY/terminal tabs and standalone CLI runs; native transcript tabs run omp in RPC mode, which does not generate them (surfacing them there is issue #1689). Changes apply to sessions started afterwards."
          badge={layerBadge(stepSummariesEntry.layer)}
        >
          <SettingControl
            entry={stepSummariesEntry}
            pendingKey={pendingKey}
            commit={commit}
          />
        </Row>
      </div>
    </section>
  );
}

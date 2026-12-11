import type { OmpSettingEntry, OmpSettingValue } from "@omp-ui/core/types";
import { DISPLAY_STEP_SUMMARIES_SETTING_GROUP } from "@omp-ui/core/omp-settings-keys";
import { Label } from "../ui";
import { Row, SettingControl, layerBadge } from "./rows";

/**
 * The "Step summaries" section (issue #1689): the boolean row for
 * `display.stepSummaries` (published since omp 19.4.11), which makes omp's
 * `tiny` model role caption each tool-calling step in one plain-English line
 * above its usage row — a billed side request per step. Captions render in
 * both native transcript tabs (via omp-ui's step-summaries bridge) and
 * interactive TUI / CLI sessions. Hidden only on pre-19.4.11 binaries that
 * omit `display.stepSummaries`.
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
  if (stepSummariesEntry === undefined) return null;

  const ptyNote =
    tokenUsageEntry?.value === true
      ? ""
      : " PTY/terminal tabs also need display.showTokenUsage on to show captions there; native transcript tabs always show usage rows and captions.";

  return (
    <section className="px-4 pt-3">
      <Label>{DISPLAY_STEP_SUMMARIES_SETTING_GROUP.title}</Label>
      <div className="mt-1 divide-y divide-line-soft">
        <Row
          title={stepSummariesEntry.key}
          hint={`Captions each tool-calling step with one plain-English line above its usage row, written by the tiny model role from the step's text, tool calls, and results (never your request or the thinking). Each caption is a billed request that may go to another provider unless models.offline is on. Captions render in both native transcript tabs (via omp-ui's bridge) and interactive TUI / CLI sessions.${ptyNote}`}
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

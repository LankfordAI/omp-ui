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
  usageEnabledEntry,
  usageItemsEntry,
  stepSummariesEntry,
  pendingKey,
  commit,
}: {
  /** The legacy display.showTokenUsage snapshot entry (pre-19.6.0). */
  tokenUsageEntry: OmpSettingEntry | undefined;
  /** The display.usage.enabled snapshot entry (omp 19.6.0+). */
  usageEnabledEntry?: OmpSettingEntry;
  /** The display.usage.items snapshot entry (omp 19.6.0+). */
  usageItemsEntry?: OmpSettingEntry;
  /** The display.stepSummaries snapshot entry; undefined when omp predates it (pre-19.4.11). */
  stepSummariesEntry: OmpSettingEntry | undefined;
  pendingKey: string | null;
  commit: (key: string, value: OmpSettingValue) => void;
}) {
  if (stepSummariesEntry === undefined) return null;

  const hasNewUsageKeys =
    usageEnabledEntry !== undefined || usageItemsEntry !== undefined;
  let ptyNote = "";
  if (hasNewUsageKeys) {
    const requestUsageShown =
      usageEnabledEntry?.value !== false &&
      Array.isArray(usageItemsEntry?.value) &&
      usageItemsEntry.value.some(
        (v) => typeof v === "string" && v.startsWith("request."),
      );
    if (!requestUsageShown) {
      ptyNote =
        " PTY/terminal tabs also need display.usage.enabled on with at least one request.* item in display.usage.items to show captions there; native transcript tabs always show usage rows and captions.";
    }
  } else if (tokenUsageEntry?.value !== true) {
    ptyNote =
      " PTY/terminal tabs also need display.showTokenUsage on to show captions there; native transcript tabs always show usage rows and captions.";
  }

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

import * as path from "node:path";
import { removeLineageArtifact, writeLineageArtifact } from "./lineage-artifact";

/**
 * The skills half of a session's capability overrides (issue #1431), spelled
 * the one way omp honours at spawn — a `--config` YAML overlay (the ADR-0038
 * pattern, like approvalMode). omp filters skills at discovery time with
 * `skills.ignoredSkills` (drop) and `skills.includeSkills`
 * (admit-only-when-set) globs, and it re-reads the settings snapshot taken at
 * process start, so a session-scope change applies on relaunch.
 *
 * Because an overlay REPLACES the whole value, the writer emits the COMPLETE
 * merged array — global layer ∪ project layer, minus names the session sets
 * true, plus names it sets false — never a delta (plan §1.2).
 *
 * No gate pins: a skill name cannot map to a `skills.enable*` root gate, so
 * enabling a skill whose root is gated off stays a settings concern (plan
 * §2.4). `includeSkills` is written only when it is already non-empty at some
 * layer — adding one name to an empty admit-filter would hide everything else.
 */

/** The overlay lives beside the transcript so it dies with the lineage. */
const OVERLAY_NAME = "omp-ui-capability-overrides.yml";

export function capabilityOverridesOverlayPath(lineageDir: string): string {
  return path.join(lineageDir, OVERLAY_NAME);
}

/** The resolved, complete arrays the overlay carries; null = write nothing. */
export interface ResolvedSkillOverrides {
  /**
   * Complete merged ignore array (global ∪ project, minus true-names, plus
   * false-names). An explicit empty array is emitted when the merge produced
   * empty but some layer or override contributed.
   */
  ignoredSkills: string[];
  /** Merged include array plus true-names; empty ⇒ the key is not written. */
  includeSkills: string[];
}

/** Quote a value as a YAML scalar the `--config` loader parses back exactly. */
function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

function renderOverlayYaml(resolved: ResolvedSkillOverrides): string {
  const lines: string[] = ["skills:"];
  lines.push(`  ignoredSkills: [${resolved.ignoredSkills.map(yamlScalar).join(", ")}]`);
  if (resolved.includeSkills.length > 0) {
    lines.push(`  includeSkills: [${resolved.includeSkills.map(yamlScalar).join(", ")}]`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Writes the overlay carrying this session's merged skill filters, and
 * returns the path to pass as `--config` — or null (removing a stale
 * artifact) when the session has nothing to say and omp's own config should
 * decide untouched.
 */
export function writeCapabilityOverridesOverlay(
  lineageDir: string,
  resolved: ResolvedSkillOverrides | null,
): string | null {
  const file = capabilityOverridesOverlayPath(lineageDir);
  if (resolved === null || (resolved.ignoredSkills.length === 0 && resolved.includeSkills.length === 0)) {
    removeLineageArtifact(file);
    return null;
  }
  return writeLineageArtifact(lineageDir, file, renderOverlayYaml(resolved));
}

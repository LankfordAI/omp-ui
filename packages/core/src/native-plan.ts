import { compareVersions } from "./semver";
import type { PlanReviewRequest, PlanReviewVerdict } from "./plan";

/**
 * omp 19.8.3 added native RPC plan mode (upstream PR can1357/oh-my-pi#23176):
 * `/plan on|off`, `get_state.planModeEnabled`, and a native plan-approval
 * `select`. Below it omp-ui drives plan mode through the generated
 * `omp-ui-plan` extension instead. Per-feature gate, not a floor bump —
 * same pattern as CLEAR_CONTEXT_MIN_OMP.
 */
export const NATIVE_PLAN_MIN_OMP = "19.8.3";

/** Unknown version is unsupported: an older omp has no native plan mode. */
export function supportsNativePlan(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, NATIVE_PLAN_MIN_OMP) >= 0;
}

/** Exact approval-select option that approves; upstream returns `value` verbatim, unvalidated. */
export const NATIVE_PLAN_APPROVE = "Approve and execute";
/** Exact approval-select option that sends the planner back for revision. */
export const NATIVE_PLAN_REFINE = "Refine plan";

const NATIVE_PLAN_OPTIONS: readonly string[] = [NATIVE_PLAN_APPROVE, NATIVE_PLAN_REFINE];
const LOCAL_BASENAME = /^[A-Za-z0-9_-]+\.(?:md|html)$/;

/**
 * Maps an absolute native plan path back to its `local://` reference when it
 * lives under the session artifacts dir's `local/` subdir (upstream
 * `artifactsDirectoryFor` + `resolveLocalRoot`): the path ends with
 * `/local/<basename>` and the basename is a plain slug file. Returns null for
 * cwd-relative or otherwise non-local files.
 */
export function nativePlanLocalRef(planFilePath: string, planAbsPath: string): string | null {
  if (planFilePath !== planAbsPath) return null;
  const segments = planAbsPath.split(/[\\/]+/);
  const localIdx = segments.lastIndexOf("local");
  if (localIdx === -1 || localIdx !== segments.length - 2) return null;
  const basename = segments[segments.length - 1] ?? "";
  if (!LOCAL_BASENAME.test(basename)) return null;
  return `local://${basename}`;
}

/**
 * Reads a native plan-approval `extension_ui_request` off a raw frame, or null
 * when it is not one. Strict: exact option pair in order, `approval: true`,
 * non-empty `planFilePath`, string `title`. `planFilePath` becomes the
 * `local://` reference when derivable; `planAbsPath` keeps the absolute wire
 * path for reads. Native plans are Markdown only and carry no `sourceHash`.
 */
export function parseNativePlanApproval(frame: unknown): PlanReviewRequest | null {
  if (frame === null || typeof frame !== "object" || Array.isArray(frame)) return null;
  const record = frame as Record<string, unknown>;
  if (record.type !== "extension_ui_request" || record.method !== "select") return null;
  if (record.approval !== true) return null;
  if (typeof record.planFilePath !== "string" || record.planFilePath === "") return null;
  if (typeof record.title !== "string") return null;
  const options = record.options;
  if (!Array.isArray(options) || options.length !== 2) return null;
  if (options[0] !== NATIVE_PLAN_OPTIONS[0] || options[1] !== NATIVE_PLAN_OPTIONS[1]) return null;
  const firstLine = record.title.split("\n")[0] ?? "";
  const match = /^Approve plan "(.+?)" and start implementation\?$/.exec(firstLine);
  return {
    title: match?.[1] ?? firstLine,
    planFilePath: nativePlanLocalRef(record.planFilePath, record.planFilePath) ?? record.planFilePath,
    planAbsPath: record.planFilePath,
    native: true,
  };
}

/** Translates a renderer verdict to the wire payload for a native gate. */
export function nativePlanResponseFor(verdict: PlanReviewVerdict): { value: string } | { cancelled: true } {
  switch (verdict) {
    case "execute":
    case "execute-linked":
      return { value: NATIVE_PLAN_APPROVE };
    case "refine":
      return { value: NATIVE_PLAN_REFINE };
    case "dismiss":
      return { cancelled: true };
  }
}
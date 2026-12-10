import { isObject } from "./guards";
import { FLEET_WAKE_TEXT_MAX } from "./fleet-wake";
import type { PlanImplementationSource, PlanReviewLoopMode, SessionPlanReviewMembership } from "./types";

/**
 * Pure, Node-free wire contract and prompt helpers for the experimental
 * Linked Plan-to-Build Review Loop (issue #1690).
 *
 * Exported via `@omp-ui/core/plan-review` for both main and renderer.
 */

export const PLAN_REVIEW_WAKE_CUSTOM_TYPE = "omp-ui:plan-review-wake";
export const PLAN_REVIEW_DEFAULT_MAX_EXCHANGES = 5;
export const PLAN_REVIEW_MIN_EXCHANGES = 1;
export const PLAN_REVIEW_MAX_EXCHANGES = 20;

export const PLAN_ASK_PLANNER_TOOL_NAME = "omp-ui_plan_ask_planner";
export const PLAN_SEND_BUILDER_TOOL_NAME = "omp-ui_plan_send_builder";
export const PLAN_REVIEW_COMPLETE_TOOL_NAME = "omp-ui_plan_review_complete";

export const PLAN_REVIEW_TOOLS = [
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_SEND_BUILDER_TOOL_NAME,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
] as const;

export const PLAN_REVIEW_LOOP_MODES = ["off", "manual", "on"] as const;

export function isPlanReviewLoopMode(value: unknown): value is PlanReviewLoopMode {
  return value === "off" || value === "manual" || value === "on";
}

export function isValidPlanReviewMaxExchanges(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PLAN_REVIEW_MIN_EXCHANGES &&
    value <= PLAN_REVIEW_MAX_EXCHANGES
  );
}

export function clampPlanReviewMaxExchanges(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return PLAN_REVIEW_DEFAULT_MAX_EXCHANGES;
  const rounded = Math.round(value);
  if (rounded < PLAN_REVIEW_MIN_EXCHANGES) return PLAN_REVIEW_MIN_EXCHANGES;
  if (rounded > PLAN_REVIEW_MAX_EXCHANGES) return PLAN_REVIEW_MAX_EXCHANGES;
  return rounded;
}

const PLAN_REVIEW_ID_PATTERN = /^[A-Za-z0-9._-]{1,160}$/;
const CARD_FIELD_MAX = 512;

export function isSessionPlanReviewMembership(value: unknown): value is SessionPlanReviewMembership {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 3) return false;
  if (typeof value.linkId !== "string" || !PLAN_REVIEW_ID_PATTERN.test(value.linkId)) return false;
  if (value.role !== "planner" && value.role !== "builder") return false;
  if (typeof value.partnerTabId !== "string" || value.partnerTabId.length === 0 || value.partnerTabId.length > CARD_FIELD_MAX) {
    return false;
  }
  return true;
}

export type PlanReviewPhase =
  | "building"
  | "awaiting-planner"
  | "reviewing"
  | "paused"
  | "approved"
  | "needs-human"
  | "closed";

export const ACTIVE_PLAN_REVIEW_PHASES: Readonly<Record<string, true>> = {
  building: true,
  "awaiting-planner": true,
  reviewing: true,
};

export const MODE_LOCKING_PLAN_REVIEW_PHASES: Readonly<Record<string, true>> = {
  building: true,
  "awaiting-planner": true,
  reviewing: true,
  paused: true,
};

export function isActivePlanReviewPhase(phase: PlanReviewPhase): boolean {
  return Object.hasOwn(ACTIVE_PLAN_REVIEW_PHASES, phase);
}

export function isModeLockingPlanReviewPhase(phase: PlanReviewPhase): boolean {
  return Object.hasOwn(MODE_LOCKING_PLAN_REVIEW_PHASES, phase);
}
export interface PlanReviewSummary {
  linkId: string;
  plannerTabId: string;
  builderTabId: string;
  planTitle: string;
  planFilePath: string;
  phase: PlanReviewPhase;
  exchanges: number;
  maxExchanges: number;
  reason: string | null;
  verdictSummary: string | null;
  updatedAt: string;
}

export interface StartLinkedPlanBuildWorktreeMint {
  branch: string;
  base: string | null;
  fromNewBase?: boolean;
  existingBranch?: boolean;
}

export interface StartLinkedPlanBuildRequest {
  planImplementationSource: PlanImplementationSource;
  advisor: boolean;
  advisorModel?: string | null;
  cols: number;
  rows: number;
  worktreeMint: StartLinkedPlanBuildWorktreeMint | null;
}

export interface StartLinkedPlanBuildResult {
  linkId: string;
  builderTabId: string;
}

export type PlanReviewWakeKind =
  | "build-finished"
  | "builder-question"
  | "planner-feedback"
  | "planner-answer";

export interface PlanReviewWakeCard {
  wakeId: string;
  linkId: string;
  kind: PlanReviewWakeKind;
  partnerTabId: string;
  planTitle: string;
  exchange: number;
  maxExchanges: number;
}

const PLAN_REVIEW_WAKE_KEYS = [
  "wakeId",
  "linkId",
  "kind",
  "partnerTabId",
  "planTitle",
  "exchange",
  "maxExchanges",
] as const;

const VALID_PLAN_REVIEW_WAKE_KINDS: Readonly<Record<string, true>> = {
  "build-finished": true,
  "builder-question": true,
  "planner-feedback": true,
  "planner-answer": true,
};

function boundedNonEmptyString(value: unknown, max = CARD_FIELD_MAX): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

/** Strict parser for a PlanReviewWakeCard: exact keys, validated fields, else null. */
export function parsePlanReviewWakeCard(value: unknown): PlanReviewWakeCard | null {
  if (!isObject(value)) return null;
  const keys = Object.keys(value);
  if (
    keys.length !== PLAN_REVIEW_WAKE_KEYS.length ||
    !PLAN_REVIEW_WAKE_KEYS.every((k) => Object.hasOwn(value, k))
  ) {
    return null;
  }
  const { wakeId, linkId, kind, partnerTabId, planTitle, exchange, maxExchanges } = value;
  if (typeof wakeId !== "string" || !PLAN_REVIEW_ID_PATTERN.test(wakeId)) return null;
  if (typeof linkId !== "string" || !PLAN_REVIEW_ID_PATTERN.test(linkId)) return null;
  if (typeof kind !== "string" || !Object.hasOwn(VALID_PLAN_REVIEW_WAKE_KINDS, kind)) return null;
  if (!boundedNonEmptyString(partnerTabId) || !boundedNonEmptyString(planTitle)) return null;
  if (typeof exchange !== "number" || !Number.isInteger(exchange) || exchange < 0) return null;
  if (
    typeof maxExchanges !== "number" ||
    !Number.isInteger(maxExchanges) ||
    maxExchanges < PLAN_REVIEW_MIN_EXCHANGES ||
    maxExchanges > 100
  ) {
    return null;
  }
  return {
    wakeId,
    linkId,
    kind: kind as PlanReviewWakeKind,
    partnerTabId,
    planTitle,
    exchange,
    maxExchanges,
  };
}

function capWakeText(text: string): string {
  if (text.length <= FLEET_WAKE_TEXT_MAX) return text;
  const suffix = "\n… (truncated)";
  return text.slice(0, FLEET_WAKE_TEXT_MAX - suffix.length) + suffix;
}

export interface PlanReviewBuildFinishedPromptArgs {
  planTitle: string;
  planFilePath: string;
  checkoutPath: string;
  branch: string | null;
  baseRef: string | null;
  builderSummary: string;
  diffStat: string;
  gitStatus: string;
  exchange: number;
  maxExchanges: number;
}

export function planReviewBuildFinishedText(args: PlanReviewBuildFinishedPromptArgs): string {
  const remaining = Math.max(0, args.maxExchanges - args.exchange);
  const lines: string[] = [
    `Linked builder finished its implementation run for "${args.planTitle}".`,
    "",
    `Plan reference: ${args.planFilePath}`,
    `Checkout: ${args.checkoutPath}`,
  ];
  if (args.branch) {
    lines.push(args.baseRef ? `Branch: ${args.branch} (base: ${args.baseRef})` : `Branch: ${args.branch}`);
  }
  lines.push(`Exchanges used: ${args.exchange}/${args.maxExchanges} (${remaining} remaining)`);

  if (args.builderSummary.trim().length > 0) {
    lines.push("", "Builder summary:", args.builderSummary.trim());
  }
  if (args.diffStat.trim().length > 0) {
    lines.push("", "Git diff --stat:", args.diffStat.trim());
  }
  if (args.gitStatus.trim().length > 0) {
    lines.push("", "Git status --short:", args.gitStatus.trim());
  }

  lines.push(
    "",
    "Review instructions (Plan mode — stay strictly read-only):",
    "1. Verify every requirement in the approved plan against the implementation in this checkout (inspect changed files, git diff, and run read-only checks/tests as needed).",
  );
  if (remaining > 0) {
    lines.push(
      `2. Only send the builder back via \`${PLAN_SEND_BUILDER_TOOL_NAME}\` for concrete unmet plan requirements, broken tests, or real defects — never for style nits or subjective preferences.`,
      `3. If the implementation satisfies the plan (or requires a human decision), call \`${PLAN_REVIEW_COMPLETE_TOOL_NAME}\` with status \`approved\` or \`needs-human\` and a concise summary.`,
    );
  } else {
    lines.push(
      `2. The automated exchange cap has been reached (0 remaining). Do NOT call \`${PLAN_SEND_BUILDER_TOOL_NAME}\`.`,
      `3. Call \`${PLAN_REVIEW_COMPLETE_TOOL_NAME}\` with status \`approved\` if the plan is satisfied, or \`needs-human\` detailing any remaining gaps.`,
    );
  }
  return capWakeText(lines.join("\n"));
}

export interface PlanReviewBuilderQuestionPromptArgs {
  planTitle: string;
  planFilePath: string;
  checkoutPath: string;
  question: string;
  context?: string;
  exchange: number;
  maxExchanges: number;
}

export function planReviewBuilderQuestionText(args: PlanReviewBuilderQuestionPromptArgs): string {
  const lines: string[] = [
    `Linked builder asked a clarifying question while implementing "${args.planTitle}".`,
    "",
    `Plan reference: ${args.planFilePath}`,
    `Checkout: ${args.checkoutPath}`,
    `Exchange: ${args.exchange}/${args.maxExchanges}`,
    "",
    "Question:",
    args.question.trim(),
  ];
  if (args.context && args.context.trim().length > 0) {
    lines.push("", "Builder context:", args.context.trim());
  }
  lines.push(
    "",
    `Answer the builder clearly using \`${PLAN_SEND_BUILDER_TOOL_NAME}\` (stay strictly read-only in Plan mode). ` +
      `If the question requires a human product/design decision you cannot resolve from the plan or repo, call \`${PLAN_REVIEW_COMPLETE_TOOL_NAME}\` with status \`needs-human\`.`,
  );
  return capWakeText(lines.join("\n"));
}

export interface PlanReviewPlannerMessagePromptArgs {
  kind: "planner-answer" | "planner-feedback";
  planTitle: string;
  planFilePath: string;
  message: string;
  exchange: number;
  maxExchanges: number;
}

export function planReviewPlannerMessageText(args: PlanReviewPlannerMessagePromptArgs): string {
  const header =
    args.kind === "planner-answer"
      ? `Planner answered your question for "${args.planTitle}" (exchange ${args.exchange}/${args.maxExchanges}):`
      : `Planner reviewed your implementation for "${args.planTitle}" and requested changes (exchange ${args.exchange}/${args.maxExchanges}):`;
  const footer =
    args.kind === "planner-answer"
      ? "Continue implementing the plan in this shared checkout. When finished, summarize what you changed and verified, and end your turn so the planner can review."
      : "Address every requested fix in this shared checkout, verify your changes, summarize what you fixed, and end your turn for re-review.";
  return capWakeText([header, "", `Plan reference: ${args.planFilePath}`, "", args.message.trim(), "", footer].join("\n"));
}

export const LINKED_BUILDER_CONTRACT_SUFFIX =
  "\n\n---\nLinked Plan Review:\n" +
  `This build is linked to its planning session. If you hit an ambiguity or plan conflict, call \`${PLAN_ASK_PLANNER_TOOL_NAME}\` and end your turn to wait for the planner's answer. ` +
  "When finished, summarize what you changed and verified; the planning session will review your work automatically.";

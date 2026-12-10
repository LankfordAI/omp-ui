import { describe, expect, it } from "vitest";
import {
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
  PLAN_REVIEW_MAX_EXCHANGES,
  PLAN_REVIEW_MIN_EXCHANGES,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
  PLAN_REVIEW_WAKE_CUSTOM_TYPE,
  PLAN_SEND_BUILDER_TOOL_NAME,
  clampPlanReviewMaxExchanges,
  isPlanReviewLoopMode,
  isSessionPlanReviewMembership,
  isValidPlanReviewMaxExchanges,
  parsePlanReviewWakeCard,
  planReviewBuildFinishedText,
  planReviewBuilderQuestionText,
  planReviewPlannerMessageText,
  type PlanReviewWakeCard,
} from "./plan-review";
import {
  FLEET_WAKE_TEXT_MAX,
  planReviewWakeArmMessage,
  planReviewWakeCommandId,
  planReviewWakeDeliveredCard,
} from "./fleet-wake";

describe("plan-review settings & membership validators", () => {
  it("validates planReviewLoopMode values strictly", () => {
    expect(isPlanReviewLoopMode("off")).toBe(true);
    expect(isPlanReviewLoopMode("manual")).toBe(true);
    expect(isPlanReviewLoopMode("on")).toBe(true);
    expect(isPlanReviewLoopMode("auto")).toBe(false);
    expect(isPlanReviewLoopMode(null)).toBe(false);
  });

  it("validates and clamps maxExchanges to 1..20", () => {
    expect(PLAN_REVIEW_DEFAULT_MAX_EXCHANGES).toBe(5);
    expect(isValidPlanReviewMaxExchanges(1)).toBe(true);
    expect(isValidPlanReviewMaxExchanges(20)).toBe(true);
    expect(isValidPlanReviewMaxExchanges(0)).toBe(false);
    expect(isValidPlanReviewMaxExchanges(21)).toBe(false);
    expect(isValidPlanReviewMaxExchanges(3.5)).toBe(false);
    expect(clampPlanReviewMaxExchanges(0)).toBe(PLAN_REVIEW_MIN_EXCHANGES);
    expect(clampPlanReviewMaxExchanges(50)).toBe(PLAN_REVIEW_MAX_EXCHANGES);
    expect(clampPlanReviewMaxExchanges(Number.NaN)).toBe(PLAN_REVIEW_DEFAULT_MAX_EXCHANGES);
  });

  it("validates SessionPlanReviewMembership with exact keys", () => {
    expect(
      isSessionPlanReviewMembership({ linkId: "link-1", role: "planner", partnerTabId: "tab-b" }),
    ).toBe(true);
    expect(
      isSessionPlanReviewMembership({ linkId: "link-1", role: "builder", partnerTabId: "tab-p" }),
    ).toBe(true);
    expect(
      isSessionPlanReviewMembership({
        linkId: "link-1",
        role: "planner",
        partnerTabId: "tab-b",
        extra: true,
      }),
    ).toBe(false);
    expect(
      isSessionPlanReviewMembership({ linkId: "bad id!", role: "planner", partnerTabId: "tab-b" }),
    ).toBe(false);
    expect(
      isSessionPlanReviewMembership({ linkId: "link-1", role: "other", partnerTabId: "tab-b" }),
    ).toBe(false);
  });
});

describe("PlanReviewWakeCard parsing and wire helpers", () => {
  const validCard: PlanReviewWakeCard = {
    wakeId: "link-1.rev0.abc12345",
    linkId: "link-1",
    kind: "build-finished",
    partnerTabId: "tab-builder",
    planTitle: "Linked Plan Review",
    exchange: 0,
    maxExchanges: 5,
  };

  it("parses valid wake cards and rejects extra/missing/invalid fields", () => {
    expect(parsePlanReviewWakeCard(validCard)).toEqual(validCard);
    expect(parsePlanReviewWakeCard({ ...validCard, extra: 1 })).toBeNull();
    expect(parsePlanReviewWakeCard({ ...validCard, kind: "unknown" })).toBeNull();
    expect(parsePlanReviewWakeCard({ ...validCard, wakeId: "bad id" })).toBeNull();
    expect(parsePlanReviewWakeCard({ ...validCard, exchange: -1 })).toBeNull();
    expect(parsePlanReviewWakeCard({ ...validCard, maxExchanges: 0 })).toBeNull();
    expect(parsePlanReviewWakeCard(null)).toBeNull();
  });

  it("round-trips planReviewWakeArmMessage and planReviewWakeDeliveredCard", () => {
    const cmdId = planReviewWakeCommandId(validCard.wakeId);
    expect(cmdId).toBe(`omp-ui-plan-review-wake-${validCard.wakeId}`);
    const armed = planReviewWakeArmMessage("Review build", validCard);
    expect(armed).toContain(PLAN_REVIEW_WAKE_CUSTOM_TYPE);
    const frame = {
      type: "message_end",
      message: {
        role: "custom",
        customType: PLAN_REVIEW_WAKE_CUSTOM_TYPE,
        details: validCard,
        content: "Review build",
      },
    };
    expect(planReviewWakeDeliveredCard(frame)).toEqual(validCard);
    expect(planReviewWakeDeliveredCard({ type: "message_end", message: { role: "assistant" } })).toBeNull();
  });
});

describe("plan review prompt formatters", () => {
  it("formats build-finished prompts with diff stat, checkout, and cap-aware rubric", () => {
    const withRoom = planReviewBuildFinishedText({
      planTitle: "My Plan",
      planFilePath: "local://my-plan.html",
      checkoutPath: "/wt/branch",
      branch: "feat/x",
      baseRef: "main",
      builderSummary: "Implemented all features and tests pass.",
      diffStat: " src/a.ts | 12 ++++++++++++\n 1 file changed",
      gitStatus: " M src/a.ts",
      exchange: 1,
      maxExchanges: 5,
    });
    expect(withRoom).toContain("Exchanges used: 1/5 (4 remaining)");
    expect(withRoom).toContain("Branch: feat/x (base: main)");
    expect(withRoom).toContain(PLAN_SEND_BUILDER_TOOL_NAME);
    expect(withRoom).toContain(PLAN_REVIEW_COMPLETE_TOOL_NAME);

    const capped = planReviewBuildFinishedText({
      planTitle: "My Plan",
      planFilePath: "local://my-plan.html",
      checkoutPath: "/wt/branch",
      branch: null,
      baseRef: null,
      builderSummary: "Done",
      diffStat: "",
      gitStatus: "",
      exchange: 5,
      maxExchanges: 5,
    });
    expect(capped).toContain("0 remaining");
    expect(capped).toContain(`Do NOT call \`${PLAN_SEND_BUILDER_TOOL_NAME}\``);
  });

  it("formats builder questions and planner messages within FLEET_WAKE_TEXT_MAX", () => {
    const q = planReviewBuilderQuestionText({
      planTitle: "My Plan",
      planFilePath: "local://my-plan.html",
      checkoutPath: "/proj",
      question: "Should endpoint X return 404 or 400?",
      context: "src/api.ts:42",
      exchange: 1,
      maxExchanges: 5,
    });
    expect(q).toContain("Should endpoint X return 404 or 400?");
    expect(q).toContain("src/api.ts:42");
    expect(q).toContain(PLAN_SEND_BUILDER_TOOL_NAME);

    const huge = planReviewPlannerMessageText({
      kind: "planner-feedback",
      planTitle: "My Plan",
      planFilePath: "local://my-plan.html",
      message: "x".repeat(FLEET_WAKE_TEXT_MAX + 500),
      exchange: 2,
      maxExchanges: 5,
    });
    expect(huge.length).toBeLessThanOrEqual(FLEET_WAKE_TEXT_MAX);
    expect(huge).toContain("… (truncated)");
    expect(PLAN_ASK_PLANNER_TOOL_NAME).toBe("omp-ui_plan_ask_planner");
  });
});

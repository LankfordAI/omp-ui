import { describe, expect, it } from "vitest";
import {
  NATIVE_PLAN_APPROVE,
  NATIVE_PLAN_MIN_OMP,
  NATIVE_PLAN_REFINE,
  nativePlanLocalRef,
  nativePlanResponseFor,
  parseNativePlanApproval,
  supportsNativePlan,
} from "./native-plan";

const ABS = "/home/u/.omp/agent/sessions/proj-abc/local/my-plan.md";

function frame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "extension_ui_request",
    id: "req-1",
    method: "select",
    approval: true,
    title: 'Approve plan "Ship the thing" and start implementation?\nFirst line of plan\nSecond line',
    options: [NATIVE_PLAN_APPROVE, NATIVE_PLAN_REFINE],
    planFilePath: ABS,
    ...overrides,
  };
}

describe("supportsNativePlan", () => {
  it("gates at 19.8.3", () => {
    expect(NATIVE_PLAN_MIN_OMP).toBe("19.8.3");
    expect(supportsNativePlan("19.8.2")).toBe(false);
    expect(supportsNativePlan("19.8.3")).toBe(true);
    expect(supportsNativePlan("19.9.0")).toBe(true);
    expect(supportsNativePlan(null)).toBe(false);
  });
});

describe("parseNativePlanApproval", () => {
  it("accepts the exact native shape and maps the local ref", () => {
    expect(parseNativePlanApproval(frame())).toEqual({
      title: "Ship the thing",
      planFilePath: "local://my-plan.md",
      planAbsPath: ABS,
      native: true,
    });
  });

  it("falls back to the first title line when the approval prefix is absent", () => {
    expect(parseNativePlanApproval(frame({ title: "Approve this plan?\nbody" }))?.title).toBe("Approve this plan?");
  });

  it("rejects wrong option order, missing approval, non-select, and missing planFilePath", () => {
    expect(parseNativePlanApproval(frame({ options: [NATIVE_PLAN_REFINE, NATIVE_PLAN_APPROVE] }))).toBeNull();
    expect(parseNativePlanApproval(frame({ approval: undefined }))).toBeNull();
    expect(parseNativePlanApproval(frame({ method: "confirm" }))).toBeNull();
    expect(parseNativePlanApproval(frame({ planFilePath: "" }))).toBeNull();
    expect(parseNativePlanApproval(frame({ planFilePath: undefined }))).toBeNull();
    expect(parseNativePlanApproval(null)).toBeNull();
  });

  it("keeps an absolute path when the plan is not under local/", () => {
    const review = parseNativePlanApproval(frame({ planFilePath: "/home/u/work/PLAN.md" }));
    expect(review?.planFilePath).toBe("/home/u/work/PLAN.md");
    expect(review?.planAbsPath).toBe("/home/u/work/PLAN.md");
  });
});

describe("nativePlanLocalRef", () => {
  it("derives local:// from the local/ subdir only", () => {
    expect(nativePlanLocalRef(ABS, ABS)).toBe("local://my-plan.md");
    expect(nativePlanLocalRef("/home/u/work/PLAN.md", "/home/u/work/PLAN.md")).toBeNull();
    expect(nativePlanLocalRef("local://my-plan.md", ABS)).toBeNull();
    expect(nativePlanLocalRef("/a/local/sub/plan.md", "/a/local/sub/plan.md")).toBeNull();
    expect(nativePlanLocalRef("C:\\Users\\u\\.omp\\agent\\sessions\\proj\\local\\my-plan.md", "C:\\Users\\u\\.omp\\agent\\sessions\\proj\\local\\my-plan.md")).toBe("local://my-plan.md");
    expect(nativePlanLocalRef("/a/local/PLAN.txt", "/a/local/PLAN.txt")).toBeNull();
  });
});

describe("nativePlanResponseFor", () => {
  it("maps all four verdicts", () => {
    expect(nativePlanResponseFor("execute")).toEqual({ value: NATIVE_PLAN_APPROVE });
    expect(nativePlanResponseFor("execute-linked")).toEqual({ value: NATIVE_PLAN_APPROVE });
    expect(nativePlanResponseFor("refine")).toEqual({ value: NATIVE_PLAN_REFINE });
    expect(nativePlanResponseFor("dismiss")).toEqual({ cancelled: true });
  });
});
import { describe, expect, it } from "vitest";
import { formatAdvisorCatchupLabel } from "./advisor-catchup";

// Issue #1667: the label mirrors omp 19.4.10's own working-row copy
// (formatAdvisorWaitLabel), so the omp TUI and the omp-ui HUD name the wait
// identically.
describe("formatAdvisorCatchupLabel", () => {
  it("names no advisor when only the roster-less default advisor reviews", () => {
    expect(formatAdvisorCatchupLabel([])).toBe("Waiting for advisor review");
  });

  it("names a single advisor directly", () => {
    expect(formatAdvisorCatchupLabel(["critic"])).toBe(
      "Waiting for review by advisor critic",
    );
  });

  it("lists up to three advisors with the count", () => {
    expect(formatAdvisorCatchupLabel(["a", "b", "c"])).toBe(
      "Waiting for review by 3 advisors: a, b, c",
    );
  });

  it("collapses advisors past three to a +N tail", () => {
    expect(formatAdvisorCatchupLabel(["a", "b", "c", "d", "e"])).toBe(
      "Waiting for review by 5 advisors: a, b, c +2",
    );
  });
});

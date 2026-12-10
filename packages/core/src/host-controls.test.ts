import { describe, expect, it } from "vitest";
import {
  HOST_CONTROLS_MIN_OMP,
  parseDeliverQueueResult,
  supportsHostControls,
} from "./host-controls";

describe("supportsHostControls", () => {
  it("opens at the gate version and stays open above it", () => {
    expect(supportsHostControls(HOST_CONTROLS_MIN_OMP)).toBe(true);
    expect(supportsHostControls("19.2.0")).toBe(true);
    expect(supportsHostControls("v19.1.0")).toBe(true);
  });

  it("keeps the controls off for older runtimes and unknown versions", () => {
    // The local omp binary in this repo's dev boxes is 19.0.1: every verb
    // here would come back "Unknown command".
    expect(supportsHostControls("19.0.1")).toBe(false);
    expect(supportsHostControls("18.21.4")).toBe(false);
    expect(supportsHostControls(null)).toBe(false);
    expect(supportsHostControls("nightly")).toBe(false);
  });
});

describe("parseDeliverQueueResult", () => {
  it("reads the aborted flag both ways", () => {
    expect(parseDeliverQueueResult({ aborted: true })).toBe(true);
    expect(parseDeliverQueueResult({ aborted: false })).toBe(false);
  });

  it("reports no usable answer for a payload without the flag", () => {
    expect(parseDeliverQueueResult({})).toBeNull();
    expect(parseDeliverQueueResult(null)).toBeNull();
    expect(parseDeliverQueueResult({ aborted: "yes" })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  LOAD_OLDER_TRIGGER_PX,
  MAX_SYNC_AUTOFILL_STEPS,
  TRANSCRIPT_WINDOW_ROWS,
  TRANSCRIPT_WINDOW_STEP,
  needsHeadroomFill,
  nextFillStep,
  scrollTriggerPx,
  windowStart,
} from "./transcript-window";

describe("transcript-window", () => {
  describe("windowStart", () => {
    it("defaults to the newest 150 rows in follow mode", () => {
      expect(windowStart(0, null)).toBe(0);
      expect(windowStart(100, null)).toBe(0);
      expect(windowStart(150, null)).toBe(0);
      expect(windowStart(400, null)).toBe(400 - TRANSCRIPT_WINDOW_ROWS);
    });

    it("respects widened windowRows and floors at TRANSCRIPT_WINDOW_ROWS", () => {
      expect(windowStart(400, null, 300)).toBe(100);
      expect(windowStart(400, null, 500)).toBe(0);
      expect(windowStart(400, null, 10)).toBe(400 - TRANSCRIPT_WINDOW_ROWS);
    });

    it("keeps frozenStart stable on append and clamps on wholesale shrink", () => {
      expect(windowStart(400, 100)).toBe(100);
      expect(windowStart(450, 100)).toBe(100);
      expect(windowStart(200, 100)).toBe(50);
      expect(windowStart(120, 100)).toBe(0);
    });
  });

  describe("scrollTriggerPx", () => {
    it("floors at LOAD_OLDER_TRIGGER_PX and scales to taller viewports", () => {
      expect(scrollTriggerPx(0)).toBe(LOAD_OLDER_TRIGGER_PX);
      expect(scrollTriggerPx(400)).toBe(LOAD_OLDER_TRIGGER_PX);
      expect(scrollTriggerPx(600)).toBe(600);
      expect(scrollTriggerPx(900)).toBe(900);
    });
  });

  describe("needsHeadroomFill", () => {
    it("returns false when start is 0 or clientHeight is 0 (hidden tab)", () => {
      expect(
        needsHeadroomFill({
          start: 0,
          scrollTop: 0,
          scrollHeight: 100,
          clientHeight: 500,
          checkTopEdge: true,
        }),
      ).toBe(false);
      expect(
        needsHeadroomFill({
          start: 200,
          scrollTop: 0,
          scrollHeight: 100,
          clientHeight: 0,
          checkTopEdge: true,
        }),
      ).toBe(false);
    });

    it("returns true on viewport starvation regardless of checkTopEdge", () => {
      // clientHeight 500 -> buffer 600 -> needs at least 1100px
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 500,
          scrollHeight: 1099,
          clientHeight: 500,
          checkTopEdge: false,
        }),
      ).toBe(true);
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 900,
          scrollHeight: 1100,
          clientHeight: 500,
          checkTopEdge: false,
        }),
      ).toBe(false);
    });

    it("checks top-edge proximity only when checkTopEdge is true", () => {
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 200,
          scrollHeight: 5000,
          clientHeight: 500,
          checkTopEdge: false,
        }),
      ).toBe(false);
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 600,
          scrollHeight: 5000,
          clientHeight: 500,
          checkTopEdge: true,
        }),
      ).toBe(true);
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 601,
          scrollHeight: 5000,
          clientHeight: 500,
          checkTopEdge: true,
        }),
      ).toBe(false);
      // Taller viewport uses clientHeight as the top-edge threshold.
      expect(
        needsHeadroomFill({
          start: 100,
          scrollTop: 850,
          scrollHeight: 5000,
          clientHeight: 900,
          checkTopEdge: true,
        }),
      ).toBe(true);
    });
  });

  describe("nextFillStep", () => {
    it("escalates from 150 and caps at 2400", () => {
      expect(TRANSCRIPT_WINDOW_STEP).toBe(150);
      expect(MAX_SYNC_AUTOFILL_STEPS).toBe(8);
      expect([0, 1, 2, 3, 4, 5, 6, 7].map(nextFillStep)).toEqual([
        150, 150, 300, 600, 1200, 2400, 2400, 2400,
      ]);
    });
  });
});

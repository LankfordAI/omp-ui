import { describe, expect, it } from "vitest";
import {
  BROWSER_PANE_DEFAULT_WIDTH,
  BROWSER_PANE_MAX_WIDTH,
  BROWSER_PANE_MIN_WIDTH,
  DEVICE_PANE_DEFAULT_WIDTH,
  DEVICE_PANE_MAX_WIDTH,
  DEVICE_PANE_MIN_WIDTH,
  SESSION_CARD_MAX_WIDTH,
  SESSION_CARD_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  canvasPaneDefaultWidth,
  clampPanelWidth,
  resolveDesktopPanelWidths,
  resolveDockedSidebarWidth,
  resolveSessionCard,
  type DesktopPanelWidthsInput,
} from "./panel-layout";

/** Every pane at its default preference with the split column empty. */
const defaults: DesktopPanelWidthsInput = {
  viewportWidth: 1200,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarCollapsed: false,
  split: null,
};

const browserSplit = { kind: "browserPane", width: BROWSER_PANE_DEFAULT_WIDTH } as const;

describe("desktop panel layout", () => {
  it("clamps preferences and defaults non-finite input", () => {
    expect(clampPanelWidth("sidebar", 1)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampPanelWidth("sidebar", 999)).toBe(SIDEBAR_MAX_WIDTH);
    expect(clampPanelWidth("sidebar", Number.NaN)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampPanelWidth("sessionCard", 1)).toBe(SESSION_CARD_MIN_WIDTH);
    expect(clampPanelWidth("sessionCard", 999)).toBe(SESSION_CARD_MAX_WIDTH);
    expect(clampPanelWidth("browserPane", 1)).toBe(BROWSER_PANE_MIN_WIDTH);
    expect(clampPanelWidth("browserPane", 9999)).toBe(BROWSER_PANE_MAX_WIDTH);
    expect(clampPanelWidth("devicePane", 1)).toBe(DEVICE_PANE_MIN_WIDTH);
    expect(clampPanelWidth("devicePane", 9999)).toBe(DEVICE_PANE_MAX_WIDTH);
  });

  it("keeps the transcript's reading measure by shrinking the sidebar (issue #1042)", () => {
    // 1440 - 560 = 880 of room: the preference stands.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 1440, sidebarWidth: 416 }).sidebarWidth).toBe(416);
    // 820 - 560 = 260 of room against 312.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 820 })).toMatchObject({
      sidebarWidth: 260,
      sidebarAllowedMax: 260,
    });
    // The floor is soft: the sidebar never goes under its minimum.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 600 }).sidebarWidth).toBe(SIDEBAR_MIN_WIDTH);
  });

  it("yields the sidebar, then the split pane", () => {
    // 1200 - 320 = 880 of room against 312 + 560 = 872: both fit.
    expect(resolveDesktopPanelWidths({ ...defaults, split: browserSplit })).toMatchObject({
      sidebarWidth: 312,
      splitWidth: 560,
      splitFits: true,
    });
    // 1140 -> 820 of room: the sidebar alone gives the 52.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 1140, split: browserSplit })).toMatchObject({
      sidebarWidth: 260,
      splitWidth: 560,
    });
    // 1000 -> 680 of room: the sidebar bottoms out and the pane takes the rest.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 1000, split: browserSplit })).toMatchObject({
      sidebarWidth: SIDEBAR_MIN_WIDTH,
      splitWidth: 456,
      splitAllowedMax: 456,
      splitFits: true,
    });
  });

  it("gives the sidebar its room back when the pane falls back to the column posture", () => {
    // 900 -> 580 of room, 356 beside a minimum sidebar: under the pane's 360.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 900, split: browserSplit })).toEqual({
      ...resolveDesktopPanelWidths({ ...defaults, viewportWidth: 900 }),
      splitFits: false,
    });
    // A collapsed sidebar takes no width, so the pane fits.
    expect(
      resolveDesktopPanelWidths({ ...defaults, viewportWidth: 900, split: browserSplit, sidebarCollapsed: true }),
    ).toMatchObject({ sidebarWidth: 0, splitWidth: 560, splitFits: true });
  });

  it("never reports an allowed maximum below a pane's minimum", () => {
    const resolved = resolveDesktopPanelWidths({ ...defaults, viewportWidth: 400, split: browserSplit });
    expect(resolved.sidebarAllowedMax).toBe(SIDEBAR_MIN_WIDTH);
    expect(resolved.splitAllowedMax).toBeGreaterThanOrEqual(BROWSER_PANE_MIN_WIDTH);
    expect(resolved.splitFits).toBe(false);
  });

  it("budgets a device pane against its own bounds", () => {
    const split = { kind: "devicePane", width: DEVICE_PANE_DEFAULT_WIDTH } as const;
    // 860 -> 540 of room: 316 beside a minimum sidebar clears the device pane's 300.
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 860, split })).toMatchObject({
      sidebarWidth: SIDEBAR_MIN_WIDTH,
      splitWidth: 316,
      splitFits: true,
    });
    expect(resolveDesktopPanelWidths({ ...defaults, viewportWidth: 840, split }).splitFits).toBe(false);
  });
});

describe("canvas default width", () => {
  it("grows with the window between its floor and ceiling", () => {
    expect([1200, 1920, 2557, 5000].map(canvasPaneDefaultWidth)).toEqual([680, 720, 1022, 1600]);
  });

  it("leaves the session card room to dock at 1920", () => {
    const viewportWidth = 1920;
    const resolved = resolveDesktopPanelWidths({
      ...defaults,
      viewportWidth,
      split: { kind: "canvasPane", width: canvasPaneDefaultWidth(viewportWidth) },
    });
    expect(resolved).toMatchObject({ sidebarWidth: SIDEBAR_DEFAULT_WIDTH, splitWidth: 720 });
    expect(resolveSessionCard(viewportWidth - resolved.sidebarWidth - resolved.splitWidth, 304, true).room).toBe(true);
  });
});

describe("session card layout", () => {
  it("docks only while the transcript keeps its reading measure beside it", () => {
    expect(resolveSessionCard(888, 304, true)).toEqual({ room: true, width: 304, allowedMax: 304 });
    expect(resolveSessionCard(887, 304, true)).toMatchObject({ room: false, width: 304 });
    expect(resolveSessionCard(968, 480, true)).toEqual({ room: true, width: 384, allowedMax: 384 });
    expect(resolveSessionCard(2000, 999, true)).toMatchObject({ width: SESSION_CARD_MAX_WIDTH });
  });

  it("never docks over a column something else owns", () => {
    expect(resolveSessionCard(2000, 304, false)).toEqual({ room: false, width: 304, allowedMax: SESSION_CARD_MAX_WIDTH });
  });

  it("shrinks the popover to a column narrower than the card", () => {
    expect(resolveSessionCard(300, 304, true)).toEqual({ room: false, width: 276, allowedMax: 276 });
  });
});

describe("docked sidebar width", () => {
  it("reserves only the transcript minimum", () => {
    expect(resolveDockedSidebarWidth(739, SIDEBAR_DEFAULT_WIDTH, null)).toEqual({ sidebarWidth: 312, sidebarAllowedMax: 419, pinned: false });
    expect(resolveDockedSidebarWidth(600, SIDEBAR_DEFAULT_WIDTH, null)).toEqual({ sidebarWidth: 280, sidebarAllowedMax: 280, pinned: false });
    expect(resolveDockedSidebarWidth(739, SIDEBAR_MAX_WIDTH, null)).toEqual({ sidebarWidth: 419, sidebarAllowedMax: 419, pinned: false });
  });

  it("pins the width to the hinge, clamped to the sidebar minimum", () => {
    expect(resolveDockedSidebarWidth(739, SIDEBAR_DEFAULT_WIDTH, 369)).toEqual({ sidebarWidth: 369, sidebarAllowedMax: 419, pinned: true });
    expect(resolveDockedSidebarWidth(739, SIDEBAR_DEFAULT_WIDTH, 150)).toEqual({ sidebarWidth: 224, sidebarAllowedMax: 419, pinned: true });
  });

  it("falls back to the minimum for a non-finite viewport", () => {
    expect(resolveDockedSidebarWidth(Number.NaN, SIDEBAR_DEFAULT_WIDTH, null)).toEqual({ sidebarWidth: 224, sidebarAllowedMax: 224, pinned: false });
  });
});

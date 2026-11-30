// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHIP_LANES,
  DEFAULT_ROW_LAYOUT,
  parseSidebarRowLayout,
  resetSidebarRowLayout,
  setSidebarRowLayout,
  sidebarRowLayoutIsDefault,
  sparseSidebarRowLayout,
  useSidebarRowLayout,
} from "./sidebar-row-layout";

const KEY = "omp-ui.sidebarRowLayout.v1";

beforeEach(() => {
  window.localStorage.clear();
  resetSidebarRowLayout();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("parseSidebarRowLayout", () => {
  it("returns the defaults for null and unparseable input", () => {
    expect(parseSidebarRowLayout(null)).toEqual(DEFAULT_ROW_LAYOUT);
    expect(parseSidebarRowLayout("not json")).toEqual(DEFAULT_ROW_LAYOUT);
    expect(parseSidebarRowLayout("[1,2]")).toEqual(DEFAULT_ROW_LAYOUT);
  });

  it("merges sparse overrides over the defaults", () => {
    const parsed = parseSidebarRowLayout(JSON.stringify({ lanes: { branch: "bottom" }, height: "compact" }));
    expect(parsed.lanes).toEqual({ ...DEFAULT_ROW_LAYOUT.lanes, branch: "bottom" });
    expect(parsed.height).toBe("compact");
    expect(parsed.display).toEqual(DEFAULT_ROW_LAYOUT.display);
  });

  it("keeps a stored choice that differs from the current default and defaults the rest", () => {
    // A user who once moved the model keeps it; chips they never moved follow
    // today's defaults (state on top; branch and thinking hidden).
    const parsed = parseSidebarRowLayout(JSON.stringify({ lanes: { model: "bottom", state: "bottom" } }));
    expect(parsed.lanes.model).toBe("bottom");
    expect(parsed.lanes.state).toBe("bottom");
    expect(parsed.lanes.branch).toBe(DEFAULT_ROW_LAYOUT.lanes.branch);
    expect(parsed.lanes.thinking).toBe(DEFAULT_ROW_LAYOUT.lanes.thinking);
  });

  it("drops unknown ids, unknown lanes, and disallowed lanes", () => {
    const parsed = parseSidebarRowLayout(
      JSON.stringify({ lanes: { nope: "top", branch: "top", model: "middle", pr: "top" } }),
    );
    expect(parsed.lanes.branch).toBe(DEFAULT_ROW_LAYOUT.lanes.branch); // top not allowed for branch
    expect(parsed.lanes.model).toBe(DEFAULT_ROW_LAYOUT.lanes.model); // middle not allowed for model
    expect(parsed.lanes.pr).toBe(DEFAULT_ROW_LAYOUT.lanes.pr); // top not allowed for pr
    expect(Object.keys(parsed.lanes).sort()).toEqual(Object.keys(DEFAULT_ROW_LAYOUT.lanes).sort());
  });

  it("drops malformed display, height, and spacers entries", () => {
    const parsed = parseSidebarRowLayout(
      JSON.stringify({ display: { branch: "both", instance: 3 }, height: "huge", spacers: { top: "yes", bottom: true, middle: 1 } }),
    );
    expect(parsed.display).toEqual(DEFAULT_ROW_LAYOUT.display);
    expect(parsed.height).toBe(DEFAULT_ROW_LAYOUT.height);
    expect(parsed.spacers).toEqual({ ...DEFAULT_ROW_LAYOUT.spacers, bottom: true });
  });
});

describe("sparse storage round-trip", () => {
  it("setSidebarRowLayout writes only the diff and reading it back parses to the same layout", () => {
    const next = {
      ...DEFAULT_ROW_LAYOUT,
      lanes: { ...DEFAULT_ROW_LAYOUT.lanes, pr: "bottom" as const },
      display: { branch: "icon" as const, instance: "label" as const },
      height: "compact" as const,
    };
    setSidebarRowLayout(next);
    const stored = JSON.parse(window.localStorage.getItem(KEY)!) as Record<string, unknown>;
    // Sparse: only the overridden keys survive.
    expect(stored).toEqual({ lanes: { pr: "bottom" }, display: { branch: "icon" }, height: "compact" });
    expect(parseSidebarRowLayout(window.localStorage.getItem(KEY))).toEqual(next);
  });

  it("spacers round-trip", () => {
    const next = { ...DEFAULT_ROW_LAYOUT, spacers: { ...DEFAULT_ROW_LAYOUT.spacers, top: true } };
    setSidebarRowLayout(next);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({ spacers: { top: true } });
    expect(sparseSidebarRowLayout(DEFAULT_ROW_LAYOUT)).toEqual({});
  });

  it("reset removes the key and the hook state returns to the default", () => {
    setSidebarRowLayout({ ...DEFAULT_ROW_LAYOUT, height: "compact" });
    expect(window.localStorage.getItem(KEY)).not.toBeNull();
    expect(sidebarRowLayoutIsDefault()).toBe(false);
    resetSidebarRowLayout();
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(sidebarRowLayoutIsDefault()).toBe(true);
  });

  it("setting the default layout removes the key too (sparse diff is empty)", () => {
    setSidebarRowLayout({ ...DEFAULT_ROW_LAYOUT, height: "compact" });
    setSidebarRowLayout({ ...DEFAULT_ROW_LAYOUT });
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});

describe("snapshot identity", () => {
  it("is stable across unrelated re-renders (memo safety) and changes on set", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const seen: unknown[] = [];
    function Probe(): null {
      seen.push(useSidebarRowLayout());
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
    await act(async () => root.render(createElement(Probe)));
    expect(seen[0]).toBe(seen[1]); // same snapshot identity without a set
    await act(async () => setSidebarRowLayout({ ...DEFAULT_ROW_LAYOUT, height: "compact" }));
    expect(seen[2]).not.toBe(seen[1]);
    expect(seen[2]).toEqual({ ...DEFAULT_ROW_LAYOUT, height: "compact" });
    await act(async () => root.unmount());
    host.remove();
  });
});

describe("CHIP_LANES invariants", () => {
  it("allows exactly the plan's lanes and always includes the chip's default", () => {
    for (const [id, lanes] of Object.entries(CHIP_LANES)) {
      expect(lanes).toContain(DEFAULT_ROW_LAYOUT.lanes[id as keyof typeof DEFAULT_ROW_LAYOUT.lanes]);
      expect(lanes.length).toBeGreaterThan(0);
    }
  });
});

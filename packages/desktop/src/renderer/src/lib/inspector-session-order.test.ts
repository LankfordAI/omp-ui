// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SESSION_PANE_ORDER,
  SESSION_PANE_BLOCKS,
  inspectorSessionOrderIsDefault,
  isSessionPaneBlock,
  parseInspectorSessionOrder,
  resetInspectorSessionOrder,
  setInspectorSessionOrder,
  type SessionPaneBlock,
} from "./inspector-session-order";

const KEY = "omp-ui.inspectorSessionOrder.v1";

beforeEach(() => {
  window.localStorage.clear();
  resetInspectorSessionOrder();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("order parsing", () => {
  it("accepts only a permutation of SESSION_PANE_BLOCKS", () => {
    expect(parseInspectorSessionOrder(JSON.stringify([...SESSION_PANE_BLOCKS].reverse()))).toEqual(
      [...SESSION_PANE_BLOCKS].reverse(),
    );
    // Legacy shorter array: fallback, never a partial order.
    expect(parseInspectorSessionOrder(JSON.stringify(["stats", "model"]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    // Duplicates and unknown ids: fallback.
    expect(
      parseInspectorSessionOrder(JSON.stringify([...SESSION_PANE_BLOCKS, "stats"])),
    ).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseInspectorSessionOrder(JSON.stringify(["stats", "nope", "model"]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    // Wrong types: fallback.
    expect(parseInspectorSessionOrder(JSON.stringify([1, 2, 3]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseInspectorSessionOrder("null")).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseInspectorSessionOrder("not json")).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseInspectorSessionOrder(null)).toEqual(DEFAULT_SESSION_PANE_ORDER);
  });

  it("isSessionPaneBlock discriminates", () => {
    expect(isSessionPaneBlock("stats")).toBe(true);
    expect(isSessionPaneBlock("nope")).toBe(false);
  });
});

describe("sparse storage", () => {
  it("writes only when the order differs from the default, and round-trips", () => {
    const next = [...SESSION_PANE_BLOCKS].reverse();
    setInspectorSessionOrder(next);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(next);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).not.toEqual(DEFAULT_SESSION_PANE_ORDER);
    resetInspectorSessionOrder();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("setting the default order removes the key", () => {
    setInspectorSessionOrder([...SESSION_PANE_BLOCKS].reverse());
    setInspectorSessionOrder(DEFAULT_SESSION_PANE_ORDER);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("ignores non-permutation writes instead of corrupting the key", () => {
    setInspectorSessionOrder([...SESSION_PANE_BLOCKS].reverse());
    setInspectorSessionOrder(["stats"] as unknown as readonly SessionPaneBlock[]);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual([...SESSION_PANE_BLOCKS].reverse());
    expect(inspectorSessionOrderIsDefault()).toBe(false);
  });

  it("reset clears and the default check returns true", () => {
    setInspectorSessionOrder([...SESSION_PANE_BLOCKS].reverse());
    expect(inspectorSessionOrderIsDefault()).toBe(false);
    resetInspectorSessionOrder();
    expect(inspectorSessionOrderIsDefault()).toBe(true);
  });
});

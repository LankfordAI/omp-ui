// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SESSION_PANE_ORDER,
  SESSION_PANE_BLOCKS,
  sessionDetailsOrderIsDefault,
  isSessionPaneBlock,
  parseSessionDetailsOrder,
  resetSessionDetailsOrder,
  setSessionDetailsOrder,
  type SessionPaneBlock,
} from "./session-details-order";

const KEY = "omp-ui.inspectorSessionOrder.v1";

beforeEach(() => {
  window.localStorage.clear();
  resetSessionDetailsOrder();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("order parsing", () => {
  it("accepts only a permutation of SESSION_PANE_BLOCKS", () => {
    expect(parseSessionDetailsOrder(JSON.stringify([...SESSION_PANE_BLOCKS].reverse()))).toEqual(
      [...SESSION_PANE_BLOCKS].reverse(),
    );
    // Legacy shorter array: fallback, never a partial order.
    expect(parseSessionDetailsOrder(JSON.stringify(["stats", "model"]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    // Duplicates and unknown ids: fallback.
    expect(
      parseSessionDetailsOrder(JSON.stringify([...SESSION_PANE_BLOCKS, "stats"])),
    ).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseSessionDetailsOrder(JSON.stringify(["stats", "nope", "model"]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    // Wrong types: fallback.
    expect(parseSessionDetailsOrder(JSON.stringify([1, 2, 3]))).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseSessionDetailsOrder("null")).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseSessionDetailsOrder("not json")).toEqual(DEFAULT_SESSION_PANE_ORDER);
    expect(parseSessionDetailsOrder(null)).toEqual(DEFAULT_SESSION_PANE_ORDER);
  });

  it("isSessionPaneBlock discriminates", () => {
    expect(isSessionPaneBlock("stats")).toBe(true);
    expect(isSessionPaneBlock("nope")).toBe(false);
  });
});

describe("sparse storage", () => {
  it("writes only when the order differs from the default, and round-trips", () => {
    const next = [...SESSION_PANE_BLOCKS].reverse();
    setSessionDetailsOrder(next);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(next);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).not.toEqual(DEFAULT_SESSION_PANE_ORDER);
    resetSessionDetailsOrder();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("setting the default order removes the key", () => {
    setSessionDetailsOrder([...SESSION_PANE_BLOCKS].reverse());
    setSessionDetailsOrder(DEFAULT_SESSION_PANE_ORDER);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("ignores non-permutation writes instead of corrupting the key", () => {
    setSessionDetailsOrder([...SESSION_PANE_BLOCKS].reverse());
    setSessionDetailsOrder(["stats"] as unknown as readonly SessionPaneBlock[]);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual([...SESSION_PANE_BLOCKS].reverse());
    expect(sessionDetailsOrderIsDefault()).toBe(false);
  });

  it("reset clears and the default check returns true", () => {
    setSessionDetailsOrder([...SESSION_PANE_BLOCKS].reverse());
    expect(sessionDetailsOrderIsDefault()).toBe(false);
    resetSessionDetailsOrder();
    expect(sessionDetailsOrderIsDefault()).toBe(true);
  });
});

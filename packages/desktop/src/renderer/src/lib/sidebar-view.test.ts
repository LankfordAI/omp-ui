// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SIDEBAR_VIEW,
  DEFAULT_SIDEBAR_VIEW_PREFS,
  EMPTY_SIDEBAR_FILTERS,
  SIDEBAR_GROUP_COLLAPSED_MAX,
  SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY,
  SIDEBAR_VIEW_STORAGE_KEY,
  hasActiveFacets,
  hasNonDefaultSidebarView,
  isSidebarFiltered,
  localDayKey,
  parseSidebarCollapsedGroups,
  parseSidebarViewPrefs,
  resetSidebarCollapsedGroups,
  resetSidebarViewPrefs,
  setSidebarGroupBy,
  setSidebarSort,
  sidebarViewSignature,
  toggleSidebarGroupCollapsed,
} from "./sidebar-view";

beforeEach(() => {
  window.localStorage.clear();
  resetSidebarViewPrefs();
  resetSidebarCollapsedGroups();
});

afterEach(() => {
  window.localStorage.clear();
  resetSidebarViewPrefs();
  resetSidebarCollapsedGroups();
});

describe("parseSidebarViewPrefs & sparse localStorage persistence", () => {
  it("falls back to defaults on null, corrupt JSON, non-object, or unknown values", () => {
    expect(parseSidebarViewPrefs(null)).toEqual(DEFAULT_SIDEBAR_VIEW_PREFS);
    expect(parseSidebarViewPrefs("{bad json")).toEqual(DEFAULT_SIDEBAR_VIEW_PREFS);
    expect(parseSidebarViewPrefs("[]")).toEqual(DEFAULT_SIDEBAR_VIEW_PREFS);
    expect(parseSidebarViewPrefs(JSON.stringify({ sort: "bogus", groupBy: "manual" }))).toEqual(
      DEFAULT_SIDEBAR_VIEW_PREFS,
    );
    expect(parseSidebarViewPrefs(JSON.stringify({ sort: "activity", groupBy: "unknown" }))).toEqual({
      sort: "activity",
      groupBy: "none",
    });
  });

  it("writes sparsely and removes the key when returning to defaults", () => {
    expect(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBeNull();

    setSidebarSort("activity");
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)!)).toEqual({
      sort: "activity",
    });

    setSidebarGroupBy("project");
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)!)).toEqual({
      sort: "activity",
      groupBy: "project",
    });

    setSidebarSort("open");
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)!)).toEqual({
      groupBy: "project",
    });

    setSidebarGroupBy("none");
    expect(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBeNull();
  });
});

describe("group collapse persistence", () => {
  it("stores only collapsed exceptions, removes key when empty, and trims to LRU cap", () => {
    expect(window.localStorage.getItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY)).toBeNull();

    toggleSidebarGroupCollapsed("active:project:repo:a/b");
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY)!)).toEqual([
      "active:project:repo:a/b",
    ]);

    toggleSidebarGroupCollapsed("active:project:repo:a/b");
    expect(window.localStorage.getItem(SIDEBAR_GROUP_COLLAPSED_STORAGE_KEY)).toBeNull();

    // Parse handles corrupt JSON, non-arrays, duplicates, and trims oldest beyond cap.
    expect(parseSidebarCollapsedGroups("{bad")).toEqual([]);
    expect(parseSidebarCollapsedGroups('{"a":1}')).toEqual([]);
    expect(parseSidebarCollapsedGroups(JSON.stringify(["k1", "k2", "k1", "", 42]))).toEqual(["k1", "k2"]);

    const overCap = Array.from({ length: SIDEBAR_GROUP_COLLAPSED_MAX + 5 }, (_, i) => `k-${i}`);
    const parsed = parseSidebarCollapsedGroups(JSON.stringify(overCap));
    expect(parsed).toHaveLength(SIDEBAR_GROUP_COLLAPSED_MAX);
    expect(parsed[0]).toBe("k-5");
    expect(parsed.at(-1)).toBe(`k-${SIDEBAR_GROUP_COLLAPSED_MAX + 4}`);
  });
});

describe("sidebarViewSignature & view helpers", () => {
  it("is order-independent for facet arrays and normalizes query whitespace/case", () => {
    const a = sidebarViewSignature({
      query: "  Fix Auth ",
      sort: "activity",
      groupBy: "project",
      filters: {
        ...EMPTY_SIDEBAR_FILTERS,
        state: ["working", "ready"],
        flags: ["worktree", "pinned"],
        pr: ["failing", "open"],
      },
    });
    const b = sidebarViewSignature({
      query: "fix auth",
      sort: "activity",
      groupBy: "project",
      filters: {
        ...EMPTY_SIDEBAR_FILTERS,
        state: ["ready", "working"],
        flags: ["pinned", "worktree"],
        pr: ["open", "failing"],
      },
    });
    expect(a).toBe(b);
  });

  it("distinguishes active facets, filtered view, and non-default view", () => {
    expect(hasActiveFacets(EMPTY_SIDEBAR_FILTERS)).toBe(false);
    expect(isSidebarFiltered(DEFAULT_SIDEBAR_VIEW)).toBe(false);
    expect(hasNonDefaultSidebarView(DEFAULT_SIDEBAR_VIEW)).toBe(false);

    const queryOnly = { ...DEFAULT_SIDEBAR_VIEW, query: "hello" };
    expect(isSidebarFiltered(queryOnly)).toBe(true);
    expect(hasNonDefaultSidebarView(queryOnly)).toBe(false);

    const sortOnly = { ...DEFAULT_SIDEBAR_VIEW, sort: "title" as const };
    expect(isSidebarFiltered(sortOnly)).toBe(false);
    expect(hasNonDefaultSidebarView(sortOnly)).toBe(true);

    const facetOnly = {
      ...DEFAULT_SIDEBAR_VIEW,
      filters: { ...EMPTY_SIDEBAR_FILTERS, opened: "today" as const },
    };
    expect(hasActiveFacets(facetOnly.filters)).toBe(true);
    expect(isSidebarFiltered(facetOnly)).toBe(true);
    expect(hasNonDefaultSidebarView(facetOnly)).toBe(true);
  });

  it("formats localDayKey with zero-padded month and day across boundaries", () => {
    expect(localDayKey(new Date(2026, 0, 5, 0, 0, 0))).toBe("2026-01-05");
    expect(localDayKey(new Date(2026, 11, 31, 23, 59, 59))).toBe("2026-12-31");
  });
});

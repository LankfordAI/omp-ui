import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHAT_HOST_TOOL_OVERRIDES,
  HOST_TOOL_GROUPS,
  countHostToolOverrides,
  isHostToolGroup,
  isHostToolPreference,
  parseHostToolOverrides,
  resolveHostToolEnabled,
  resolveHostToolPreferenceState,
  withHostToolOverride,
} from "./host-tool-preferences";

describe("host-tool-preferences (#1740)", () => {
  it("validates groups and preferences", () => {
    for (const g of HOST_TOOL_GROUPS) expect(isHostToolGroup(g)).toBe(true);
    expect(isHostToolGroup("unknown")).toBe(false);
    expect(isHostToolGroup(null)).toBe(false);

    expect(isHostToolPreference("inherit")).toBe(true);
    expect(isHostToolPreference("enabled")).toBe(true);
    expect(isHostToolPreference("disabled")).toBe(true);
    expect(isHostToolPreference("default")).toBe(false);
  });

  it("parses valid overrides and strips unknown or non-boolean keys", () => {
    expect(parseHostToolOverrides(null)).toBeNull();
    expect(parseHostToolOverrides([])).toBeNull();
    expect(parseHostToolOverrides({})).toBeNull();
    expect(parseHostToolOverrides({ unknown: true, renderUi: "yes" })).toBeNull();
    expect(
      parseHostToolOverrides({
        renderUi: false,
        sessionTools: true,
        unknown: true,
        projectTools: 1,
      }),
    ).toEqual({ renderUi: false, sessionTools: true });
  });

  it("applies and clears overrides via withHostToolOverride", () => {
    const a = withHostToolOverride(null, "renderUi", "disabled");
    expect(a).toEqual({ renderUi: false });
    const b = withHostToolOverride(a, "sessionTools", "enabled");
    expect(b).toEqual({ renderUi: false, sessionTools: true });
    const c = withHostToolOverride(b, "renderUi", "inherit");
    expect(c).toEqual({ sessionTools: true });
    const d = withHostToolOverride(c, "sessionTools", "inherit");
    expect(d).toBeNull();
  });

  it("resolves effective booleans with override precedence", () => {
    const globals = {
      renderUi: true,
      renderHtml: true,
      sessionTools: false,
      projectTools: false,
    };
    expect(resolveHostToolEnabled("renderUi", globals, null)).toBe(true);
    expect(resolveHostToolEnabled("renderUi", globals, { renderUi: false })).toBe(false);
    expect(resolveHostToolEnabled("sessionTools", globals, DEFAULT_CHAT_HOST_TOOL_OVERRIDES)).toBe(true);
    expect(resolveHostToolEnabled("projectTools", globals, { projectTools: false })).toBe(false);
  });

  it("resolves preference state for true, false, and null globalEnabled", () => {
    expect(resolveHostToolPreferenceState("renderUi", true, null)).toEqual({
      choice: "inherit",
      globalEnabled: true,
      effectiveEnabled: true,
      overridden: false,
    });
    expect(resolveHostToolPreferenceState("sessionTools", false, { sessionTools: true })).toEqual({
      choice: "enabled",
      globalEnabled: false,
      effectiveEnabled: true,
      overridden: true,
    });
    expect(resolveHostToolPreferenceState("renderHtml", null, null)).toEqual({
      choice: "inherit",
      globalEnabled: null,
      effectiveEnabled: null,
      overridden: false,
    });
    expect(resolveHostToolPreferenceState("renderHtml", null, { renderHtml: false })).toEqual({
      choice: "disabled",
      globalEnabled: null,
      effectiveEnabled: false,
      overridden: true,
    });
  });

  it("counts normalized overrides", () => {
    expect(countHostToolOverrides(null)).toBe(0);
    expect(countHostToolOverrides(DEFAULT_CHAT_HOST_TOOL_OVERRIDES)).toBe(2);
  });
});

import { describe, expect, it } from "vitest";
import {
  effectiveDisabledMcpServers,
  isValidMcpServerName,
  mcpDisabledSetKey,
  parseGlobalMcpDisabled,
  parseProjectMcpOverrides,
  resolveMcpPreferenceState,
} from "./mcp-preferences";

describe("mcp-preferences", () => {
  it("validates MCP server names", () => {
    expect(isValidMcpServerName("github")).toBe(true);
    expect(isValidMcpServerName("a".repeat(160))).toBe(true);
    expect(isValidMcpServerName("")).toBe(false);
    expect(isValidMcpServerName("a".repeat(161))).toBe(false);
    expect(isValidMcpServerName("bad\0name")).toBe(false);
    expect(isValidMcpServerName("bad\nname")).toBe(false);
    expect(isValidMcpServerName("bad\x1fname")).toBe(false);
    expect(isValidMcpServerName("bad\x7fname")).toBe(false);
    expect(isValidMcpServerName(123)).toBe(false);
    expect(isValidMcpServerName(null)).toBe(false);
  });

  it("parses, sorts, deduplicates, and filters global mcpDisabled", () => {
    expect(parseGlobalMcpDisabled(null)).toEqual([]);
    expect(parseGlobalMcpDisabled("github")).toEqual([]);
    expect(parseGlobalMcpDisabled(["zeta", "alpha", "zeta", "", 42, "bad\nname", "beta"])).toEqual([
      "alpha",
      "beta",
      "zeta",
    ]);
  });

  it("parses project mcpOverrides and normalizes empty/malformed values to null", () => {
    expect(parseProjectMcpOverrides(null)).toBeNull();
    expect(parseProjectMcpOverrides([])).toBeNull();
    expect(parseProjectMcpOverrides({})).toBeNull();
    expect(parseProjectMcpOverrides({ "": true, "bad\0": false, num: 1 })).toBeNull();
    expect(
      parseProjectMcpOverrides({
        zeta: false,
        alpha: true,
        bad: "yes",
        "bad\n": false,
      }),
    ).toEqual({ alpha: true, zeta: false });
  });

  it("computes effectiveDisabledMcpServers and deterministic mcpDisabledSetKey", () => {
    const disabled = effectiveDisabledMcpServers(["a", "b", "bad\n"], {
      b: true,
      c: false,
      "": false,
    });
    expect([...disabled].sort()).toEqual(["a", "c"]);
    expect(mcpDisabledSetKey(["c", "a", "c"])).toBe(mcpDisabledSetKey(["a", "c"]));
  });

  it("resolves preference state across source-disabled, global, and project overrides", () => {
    expect(resolveMcpPreferenceState("gh", "enabled", [], null)).toEqual({
      globalEnabled: true,
      projectChoice: "default",
      effectiveEnabled: true,
      disabledInSource: false,
      disabledByPreference: null,
      overriddenByProject: false,
    });

    expect(resolveMcpPreferenceState("gh", "enabled", ["gh"], null)).toEqual({
      globalEnabled: false,
      projectChoice: "default",
      effectiveEnabled: false,
      disabledInSource: false,
      disabledByPreference: "global",
      overriddenByProject: false,
    });

    expect(resolveMcpPreferenceState("gh", "enabled", ["gh"], { gh: true })).toEqual({
      globalEnabled: false,
      projectChoice: "enabled",
      effectiveEnabled: true,
      disabledInSource: false,
      disabledByPreference: null,
      overriddenByProject: true,
    });

    expect(resolveMcpPreferenceState("gh", "enabled", [], { gh: false })).toEqual({
      globalEnabled: true,
      projectChoice: "disabled",
      effectiveEnabled: false,
      disabledInSource: false,
      disabledByPreference: "project",
      overriddenByProject: true,
    });

    // Source-disabled always stays disabled regardless of preferences.
    expect(resolveMcpPreferenceState("gh", "disabled", ["gh"], { gh: true })).toEqual({
      globalEnabled: false,
      projectChoice: "enabled",
      effectiveEnabled: false,
      disabledInSource: true,
      disabledByPreference: null,
      overriddenByProject: false,
    });
  });
});

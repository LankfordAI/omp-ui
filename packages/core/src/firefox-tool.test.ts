import { describe, expect, it } from "vitest";
import { FIREFOX_TOOL_NAME } from "./firefox-companion";
import { firefoxTool } from "./firefox-tool";
import { hostToolsDefinition } from "./host-bridge";

describe("firefoxTool and hostToolsDefinition", () => {
  it("defines omp-ui_firefox as essential with flat strict schema", () => {
    const def = firefoxTool();
    expect(def.name).toBe(FIREFOX_TOOL_NAME);
    expect(def.loadMode).toBe("essential");
    expect(def.parameters.additionalProperties).toBe(false);
    expect(def.parameters.required).toEqual(["op"]);
  });

  it("includes omp-ui_firefox only when opts.firefox is explicitly true", () => {
    const withoutFirefox = hostToolsDefinition({
      vault: false,
      sessions: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      secrets: false,
    });
    expect(withoutFirefox.some((t) => t.name === FIREFOX_TOOL_NAME)).toBe(false);

    const withFirefox = hostToolsDefinition({
      vault: false,
      sessions: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      secrets: false,
      firefox: true,
    });
    expect(withFirefox.some((t) => t.name === FIREFOX_TOOL_NAME)).toBe(true);
  });
});

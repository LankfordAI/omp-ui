import { describe, expect, it } from "vitest";
import {
  MODEL_PRESETS_MIN_OMP,
  modelPresetsEqual,
  modelPresetsStateFromFrame,
  parseModelPresetsState,
  supportsModelPresets,
} from "./model-presets";

describe("model-presets", () => {
  it("gates support at 19.9.0", () => {
    expect(MODEL_PRESETS_MIN_OMP).toBe("19.9.0");
    expect(supportsModelPresets(null)).toBe(false);
    expect(supportsModelPresets("19.8.16")).toBe(false);
    expect(supportsModelPresets("19.9.0")).toBe(true);
    expect(supportsModelPresets("19.10.2")).toBe(true);
  });

  it("parses empty, deduplicated, hand-edited, and out-of-list active names", () => {
    expect(parseModelPresetsState({ names: [], active: null })).toEqual({ names: [], active: null });
    expect(
      parseModelPresetsState({ names: ["fast", "fast", " ", "my edited name", 42], active: "fast" }),
    ).toEqual({ names: ["fast", "my edited name"], active: "fast" });
    expect(parseModelPresetsState({ names: ["a"], active: "missing" })).toEqual({
      names: ["a"],
      active: null,
    });
    expect(parseModelPresetsState({ names: "bad", active: null })).toBeNull();
    expect(parseModelPresetsState({ names: ["a"], active: 123 })).toBeNull();
  });

  it("extracts from get_state responses and ignores unrelated or failed frames", () => {
    expect(modelPresetsStateFromFrame({ type: "agent_start" })).toBeUndefined();
    expect(
      modelPresetsStateFromFrame({
        type: "response",
        command: "get_state",
        success: false,
        data: { modelPresets: { names: ["a"], active: "a" } },
      }),
    ).toBeUndefined();
    expect(
      modelPresetsStateFromFrame({
        type: "response",
        command: "get_state",
        success: true,
        data: {},
      }),
    ).toBeNull();
    expect(
      modelPresetsStateFromFrame({
        type: "response",
        command: "get_state",
        success: true,
        data: { modelPresets: { names: ["coding", "review"], active: "review" } },
      }),
    ).toEqual({ names: ["coding", "review"], active: "review" });
  });

  it("compares ordered names and active for equality", () => {
    expect(modelPresetsEqual(null, null)).toBe(true);
    expect(modelPresetsEqual({ names: ["a", "b"], active: "a" }, { names: ["a", "b"], active: "a" })).toBe(
      true,
    );
    expect(modelPresetsEqual({ names: ["a", "b"], active: "a" }, { names: ["b", "a"], active: "a" })).toBe(
      false,
    );
    expect(modelPresetsEqual({ names: ["a"], active: "a" }, { names: ["a"], active: null })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  effectiveAdvisorEnabled,
  emptySessionRuntime,
  fastModeOffered,
  formatRuntimeAdvisorModel,
  modelFastTier,
  modelSupportsFastMode,
  parseModelInfo,
  parseQueuedMessages,
  parseRuntimeAdvisors,
  parseSessionRuntime,
  parseSessionStats,
  parseUsageLimit,
  parseSubagents,
  type ModelInfo,
} from "./rpc-types";

const model = (patch: Partial<ModelInfo>): ModelInfo => ({
  id: "m",
  name: "M",
  provider: "test",
  ...patch,
});

describe("parseModelInfo service tiers", () => {
  it("keeps a non-empty wire serviceTiers array", () => {
    expect(
      parseModelInfo({ id: "m", name: "M", provider: "openai", serviceTiers: ["priority", "ultrafast"] })
        ?.serviceTiers,
    ).toEqual(["priority", "ultrafast"]);
  });

  it("filters non-string serviceTiers entries", () => {
    expect(
      parseModelInfo({
        id: "m",
        serviceTiers: ["priority", 2, null, { name: "ultrafast" }, "ultrafast"],
      })?.serviceTiers,
    ).toEqual(["priority", "ultrafast"]);
  });

  it.each([
    ["absent", {}],
    ["empty", { serviceTiers: [] }],
    ["filtered empty", { serviceTiers: [2, null, {}] }],
  ])("leaves serviceTiers undefined when the wire array is %s", (_label, tiers) => {
    const parsed = parseModelInfo({ id: "m", name: "M", provider: "openai", ...tiers });
    expect(parsed).toEqual({
      id: "m",
      name: "M",
      provider: "openai",
      api: undefined,
      reasoning: undefined,
      input: [],
      cost: undefined,
      contextWindow: undefined,
      maxTokens: undefined,
      thinking: null,
      supportsComputerUse: undefined,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.serviceTiers).toBeUndefined();
  });

  it("parses non-fixed pricingStatus values and omits fixed/unknown-shape values (#1825)", () => {
    expect(parseModelInfo({ id: "m", pricingStatus: "included" })?.pricingStatus).toBe("included");
    expect(parseModelInfo({ id: "m", pricingStatus: "free" })?.pricingStatus).toBe("free");
    expect(parseModelInfo({ id: "m", pricingStatus: "variable" })?.pricingStatus).toBe("variable");
    expect(parseModelInfo({ id: "m", pricingStatus: "unknown" })?.pricingStatus).toBe("unknown");
    expect(parseModelInfo({ id: "m", pricingStatus: "fixed" })?.pricingStatus).toBeUndefined();
    expect(parseModelInfo({ id: "m", pricingStatus: "bogus" })?.pricingStatus).toBeUndefined();
    expect(parseModelInfo({ id: "m" })).not.toHaveProperty("pricingStatus");
  });

  it("parses supportsDoses and compat.dosePresets, omitting malformed or empty maps", () => {
    expect(
      parseModelInfo({
        id: "m",
        supportsDoses: true,
        compat: { dosePresets: { cheese: "L43N1087+0.2", zen: "L12N3-0.1" } },
      }),
    ).toMatchObject({
      supportsDoses: true,
      dosePresets: { cheese: "L43N1087+0.2", zen: "L12N3-0.1" },
    });
    expect(
      parseModelInfo({ id: "m", supportsDoses: true, dosePresets: { cheese: "L43N1087+0.2" } })
        ?.dosePresets,
    ).toEqual({ cheese: "L43N1087+0.2" });
    for (const bad of [
      { compat: { dosePresets: {} } },
      { compat: { dosePresets: { cheese: 42 } } },
      { compat: { dosePresets: { "": "L43N1087+0.2" } } },
      { compat: { dosePresets: ["cheese"] } },
    ]) {
      expect(parseModelInfo({ id: "m", ...bad })).not.toHaveProperty("dosePresets");
    }
    const older = parseModelInfo({ id: "m", name: "M", provider: "openai" });
    expect(older).not.toHaveProperty("supportsDoses");
    expect(older).not.toHaveProperty("dosePresets");
  });
});

describe("modelFastTier", () => {
  it("returns null for a null model", () => {
    expect(modelFastTier(null)).toBeNull();
  });

  it("lets an advertised ultrafast tier win over the fast-mode family gate", () => {
    const unsupported = model({ provider: "anthropic", serviceTiers: ["priority", "ultrafast"] });
    expect(modelSupportsFastMode(unsupported)).toBe(false);
    expect(modelFastTier(unsupported)).toBe("ultrafast");
    expect(modelFastTier(model({ provider: "openai", serviceTiers: ["ultrafast"] }))).toBe("ultrafast");
  });

  it.each([
    ["openai", ["priority"], "priority"],
    ["anthropic", ["priority"], null],
    ["openai", undefined, "priority"],
    ["anthropic", undefined, null],
    ["openai", ["constructor"], "priority"],
    ["anthropic", ["constructor"], null],
  ])(
    "uses the family gate for provider %s with serviceTiers %j",
    (provider, serviceTiers, expected) => {
      expect(modelFastTier(model({ provider, serviceTiers }))).toBe(expected);
    },
  );
});

describe("modelSupportsFastMode", () => {
  it("says no for a null model (not yet resolved)", () => {
    expect(modelSupportsFastMode(null)).toBe(false);
  });

  it("says yes for the OpenAI family providers", () => {
    expect(modelSupportsFastMode(model({ provider: "openai" }))).toBe(true);
    expect(modelSupportsFastMode(model({ provider: "openai-codex" }))).toBe(true);
  });

  it("says yes for Anthropic and for a gateway row carrying the family api", () => {
    expect(
      modelSupportsFastMode(model({ provider: "anthropic", api: "anthropic-messages" })),
    ).toBe(true);
    // The wire's `api` is what the Anthropic transport speaks, whoever hosts
    // the row — a gateway whose provider name says nothing about the family.
    expect(modelSupportsFastMode(model({ provider: "gateway-x", api: "anthropic-messages" }))).toBe(
      true,
    );
  });

  it("excludes Fireworks even with a family api: its tier is provider-scoped", () => {
    expect(
      modelSupportsFastMode(model({ provider: "fireworks", api: "anthropic-messages" })),
    ).toBe(false);
  });

  it("excludes Copilot even with a family api: no session tier exists", () => {
    expect(
      modelSupportsFastMode(model({ provider: "github-copilot", api: "anthropic-messages" })),
    ).toBe(false);
  });

  it("says no for families with no wire-decidable tier", () => {
    expect(modelSupportsFastMode(model({ provider: "openrouter" }))).toBe(false);
    expect(modelSupportsFastMode(model({ provider: "google" }))).toBe(false);
    expect(modelSupportsFastMode(model({ provider: "test" }))).toBe(false);
  });

  it("never reads a prototype-chain key as support", () => {
    expect(modelSupportsFastMode(model({ provider: "constructor" }))).toBe(false);
    expect(modelSupportsFastMode(model({ provider: "test", api: "constructor" }))).toBe(false);
  });

  it("reads OpenRouter rows by slug family", () => {
    expect(modelSupportsFastMode(model({ provider: "openrouter", id: "openai/gpt-5.2" }))).toBe(true);
    expect(modelSupportsFastMode(model({ provider: "openrouter", id: "openai/gpt-5.6:high" }))).toBe(true);
    expect(
      modelSupportsFastMode(model({ provider: "openrouter", id: "openai/gpt-6.3-astra:persistent" })),
    ).toBe(true);
    expect(
      modelSupportsFastMode(model({ provider: "openrouter", id: "google/gemini-2.5-pro" })),
    ).toBe(true);
    expect(
      modelSupportsFastMode(model({ provider: "openrouter", id: "~google/gemini-flash-latest" })),
    ).toBe(true);
    // Anthropic fast serving via OpenRouter is the separate `-fast` sibling slug;
    // the tier itself is ignored in transit, so the toggle would never go active.
    expect(
      modelSupportsFastMode(model({ provider: "openrouter", id: "anthropic/claude-opus-5" })),
    ).toBe(false);
    // Not OpenAI- or Gemini-class despite the prefix look.
    expect(modelSupportsFastMode(model({ provider: "openrouter", id: "x-ai/grok-4-fast" }))).toBe(false);
    expect(modelSupportsFastMode(model({ provider: "openrouter", id: "google/gemma-3-4b-it" }))).toBe(false);
    // A routing colon (`:exacto`) is not a level suffix and must not be stripped
    // into a match — the tail check only removes known levels.
    expect(
      modelSupportsFastMode(model({ provider: "openrouter", id: "x-ai/grok-4:exacto" })),
    ).toBe(false);
  });
});

describe("queued messages in session state", () => {
  const previous = {
    ...emptySessionRuntime(),
    queuedMessages: { steering: ["old steer"], followUp: ["old follow-up"] },
  };

  it("takes queue-chip text from a get_state payload", () => {
    const next = parseSessionRuntime(
      { queuedMessages: { steering: ["s1"], followUp: ["f1", "f2"] } },
      previous,
    );
    expect(next.queuedMessages).toEqual({ steering: ["s1"], followUp: ["f1", "f2"] });
  });

  it("keeps the previous list when the key is absent (older omp, partial frames)", () => {
    expect(parseSessionRuntime({ messageCount: 3 }, previous).queuedMessages).toEqual(
      previous.queuedMessages,
    );
  });

  it("keeps the previous list when the payload is malformed", () => {
    const next = parseSessionRuntime(
      { queuedMessages: { steering: ["s1"], followUp: "f1" } },
      previous,
    );
    expect(next.queuedMessages).toEqual(previous.queuedMessages);
  });

  it("drops non-string entries but keeps the rest", () => {
    expect(
      parseQueuedMessages({ steering: ["s1", 2, null], followUp: [{ text: "x" }, "f1"] }),
    ).toEqual({ steering: ["s1"], followUp: ["f1"] });
  });
});

describe("usageLimit in session state", () => {
  const previous = {
    ...emptySessionRuntime(),
    usageLimit: { stage: "low_priority" as const, resetsAtSec: 1, allowanceLeftPercent: 40, extraUsage: false },
  };

  it("parses usageLimit from a full get_state payload", () => {
    const next = parseSessionRuntime(
      {
        usageLimit: { stage: "wrap_up", resetsAtSec: 1_800, extraUsage: true },
      },
      emptySessionRuntime(),
    );
    expect(next.usageLimit).toEqual({
      stage: "wrap_up",
      resetsAtSec: 1_800,
      allowanceLeftPercent: null,
      extraUsage: true,
    });
  });

  it("keeps previous values when the keys are absent (older omp, partial frames)", () => {
    const next = parseSessionRuntime({ messageCount: 3 }, previous);
    expect(next.usageLimit).toEqual(previous.usageLimit);
  });

  it("reads an unknown stage and a missing stage as null", () => {
    expect(parseUsageLimit({ stage: "sunset", resetsAtSec: 5 })).toBeNull();
    expect(parseUsageLimit({ resetsAtSec: 5 })).toBeNull();
    expect(parseUsageLimit(null)).toBeNull();
    expect(parseUsageLimit("low_priority")).toBeNull();
  });

  it("never reads a prototype-chain stage as a stage", () => {
    expect(parseUsageLimit({ stage: "constructor" })).toBeNull();
    expect(parseUsageLimit({ stage: "toString" })).toBeNull();
  });

  it("an unparseable usageLimit keeps the previous stage, not a reset to null", () => {
    const next = parseSessionRuntime({ usageLimit: { stage: "bogus" } }, previous);
    expect(next.usageLimit).toEqual(previous.usageLimit);
  });
});

describe("planModeEnabled in session state", () => {
  it("parses planModeEnabled from get_state and keeps previous when absent", () => {
    expect(parseSessionRuntime({ planModeEnabled: true }, emptySessionRuntime()).planModeEnabled).toBe(true);
    expect(parseSessionRuntime({ messageCount: 3 }, { ...emptySessionRuntime(), planModeEnabled: true }).planModeEnabled).toBe(true);
    expect(emptySessionRuntime().planModeEnabled).toBe(false);
  });
});

describe("parseSubagents", () => {
  it("reads status and completionPercent from the nested progress object", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", progress: { status: "running", completionPercent: 42 } }],
    });
    expect(entry.status).toBe("running");
    expect(entry.completionPercent).toBe(42);
  });

  it("reads completionPercent from the top level", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", status: "running", completionPercent: 30 }],
    });
    expect(entry.completionPercent).toBe(30);
  });

  it("leaves completionPercent undefined when the field is absent", () => {
    const [entry] = parseSubagents({ subagents: [{ id: "a1", status: "running" }] });
    expect(entry.completionPercent).toBeUndefined();
  });

  it("drops malformed completionPercent values", () => {
    const [quoted] = parseSubagents({
      subagents: [{ id: "a1", progress: { status: "running", completionPercent: "70" } }],
    });
    const [nan] = parseSubagents({
      subagents: [{ id: "a1", status: "running", completionPercent: NaN }],
    });
    const [nul] = parseSubagents({
      subagents: [{ id: "a1", status: "running", completionPercent: null }],
    });
    expect(quoted.completionPercent).toBeUndefined();
    expect(nan.completionPercent).toBeUndefined();
    expect(nul.completionPercent).toBeUndefined();
  });

  it("clamps completionPercent to the 0-100 range", () => {
    const [high] = parseSubagents({
      subagents: [{ id: "a1", status: "running", completionPercent: 140 }],
    });
    const [low] = parseSubagents({
      subagents: [{ id: "a1", progress: { status: "running", completionPercent: -5 } }],
    });
    expect(high.completionPercent).toBe(100);
    expect(low.completionPercent).toBe(0);
  });

  it("takes status from nested progress when there is no top-level status", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", progress: { status: "idle" } }],
    });
    expect(entry.status).toBe("idle");
  });

  it("keeps description over task as the label for a legacy spawn", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", description: "triage the flake", task: "full brief text" }],
    });
    expect(entry.label).toBe("triage the flake");
  });

  it("falls back to task when no description arrived yet (legacy shape)", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", task: "the inline brief" }],
    });
    expect(entry.label).toBe("the inline brief");
  });

  it("labels a task.steps spawn from its assignment when no task rode the frame (issue #1201)", () => {
    const [entry] = parseSubagents({
      subagents: [
        { id: "a1", status: "running", assignment: "## Step 1\nread tests\n## Step 2\nfix parser" },
      ],
    });
    expect(entry.label).toBe("## Step 1\nread tests\n## Step 2\nfix parser");
  });

  it("prefers the clean assignment over the rendered first-step prompt task (issue #1201)", () => {
    const [entry] = parseSubagents({
      subagents: [
        {
          id: "a1",
          task: "Complete assignment thoroughly:\n\n## Step 1\nread tests",
          assignment: "## Step 1\nread tests",
        },
      ],
    });
    expect(entry.label).toBe("## Step 1\nread tests");
  });

  it("reads the label from nested progress when the snapshot top level carries none", () => {
    const [entry] = parseSubagents({
      subagents: [{ id: "a1", progress: { assignment: "## Step 1\nonly stage" } }],
    });
    expect(entry.label).toBe("## Step 1\nonly stage");
  });
});

describe("parseSessionStats editRejections (issue #953)", () => {
  it("orders failed edits by count, then kind, and drops malformed counts", () => {
    const stats = parseSessionStats({
      editRejections: { unseen_lines: 2, stale_tag: 5, apply: 2, bogus: "3", zero: 0, neg: -1, nan: Number.NaN },
    });
    expect(stats?.editRejections).toEqual([
      { kind: "stale_tag", count: 5 },
      { kind: "apply", count: 2 },
      { kind: "unseen_lines", count: 2 },
    ]);
  });

  it("reads an absent or non-record field as no failed edits", () => {
    expect(parseSessionStats({})?.editRejections).toEqual([]);
    expect(parseSessionStats({ editRejections: [4] })?.editRejections).toEqual([]);
  });
});

describe("omp 19.8.3 get_state status fields (#1838)", () => {
  it("parses fastModeSupported, advisorEnabled, advisors, extendedContextEnabled, computerActive and ignores dictationAvailable", () => {
    const parsed = parseSessionRuntime(
      {
        fastModeSupported: true,
        advisorEnabled: true,
        advisors: [
          { name: "watchdog", status: "running", model: { provider: "anthropic", id: "claude-opus-4-6" } },
          { name: "sec", status: "quota_exhausted", model: null },
          { name: "bad-status", status: "constructor" },
          { name: "unknown-status", status: "mystery" },
          { name: "", status: "running" },
          null,
        ],
        extendedContextEnabled: true,
        computerActive: true,
        dictationAvailable: true,
      },
      emptySessionRuntime(),
    );
    expect(parsed.fastModeSupported).toBe(true);
    expect(parsed.advisorEnabled).toBe(true);
    expect(parsed.advisors).toEqual([
      { name: "watchdog", status: "running", model: { provider: "anthropic", id: "claude-opus-4-6" } },
      { name: "sec", status: "quota_exhausted", model: null },
      { name: "bad-status", status: "unknown", model: null },
      { name: "unknown-status", status: "unknown", model: null },
    ]);
    expect(parsed.extendedContextEnabled).toBe(true);
    expect(parsed.computerActive).toBe(true);
    expect("dictationAvailable" in parsed).toBe(false);
  });

  it("preserves previous values on partial frames that omit the new fields", () => {
    const seeded = parseSessionRuntime(
      {
        fastModeSupported: false,
        advisorEnabled: true,
        advisors: [{ name: "a", status: "paused" }],
        extendedContextEnabled: true,
        computerActive: true,
      },
      emptySessionRuntime(),
    );
    const partial = parseSessionRuntime({ isStreaming: true }, seeded);
    expect(partial.fastModeSupported).toBe(false);
    expect(partial.advisorEnabled).toBe(true);
    expect(partial.advisors).toEqual([{ name: "a", status: "paused", model: null }]);
    expect(partial.extendedContextEnabled).toBe(true);
    expect(partial.computerActive).toBe(true);
  });

  it("returns null from parseRuntimeAdvisors for non-array values", () => {
    expect(parseRuntimeAdvisors(undefined)).toBeNull();
    expect(parseRuntimeAdvisors("nope")).toBeNull();
    expect(parseRuntimeAdvisors({})).toBeNull();
    expect(parseRuntimeAdvisors([])).toEqual([]);
  });

  it("fastModeOffered prefers wire fastModeSupported over heuristic", () => {
    const customHost: ModelInfo = { id: "claude-sonnet", name: "Sonnet", provider: "custom" };
    const anthropicModel: ModelInfo = { id: "claude-sonnet", name: "Sonnet", provider: "anthropic", api: "anthropic-messages" };
    expect(fastModeOffered(customHost, true)).toBe(true);
    expect(fastModeOffered(anthropicModel, false)).toBe(false);
    expect(fastModeOffered(customHost, null)).toBe(false);
    expect(fastModeOffered(anthropicModel, null)).toBe(true);
  });

  it("effectiveAdvisorEnabled prioritizes runtimeEnabled over stats and record", () => {
    expect(effectiveAdvisorEnabled(true, { available: true, configured: false }, false)).toBe(true);
    expect(effectiveAdvisorEnabled(false, { available: true, configured: true }, true)).toBe(false);
    expect(effectiveAdvisorEnabled(null, { available: true, configured: true }, false)).toBe(true);
    expect(effectiveAdvisorEnabled(null, { available: true, configured: false }, true)).toBe(false);
    expect(effectiveAdvisorEnabled(null, null, true)).toBe(true);
    expect(formatRuntimeAdvisorModel({ provider: "openai", id: "gpt-5" })).toBe("openai/gpt-5");
    expect(formatRuntimeAdvisorModel(null)).toBeNull();
  });
});

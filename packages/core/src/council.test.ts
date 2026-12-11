import { describe, expect, it } from "vitest";
import {
  COUNCIL_AGENT,
  COUNCIL_ASK_PLAYBOOK,
  COUNCIL_COMMAND,
  COUNCIL_LAUNCH_META_VERSION,
  COUNCIL_LAUNCH_TYPE,
  COUNCIL_REVIEW_PLAYBOOK,
  COUNCIL_TOOL,
  councilPlanReviewPrompt,
  councilMemberSlug,
  councilNameFromModel,
  isCouncilPlanPath,
  MAX_COUNCIL_NAME,
  parseCouncilLaunchMeta,
  PR_TARGET_COMMANDS,
} from "./council";
import { keywordsIn } from "./magic-keywords";

describe("wire constants", () => {
  it("namespace the tool, agent, and launch type but not the command", () => {
    expect(COUNCIL_COMMAND).toBe("council");
    expect(COUNCIL_TOOL).toBe("omp-ui_council");
    expect(COUNCIL_AGENT).toBe("omp-ui-council");
    expect(COUNCIL_LAUNCH_TYPE).toBe("omp-ui-council-launch");
  });
});

describe("councilMemberSlug", () => {
  it("lowercases and collapses every non-slug run into one hyphen", () => {
    expect(councilMemberSlug("Security Hawk")).toBe("security-hawk");
    expect(councilMemberSlug("GPT 6 / Sol!")).toBe("gpt-6-sol");
  });

  it("trims leading and trailing hyphens", () => {
    expect(councilMemberSlug("  --Opus--  ")).toBe("opus");
  });

  it("yields an empty slug for a name with no slug characters", () => {
    expect(councilMemberSlug("!!! ???")).toBe("");
  });
});

describe("councilNameFromModel", () => {
  it("names a nested model by its last path segment (#1056)", () => {
    expect(councilNameFromModel("openrouter/anthropic/claude-opus-5.5")).toBe("claude-opus-5-5");
  });

  it("matches councilMemberSlug for a flat id", () => {
    const id = "GPT 6 Sol";
    expect(councilNameFromModel(`openai/${id}`)).toBe(councilMemberSlug(id));
  });

  it("strips a thinking level before taking the segment", () => {
    expect(councilNameFromModel("litellm/Qwen3.8-Flash-Next:high")).toBe("qwen3-8-flash-next");
  });

  it("keeps a non-level colon tail (OpenRouter's :exacto-2)", () => {
    // parseModelRole only keeps a colon tail when it is not a bare level
    // word: digits disqualify "exacto-2", so the slug keeps the whole tail.
    expect(councilNameFromModel("openrouter/anthropic/gpt-4:exacto-2")).toBe("gpt-4-exacto-2");
    // A lowercase-only tail reads as a thinking level and is stripped.
    expect(councilNameFromModel("openrouter/anthropic/claude:exacto")).toBe("claude");
  });

  it("returns null when nothing launchable is named", () => {
    expect(councilNameFromModel(null)).toBe(null);
    expect(councilNameFromModel("   ")).toBe(null);
    // The last segment slugs to nothing.
    expect(councilNameFromModel("azure/🔒")).toBe(null);
  });

  it("slices an over-long tail to MAX_COUNCIL_NAME", () => {
    const name = councilNameFromModel(`provider/${"model".repeat(6)}`)!;
    expect(name).toBe("model".repeat(6).slice(0, MAX_COUNCIL_NAME));
    expect(name.length).toBe(MAX_COUNCIL_NAME);
  });
});

describe("review playbook", () => {
  it("pins the drift reason to one string in both texts", () => {
    const drift = "review incomplete: PR head changed since target resolution";
    expect(COUNCIL_REVIEW_PLAYBOOK).toContain(drift);
    expect(PR_TARGET_COMMANDS).toContain(drift);
  });

  it("owns the output contract, ending every reply with a score line", () => {
    expect(COUNCIL_REVIEW_PLAYBOOK).toContain('"no findings." on its own line');
    expect(COUNCIL_REVIEW_PLAYBOOK).toContain("review incomplete:");
    expect(COUNCIL_REVIEW_PLAYBOOK).toContain("SCORE: <0-10>/10");
    expect(COUNCIL_REVIEW_PLAYBOOK).toContain('"SCORE: none"');
    expect(PR_TARGET_COMMANDS).not.toContain("no findings.");
    expect(PR_TARGET_COMMANDS).not.toContain("SCORE:");
  });
});

describe("ask playbook", () => {
  it("asks for the four labelled output lines", () => {
    for (const label of ["POSITION:", "REASONING:", "RISKS:", "CONFIDENCE:"]) {
      expect(COUNCIL_ASK_PLAYBOOK).toContain(`\n${label} `);
    }
  });

  it("keeps members read-only", () => {
    expect(COUNCIL_ASK_PLAYBOOK).toContain("Read-only. Never edit or create files");
  });
});

describe("councilPlanReviewPrompt", () => {
  const path = "local://ultrathink-plan.html";
  const none = { text: "", annotated: false, attached: false };

  it("names the tool and the plan inertly, and carries the user's notes by precedence", () => {
    const bare = councilPlanReviewPrompt(path, none);
    expect(bare).toContain("omp-ui_council tool exactly once now with plan set to `local://ultrathink-plan.html`");
    expect(bare).toContain("Do not launch any council members yourself");
    expect(keywordsIn(bare).size).toBe(0);
    expect(councilPlanReviewPrompt(path, { text: " drop X ", annotated: true, attached: true })).toMatch(
      /requested:\n\ndrop X$/,
    );
    expect(councilPlanReviewPrompt(path, { text: "", annotated: true, attached: true })).toMatch(
      /annotated passages above\.$/,
    );
    expect(councilPlanReviewPrompt(path, { text: "", annotated: false, attached: true })).toMatch(
      /attached change notes\.$/,
    );
  });
});

describe("isCouncilPlanPath", () => {
  it("accepts only omp plan artifacts", () => {
    for (const ok of ["local://a-plan.md", "local://A_b-1-plan.HTML"]) expect(isCouncilPlanPath(ok)).toBe(true);
    for (const bad of [
      "local://PLAN.md",
      "local://../x-plan.md",
      "local://a/b-plan.md",
      "file:///a-plan.md",
      "local://a-plan.md.bak",
      "local://a b-plan.md",
      "",
    ]) {
      expect(isCouncilPlanPath(bad)).toBe(false);
    }
  });
});

describe("parseCouncilLaunchMeta", () => {
  const valid = {
    version: COUNCIL_LAUNCH_META_VERSION,
    launchId: "council-abc-1",
    mode: "review",
    target: "local changes",
    round: 2,
    members: [
      { name: "opus", model: "anthropic/claude-opus-4-6" },
      { name: "gpt", model: "openai/gpt-5.4:high" },
    ],
    trial: { name: "qwen", model: "litellm/Qwen3" },
  };

  it("parses valid metadata across modes, 1..4 members, and nullable trial/round", () => {
    expect(parseCouncilLaunchMeta(valid)).toEqual(valid);
    const ask = parseCouncilLaunchMeta({
      ...valid,
      mode: "ask",
      round: null,
      trial: null,
      members: [
        { name: "m1", model: "p/1" },
        { name: "m2", model: "p/2" },
        { name: "m3", model: "p/3" },
        { name: "m4", model: "p/4" },
      ],
    });
    expect(ask).not.toBeNull();
    expect(ask?.members).toHaveLength(4);
    expect(ask?.trial).toBeNull();
    expect(ask?.round).toBeNull();
  });

  it("clips oversized target and rejects malformed shapes", () => {
    const longTarget = parseCouncilLaunchMeta({ ...valid, target: "x".repeat(300) });
    expect(longTarget?.target).toHaveLength(240);

    for (const bad of [
      null,
      undefined,
      "string",
      { ...valid, version: 2 },
      { ...valid, launchId: "" },
      { ...valid, launchId: "a".repeat(121) },
      { ...valid, mode: "unknown" },
      { ...valid, mode: "toString" },
      { ...valid, target: 42 },
      { ...valid, round: 0 },
      { ...valid, round: 1.5 },
      { ...valid, members: [] },
      {
        ...valid,
        members: [
          { name: "a", model: "p/1" },
          { name: "b", model: "p/2" },
          { name: "c", model: "p/3" },
          { name: "d", model: "p/4" },
          { name: "e", model: "p/5" },
        ],
      },
      { ...valid, members: [{ name: "", model: "p/1" }] },
      { ...valid, trial: { name: "qwen", model: "" } },
    ]) {
      expect(parseCouncilLaunchMeta(bad)).toBeNull();
    }
  });
});

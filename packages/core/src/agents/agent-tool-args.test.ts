import { describe, expect, it } from "vitest";
import {
  AGENT_INSTRUCTIONS_MAX,
  AGENT_NAME_MAX,
  AGENT_PURPOSE_MAX_BYTES,
  parseAgentToolCreateArgs,
  parseAgentToolListArgs,
  parseAgentToolUpdateArgs,
} from "./agent-tool-args";

const FORBIDDEN = [
  "grants",
  "bindings",
  "schedules",
  "routineId",
  "templates",
  "installs",
  "jobs",
  "mode",
  "learning",
  "discovery",
  "initiative",
  "dailyMicroUsd",
  "dailyCalls",
  "dailyTokens",
  "timeoutSeconds",
  "startHour",
  "endHour",
  "setPrimary",
  "resume",
  "state",
  "consult",
  "invite",
  "participation",
  "knowledge",
  "memory",
  "avatarPng",
  "primary",
] as const;

describe("parseAgentToolCreateArgs", () => {
  it("parses the minimal identity shape with defaults", () => {
    expect(parseAgentToolCreateArgs({ name: "  Atlas  " })).toEqual({
      name: "Atlas",
      purpose: "",
      instructions: "",
      avatar: "",
      modelId: null,
      thinkingLevel: null,
    });
  });

  it("keeps nullable modelId/thinkingLevel and an explicit timeZone", () => {
    const args = parseAgentToolCreateArgs({
      name: "Watcher",
      purpose: "Watch PRs",
      instructions: "Be terse.",
      avatar: "👁",
      modelId: "claude-opus-5",
      thinkingLevel: "high",
      timeZone: "America/New_York",
      promoteSessionId: "sess-1",
    });
    expect(args).toMatchObject({
      name: "Watcher",
      purpose: "Watch PRs",
      instructions: "Be terse.",
      avatar: "👁",
      modelId: "claude-opus-5",
      thinkingLevel: "high",
      timeZone: "America/New_York",
      promoteSessionId: "sess-1",
    });
  });

  it("accepts explicit null modelId/thinkingLevel", () => {
    const args = parseAgentToolCreateArgs({ name: "A", modelId: null, thinkingLevel: null });
    expect(args.modelId).toBeNull();
    expect(args.thinkingLevel).toBeNull();
  });

  it.each(FORBIDDEN)("refuses the forbidden field %s by name", (field) => {
    expect(() => parseAgentToolCreateArgs({ name: "A", [field]: "x" })).toThrow(/unknown .*field/);
  });

  it("rejects non-object arguments", () => {
    expect(() => parseAgentToolCreateArgs("name")).toThrow(/must be an object/);
    expect(() => parseAgentToolCreateArgs(null)).toThrow(/must be an object/);
    expect(() => parseAgentToolCreateArgs([])).toThrow(/must be an object/);
  });

  it("enforces the name limit and empty name", () => {
    expect(() => parseAgentToolCreateArgs({ name: "" })).toThrow(/name is empty/);
    expect(() => parseAgentToolCreateArgs({ name: "   " })).toThrow(/name is empty/);
    expect(() => parseAgentToolCreateArgs({ name: "x".repeat(AGENT_NAME_MAX + 1) })).toThrow(/exceeds/);
    expect(parseAgentToolCreateArgs({ name: "x".repeat(AGENT_NAME_MAX) }).name).toHaveLength(AGENT_NAME_MAX);
  });

  it("enforces the purpose byte limit", () => {
    expect(() => parseAgentToolCreateArgs({ name: "A", purpose: "é".repeat(AGENT_PURPOSE_MAX_BYTES) })).toThrow(/exceeds/);
    expect(() => parseAgentToolCreateArgs({ name: "A", purpose: "x".repeat(AGENT_PURPOSE_MAX_BYTES) })).not.toThrow();
  });

  it("enforces the instructions limit", () => {
    expect(() => parseAgentToolCreateArgs({ name: "A", instructions: "x".repeat(AGENT_INSTRUCTIONS_MAX + 1) })).toThrow(/exceed/);
  });

  it("validates the time zone through isValidTimeZone", () => {
    expect(() => parseAgentToolCreateArgs({ name: "A", timeZone: "Mars/Olympus" })).toThrow(/time zone/);
    expect(parseAgentToolCreateArgs({ name: "A", timeZone: "UTC" }).timeZone).toBe("UTC");
  });

  it("rejects control characters in the name", () => {
    expect(() => parseAgentToolCreateArgs({ name: "At\u0000las" })).toThrow(/control characters/);
  });

  it("rejects an empty promoteSessionId", () => {
    expect(() => parseAgentToolCreateArgs({ name: "A", promoteSessionId: "  " })).toThrow(/promoteSessionId/);
  });
});

describe("parseAgentToolUpdateArgs", () => {
  const base = { name: "Atlas", agentId: "agent-1", expectedRevision: 3 };

  it("parses the fenced identity edit", () => {
    expect(parseAgentToolUpdateArgs({ ...base, purpose: "New purpose", timeZone: "UTC" })).toEqual({
      ...base,
      purpose: "New purpose",
      timeZone: "UTC",
    });
  });

  it("requires expectedRevision to be an integer of at least 1", () => {
    expect(() => parseAgentToolUpdateArgs({ ...base, expectedRevision: 0 })).toThrow(/expectedRevision/);
    expect(() => parseAgentToolUpdateArgs({ ...base, expectedRevision: 1.5 })).toThrow(/expectedRevision/);
    expect(() => parseAgentToolUpdateArgs({ ...base, expectedRevision: "3" })).toThrow(/expectedRevision/);
    expect(() => parseAgentToolUpdateArgs({ ...base, expectedRevision: undefined })).toThrow(/expectedRevision/);
  });

  it("requires name and agentId", () => {
    expect(() => parseAgentToolUpdateArgs({ agentId: "a", expectedRevision: 1 })).toThrow(/name/);
    expect(() => parseAgentToolUpdateArgs({ name: "A", expectedRevision: 1 })).toThrow(/agentId/);
  });

  it.each(FORBIDDEN)("refuses the forbidden field %s by name", (field) => {
    expect(() => parseAgentToolUpdateArgs({ ...base, [field]: "x" })).toThrow(/unknown .*field/);
  });

  it("keeps present-null modelId distinct from absent", () => {
    const args = parseAgentToolUpdateArgs({ ...base, modelId: null });
    expect(args.modelId).toBeNull();
    expect("modelId" in parseAgentToolUpdateArgs(base)).toBe(false);
  });

  it("validates the time zone", () => {
    expect(() => parseAgentToolUpdateArgs({ ...base, timeZone: "Nope/Nope" })).toThrow(/time zone/);
  });
});

describe("parseAgentToolListArgs", () => {
  it("accepts absent and null arguments as the whole roster", () => {
    expect(parseAgentToolListArgs(undefined)).toEqual({});
    expect(parseAgentToolListArgs(null)).toEqual({});
    expect(parseAgentToolListArgs({})).toEqual({});
  });

  it("accepts one agentId", () => {
    expect(parseAgentToolListArgs({ agentId: "agent-1" })).toEqual({ agentId: "agent-1" });
  });

  it.each(FORBIDDEN)("refuses the forbidden field %s by name", (field) => {
    expect(() => parseAgentToolListArgs({ [field]: "x" })).toThrow(/unknown .*field/);
  });

  it("rejects a non-object", () => {
    expect(() => parseAgentToolListArgs(5)).toThrow(/must be an object/);
  });
});

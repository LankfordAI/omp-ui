import { describe, expect, it } from "vitest";
import {
  STEP_SUMMARIES_COMMAND,
  STEP_SUMMARIES_MAX_ENTRIES,
  STEP_SUMMARIES_STATUS_BYTE_LIMIT,
  STEP_SUMMARY_MAX_CHARS,
  lookupStepSummary,
  parseStepSummariesSnapshot,
  stepSummariesArmMessage,
  type StepSummariesSnapshot,
} from "./step-summaries";

function validPayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    processKey: "omp-ui-abc-123",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: true,
    sessionId: "sess-1",
    captions: {
      "1700000000000": "Read config.ts and verified schema",
    },
    ...overrides,
  });
}

describe("stepSummariesArmMessage", () => {
  it("formats the bare hidden slash command", () => {
    expect(stepSummariesArmMessage()).toBe(`/${STEP_SUMMARIES_COMMAND}`);
  });
});

describe("parseStepSummariesSnapshot", () => {
  it("parses a valid snapshot", () => {
    const snap = parseStepSummariesSnapshot(validPayload());
    expect(snap).toEqual({
      version: 1,
      processKey: "omp-ui-abc-123",
      revision: 1,
      available: true,
      unavailable: null,
      enabled: true,
      sessionId: "sess-1",
      captions: {
        "1700000000000": "Read config.ts and verified schema",
      },
    });
  });

  it("rejects empty, undefined, malformed JSON, and non-object JSON", () => {
    expect(parseStepSummariesSnapshot(undefined)).toBeNull();
    expect(parseStepSummariesSnapshot("")).toBeNull();
    expect(parseStepSummariesSnapshot("{bad")).toBeNull();
    expect(parseStepSummariesSnapshot("[]")).toBeNull();
    expect(parseStepSummariesSnapshot("null")).toBeNull();
  });

  it("rejects wrong version, empty processKey, invalid revision, or bad booleans", () => {
    expect(parseStepSummariesSnapshot(validPayload({ version: 2 }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ processKey: "" }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ revision: 0 }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ revision: 1.5 }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ available: "yes" }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ enabled: 1 }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ unavailable: "" }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ sessionId: "" }))).toBeNull();
  });

  it("rejects payloads exceeding STEP_SUMMARIES_STATUS_BYTE_LIMIT", () => {
    const big = "x".repeat(STEP_SUMMARIES_STATUS_BYTE_LIMIT + 1);
    expect(parseStepSummariesSnapshot(validPayload({ processKey: big }))).toBeNull();
  });

  it("rejects non-numeric timestamp keys and prototype-pollution keys", () => {
    expect(parseStepSummariesSnapshot(validPayload({ captions: { abc: "hi" } }))).toBeNull();
    expect(parseStepSummariesSnapshot(validPayload({ captions: { "-5": "hi" } }))).toBeNull();
    expect(
      parseStepSummariesSnapshot(
        '{"version":1,"processKey":"p","revision":1,"available":true,"unavailable":null,"enabled":true,"sessionId":null,"captions":{"__proto__":"bad"}}',
      ),
    ).toBeNull();
    expect(
      parseStepSummariesSnapshot(validPayload({ captions: { constructor: "bad" } })),
    ).toBeNull();
  });

  it("rejects more than STEP_SUMMARIES_MAX_ENTRIES captions", () => {
    const captions: Record<string, string> = {};
    for (let i = 0; i <= STEP_SUMMARIES_MAX_ENTRIES; i++) {
      captions[String(1700000000000 + i)] = `Step ${i}`;
    }
    expect(parseStepSummariesSnapshot(validPayload({ captions }))).toBeNull();
  });

  it("strips control chars/newlines and truncates overly long captions", () => {
    const longText = `Line 1\n\t${"a".repeat(STEP_SUMMARY_MAX_CHARS + 20)}`;
    const snap = parseStepSummariesSnapshot(
      validPayload({ captions: { "1700000000000": longText } }),
    );
    expect(snap).not.toBeNull();
    const caption = snap!.captions["1700000000000"]!;
    expect(caption.length).toBeLessThanOrEqual(STEP_SUMMARY_MAX_CHARS);
    expect(caption).not.toMatch(/[\r\n\t]/);
    expect(caption.endsWith("\u2026")).toBe(true);
  });

  it("rejects empty or whitespace-only captions", () => {
    expect(
      parseStepSummariesSnapshot(validPayload({ captions: { "1700000000000": "  \n\t " } })),
    ).toBeNull();
  });
});

describe("lookupStepSummary", () => {
  const snapshot: StepSummariesSnapshot = {
    version: 1,
    processKey: "p1",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: true,
    sessionId: "s1",
    captions: { "1700000001000": "Edited parser.ts and ran 3 tests" },
  };

  it("returns the caption when enabled and timestamp matches", () => {
    expect(lookupStepSummary(snapshot, 1700000001000)).toBe("Edited parser.ts and ran 3 tests");
  });

  it("returns undefined when snapshot is null/undefined, disabled, or timestamp missing", () => {
    expect(lookupStepSummary(null, 1700000001000)).toBeUndefined();
    expect(lookupStepSummary(undefined, 1700000001000)).toBeUndefined();
    expect(lookupStepSummary({ ...snapshot, enabled: false }, 1700000001000)).toBeUndefined();
    expect(lookupStepSummary(snapshot, 1700000009999)).toBeUndefined();
    expect(lookupStepSummary(snapshot, undefined)).toBeUndefined();
    expect(lookupStepSummary(snapshot, Number.NaN)).toBeUndefined();
  });
});

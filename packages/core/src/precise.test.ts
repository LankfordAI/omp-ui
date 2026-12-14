import { describe, expect, it } from "vitest";
import {
  PRECISE_COMMAND,
  PRECISE_COMMAND_ARG_PREFIX,
  parsePreciseCommandRequest,
  parsePreciseCorrectionNotice,
  parsePreciseSnapshot,
  preciseArmMessage,
  preciseMessage,
  type PreciseCommandRequest,
  type PreciseSnapshot,
} from "./precise";

describe("precise wire contract (#1747)", () => {
  const validSnapshot: PreciseSnapshot = {
    version: 1,
    processKey: "proc-1",
    sessionId: "sess-1",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: false,
    result: null,
  };

  it("encodes arm and command messages cleanly", () => {
    expect(preciseArmMessage()).toBe(`/${PRECISE_COMMAND}`);
    const req: PreciseCommandRequest = {
      requestId: "r-1",
      sessionId: "s-1",
      processKey: "p-1",
      command: "on",
    };
    const encoded = preciseMessage(req);
    expect(encoded.startsWith(`/${PRECISE_COMMAND} ${PRECISE_COMMAND_ARG_PREFIX}`)).toBe(true);
    expect(parsePreciseCommandRequest(encoded.slice(`/${PRECISE_COMMAND} `.length))).toEqual(req);
  });

  it("rejects malformed or unknown-field command requests", () => {
    expect(parsePreciseCommandRequest("wrong {}")).toBeNull();
    expect(
      parsePreciseCommandRequest(
        `command ${JSON.stringify({ requestId: "r", sessionId: "s", processKey: "p", command: "nope" })}`,
      ),
    ).toBeNull();
    expect(
      parsePreciseCommandRequest(
        `command ${JSON.stringify({ requestId: "r", sessionId: "s", processKey: "p", command: "on", extra: 1 })}`,
      ),
    ).toBeNull();
  });

  it("parses valid snapshots from JSON string or object and rejects invalid payloads", () => {
    expect(parsePreciseSnapshot(validSnapshot)).toEqual(validSnapshot);
    expect(parsePreciseSnapshot(JSON.stringify(validSnapshot))).toEqual(validSnapshot);
    expect(parsePreciseSnapshot({ ...validSnapshot, version: 2 })).toBeNull();
    expect(parsePreciseSnapshot({ ...validSnapshot, revision: 0 })).toBeNull();
    expect(parsePreciseSnapshot({ ...validSnapshot, processKey: "" })).toBeNull();
    expect(parsePreciseSnapshot("not json")).toBeNull();
  });

  it("parses TurnRecovery precise-mode correction notices", () => {
    expect(
      parsePreciseCorrectionNotice("precise", "Precise mode (1/3): Run the test suite"),
    ).toEqual({ count: 1, max: 3, prediction: "Run the test suite" });
    expect(
      parsePreciseCorrectionNotice("precise", "Precise mode (3/3): Check edge cases\nmore"),
    ).toEqual({ count: 3, max: 3, prediction: "Check edge cases\nmore" });
    expect(parsePreciseCorrectionNotice("other", "Precise mode (1/3): foo")).toBeNull();
    expect(parsePreciseCorrectionNotice("precise", "unrelated notice")).toBeNull();
  });
});

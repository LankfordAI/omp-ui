import { describe, expect, it } from "vitest";
import {
  AGENT_KILL_LABEL,
  GENERIC_ABORT_SENTINEL,
  OMP_ERROR_FLAG_ABORT,
  OMP_ERROR_FLAG_SILENT_ABORT,
  OMP_ERROR_FLAG_USER_INTERRUPT,
  SILENT_ABORT_MARKER,
  USER_INTERRUPT_LABEL,
  type AssistantAbortLike,
  isInterruptReason,
  isInterruptedAssistant,
  isSilentAbort,
  isUserInterruptAbort,
  resolveAbortLabel,
  shouldRenderAbortReason,
} from "./assistant-abort";

// Matches pi-ai's `Flag.Class = 0x1000` OR'd by `AIError.create(...)`.
const FLAG_CLASS = 0x1000;

describe("assistant-abort constants", () => {
  it("matches upstream omp 19.4.1 bitmasks and sentinels", () => {
    expect(OMP_ERROR_FLAG_SILENT_ABORT).toBe(0x0200_0000);
    expect(OMP_ERROR_FLAG_USER_INTERRUPT).toBe(0x0400_0000);
    expect(OMP_ERROR_FLAG_ABORT).toBe(0x0800_0000);
    expect(SILENT_ABORT_MARKER).toBe("__omp.silent_abort__");
    expect(USER_INTERRUPT_LABEL).toBe("Interrupted by user");
    expect(AGENT_KILL_LABEL).toBe("Stopped by parent agent");
    expect(GENERIC_ABORT_SENTINEL).toBe("Request was aborted");
  });
});

describe("assistant-abort classification across all 4 upstream abort classes", () => {
  it("classifies normal bare, Flag.Abort, and sentinel aborts", () => {
    const bare: AssistantAbortLike = { stopReason: "aborted" };
    expect(isSilentAbort(bare)).toBe(false);
    expect(isUserInterruptAbort(bare)).toBe(false);
    expect(isInterruptedAssistant(bare)).toBe(true);
    expect(shouldRenderAbortReason(bare)).toBe(true);
    expect(resolveAbortLabel(bare)).toBe("Operation aborted");

    const flagged = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_ABORT | FLAG_CLASS,
      errorMessage: "Stream terminated",
    };
    expect(isSilentAbort(flagged)).toBe(false);
    expect(isUserInterruptAbort(flagged)).toBe(false);
    expect(isInterruptedAssistant(flagged)).toBe(true);
    expect(shouldRenderAbortReason(flagged)).toBe(true);
    expect(resolveAbortLabel(flagged)).toBe("Operation aborted");

    const sentinel = {
      stopReason: "aborted",
      errorMessage: GENERIC_ABORT_SENTINEL,
    };
    expect(isInterruptedAssistant(sentinel)).toBe(true);
    expect(shouldRenderAbortReason(sentinel)).toBe(true);
    expect(resolveAbortLabel(sentinel)).toBe("Operation aborted");

    const whitespace = { stopReason: "aborted", errorMessage: "   \n\t  " };
    expect(resolveAbortLabel(whitespace)).toBe("Operation aborted");
  });

  it("classifies normal aborts with a custom reason", () => {
    const custom = {
      stopReason: "aborted",
      errorMessage: "  Upstream gateway closed stream  ",
    };
    expect(isSilentAbort(custom)).toBe(false);
    expect(isUserInterruptAbort(custom)).toBe(false);
    expect(isInterruptedAssistant(custom)).toBe(true);
    expect(shouldRenderAbortReason(custom)).toBe(true);
    expect(resolveAbortLabel(custom)).toBe("Upstream gateway closed stream");
  });

  it("classifies Esc user interrupts via Flag.UserInterrupt and legacy string", () => {
    const byFlag = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_USER_INTERRUPT | FLAG_CLASS,
      errorMessage: USER_INTERRUPT_LABEL,
    };
    expect(isSilentAbort(byFlag)).toBe(false);
    expect(isUserInterruptAbort(byFlag)).toBe(true);
    expect(isInterruptedAssistant(byFlag)).toBe(true);
    expect(shouldRenderAbortReason(byFlag)).toBe(false);

    const byFlagOnly = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_USER_INTERRUPT | FLAG_CLASS,
    };
    expect(isUserInterruptAbort(byFlagOnly)).toBe(true);
    expect(isInterruptedAssistant(byFlagOnly)).toBe(true);
    expect(shouldRenderAbortReason(byFlagOnly)).toBe(false);

    const byLegacyString = {
      stopReason: "aborted",
      errorMessage: USER_INTERRUPT_LABEL,
    };
    expect(isInterruptReason(USER_INTERRUPT_LABEL)).toBe(true);
    expect(isUserInterruptAbort(byLegacyString)).toBe(true);
    expect(isInterruptedAssistant(byLegacyString)).toBe(true);
    expect(shouldRenderAbortReason(byLegacyString)).toBe(false);
  });

  it("classifies parent agent kills as user-interrupt aborts", () => {
    expect(isInterruptReason(AGENT_KILL_LABEL)).toBe(true);
    expect(isInterruptReason("Something else")).toBe(false);
    expect(isInterruptReason(undefined)).toBe(false);

    const legacyKill = {
      stopReason: "aborted",
      errorMessage: AGENT_KILL_LABEL,
    };
    expect(isSilentAbort(legacyKill)).toBe(false);
    expect(isUserInterruptAbort(legacyKill)).toBe(true);
    expect(isInterruptedAssistant(legacyKill)).toBe(true);
    expect(shouldRenderAbortReason(legacyKill)).toBe(false);
    expect(resolveAbortLabel(legacyKill)).toBe(AGENT_KILL_LABEL);

    const flaggedKill = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_USER_INTERRUPT | FLAG_CLASS,
      errorMessage: AGENT_KILL_LABEL,
    };
    expect(isUserInterruptAbort(flaggedKill)).toBe(true);
    expect(isInterruptedAssistant(flaggedKill)).toBe(true);
    expect(shouldRenderAbortReason(flaggedKill)).toBe(false);
  });

  it("classifies silent aborts via Flag.SilentAbort, legacy sentinel, and TTSR custom text", () => {
    const planTransition = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_SILENT_ABORT | FLAG_CLASS,
      errorMessage: SILENT_ABORT_MARKER,
    };
    expect(isSilentAbort(planTransition)).toBe(true);
    expect(isUserInterruptAbort(planTransition)).toBe(false);
    expect(isInterruptedAssistant(planTransition)).toBe(false);
    expect(shouldRenderAbortReason(planTransition)).toBe(false);
    expect(resolveAbortLabel(planTransition)).toBe("Operation aborted");

    const legacySilent = {
      stopReason: "aborted",
      errorMessage: SILENT_ABORT_MARKER,
    };
    expect(isSilentAbort(legacySilent)).toBe(true);
    expect(isInterruptedAssistant(legacySilent)).toBe(false);
    expect(shouldRenderAbortReason(legacySilent)).toBe(false);
    expect(resolveAbortLabel(legacySilent)).toBe("Operation aborted");

    // TTSR rewind keeps the rule text in errorMessage while setting Flag.SilentAbort.
    const ttsrSilent = {
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_SILENT_ABORT | FLAG_CLASS,
      errorMessage: "TTSR rule triggered: verify before editing",
    };
    expect(isSilentAbort(ttsrSilent)).toBe(true);
    expect(isInterruptedAssistant(ttsrSilent)).toBe(false);
    expect(shouldRenderAbortReason(ttsrSilent)).toBe(false);
    expect(resolveAbortLabel(ttsrSilent)).toBe("Operation aborted");
  });

  it("treats non-aborted messages as not interrupted and tolerates unexpected field types", () => {
    for (const stopReason of ["stop", "toolUse", "length", "error", undefined]) {
      const msg = { stopReason };
      expect(isInterruptedAssistant(msg)).toBe(false);
      expect(shouldRenderAbortReason(msg)).toBe(false);
    }

    const malformed = {
      stopReason: "aborted",
      errorId: "not-a-number",
      errorMessage: 123,
      interrupted: "yes",
    };
    expect(isSilentAbort(malformed)).toBe(false);
    expect(isUserInterruptAbort(malformed)).toBe(false);
    expect(isInterruptedAssistant(malformed)).toBe(true);
    expect(shouldRenderAbortReason(malformed)).toBe(true);
    expect(resolveAbortLabel(malformed)).toBe("Operation aborted");
  });

  it("honors explicit boolean interrupted overrides", () => {
    expect(isInterruptedAssistant({ stopReason: "stop", interrupted: true })).toBe(true);
    expect(shouldRenderAbortReason({ stopReason: "stop", interrupted: true })).toBe(true);
    expect(
      shouldRenderAbortReason({
        stopReason: "stop",
        interrupted: true,
        errorMessage: USER_INTERRUPT_LABEL,
      }),
    ).toBe(false);

    expect(isInterruptedAssistant({ stopReason: "aborted", interrupted: false })).toBe(false);
    expect(
      shouldRenderAbortReason({
        stopReason: "aborted",
        errorMessage: "Custom reason",
        interrupted: false,
      }),
    ).toBe(false);

    expect(
      isInterruptedAssistant({
        stopReason: "aborted",
        errorId: OMP_ERROR_FLAG_SILENT_ABORT | FLAG_CLASS,
        interrupted: true,
      }),
    ).toBe(true);
  });
});

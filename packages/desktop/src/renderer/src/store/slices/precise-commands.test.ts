import { beforeEach, describe, expect, it } from "vitest";
import {
  PRECISE_COMMAND,
  PRECISE_STATUS_KEY,
  type PreciseSnapshot,
} from "@omp-ui/core/precise";
import { rpcTabState, tabInfo } from "../../test/fixtures";
import { h } from "../../test/store-harness";

function preciseSnapshot(overrides: Partial<PreciseSnapshot> = {}): PreciseSnapshot {
  return {
    version: 1,
    processKey: "proc-1",
    sessionId: "sess-1",
    revision: 1,
    available: true,
    unavailable: null,
    enabled: false,
    result: null,
    ...overrides,
  };
}

function publishPrecise(tabId: string, snapshot: PreciseSnapshot): void {
  h.useStore.getState().handleRpcFrame(tabId, {
    type: "extension_ui_request",
    id: "frame-" + Math.random().toString(36).slice(2),
    method: "setStatus",
    statusKey: PRECISE_STATUS_KEY,
    statusText: JSON.stringify(snapshot),
  });
}

function allPrompts(): string[] {
  return h.sent
    .filter(({ cmd }) => cmd.type === "prompt" && typeof cmd.message === "string")
    .map(({ cmd }) => String(cmd.message));
}

function precisePrompts(): string[] {
  return allPrompts().filter((m) => m.startsWith(`/${PRECISE_COMMAND} command `));
}

function requestIdOf(message: string): string {
  const json = message.slice(message.indexOf("command ") + "command ".length);
  return (JSON.parse(json) as { requestId: string }).requestId;
}

describe("native precise commands and correction tracking (#1747)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.sent.length = 0;
    h.useStore.setState({
      state: h.backendState,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      rpc: { [h.TAB]: rpcTabState({ precise: preciseSnapshot() }) },
    });
  });

  it("dispatches /precise, /precise on, /precise off to the bridge and settles on snapshot", async () => {
    const p1 = h.useStore.getState().runSlashCommand(h.TAB, "/precise on");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, { agentInvoked: false }, true);
    await p1;

    const sentMsg = precisePrompts().at(-1)!;
    const reqId = requestIdOf(sentMsg);
    expect(sentMsg).toContain('"command":"on"');

    publishPrecise(
      h.TAB,
      preciseSnapshot({
        revision: 2,
        enabled: true,
        result: { requestId: reqId, ok: true, text: "Precise mode enabled." },
      }),
    );

    expect(h.useStore.getState().rpc[h.TAB]!.precise?.enabled).toBe(true);
    const row = h.useStore
      .getState()
      .rpc[h.TAB]!.items.find((i) => i.kind === "command" && i.name === "precise");
    expect(row).toMatchObject({ status: "done", output: "Precise mode enabled." });
  });

  it("supports /precise <initial prompt> by enabling precise mode and then submitting the prompt", async () => {
    const p = h.useStore.getState().runSlashCommand(h.TAB, "/precise fix the flaky test");
    const first = h.sent.at(-1)!;
    const reqId = requestIdOf(String(first.cmd.message));
    publishPrecise(
      h.TAB,
      preciseSnapshot({
        revision: 2,
        enabled: true,
        result: { requestId: reqId, ok: true, text: "Precise mode enabled." },
      }),
    );
    h.respond(first.tabId, first.cmd, { agentInvoked: false }, true);
    // Drain microtasks until sendPrompt dispatches the follow-up prompt frame.
    for (let i = 0; i < 10 && !allPrompts().includes("fix the flaky test"); i++) {
      await Promise.resolve();
    }
    const followUp = h.sent.at(-1)!;
    expect(followUp.cmd.message).toBe("fix the flaky test");
    h.respond(followUp.tabId, followUp.cmd, {}, true);
    await p;

    expect(allPrompts()).toContain("fix the flaky test");
  });

  it("refuses /precise cleanly on pre-19.6.0 binaries without sending prose to the model", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          precise: preciseSnapshot({
            available: false,
            unavailable: "This omp build predates precise mode (requires omp 19.6.0+).",
          }),
        }),
      },
    });
    await h.useStore.getState().runSlashCommand(h.TAB, "/precise");
    expect(allPrompts()).toEqual([]);
    const row = h.useStore
      .getState()
      .rpc[h.TAB]!.items.find((i) => i.kind === "command" && i.name === "precise");
    expect(row).toMatchObject({
      status: "failed",
      error: expect.stringContaining("19.6.0"),
    });
  });

  it("tracks TurnRecovery precise correction notices and clears on new user prompt or mode exit", () => {
    publishPrecise(h.TAB, preciseSnapshot({ revision: 2, enabled: true }));
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "notice",
      level: "info",
      source: "precise",
      message: "Precise mode (2/3): Verify error branch",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.preciseCorrections).toEqual({
      count: 2,
      max: 3,
      lastPrediction: "Verify error branch",
    });

    // Starting a new user prompt clears the previous turn's count.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user", content: "next task" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.preciseCorrections).toBeNull();

    // Turning precise mode off also clears any active count.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "notice",
      level: "info",
      source: "precise",
      message: "Precise mode (1/3): Re-run build",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.preciseCorrections?.count).toBe(1);
    publishPrecise(h.TAB, preciseSnapshot({ revision: 3, enabled: false }));
    expect(h.useStore.getState().rpc[h.TAB]!.preciseCorrections).toBeNull();
  });

  it("blocks /goal creation while precise mode is active", async () => {
    publishPrecise(h.TAB, preciseSnapshot({ revision: 2, enabled: true }));
    await h.useStore.getState().runSlashCommand(h.TAB, "/goal ship everything");
    const row = h.useStore
      .getState()
      .rpc[h.TAB]!.items.find((i) => i.kind === "command" && i.name === "goal");
    expect(row).toMatchObject({
      status: "failed",
      error: "Exit precise mode before starting a goal.",
    });
  });
});

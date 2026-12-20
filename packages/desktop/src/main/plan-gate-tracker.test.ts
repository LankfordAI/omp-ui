import { describe, expect, it, vi } from "vitest";
import type { OwnedSessionRecord, Registry, RpcFrame } from "@omp-ui/core";
import { PlanGateTracker } from "./plan-gate-tracker";
import type { LiveEntry } from "./live-entry";

const TAB = "t1";
const ABS = "/home/u/.omp/agent/sessions/proj-abc/local/my-plan.md";

function record(overrides: Partial<OwnedSessionRecord> = {}): OwnedSessionRecord {
  return {
    tabId: TAB,
    agentMode: "build",
    proposedPlans: [],
    ...overrides,
  } as OwnedSessionRecord;
}

function harness(initial: OwnedSessionRecord = record()) {
  let records: OwnedSessionRecord[] = [initial];
  const registry = {
    get sessions() {
      return records;
    },
    updateSession: (tabId: string, patch: Partial<OwnedSessionRecord>) => {
      records = records.map((r) => (r.tabId === tabId ? { ...r, ...patch } : r));
    },
  } as unknown as Registry;
  const tracker = new PlanGateTracker({
    registry,
    broadcast: vi.fn(async () => {}),
    suspendForVerdict: vi.fn(),
    onAgentModeChanged: vi.fn(),
  });
  return { tracker, records: () => records[0]! };
}

const nativeApproval = (): RpcFrame =>
  ({
    type: "extension_ui_request",
    id: "gate-1",
    method: "select",
    approval: true,
    title: 'Approve plan "Ship it" and start implementation?\nline one',
    options: ["Approve and execute", "Refine plan"],
    planFilePath: ABS,
  }) as RpcFrame;

const cancelFor = (targetId: string): RpcFrame =>
  ({ type: "extension_ui_request", id: "cancel-1", method: "cancel", targetId }) as RpcFrame;

const rpcEntry = (nativePlan: boolean): LiveEntry =>
  ({ kind: "rpc-ui", nativePlan }) as unknown as LiveEntry;

describe("PlanGateTracker native gates", () => {
  it("registers a native approval frame as a native pending gate", () => {
    const { tracker } = harness();
    tracker.onFrame(TAB, nativeApproval(), rpcEntry(true));
    expect(tracker.gate(TAB)?.pending).toMatchObject({
      title: "Ship it",
      planFilePath: "local://my-plan.md",
      planAbsPath: ABS,
      frameId: "gate-1",
      native: true,
    });
  });

  it("mirrors get_state.planModeEnabled into agentMode both directions", () => {
    const { tracker, records } = harness();
    const state = (planModeEnabled: boolean): RpcFrame =>
      ({ type: "response", id: "gs", command: "get_state", success: true, data: { planModeEnabled } }) as RpcFrame;
    tracker.onFrame(TAB, state(true), rpcEntry(true));
    expect(records().agentMode).toBe("plan");
    tracker.onFrame(TAB, state(true), rpcEntry(true));
    expect(records().agentMode).toBe("plan");
    tracker.onFrame(TAB, state(false), rpcEntry(true));
    expect(records().agentMode).toBe("build");
  });

  it("does not mirror get_state for extension entries", () => {
    const { tracker, records } = harness();
    tracker.onFrame(
      TAB,
      { type: "response", id: "gs", command: "get_state", success: true, data: { planModeEnabled: true } } as RpcFrame,
      rpcEntry(false),
    );
    expect(records().agentMode).toBe("build");
  });

  it("clears the pending gate with a dismissed settle on a matching cancel frame", () => {
    const { tracker } = harness();
    tracker.onFrame(TAB, nativeApproval(), rpcEntry(true));
    tracker.onFrame(TAB, cancelFor("other"), rpcEntry(true));
    expect(tracker.gate(TAB)?.pending?.frameId).toBe("gate-1");
    tracker.onFrame(TAB, cancelFor("gate-1"), rpcEntry(true));
    expect(tracker.gate(TAB)?.pending).toBeNull();
    expect(tracker.gate(TAB)?.settle).toEqual({ frameId: "gate-1", verdict: "dismissed" });
  });
});
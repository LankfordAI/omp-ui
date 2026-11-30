// Settle and its undo (issues #980, #1005).
import { beforeEach, describe, expect, it } from "vitest";
import type { BackendState, SessionSummary } from "@omp-ui/core/types";
import { rpcTabState, tabInfo } from "../../test/fixtures";
import { h } from "../../test/store-harness";

const OTHER = "tab-other";

/** The harness record plus a second session, each patchable. */
function twoSessions(
  first: Partial<SessionSummary> = {},
  second: Partial<SessionSummary> = {},
): BackendState {
  const state = h.stateWithRecord("sess-1", "live");
  const base = state.projects[0]!.sessions[0]!;
  state.projects[0]!.sessions = [
    { ...base, ...first },
    { ...base, tabId: OTHER, sessionId: "sess-2", title: "Other", ...second },
  ];
  return state;
}

const store = () => h.useStore.getState();

beforeEach(() => {
  h.useStore.setState({ settleUndo: [], settleToastId: null });
});

describe("settleSessions (issue #980)", () => {
  it("settles an idle live session as one undo entry and shows the toast", async () => {
    h.useStore.setState({ state: twoSessions() });

    await store().settleSessions([h.TAB]);

    expect(h.mockBackend.settleSession).toHaveBeenCalledWith(h.TAB);
    expect(store().settleUndo).toHaveLength(1);
    expect(store().settleUndo[0]!.sessions.map((s) => s.tabId)).toEqual([h.TAB]);
    expect(store().settleToastId).toBe(store().settleUndo[0]!.id);
  });

  it("asks once before interrupting turns — by the host latch or this renderer's own turn", async () => {
    h.useStore.setState({
      state: twoSessions({ turnRunning: true, title: "Mine" }),
      rpc: { [OTHER]: rpcTabState({ status: "running" }) },
    });

    await store().settleSessions([h.TAB, OTHER]);

    expect(h.mockBackend.settleSession).not.toHaveBeenCalled();
    const confirmation = store().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "settle-running",
      tabIds: [h.TAB, OTHER],
      runningTitles: ["Mine", "Other"],
    });

    await store().confirmLifecycleAction(confirmation.id);

    expect(h.mockBackend.settleSession.mock.calls).toEqual([[h.TAB], [OTHER]]);
    expect(store().settleUndo).toHaveLength(1);
    expect(store().settleUndo[0]!.sessions.map((s) => s.tabId)).toEqual([h.TAB, OTHER]);
    expect(store().lifecycleConfirmation).toBeNull();
  });

  it("names only the running rows of a mixed bulk settle, and settles every row on accept", async () => {
    h.useStore.setState({ state: twoSessions({}, { turnRunning: true }) });

    await store().settleSessions([h.TAB, OTHER]);

    const confirmation = store().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({ kind: "settle-running", tabIds: [h.TAB, OTHER], runningTitles: ["Other"] });
    expect(h.mockBackend.settleSession).not.toHaveBeenCalled();

    await store().confirmLifecycleAction(confirmation.id);

    expect(h.mockBackend.settleSession.mock.calls).toEqual([[h.TAB], [OTHER]]);
    expect(store().settleUndo).toHaveLength(1);
  });

  it("settles a running row without a dialog once the confirmation is skipped", async () => {
    h.useStore.setState({ state: { ...twoSessions({ turnRunning: true }), skipTerminateConfirmation: true } });

    await store().settleSessions([h.TAB]);

    expect(store().lifecycleConfirmation).toBeNull();
    expect(h.mockBackend.settleSession).toHaveBeenCalledWith(h.TAB);
    expect(store().settleUndo).toHaveLength(1);
  });

  describe("staged TUI handoff (issue #243)", () => {
    const staged = { line: "/mcp reauth linear", key: 1, phase: "running" as const };

    it("retires the handoff after a settle main carried out", async () => {
      // killShell detaches the drawer program, so no shell:exit retires it.
      h.useStore.setState({ state: twoSessions(), tuiHandoff: { [h.TAB]: staged } });

      await store().settleSessions([h.TAB]);

      expect(h.mockBackend.settleSession).toHaveBeenCalledWith(h.TAB);
      expect(store().tuiHandoff[h.TAB]).toBeUndefined();
    });

    it("keeps the handoff when main skipped the settle", async () => {
      h.mockBackend.settleSession.mockResolvedValueOnce(false);
      h.useStore.setState({ state: twoSessions(), tuiHandoff: { [h.TAB]: staged } });

      await store().settleSessions([h.TAB]);

      expect(store().tuiHandoff[h.TAB]).toEqual(staged);
      expect(h.errorMessages()).toHaveLength(1);
    });

    it("keeps the handoff and reports when the settle rejects", async () => {
      h.mockBackend.settleSession.mockRejectedValueOnce(new Error("kill failed"));
      h.useStore.setState({ state: twoSessions(), tuiHandoff: { [h.TAB]: staged } });

      await store().settleSessions([h.TAB]);

      expect(store().tuiHandoff[h.TAB]).toEqual(staged);
      expect(store().settleUndo).toEqual([]);
      expect(h.errorMessages()).toHaveLength(1);
    });
  });

  it("re-gates at acceptance: a row that was already settled while the dialog was open is not settled again", async () => {
    h.useStore.setState({ state: twoSessions({ turnRunning: true }) });
    await store().settleSessions([h.TAB]);
    const id = store().lifecycleConfirmation!.id;
    // Another client settled the row while the dialog was open.
    h.useStore.setState({ state: twoSessions({ live: "dormant", settledAtMs: 1_000 }) });

    await store().confirmLifecycleAction(id);

    expect(h.mockBackend.settleSession).not.toHaveBeenCalled();
    expect(store().settleUndo).toEqual([]);
    expect(store().lifecycleConfirmation).toBeNull();
  });

  it("settles a snoozed dormant row and any unsettled dormant row, skipping already-settled non-snoozed rows (issues #1137, #1323)", async () => {
    h.useStore.setState({
      state: twoSessions(
        { live: "dormant", settledAtMs: 1_000, snoozed: true },
        { live: "dormant", settledAtMs: 1_000 },
      ),
    });
    await store().settleSessions([h.TAB, OTHER]);
    expect(h.mockBackend.settleSession.mock.calls).toEqual([[h.TAB]]);

    h.mockBackend.settleSession.mockClear();
    h.useStore.setState({
      state: twoSessions({ live: "dormant", settledAtMs: null }, { live: "dormant", settledAtMs: 1_000 }),
    });
    await store().settleSessions([h.TAB, OTHER]);
    expect(h.mockBackend.settleSession.mock.calls).toEqual([[h.TAB]]);
  });
  it("records no undo for a settle main skipped, and says so", async () => {
    h.useStore.setState({ state: twoSessions() });
    h.mockBackend.settleSession.mockResolvedValueOnce(false);

    await store().settleSessions([h.TAB]);

    expect(store().settleUndo).toEqual([]);
    expect(h.errorMessages()).toHaveLength(1);
  });
});

describe("undoSettle (issue #980)", () => {
  it("has nothing to undo before any settle", () => {
    expect(store().undoSettle()).toBe(false);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("undoes a bulk settle as one entry: restores snoozed row without spawning and resumes non-snoozed live row (#1323)", async () => {
    h.useStore.setState({
      state: twoSessions({ snoozed: true, snoozedUntilMs: 123 }),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
    });
    await store().settleSessions([h.TAB, OTHER]);
    expect(store().settleUndo).toHaveLength(1);
    // Main reaped both and cleared the snooze.
    h.useStore.setState({ state: twoSessions({ live: "dormant" }, { live: "dormant" }) });

    expect(store().undoSettle()).toBe(true);
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(store().settleUndo).toEqual([]);
    expect(store().settleToastId).toBeNull();
    expect(h.mockBackend.setSessionSnoozed).toHaveBeenCalledWith(h.TAB, true, 123);
    const resumed = h.mockBackend.spawnSession.mock.calls.map(
      (call) => (call as unknown as [{ origin: string; resumeTabId: string }])[0],
    );
    // Only OTHER resumes a process; h.TAB was snoozed so restoring snooze keeps it parked dormant.
    expect(resumed.map((r) => [r.origin, r.resumeTabId])).toEqual([["resume", OTHER]]);
    // A second Mod+Z has nothing left.
    expect(store().undoSettle()).toBe(false);
  });

  it("undoes newest first and skips a session already resumed by hand", async () => {
    h.useStore.setState({ state: twoSessions() });
    await store().settleSessions([h.TAB]);
    await store().settleSessions([OTHER]);
    // OTHER was resumed by hand before the undo.
    h.useStore.setState({ state: twoSessions({ live: "dormant" }, { live: "live" }) });

    expect(store().undoSettle()).toBe(true);
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(store().settleUndo.map((e) => e.sessions[0]!.tabId)).toEqual([h.TAB]);
  });

  it("undoes settling a dormant unsettled session via unsettleSession without spawning a process (issue #1137)", async () => {
    h.useStore.setState({
      state: twoSessions({ live: "dormant", settledAtMs: null }),
    });
    await store().settleSessions([h.TAB]);
    expect(store().settleUndo).toHaveLength(1);
    expect(store().settleUndo[0]!.sessions[0]!.wasLive).toBe(false);
    // Main stamped settledAtMs on the dormant record.
    h.useStore.setState({
      state: twoSessions({ live: "dormant", settledAtMs: 5_000 }),
    });

    expect(store().undoSettle()).toBe(true);
    await h.flushMicrotasks();

    expect(h.mockBackend.unsettleSession).toHaveBeenCalledWith(h.TAB);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("resumes a settled source directly even while its fork runs (CONTEXT.md Fork)", async () => {
    h.useStore.setState({ state: twoSessions() });
    await store().settleSessions([h.TAB]);
    // OTHER is a running fork of the now-settled source.
    h.useStore.setState({ state: twoSessions({ live: "dormant" }, { live: "live", forkSourceTabId: h.TAB }) });

    expect(store().undoSettle()).toBe(true);
    await h.flushMicrotasks();
    await h.flushMicrotasks();

    expect(store().lifecycleConfirmation).toBeNull();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "resume", resumeTabId: h.TAB }),
    );
  });
});

describe("settleSessions routine run undo exclusion (#1449)", () => {
  it("never pushes settled Routine runs into settleUndo or settleToastId while still clearing unread and tuiHandoff", async () => {
    const routineMarker = {
      id: "AAAAAAAAAAAAAAAAAAAAAA",
      name: "Morning overview",
      approvalEntries: {},
      deniedBuiltins: [],
      warnCostUsd: 2,
      maxCostUsd: 5,
    };
    h.useStore.setState({
      state: twoSessions({ routine: routineMarker }, { routine: null }),
      unread: { [h.TAB]: { atMs: 1_000, snippet: null } },
      tuiHandoff: { [h.TAB]: { line: "/mcp reauth", key: 1, phase: "running" } },
    });

    // Routine run alone: settles via backend, clears unread + handoff, leaves settleUndo empty.
    await store().settleSessions([h.TAB]);
    expect(h.mockBackend.settleSession).toHaveBeenCalledWith(h.TAB);
    expect(store().unread[h.TAB]).toBeUndefined();
    expect(store().tuiHandoff[h.TAB]).toBeUndefined();
    expect(store().settleUndo).toEqual([]);
    expect(store().settleToastId).toBeNull();

    // Mixed bulk settle: only the non-routine coding session enters settleUndo.
    h.mockBackend.settleSession.mockClear();
    await store().settleSessions([h.TAB, OTHER]);
    expect(store().settleUndo).toHaveLength(1);
    expect(store().settleUndo[0]!.sessions.map((s) => s.tabId)).toEqual([OTHER]);
    expect(store().settleToastId).toBe(store().settleUndo[0]!.id);
  });
});

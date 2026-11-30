// The routines slice's review-link focus (ADR-0100 amendment): a transcript
// omp-ui://routine/<id> click opens the full-pane view and carries the id for
// RoutinesView to pick, gated by routinesEnabled like openRoutines itself.
import { describe, expect, it, vi } from "vitest";
import type { RoutineRecord, RoutinesState } from "@omp-ui/core/routine";
import { h } from "../../test/store-harness";
import { remoteInstance } from "../../test/fixtures";

const ID = "AbCdEfGhIjKlMnOpQrStUv";

describe("routines slice focusRoutine", () => {
  it("opens the view and records the focus id when Routines is enabled", () => {
    h.useStore.setState({ state: { ...h.backendState, routinesEnabled: true } });
    h.useStore.getState().focusRoutine(ID);
    expect(h.useStore.getState().routinesOpen).toBe(true);
    expect(h.useStore.getState().routineFocusId).toBe(ID);
  });

  it("is a no-op with the gate off, leaving no stale focus request", () => {
    h.useStore.setState({ state: { ...h.backendState, routinesEnabled: false }, routinesOpen: false, routineFocusId: null });
    h.useStore.getState().focusRoutine(ID);
    expect(h.useStore.getState().routinesOpen).toBe(false);
    expect(h.useStore.getState().routineFocusId).toBeNull();
  });

  it("clears on consume and when the view closes", () => {
    h.useStore.setState({ state: { ...h.backendState, routinesEnabled: true } });
    h.useStore.getState().focusRoutine(ID);
    h.useStore.getState().clearRoutineFocus();
    expect(h.useStore.getState().routineFocusId).toBeNull();
    h.useStore.getState().focusRoutine(ID);
    h.useStore.getState().closeRoutines();
    expect(h.useStore.getState().routinesOpen).toBe(false);
    expect(h.useStore.getState().routineFocusId).toBeNull();
  });
});

function routinesStateWith(allow: string[], deny: string[]): RoutinesState {
  const routine: RoutineRecord = {
    id: ID,
    name: "Morning overview",
    instructions: "Summarize the repo.",
    schedule: { kind: "cron", expr: "0 9 * * *" },
    timeZone: "UTC",
    destination: { projectCwd: "/repo", workspace: "worktree" },
    mode: "build",
    model: null,
    thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null },
    toolPolicy: { allow, deny, lastReviewedAt: "2026-11-22T12:00:00.000Z", reviewedCatalog: [] },
    scripts: { pre: "", post: "" },
    timeoutMinutes: null,
    notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
    artifact: null,
    enabled: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    nextRunAtMs: null,
    lastRunAtMs: null,
    lastRunTabId: null,
    notices: [],
  };
  return {
    enabled: true,
    machineLabel: "this computer",
    routines: [routine],
    runs: [],
    activeRunTabId: null,
    defaultWarnCostUsd: 1,
    defaultMaxCostUsd: 5,
  };
}

describe("routines slice setRoutineToolDecision", () => {
  it("appends the key to allow and drops it from deny", async () => {
    h.useStore.setState({ routinesState: routinesStateWith(["read"], ["write"]) });
    const updateRoutine = vi.mocked(h.mockBackend.updateRoutine);
    updateRoutine.mockResolvedValue(routinesStateWith(["read", "write"], []).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "write", "allow");
    expect(updateRoutine).toHaveBeenCalledTimes(1);
    const [id, patch] = updateRoutine.mock.calls[0]!;
    expect(id).toBe(ID);
    expect(patch.toolPolicy?.allow).toEqual(["read", "write"]);
    expect(patch.toolPolicy?.deny).toEqual([]);
  });

  it("leaves allow untouched when the key is already granted", async () => {
    h.useStore.setState({ routinesState: routinesStateWith(["read"], []) });
    vi.mocked(h.mockBackend.updateRoutine).mockResolvedValue(routinesStateWith(["read"], []).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "read", "allow");
    const [, patch] = vi.mocked(h.mockBackend.updateRoutine).mock.calls[0]!;
    expect(patch.toolPolicy?.allow).toEqual(["read"]);
    expect(patch.toolPolicy?.deny).toEqual([]);
  });

  it("appends the key to deny and drops it from allow", async () => {
    h.useStore.setState({ routinesState: routinesStateWith(["read", "bash"], ["write"]) });
    const updateRoutine = vi.mocked(h.mockBackend.updateRoutine);
    updateRoutine.mockResolvedValue(routinesStateWith(["read"], ["write", "bash"]).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "bash", "deny");
    expect(updateRoutine).toHaveBeenCalledTimes(1);
    const [id, patch] = updateRoutine.mock.calls[0]!;
    expect(id).toBe(ID);
    expect(patch.toolPolicy?.allow).toEqual(["read"]);
    expect(patch.toolPolicy?.deny).toEqual(["write", "bash"]);
  });

  it("leaves deny untouched when the key is already denied", async () => {
    h.useStore.setState({ routinesState: routinesStateWith(["read"], ["bash"]) });
    vi.mocked(h.mockBackend.updateRoutine).mockResolvedValue(routinesStateWith(["read"], ["bash"]).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "bash", "deny");
    const [, patch] = vi.mocked(h.mockBackend.updateRoutine).mock.calls[0]!;
    expect(patch.toolPolicy?.allow).toEqual(["read"]);
    expect(patch.toolPolicy?.deny).toEqual(["bash"]);
  });

  it("refetches routines:state once when the local snapshot is missing", async () => {
    h.useStore.setState({ routinesState: null });
    vi.mocked(h.mockBackend.getRoutinesState).mockResolvedValue(routinesStateWith([], []));
    vi.mocked(h.mockBackend.updateRoutine).mockResolvedValue(routinesStateWith(["grep"], []).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "grep", "allow");
    const [, patch] = vi.mocked(h.mockBackend.updateRoutine).mock.calls[0]!;
    expect(patch.toolPolicy?.allow).toEqual(["grep"]);
    expect(patch.toolPolicy?.deny).toEqual([]);
  });

  it("refetches routines:state once when denying with a missing local snapshot", async () => {
    h.useStore.setState({ routinesState: null });
    vi.mocked(h.mockBackend.getRoutinesState).mockResolvedValue(routinesStateWith(["bash"], []));
    vi.mocked(h.mockBackend.updateRoutine).mockResolvedValue(routinesStateWith([], ["bash"]).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "bash", "deny");
    const [, patch] = vi.mocked(h.mockBackend.updateRoutine).mock.calls[0]!;
    expect(patch.toolPolicy?.allow).toEqual([]);
    expect(patch.toolPolicy?.deny).toEqual(["bash"]);
  });

  it("refuses an id the refetch does not know", async () => {
    h.useStore.setState({ routinesState: null });
    vi.mocked(h.mockBackend.getRoutinesState).mockResolvedValue({ ...routinesStateWith([], []), routines: [] });
    await expect(h.useStore.getState().setRoutineToolDecision(ID, "grep", "allow")).rejects.toThrow(/unknown routine/);
    await expect(h.useStore.getState().setRoutineToolDecision(ID, "grep", "deny")).rejects.toThrow(/unknown routine/);
    expect(h.mockBackend.updateRoutine).not.toHaveBeenCalled();
  });
});

describe("routines slice multi-host support (issue #1306)", () => {
  it("opens on the first joined remote when local Routines is off and remote Routines is on", () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValue(routinesStateWith(["read"], []));
    h.useStore.setState({
      state: { ...h.backendState, routinesEnabled: false, remoteInstances: [remote] },
      routinesOpen: false,
      routinesInstanceId: null,
    });
    h.useStore.getState().openRoutines();
    expect(h.useStore.getState().routinesOpen).toBe(true);
    expect(h.useStore.getState().routinesInstanceId).toBe("inst-studio");
  });

  it("stores remote routines per instance, isolates unknown channel errors, and routes setRoutineToolDecision to the remote host", async () => {
    const remoteState = { ...routinesStateWith(["read"], ["bash"]), machineLabel: "studio" };
    h.useStore.getState().replaceRemoteRoutines("inst-studio", remoteState);
    expect(h.useStore.getState().routinesByInstance["inst-studio"]?.machineLabel).toBe("studio");

    // Error on another host is stored in routinesLoadError without firing reportError.
    const errorsBefore = h.useStore.getState().errorNotices.length;
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockRejectedValueOnce(new Error("unknown channel routines:getState"));
    await h.useStore.getState().refreshRoutines("inst-lite");
    expect(h.useStore.getState().routinesLoadError["inst-lite"]).toContain("unknown channel routines:getState");
    expect(h.useStore.getState().errorNotices).toHaveLength(errorsBefore);

    // setRoutineToolDecision on a remote instance routes routines:update through remoteInstanceRequest.
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValueOnce(routinesStateWith(["read", "bash"], []).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "bash", "allow", "inst-studio");
    expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(
      "inst-studio",
      "routines:update",
      [
        ID,
        expect.objectContaining({
          toolPolicy: expect.objectContaining({ allow: ["read", "bash"], deny: [] }),
        }),
      ],
    );

    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValueOnce(routinesStateWith([], ["bash", "read"]).routines[0]!);
    await h.useStore.getState().setRoutineToolDecision(ID, "read", "deny", "inst-studio");
    expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(
      "inst-studio",
      "routines:update",
      [
        ID,
        expect.objectContaining({
          toolPolicy: expect.objectContaining({ allow: [], deny: ["bash", "read"] }),
        }),
      ],
    );
    expect(h.mockBackend.updateRoutine).not.toHaveBeenCalled();
  });

  it("cleans up cached state and falls back when the active remote instance is removed", () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    h.useStore.setState({
      state: { ...h.backendState, routinesEnabled: true, remoteInstances: [remote] },
      routinesOpen: true,
      routinesInstanceId: "inst-studio",
      routinesByInstance: { "inst-studio": routinesStateWith(["read"], []) },
      routinesLoadError: { "inst-studio": "err" },
    });
    h.useStore.getState().reconcileRoutinesInstances({ ...h.backendState, routinesEnabled: true, remoteInstances: [] });
    expect(h.useStore.getState().routinesInstanceId).toBeNull();
    expect(h.useStore.getState().routinesByInstance).toEqual({});
    expect(h.useStore.getState().routinesLoadError).toEqual({});
    expect(h.useStore.getState().routinesOpen).toBe(true);
  });
});

describe("routines slice dirty-editor discard guards (#1447)", () => {
  it("passes through close, host switch, and focus immediately when editor is clean", () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValue(routinesStateWith(["read"], []));
    h.useStore.setState({
      state: { ...h.backendState, routinesEnabled: true, remoteInstances: [remote] },
      routinesOpen: true,
      routinesInstanceId: null,
      routineEditorDirty: false,
      pendingRoutineDiscard: null,
    });

    h.useStore.getState().requestSelectRoutinesHost("inst-studio");
    expect(h.useStore.getState().routinesInstanceId).toBe("inst-studio");
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();

    h.useStore.getState().requestCloseRoutines();
    expect(h.useStore.getState().routinesOpen).toBe(false);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
  });

  it("stages and confirms close, host switch, and cross-host focus when dirty", () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValue(routinesStateWith(["read"], []));
    h.useStore.setState({
      state: { ...h.backendState, routinesEnabled: true, remoteInstances: [remote] },
      routinesOpen: true,
      routinesInstanceId: null,
      routineEditorDirty: true,
      pendingRoutineDiscard: null,
      routineFocusId: null,
    });

    // Close is staged, not executed.
    h.useStore.getState().requestCloseRoutines();
    expect(h.useStore.getState().routinesOpen).toBe(true);
    expect(h.useStore.getState().pendingRoutineDiscard).toEqual({ kind: "close" });
    h.useStore.getState().clearPendingRoutineDiscard();
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
    expect(h.useStore.getState().routineEditorDirty).toBe(true);

    // Clicking the already-active host does not stage a discard dialog.
    h.useStore.getState().requestSelectRoutinesHost(null);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();

    // Switching to another host stages host discard; confirming executes it.
    h.useStore.getState().requestSelectRoutinesHost("inst-studio");
    expect(h.useStore.getState().routinesInstanceId).toBeNull();
    expect(h.useStore.getState().pendingRoutineDiscard).toEqual({ kind: "host", instanceId: "inst-studio" });
    h.useStore.getState().confirmPendingRoutineDiscard();
    expect(h.useStore.getState().routinesInstanceId).toBe("inst-studio");
    expect(h.useStore.getState().routineEditorDirty).toBe(false);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();

    // Cross-host focusRoutine while dirty stages focus without switching host; unknown remote is ignored.
    h.useStore.getState().setRoutineEditorDirty(true);
    h.useStore.getState().focusRoutine(ID, "inst-missing");
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
    expect(h.useStore.getState().routinesInstanceId).toBe("inst-studio");

    h.useStore.getState().focusRoutine(ID, null);
    expect(h.useStore.getState().routinesInstanceId).toBe("inst-studio");
    expect(h.useStore.getState().routineFocusId).toBeNull();
    expect(h.useStore.getState().pendingRoutineDiscard).toEqual({ kind: "focus", id: ID, instanceId: null });
    h.useStore.getState().confirmPendingRoutineDiscard();
    expect(h.useStore.getState().routinesInstanceId).toBeNull();
    expect(h.useStore.getState().routineFocusId).toBe(ID);
    expect(h.useStore.getState().routineEditorDirty).toBe(false);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();

    // Same-host focusRoutine sets routineFocusId directly so RoutinesView can verify existence before prompting.
    h.useStore.getState().clearRoutineFocus();
    h.useStore.getState().setRoutineEditorDirty(true);
    h.useStore.getState().focusRoutine(ID, null);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
    expect(h.useStore.getState().routineFocusId).toBe(ID);

    // Confirming close closes Routines and clears dirty/pending flags.
    h.useStore.getState().requestCloseRoutines();
    expect(h.useStore.getState().pendingRoutineDiscard).toEqual({ kind: "close" });
    h.useStore.getState().confirmPendingRoutineDiscard();
    expect(h.useStore.getState().routinesOpen).toBe(false);
    expect(h.useStore.getState().routineEditorDirty).toBe(false);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
  });

  it("clears dirty and pending discard state when reconcileRoutinesInstances drops the active host", () => {
    const remote = remoteInstance({ id: "inst-studio", nickname: "studio", status: "joined", routinesEnabled: true });
    h.useStore.setState({
      state: { ...h.backendState, routinesEnabled: true, remoteInstances: [remote] },
      routinesOpen: true,
      routinesInstanceId: "inst-studio",
      routineEditorDirty: true,
      pendingRoutineDiscard: { kind: "close" },
    });
    h.useStore.getState().reconcileRoutinesInstances({ ...h.backendState, routinesEnabled: true, remoteInstances: [] });
    expect(h.useStore.getState().routinesInstanceId).toBeNull();
    expect(h.useStore.getState().routineEditorDirty).toBe(false);
    expect(h.useStore.getState().pendingRoutineDiscard).toBeNull();
  });
});

describe("stopRoutineRun (#1449)", () => {
  it("routes to backendFor(instanceId), clears unread and tuiHandoff, and never touches settleUndo", async () => {
    const tabLocal = "tab-routine-local";
    const tabRemote = "tab-routine-remote";
    h.useStore.setState({
      routinesInstanceId: null,
      unread: { [tabLocal]: { atMs: 1_000, snippet: null }, [tabRemote]: { atMs: 1_000, snippet: null } },
      tuiHandoff: { [tabLocal]: { line: "/mcp reauth", key: 1, phase: "running" } },
      settleUndo: [],
      settleToastId: null,
    });

    vi.mocked(h.mockBackend.stopRoutineRun).mockResolvedValueOnce(true);
    expect(await h.useStore.getState().stopRoutineRun(tabLocal)).toBe(true);
    expect(h.mockBackend.stopRoutineRun).toHaveBeenCalledWith(tabLocal);
    expect(h.useStore.getState().unread[tabLocal]).toBeUndefined();
    expect(h.useStore.getState().tuiHandoff[tabLocal]).toBeUndefined();
    expect(h.useStore.getState().settleUndo).toEqual([]);
    expect(h.useStore.getState().settleToastId).toBeNull();

    // Remote host routes through remoteInstanceRequest("inst-remote", "routines:stopRun", [tabRemote]).
    vi.mocked(h.mockBackend.remoteInstanceRequest).mockResolvedValueOnce(true);
    expect(await h.useStore.getState().stopRoutineRun(tabRemote, "inst-remote")).toBe(true);
    expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith("inst-remote", "routines:stopRun", [tabRemote]);
    expect(h.useStore.getState().unread[tabRemote]).toBeUndefined();
    expect(h.useStore.getState().settleUndo).toEqual([]);
  });
});

describe("routines slice activeRunTabIds normalization (#1450)", () => {
  it("backfills activeRunTabIds from activeRunTabId when older local or remote hosts omit it", async () => {
    const legacyLocal: RoutinesState = { ...routinesStateWith([], []), activeRunTabId: "tab-legacy-1" };
    delete (legacyLocal as Partial<RoutinesState>).activeRunTabIds;
    h.useStore.getState().replaceRoutines(legacyLocal);
    expect(h.useStore.getState().routinesState?.activeRunTabIds).toEqual(["tab-legacy-1"]);

    const legacyRemoteEmpty: RoutinesState = { ...routinesStateWith([], []), activeRunTabId: null };
    delete (legacyRemoteEmpty as Partial<RoutinesState>).activeRunTabIds;
    h.useStore.getState().replaceRemoteRoutines("inst-old", legacyRemoteEmpty);
    expect(h.useStore.getState().routinesByInstance["inst-old"]?.activeRunTabIds).toEqual([]);

    const modern: RoutinesState = {
      ...routinesStateWith([], []),
      activeRunTabId: "tab-a",
      activeRunTabIds: ["tab-a", "tab-b"],
    };
    vi.mocked(h.mockBackend.getRoutinesState).mockResolvedValueOnce(modern);
    await h.useStore.getState().refreshRoutines(null);
    expect(h.useStore.getState().routinesState?.activeRunTabIds).toEqual(["tab-a", "tab-b"]);
  });
});
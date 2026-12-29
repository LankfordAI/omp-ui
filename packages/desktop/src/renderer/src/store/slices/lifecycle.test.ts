// Lifecycle slice tests (moved verbatim from store.test.ts for #295).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_STATUS_KEY } from "@omp-ui/core/plan";
import type {
  BackendState,
  LiveState,
  PlanHandoffDescendant,
  RemoteState,
  WorktreeReleaseResult,
  WorktreeSyncResult,
  SessionSummary,
} from "@omp-ui/core/types";
import {
  backendState as makeBackendState,
  remoteInstance,
  rpcTabState,
  tabInfo,
} from "../../test/fixtures";

import { h } from "../../test/store-harness";
import type { LifecycleSlice } from "./lifecycle";
import type { LifecycleConfirmationChoice, RpcTabState, UiStore } from "../types";
import { worktreeMergeResolutionState } from "../../lib/worktree-merge-resolution";

describe("running-input keyword process boundaries (issue #726)", () => {
  const lifecycle = () => h.useStore.getState() as UiStore & LifecycleSlice;

  beforeEach(() => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ status: "ready", subagentControlError: "old process error" }) },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "custom", customType: "ultrathink-notice", display: false, content: "hidden" },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start", message: { role: "user", content: "ordinary" },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "custom", customType: "workflow-notice", display: false, content: "hidden" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.activeTurnKeywords).toEqual(["ultrathink"]);
  });

  it.each([false, true])("exit clears the effect without tool or stall changes (hibernated=%s)", (hibernated) => {
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
    });

    lifecycle().teardownProcess(h.TAB, 0, hibernated);
    const state = h.useStore.getState();
    expect(state.rpc[h.TAB]!.activeTurnKeywords).toEqual([]);
    expect(state.rpc[h.TAB]!.items).toBe(items);
    // Keyword-only cleanup must not resurrect fields disposeTabRuntime retired.
    expect(state.rpc[h.TAB]!.subagentControlError).toBeNull();
    expect(state.exited[h.TAB]).toBe(0);
    expect(state.hibernated[h.TAB]).toBe(hibernated ? true : undefined);

    // #926: a settled session leaves the canvas — the tab hides in the same commit.
    expect(state.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
    state.handleRpcFrame(h.TAB, {
      type: "message_start", message: { role: "user", content: "ordinary successor input" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.activeTurnKeywords).toEqual([]);
  });

  it("preparing a relaunch clears active and staged input immediately", () => {
    lifecycle().prepareRpcRelaunch(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("starting");
    expect(h.useStore.getState().rpc[h.TAB]!.activeTurnKeywords).toEqual([]);
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start", message: { role: "user", content: "ordinary successor input" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.activeTurnKeywords).toEqual([]);
  });
});

describe("console-drawer shell routing (issue #42)", () => {
  // init() latches a module-level `initialized` flag, so it can run exactly
  // once per file — no other suite calls it. The captures below must happen
  // in the same test: beforeEach's vi.clearAllMocks() wipes mock.calls.
  it("routes shell:data to the registered writer and tracks shell exit", async () => {
    h.useStore.setState({ shellExited: {} });
    await h.useStore.getState().init();
    const dataCb = h.mockBackend.onShellData.mock.calls[0]?.[0] as (
      tabId: string,
      data: Uint8Array,
    ) => void;
    const exitCb = h.mockBackend.onShellExit.mock.calls[0]?.[0] as (
      tabId: string,
      code: number,
    ) => void;
    expect(dataCb).toBeDefined();
    expect(exitCb).toBeDefined();
    // Same latch, same test: onRemoteState is registered and the initial getRemoteState()
    // seeds the store, so the settings page has a token to show before any transition.
    const remoteCb = h.mockBackend.onRemoteState.mock.calls[0]?.[0] as (
      s: RemoteState,
    ) => void;
    expect(remoteCb).toBeDefined();
    expect(h.useStore.getState().remote).toEqual(h.idleRemoteState);
    remoteCb({ ...h.idleRemoteState, status: "listening", enabled: true });
    expect(h.useStore.getState().remote.status).toBe("listening");

    const writer = vi.fn();
    const unregister = h.registerShellWriter(h.TAB, writer);
    dataCb(h.TAB, new Uint8Array([65]));
    expect(writer).toHaveBeenCalledWith(new Uint8Array([65]));
    unregister();
    dataCb(h.TAB, new Uint8Array([66]));
    expect(writer).toHaveBeenCalledTimes(1); // unregistered: dropped

    exitCb(h.TAB, 7);
    expect(h.useStore.getState().shellExited[h.TAB]).toBe(7);
    h.useStore.getState().clearShellExited(h.TAB);
    expect(h.useStore.getState().shellExited[h.TAB]).toBeUndefined();
  });
});

describe("TUI handoff staging (issue #243)", () => {
  // init() is latched, so this is a no-op once the suite above has run; it
  // still registers the shell-exit listener when only these cases are run.
  beforeEach(async () => {
    await h.useStore.getState().init();
    h.useStore.setState({ consoleOpen: {}, shellExited: {}, tuiHandoff: {} });
  });

  it("stages a handoff, sends it on demand, and retires it when omp exits", () => {
    // A previous login shell's exit code must not paint its notice over the
    // omp TUI the drawer is about to spawn.
    h.useStore.setState({ shellExited: { [h.TAB]: 0 } });

    h.useStore.getState().startTuiHandoff(h.TAB, "/mcp reauth linear");
    expect(h.useStore.getState().consoleOpen[h.TAB]).toBe(true);
    expect(h.useStore.getState().shellExited[h.TAB]).toBeUndefined();
    expect(h.useStore.getState().tuiHandoff[h.TAB]).toEqual({
      line: "/mcp reauth linear",
      key: 1,
      phase: "running",
    });

    h.useStore.getState().sendTuiHandoff(h.TAB);
    expect(h.mockBackend.shellWrite).toHaveBeenCalledWith(
      h.TAB,
      "/mcp reauth linear\r",
    );

    h.shellExitCb!(h.TAB, 0);
    expect(h.useStore.getState().tuiHandoff[h.TAB]!.phase).toBe("exited");
    expect(h.useStore.getState().shellExited[h.TAB]).toBe(0);

    // Nothing is listening once omp is gone — the banner offers a restart.
    h.mockBackend.shellWrite.mockClear();
    h.useStore.getState().sendTuiHandoff(h.TAB);
    expect(h.mockBackend.shellWrite).not.toHaveBeenCalled();

    h.useStore.getState().dismissTuiHandoff(h.TAB);
    expect(h.useStore.getState().tuiHandoff[h.TAB]).toBeUndefined();
  });

  it("bumps the key so a second handoff respawns the drawer's omp", () => {
    h.useStore.getState().startTuiHandoff(h.TAB, "/mcp reauth linear");
    h.useStore.getState().startTuiHandoff(h.TAB, "/mcp reauth github");
    expect(h.useStore.getState().tuiHandoff[h.TAB]).toEqual({
      line: "/mcp reauth github",
      key: 2,
      phase: "running",
    });
  });

  it("tracks a plain shell's exit without minting a handoff", () => {
    h.shellExitCb!(h.TAB, 1);
    expect(h.useStore.getState().shellExited[h.TAB]).toBe(1);
    expect(h.useStore.getState().tuiHandoff).toEqual({});
  });

  it("drops the staged handoff with the deleted session", async () => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "dormant"),
      tuiHandoff: { [h.TAB]: { line: "/mcp reauth linear", key: 1, phase: "running" } },
    });
    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(false);
    expect(h.useStore.getState().tuiHandoff[h.TAB]).toBeUndefined();
  });
});

describe("lifecycle confirmation acceptance (issue #373)", () => {
  /** The harness record mid-turn, so a settle stages `settle-running`. */
  const running = (): BackendState => {
    const state = h.stateWithRecord("sess-1", "live");
    state.projects[0]!.sessions[0]!.turnRunning = true;
    return state;
  };

  it("dispatches once no matter how often the accepted button fires", async () => {
    const settle = h.deferred<boolean>();
    h.mockBackend.settleSession.mockReturnValueOnce(settle.promise);
    h.useStore.setState({ state: running() });
    await h.useStore.getState().settleSessions([h.TAB]);
    const id = h.useStore.getState().lifecycleConfirmation!.id;

    const first = h.useStore.getState().confirmLifecycleAction(id);
    // The dialog disables both buttons while busy; a stale activation must
    // still find the busy flag and dispatch nothing.
    await h.useStore.getState().confirmLifecycleAction(id);
    expect(h.mockBackend.settleSession).toHaveBeenCalledTimes(1);
    expect(h.useStore.getState().lifecycleConfirmation).toMatchObject({
      id,
      busy: true,
    });
    settle.resolve(true);
    await first;
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("never queues behind a pending confirmation or a visible delete warning", async () => {
    h.useStore.setState({
      state: running(),
      deleteConfirmation: {
        tabId: h.TAB,
        title: "New session",
        running: true,
        hasFiles: true,
        worktreeBranch: null,
        worktreeBase: null,
        worktreePath: null,
        cascade: [],
      },
    });
    await h.useStore.getState().settleSessions([h.TAB]);
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();

    h.useStore.setState({ deleteConfirmation: null });
    await h.useStore.getState().settleSessions([h.TAB]);
    const first = h.useStore.getState().lifecycleConfirmation!;
    // A repeated request while one is pending is a no-op, not a second row.
    await h.useStore.getState().settleSessions([h.TAB]);
    expect(h.useStore.getState().lifecycleConfirmation).toBe(first);
    expect(h.mockBackend.settleSession).not.toHaveBeenCalled();
  });

  it("ignores cancel and confirm aimed at a superseded id", async () => {
    h.useStore.setState({ state: running() });
    await h.useStore.getState().settleSessions([h.TAB]);
    const stale = h.useStore.getState().lifecycleConfirmation!.id;
    h.useStore.setState({ lifecycleConfirmation: null });
    await h.useStore.getState().settleSessions([h.TAB]);
    const current = h.useStore.getState().lifecycleConfirmation!;

    h.useStore.getState().cancelLifecycleAction(stale);
    expect(h.useStore.getState().lifecycleConfirmation).toBe(current);
    await h.useStore.getState().confirmLifecycleAction(stale);
    expect(h.mockBackend.settleSession).not.toHaveBeenCalled();
  });
});

describe("resume check for a forked original (CONTEXT.md Fork)", () => {
  const FORK = "tab-fork";
  /** The harness record dormant, plus a running fork of it on the same host. */
  const forkedSource = (): BackendState => {
    const state = h.stateWithRecord("sess-1", "dormant");
    const base = state.projects[0]!.sessions[0]!;
    state.projects[0]!.sessions.push({
      ...base,
      tabId: FORK,
      sessionId: "sess-fork",
      title: "Forked copy",
      live: "live",
      forkSourceTabId: h.TAB,
    });
    return state;
  };
  const spawnedResumes = (): string[] =>
    h.mockBackend.spawnSession.mock.calls.map(
      (call) => (call as unknown as [{ resumeTabId: string }])[0].resumeTabId,
    );

  it("openSession on the source stages the question instead of spawning", async () => {
    h.useStore.setState({ state: forkedSource() });
    await h.useStore.getState().openSession(h.TAB);
    expect(h.useStore.getState().lifecycleConfirmation).toMatchObject({
      kind: "resume-forked-source",
      tabId: h.TAB,
      forkTabId: FORK,
      forkTitle: "Forked copy",
      otherForks: 0,
      via: "open",
    });
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("openSession with forkCheck off resumes the source directly", async () => {
    h.useStore.setState({ state: forkedSource() });
    await h.useStore.getState().openSession(h.TAB, { forkCheck: false });
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(spawnedResumes()).toEqual([h.TAB]);
  });

  it("resumeDead on the source stages the same question", async () => {
    h.useStore.setState({ state: forkedSource() });
    await h.useStore.getState().resumeDead(h.TAB, { restore: true });
    expect(h.useStore.getState().lifecycleConfirmation).toMatchObject({
      kind: "resume-forked-source",
      forkTabId: FORK,
      via: "resume",
      restore: true,
    });
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("Resume original spawns the source's resume", async () => {
    h.useStore.setState({ state: forkedSource() });
    await h.useStore.getState().openSession(h.TAB);
    const id = h.useStore.getState().lifecycleConfirmation!.id;

    await h.useStore.getState().confirmLifecycleAction(id);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "resume", resumeTabId: h.TAB }),
    );
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("Open fork focuses the fork and never spawns the source", async () => {
    h.useStore.setState({
      state: forkedSource(),
      tabs: [tabInfo({ tabId: FORK, mode: "rpc-ui", projectCwd: "/p", hidden: true })],
    });
    await h.useStore.getState().openSession(h.TAB);
    const id = h.useStore.getState().lifecycleConfirmation!.id;

    await h.useStore.getState().openForkInstead(id);
    expect(h.useStore.getState().activeTabId).toBe(FORK);
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(spawnedResumes()).not.toContain(h.TAB);
  });
});

describe("switchMode confirmation (issue #373)", () => {
  it("a live switch stages the decision and reaches the backend only on acceptance", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "live") });
    await h.useStore.getState().switchMode(h.TAB, "pty");
    expect(h.mockBackend.switchMode).not.toHaveBeenCalled();
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "switch-mode",
      tabId: h.TAB,
      title: "New session",
      fromMode: "rpc-ui",
      mode: "pty",
    });

    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(h.mockBackend.switchMode).toHaveBeenCalledWith(h.TAB, "pty");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("a dormant switch proceeds immediately without a confirmation", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });
    await h.useStore.getState().switchMode(h.TAB, "pty");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(h.mockBackend.switchMode).toHaveBeenCalledWith(h.TAB, "pty");
  });

  it("an already-selected mode does nothing and asks nothing", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "live") });
    await h.useStore.getState().switchMode(h.TAB, "rpc-ui");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(h.mockBackend.switchMode).not.toHaveBeenCalled();
  });

  it("dismisses a confirmed switch whose mode moved on meanwhile", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "live") });
    await h.useStore.getState().switchMode(h.TAB, "pty");
    const id = h.useStore.getState().lifecycleConfirmation!.id;
    const moved = h.stateWithRecord("sess-1", "live");
    moved.projects[0]!.sessions[0]!.mode = "pty";
    h.useStore.setState({ state: moved });

    await h.useStore.getState().confirmLifecycleAction(id);
    expect(h.mockBackend.switchMode).not.toHaveBeenCalled();
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("a target that died mid-prompt still switches, with no restart prepared", async () => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "live"),
      rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
    });
    await h.useStore.getState().switchMode(h.TAB, "pty");
    const id = h.useStore.getState().lifecycleConfirmation!.id;
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });

    await h.useStore.getState().confirmLifecycleAction(id);
    expect(h.mockBackend.switchMode).toHaveBeenCalledWith(h.TAB, "pty");
    // prepareRpcRelaunch would have flipped the tab to "starting"; a dormant
    // switch must leave the transcript view exactly as it was.
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("running");
  });
});

describe("removeProject confirmation (issue #373)", () => {
  it("removes only on acceptance, keeping backend semantics authoritative", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });
    await h.useStore.getState().removeProject("/p");
    expect(h.mockBackend.removeProject).not.toHaveBeenCalled();
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "remove-project",
      projectPath: "/p",
    });
    // No optimistic pruning: the store keeps the pre-removal state object
    // until the authoritative stateChanged broadcast replaces it.
    const before = h.useStore.getState().state;
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(h.mockBackend.removeProject).toHaveBeenCalledWith("/p");
    expect(h.useStore.getState().state).toBe(before);
  });

  it("stages nothing for an unregistered path", async () => {
    h.useStore.setState({ state: makeBackendState() });
    await h.useStore.getState().removeProject("/gone");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("dismisses a confirmed removal whose project vanished meanwhile", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });
    await h.useStore.getState().removeProject("/p");
    const id = h.useStore.getState().lifecycleConfirmation!.id;
    h.useStore.setState({ state: makeBackendState() });

    await h.useStore.getState().confirmLifecycleAction(id);
    expect(h.mockBackend.removeProject).not.toHaveBeenCalled();
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });
});

describe("remote instance project and session actions (issue #416)", () => {
  const INSTANCE = "inst-a";
  const REMOTE_TAB = "remote-1";
  /** One remote instance whose only project is /p with one dormant session. */
  const remoteState = (status: "joined" | "unreachable" = "joined"): BackendState => {
    const local = h.stateWithRecord("sess-1", "dormant");
    const group = local.projects[0]!;
    return makeBackendState({
      remoteInstances: [
        remoteInstance({
          id: INSTANCE,
          nickname: "box-a",
          status,
          projects: [
            { ...group, sessions: [{ ...group.sessions[0]!, tabId: REMOTE_TAB }] },
          ],
        }),
      ],
    });
  };

  it("routes project mutations to the owning instance through the proxy channels", async () => {
    h.useStore.setState({ state: remoteState() });
    await h.useStore.getState().addProject("/q", INSTANCE);
    await h.useStore.getState().setProjectDefaultModel("/p", "m", INSTANCE);
    expect(h.mockBackend.addProject).not.toHaveBeenCalled();
    expect(h.mockBackend.setProjectDefaultModel).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest.mock.calls).toEqual([
      [INSTANCE, "project:add", ["/q"]],
      [INSTANCE, "project:setDefaultModel", ["/p", "m"]],
    ]);
  });

  it("confirms removing a remote project against that instance's registry, not the local one", async () => {
    h.useStore.setState({ state: remoteState() });
    // /p is registered on the remote only: the local removal has nothing to confirm.
    await h.useStore.getState().removeProject("/p");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();

    await h.useStore.getState().removeProject("/p", INSTANCE);
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "remove-project",
      projectPath: "/p",
      instanceId: INSTANCE,
    });
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(h.mockBackend.removeProject).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:remove",
      ["/p"],
    );
  });

  it("removes a remote instance only on acceptance and only while it still exists", async () => {
    h.useStore.setState({ state: remoteState() });
    h.useStore.getState().confirmRemoveRemoteInstance(INSTANCE, "box-a");
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "remove-remote-instance",
      instanceId: INSTANCE,
      nickname: "box-a",
    });
    expect(h.mockBackend.removeRemoteInstance).not.toHaveBeenCalled();
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(h.mockBackend.removeRemoteInstance).toHaveBeenCalledWith(INSTANCE);

    // Already gone (removed from another window): stages nothing.
    h.useStore.setState({ state: makeBackendState() });
    h.useStore.getState().confirmRemoveRemoteInstance(INSTANCE, "box-a");
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("opens a remote session as a focused tab owned by its instance", async () => {
    h.useStore.setState({ state: remoteState() });
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: REMOTE_TAB });
    await h.useStore.getState().openSession(REMOTE_TAB);
    // The resume is tab-scoped: the local backend routes it by resumeTabId.
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: REMOTE_TAB,
      cols: 80,
      rows: 24,
    });
    const st = h.useStore.getState();
    expect(st.tabs).toEqual([
      tabInfo({ tabId: REMOTE_TAB, mode: "rpc-ui", projectCwd: "/p", instanceId: INSTANCE }),
    ]);
    expect(st.activeTabId).toBe(REMOTE_TAB);
  });

  it("refuses to resume a session whose instance is not joined and says which one", async () => {
    h.useStore.setState({ state: remoteState("unreachable") });
    await h.useStore.getState().openSession(REMOTE_TAB);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().tabs).toEqual([]);
    expect(h.errorMessages()).toEqual([expect.stringContaining("box-a")]);
  });

  it("spawns a new remote session with that project's own advisor memory", async () => {
    const state = remoteState();
    state.remoteInstances[0]!.projects[0]!.project.lastAdvisor = true;
    state.remoteInstances[0]!.projects[0]!.project.lastAdvisorModel = "remote/advisor";
    h.useStore.setState({ state });
    h.mockBackend.remoteInstanceRequest.mockImplementation(async (_id, channel) =>
      channel === "session:spawn" ? { tabId: "fresh" } : { enabled: false, model: null },
    );
    h.mockBackend.fleetSpawnInteractive.mockResolvedValueOnce({
      tabId: "fresh",
      mode: "rpc-ui",
      projectCwd: "/p",
      ephemeralWorkspace: null,
      forwardedKeys: false,
    });
    await h.useStore.getState().newSession("/p", "rpc-ui", INSTANCE);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "advisor:defaults",
      ["/p"],
    );
    expect(h.mockBackend.fleetSpawnInteractive).toHaveBeenCalledWith(
      expect.objectContaining({
        machineKey: INSTANCE,
        projectCwd: "/p",
        remoteProjectCwd: "/p",
        advisor: true,
        advisorModel: "remote/advisor",
      }),
    );
    expect(h.useStore.getState().tabs).toEqual([
      tabInfo({ tabId: "fresh", mode: "rpc-ui", projectCwd: "/p", instanceId: INSTANCE }),
    ]);
    expect(h.useStore.getState().advisorDefaults).toEqual({
      [`${INSTANCE}::/p`]: { enabled: false, model: null },
    });
  });
  it("routes favorite toggles to the owning instance through the proxy channel", async () => {
    h.useStore.setState({ state: remoteState() });
    await h.useStore.getState().toggleFavorite("anthropic/claude", INSTANCE);
    expect(h.mockBackend.toggleFavorite).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest.mock.calls).toEqual([
      [INSTANCE, "favorites:toggle", ["anthropic/claude"]],
    ]);
  });

  it("reports a rejected remote favorite toggle without falling back to the local backend", async () => {
    h.useStore.setState({ state: remoteState() });
    h.mockBackend.remoteInstanceRequest.mockRejectedValueOnce(
      new Error("favorites channel down"),
    );
    await h.useStore.getState().toggleFavorite("openai/gpt", INSTANCE);
    // The remote call was attempted and the rejection surfaced as a notice...
    expect(h.mockBackend.remoteInstanceRequest.mock.calls).toEqual([
      [INSTANCE, "favorites:toggle", ["openai/gpt"]],
    ]);
    expect(h.errorMessages()).toEqual([
      expect.stringContaining("favorites channel down"),
    ]);
    // ...but the local registry was never mutated as a fallback.
    expect(h.mockBackend.toggleFavorite).not.toHaveBeenCalled();
  });
});

describe("deleteSession", () => {
  it("opens a warning that deleting a live session stops its agent", async () => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "live"),
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState() },
    });
    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().deleteConfirmation).toEqual({
      tabId: h.TAB,
      title: "New session",
      running: true,
      hasFiles: true,
      worktreeBranch: null,
      worktreeBase: null,
      worktreePath: null,
      cascade: [],
    });

    await h.useStore.getState().confirmDeleteSession(false);
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    expect(h.useStore.getState().tabs).toEqual([]);
  });

  it("does nothing when the warning is dismissed", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });
    await h.useStore.getState().deleteSession(h.TAB);
    h.useStore.getState().cancelDeleteSession();

    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().deleteConfirmation).toBeNull();
  });

  it("drops the tab, its rpc slot, and its exit code once confirmed", async () => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "dormant"),
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
        tabInfo({
          tabId: "other",
          mode: "pty",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
      exited: { [h.TAB]: 1 },
      rpc: { [h.TAB]: rpcTabState() },
    });

    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(false);

    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual(["other"]);
    expect(st.rpc[h.TAB]).toBeUndefined();
    expect(st.exited[h.TAB]).toBeUndefined();
    expect(st.activeTabId).toBe("other");
  });

  it("keeps the tab and surfaces the error when the backend delete fails", async () => {
    h.mockBackend.deleteSession.mockRejectedValueOnce(new Error("EBUSY"));
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "dormant"),
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState() },
    });

    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(false);

    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual([h.TAB]);
    expect(st.rpc[h.TAB]).toBeDefined();
    expect(h.errorMessages()).toEqual(["EBUSY"]);
  });

  it("marks a record whose files are gone without a file-erasure warning", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "missing") });
    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation?.hasFiles).toBe(false);
  });

  it("promises no file erasure for a record that never started (issue #1265)", async () => {
    h.useStore.setState({ state: h.stateWithRecord(null, "dormant") });
    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation?.hasFiles).toBe(false);
  });

  it("records the worktree branch, base, and path on the confirmation", async () => {
    const state = h.stateWithRecord("sess-1", "live");
    state.projects[0]!.sessions[0]!.worktree = {
      path: "/wt",
      branch: "omp-ui/abcd1234",
      base: "main",
    };
    h.useStore.setState({
      state,
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState() },
    });
    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toEqual({
      tabId: h.TAB,
      title: "New session",
      running: true,
      hasFiles: true,
      worktreeBranch: "omp-ui/abcd1234",
      worktreeBase: "main",
      worktreePath: "/wt",
      cascade: [],
    });
  });

  it("records a null base on a pre-field worktree record", async () => {
    const state = h.stateWithRecord("sess-1", "dormant");
    state.projects[0]!.sessions[0]!.worktree = {
      path: "/wt",
      branch: "omp-ui/abcd1234",
      base: null,
    };
    h.useStore.setState({ state });
    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toMatchObject({
      worktreeBranch: "omp-ui/abcd1234",
      worktreeBase: null,
    });
  });

  it("persists the opt-out only when deletion is confirmed", async () => {
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });
    await h.useStore.getState().deleteSession(h.TAB);
    h.useStore.getState().cancelDeleteSession();
    expect(h.mockBackend.setSkipDeleteConfirmation).not.toHaveBeenCalled();

    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(true);
    expect(h.mockBackend.setSkipDeleteConfirmation).toHaveBeenCalledWith(true);
  });

  it("deletes immediately after warnings have been disabled", async () => {
    const state = h.stateWithRecord("sess-1", "dormant");
    state.skipDeleteConfirmation = true;
    h.useStore.setState({ state });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toBeNull();
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
  });

  it("always fetches the authoritative preview, even on the fast path", async () => {
    const state = h.stateWithRecord("sess-1", "dormant");
    state.skipDeleteConfirmation = true;
    h.useStore.setState({ state });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.mockBackend.deleteSessionPreview).toHaveBeenCalledWith(h.TAB);
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    expect(h.useStore.getState().deleteConfirmation).toBeNull();
  });

  it("erases the whole closure unasked when the skip flag is set", async () => {
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [
        { tabId: "child-1", title: "Impl one", running: false, worktree: false },
        { tabId: "child-2", title: "Impl two", running: true, worktree: false },
      ],
    });
    h.mockBackend.deleteSession.mockResolvedValueOnce({
      deleted: [h.TAB, "child-1", "child-2"],
      failed: [],
    });
    const state = h.stateWithRecord("sess-1", "live");
    state.skipDeleteConfirmation = true;
    h.useStore.setState({ state });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toBeNull();
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, true);
  });

  it("stages the cascade confirmation when a descendant may run in a worktree", async () => {
    const state = h.stateWithRecord("sess-1", "live");
    state.skipDeleteConfirmation = true;
    h.useStore.setState({ state });

    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [{ tabId: "child-1", title: "Impl one", running: false, worktree: true }],
    });
    await h.useStore.getState().deleteSession(h.TAB);
    expect(h.useStore.getState().deleteConfirmation?.cascade).toHaveLength(1);
    h.useStore.getState().cancelDeleteSession();

    // A remote instance on an older build omits the flag: unknown is not "no worktree".
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [{ tabId: "child-1", title: "Impl one", running: false } as PlanHandoffDescendant],
    });
    await h.useStore.getState().deleteSession(h.TAB);
    expect(h.useStore.getState().deleteConfirmation?.cascade).toHaveLength(1);

    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
  });

  it("carries both the worktree fields and the cascade on the confirmation", async () => {
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [{ tabId: "child-1", title: "Impl one", running: false, worktree: false }],
    });
    const state = h.stateWithRecord("sess-1", "live");
    state.projects[0]!.sessions[0]!.worktree = {
      path: "/wt",
      branch: "omp-ui/abcd1234",
      base: "main",
    };
    h.useStore.setState({ state });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toMatchObject({
      worktreeBranch: "omp-ui/abcd1234",
      worktreeBase: "main",
      worktreePath: "/wt",
      cascade: [{ tabId: "child-1", title: "Impl one", running: false, worktree: false }],
    });
  });

  it("erases the root and every staged descendant on confirm", async () => {
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [{ tabId: "child-1", title: "Impl one", running: false, worktree: false }],
    });
    h.mockBackend.deleteSession.mockResolvedValueOnce({
      deleted: [h.TAB, "child-1"],
      failed: [],
    });
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "dormant"),
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "child-1", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "other", mode: "pty", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: h.TAB,
      exited: { [h.TAB]: 1, "child-1": 2 },
      rpc: { [h.TAB]: rpcTabState(), "child-1": rpcTabState() },
    });

    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(false);

    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, true);
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual(["other"]);
    expect(st.rpc[h.TAB]).toBeUndefined();
    expect(st.rpc["child-1"]).toBeUndefined();
    expect(st.exited[h.TAB]).toBeUndefined();
    expect(st.exited["child-1"]).toBeUndefined();
    expect(st.activeTabId).toBe("other");
  });

  it("removes successful cascade members and leaves failed tabs mounted", async () => {
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [{ tabId: "child-1", title: "Impl one", running: false, worktree: false }],
    });
    h.mockBackend.deleteSession.mockResolvedValueOnce({
      deleted: [h.TAB],
      failed: [{ tabId: "child-1", message: "EBUSY: transcript is busy" }],
    });
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "dormant"),
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "child-1", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: h.TAB,
      exited: { [h.TAB]: 1, "child-1": 2 },
      rpc: { [h.TAB]: rpcTabState(), "child-1": rpcTabState() },
    });

    await h.useStore.getState().deleteSession(h.TAB);
    await h.useStore.getState().confirmDeleteSession(false);

    const state = h.useStore.getState();
    expect(state.tabs.map((tab) => tab.tabId)).toEqual(["child-1"]);
    expect(state.rpc[h.TAB]).toBeUndefined();
    expect(state.rpc["child-1"]).toBeDefined();
    expect(state.exited[h.TAB]).toBeUndefined();
    expect(state.exited["child-1"]).toBe(2);
    // The localized summary carries the backend's tabId: message list verbatim.
    expect(h.errorMessages()).toHaveLength(1);
    expect(h.errorMessages()[0]).toContain("child-1: EBUSY: transcript is busy");
  });

  it("surfaces a preview failure and stages nothing", async () => {
    h.mockBackend.deleteSessionPreview.mockRejectedValueOnce(new Error("boom"));
    h.useStore.setState({ state: h.stateWithRecord("sess-1", "dormant") });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toBeNull();
    expect(h.errorMessages()).toEqual(["boom"]);
    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
  });
});

describe("releaseWorktreeSession (issue #334)", () => {
  const release = {
    worktreePath: "/wt/deadbeef",
    branch: "omp-ui/deadbeef",
    projectCwd: "/p",
    checkoutKept: null,
    branchOutcome: "removed",
    checkoutSwitch: { kind: "none" },
  } as const;

  /** A live rpc-ui worktree session and one sibling tab, as the chips see it. */
  const seed = (): void => {
    h.useStore.setState({
      state: h.stateWithRecord("sess-1", "live"),
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "tab-2", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState() },
    });
  };

  it("releases through the backend, forwards its branch options, and keeps the tab", async () => {
    const opts = { keepBranch: false, mergedInto: "main" } as const;
    h.mockBackend.releaseWorktree.mockResolvedValueOnce(release);
    seed();

    const result = await h.useStore.getState().releaseWorktreeSession(h.TAB, opts);

    expect(result).toEqual(release);
    // The caller's decision reaches main verbatim: keepBranch false plus the
    // destination just merged into, or main would delete an unmerged branch.
    expect(h.mockBackend.releaseWorktree).toHaveBeenCalledWith(h.TAB, opts);
    // The session survives: no delete, no cascade preview, no tab teardown.
    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
    expect(h.mockBackend.deleteSessionPreview).not.toHaveBeenCalled();
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual([h.TAB, "tab-2"]);
    expect(st.rpc[h.TAB]).toBeDefined();
    expect(st.activeTabId).toBe(h.TAB);
  });

  it("refreshes the cached listing when the return switched the checkout (#431)", async () => {
    h.mockBackend.releaseWorktree.mockResolvedValueOnce({
      ...release,
      checkoutSwitch: { kind: "switched", branch: "release/next" },
    });
    seed();

    await h.useStore.getState().releaseWorktreeSession(h.TAB, {
      keepBranch: false,
      mergedInto: "release/next",
      checkoutOnReturn: "release/next",
    });

    // The project checkout's branch moved, so the listing the branch chip
    // renders is stale: the same local-refs refresh a branch switch does.
    expect(h.mockBackend.listBranches).toHaveBeenCalledWith("/p", { fetchUpstream: false });
  });

  it("leaves the listing alone when the return moved no branch", async () => {
    h.mockBackend.releaseWorktree.mockResolvedValueOnce(release);
    seed();

    const result = await h.useStore.getState().releaseWorktreeSession(h.TAB, {
      keepBranch: false,
      mergedInto: "main",
    });

    expect(result!.checkoutSwitch).toEqual({ kind: "none" });
    expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
  });

  it("normalizes a checkoutSwitch an older remote instance never sent (#416)", async () => {
    // An older server answers with the result shape it knows, so the key is
    // simply absent. The notice path reads it plainly — the seam fills it in.
    h.mockBackend.releaseWorktree.mockResolvedValueOnce({
      worktreePath: "/wt/deadbeef",
      branch: "omp-ui/deadbeef",
      projectCwd: "/p",
      checkoutKept: null,
      branchOutcome: "removed",
    } as unknown as WorktreeReleaseResult);
    seed();

    const result = await h.useStore.getState().releaseWorktreeSession(h.TAB, {
      keepBranch: false,
      mergedInto: "main",
    });

    expect(result!.checkoutSwitch).toEqual({ kind: "none" });
    expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
  });

  it("reports and resolves to null when main rejects, leaving the tab intact", async () => {
    h.mockBackend.releaseWorktree.mockRejectedValueOnce(
      new Error("the worktree has uncommitted changes — commit or discard them before returning"),
    );
    seed();

    const result = await h.useStore.getState().releaseWorktreeSession(h.TAB, {
      keepBranch: false,
      mergedInto: "main",
    });

    expect(result).toBeNull();
    expect(h.errorMessages()).toEqual([
      "the worktree has uncommitted changes — commit or discard them before returning",
    ]);
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual([h.TAB, "tab-2"]);
    expect(st.rpc[h.TAB]).toBeDefined();
  });
});

describe("syncWorktreeSession (issue #387)", () => {
  const synced: WorktreeSyncResult = { kind: "merged", source: "main", files: [] };

  it("syncs through the backend and hands the caller the result", async () => {
    h.mockBackend.syncWorktree.mockResolvedValueOnce(synced);

    const result = await h.useStore.getState().syncWorktreeSession(h.TAB, "main");

    expect(result).toEqual(synced);
    expect(h.mockBackend.syncWorktree).toHaveBeenCalledWith(h.TAB, "main");
    expect(h.errorMessages()).toEqual([]);
  });

  it("reports and resolves to null when main rejects the sync", async () => {
    h.mockBackend.syncWorktree.mockRejectedValueOnce(
      new Error("commit or discard the worktree's changes before syncing"),
    );

    const result = await h.useStore.getState().syncWorktreeSession(h.TAB, "main");

    expect(result).toBeNull();
    expect(h.errorMessages()).toEqual([
      "commit or discard the worktree's changes before syncing",
    ]);
  });
});

describe("renameWorktreeSessionBranch (issue #389)", () => {
  it("renames through the backend and reports success", async () => {
    const ok = await h.useStore
      .getState()
      .renameWorktreeSessionBranch(h.TAB, "feat/renamed");

    expect(ok).toBe(true);
    expect(h.mockBackend.renameWorktreeBranch).toHaveBeenCalledWith(
      h.TAB,
      "feat/renamed",
    );
    expect(h.errorMessages()).toEqual([]);
  });

  it("reports and resolves to false when the target name is taken", async () => {
    h.mockBackend.renameWorktreeBranch.mockRejectedValueOnce(
      new Error("fatal: a branch named 'feat/renamed' already exists"),
    );

    const ok = await h.useStore
      .getState()
      .renameWorktreeSessionBranch(h.TAB, "feat/renamed");

    expect(ok).toBe(false);
    expect(h.errorMessages()).toEqual([
      "fatal: a branch named 'feat/renamed' already exists",
    ]);
  });
});

describe("convertSessionToWorktree (issue #225)", () => {
  it("converts via the backend channel and rethrows failures", async () => {
    await h.useStore
      .getState()
      .convertSessionToWorktree(h.TAB, { branch: "omp-ui/abcd1234", baseRef: "main", baseBranch: null });
    expect(h.mockBackend.convertToWorktree).toHaveBeenCalledWith(h.TAB, "omp-ui/abcd1234", "main", null);

    h.mockBackend.convertToWorktree.mockRejectedValueOnce(new Error("branch already exists"));
    await expect(
      h.useStore
        .getState()
        .convertSessionToWorktree(h.TAB, { branch: "omp-ui/abcd1234", baseRef: null, baseBranch: null }),
    ).rejects.toThrow("branch already exists");
  });

  const seedReadyNative = async (): Promise<void> => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({ state: h.backendState });
    await h.driveBoot(h.TAB);
    h.sent.length = 0;
  };

  const publishWorktree = (): void => {
    h.backendState = h.stateWithRecord(null, "live", {
      path: "/wt",
      branch: "omp-ui/abcd1234",
      base: "main",
    });
    h.useStore.setState({ state: h.backendState });
  };

  const answerBootCommands = async (failGetState = false): Promise<void> => {
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) {
        if (cmd.type === "get_state") {
          h.respond(
            h.TAB,
            cmd,
            failGetState
              ? "boom"
              : {
                  model: null,
                  thinkingLevel: "medium",
                  isStreaming: false,
                  isCompacting: false,
                  steeringMode: "all",
                  followUpMode: "all",
                  sessionId: "s-1",
                  sessionFile: "/s.jsonl",
                  autoCompactionEnabled: false,
                  messageCount: 0,
                  pendingMessageCount: 0,
                },
            !failGetState,
          );
        } else if (cmd.type === "get_commands") {
          h.respond(h.TAB, cmd, { commands: [] }, true);
        } else if (cmd.type === "get_available_models") {
          h.respond(h.TAB, cmd, { models: [] }, true);
        } else {
          h.respond(h.TAB, cmd, {}, true);
        }
      }
    }
  };

  it("waits for replacement ready-frame boot and worktree publication before resolving gated convert (#1947)", async () => {
    await seedReadyNative();
    h.sent.length = 0;
    let resolveIpc!: () => void;
    h.mockBackend.convertToWorktree.mockReturnValueOnce(
      new Promise<void>((r) => {
        resolveIpc = r;
      }),
    );

    let done = false;
    const convertP = h.useStore
      .getState()
      .convertSessionToWorktree(h.TAB, {
        branch: "omp-ui/abcd1234",
        baseRef: "main",
        baseBranch: null,
        waitForPromptReady: true,
      })
      .then(() => {
        done = true;
      });

    resolveIpc();
    await h.flushMicrotasks();
    expect(done).toBe(false);

    // Ready frame arrives, but get_state is still pending — not ready yet.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "ready" });
    await h.flushMicrotasks();
    expect(done).toBe(false);

    // Answer boot commands, but worktree record is still null.
    await answerBootCommands();
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]?.status, h.useStore.getState().rpc[h.TAB]?.failure?.message ?? "").toBe("ready");
    expect(done).toBe(false);

    // Publishing the worktree completes the gate.
    publishWorktree();
    await convertP;
    expect(done).toBe(true);
  });

  it("rejects gated convert when replacement get_state fails (#1947)", async () => {
    await seedReadyNative();
    h.sent.length = 0;
    h.mockBackend.convertToWorktree.mockResolvedValueOnce(undefined);

    const convertP = h.useStore.getState().convertSessionToWorktree(h.TAB, {
      branch: "omp-ui/abcd1234",
      baseRef: "main",
      baseBranch: null,
      waitForPromptReady: true,
    });
    await h.flushMicrotasks();
    publishWorktree();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "ready" });
    await answerBootCommands(true);

    await expect(convertP).rejects.toThrow("The worktree session isn’t ready.");
  });

  it("rejects gated convert on exit code 0 (#1947)", async () => {
    await seedReadyNative();
    h.mockBackend.convertToWorktree.mockResolvedValueOnce(undefined);

    const convertP = h.useStore.getState().convertSessionToWorktree(h.TAB, {
      branch: "omp-ui/abcd1234",
      baseRef: "main",
      baseBranch: null,
      waitForPromptReady: true,
    });
    await h.flushMicrotasks();
    h.useStore.setState((s) => ({ exited: { ...s.exited, [h.TAB]: 0 } }));

    await expect(convertP).rejects.toThrow("The worktree session isn’t ready.");
  });
});

describe("newWorktreeSession (issue #225, #390)", () => {
  /** A registered project, no mounted tabs, and a spawn that always lands. */
  const seed = (): void => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: "wt-1" });
  };

  it("mints a branch off its base and mounts the spawned tab", async () => {
    seed();

    const tabId = await h.useStore.getState().newWorktreeSession("/p", {
      mint: { branch: "omp-ui/deadbeef", baseRef: "main", baseBranch: null },
    });
    expect(tabId).toBe("wt-1");

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/deadbeef", baseRef: "main", baseBranch: null } },
    });
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual(["wt-1"]);
    expect(st.activeTabId).toBe("wt-1");
  });

  it("checks out an existing branch instead of minting one", async () => {
    seed();

    await h.useStore.getState().newWorktreeSession("/p", {
      checkout: { branch: "feat/existing" },
    });

    // The discriminated spec reaches main verbatim; a checkout must never
    // carry a mint (main would create a second branch of that name).
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree: { checkout: { branch: "feat/existing" } },
      }),
    );
  });
});

describe("newSession fetches the project's upstream listing (issue #708)", () => {
  /** A registered project and a spawn that lands with a fresh tab. */
  const seed = (): void => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: "fresh" });
  };

  it("fires one network refresh after a successful spawn", async () => {
    seed();

    const tabId = await h.useStore.getState().newSession("/p");
    await h.flushMicrotasks();
    expect(tabId).toBe("fresh");

    expect(h.mockBackend.listBranches).toHaveBeenCalledTimes(1);
    expect(h.mockBackend.listBranches).toHaveBeenCalledWith("/p", { fetchUpstream: true });
  });

  it("fetches nothing when the spawn fails", async () => {
    seed();
    h.mockBackend.spawnSession.mockRejectedValueOnce(new Error("pty spawn failed"));

    await h.useStore.getState().newSession("/p");
    await h.flushMicrotasks();

    expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
  });

  it("lands the tab without waiting for the listing", async () => {
    seed();
    const listing = h.deferred<never>();
    h.mockBackend.listBranches.mockReturnValue(listing.promise);

    await h.useStore.getState().newSession("/p");

    // The refresh is fire-and-forget after the set: a slow remote must never
    // delay the tab landing, so the tab is present while the fetch is pending.
    const st = h.useStore.getState();
    expect(st.tabs.map((t) => t.tabId)).toEqual(["fresh"]);
    expect(st.activeTabId).toBe("fresh");
    expect(h.mockBackend.listBranches).toHaveBeenCalledWith("/p", { fetchUpstream: true });
  });
});

describe("newSession private option (issue #852)", () => {
  const seed = (): void => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: "fresh" });
  };

  it("carries private on an rpc-ui request", async () => {
    seed();
    await h.useStore.getState().newSession("/p", undefined, null, { private: true });
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
      private: true,
    });
  });

  it("omits the key entirely for an ordinary spawn", async () => {
    seed();
    await h.useStore.getState().newSession("/p");
    const request = h.mockBackend.spawnSession.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty("private");
  });
});
describe("newSession bounds a stalled spawn and lands late tabs once (issue #789)", () => {
  /** A registered project with a preseeded advisor default (no config read).
   *  The path differs from the #708 block's: that block leaves a never-settling
   *  branch listing in flight, so its per-path refresh runtime never leaves the
   *  map and its listBranches default outlives vi.clearAllMocks — a fresh path
   *  and a fresh mock keep this block order-independent. */
  const seed = (): void => {
    h.mockBackend.listBranches.mockReset();
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/stall": { enabled: false, model: null } },
    });
  };

  it("reports a spawn that never settles within 30 s", async () => {
    vi.useFakeTimers();
    try {
      seed();
      h.mockBackend.spawnSession.mockReturnValue(new Promise(() => {}));
      const landing = h.useStore.getState().newSession("/stall");
      await vi.advanceTimersByTimeAsync(30_000);
      // The caller learns the launch never landed instead of getting a phantom id.
      expect(await landing).toBeNull();
      expect(h.errorMessages()).toEqual(["The new session did not start within 30 s. It may still be starting — check breadcrumbs.log in the app's logs folder."]);
      expect(h.useStore.getState().tabs).toEqual([]);
      expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lands a tab that settles after the timeout exactly once", async () => {
    vi.useFakeTimers();
    try {
      seed();
      const settle = h.deferred<{ tabId: string }>();
      h.mockBackend.spawnSession.mockReturnValue(settle.promise);
      const landing = h.useStore.getState().newSession("/stall");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(h.errorMessages()).toEqual(["The new session did not start within 30 s. It may still be starting — check breadcrumbs.log in the app's logs folder."]);
      settle.resolve({ tabId: "fresh" });
      await landing;
      await h.flushMicrotasks();
      const st = h.useStore.getState();
      expect(st.tabs.map((tab) => tab.tabId)).toEqual(["fresh"]);
      expect(st.activeTabId).toBe("fresh");
      expect(h.mockBackend.listBranches).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lands the happy path once and never reports", async () => {
    vi.useFakeTimers();
    try {
      seed();
      h.mockBackend.spawnSession.mockResolvedValue({ tabId: "fresh" });
      await h.useStore.getState().newSession("/stall");
      await vi.advanceTimersByTimeAsync(60_000);
      const st = h.useStore.getState();
      expect(st.tabs.map((tab) => tab.tabId)).toEqual(["fresh"]);
      expect(h.errorMessages()).toEqual([]);
      expect(h.mockBackend.listBranches).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("newWorktreeSession bounds a stalled spawn and lands late tabs once (issue #907)", () => {
  /** A registered project with a preseeded advisor default (no config read).
   *  Seeded like the #225 block, plus a listBranches reset first so this
   *  block stays order-independent (the #789 seed comment explains the
   *  cross-block leak). No baseBranch: no branch refresh may fire. */
  const seed = (): void => {
    h.mockBackend.listBranches.mockReset();
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
  };
  const SPEC = { mint: { branch: "omp-ui/deadbeef", baseRef: "main", baseBranch: null } };

  it("reports a spawn that never settles within 30 s and resolves null", async () => {
    vi.useFakeTimers();
    try {
      seed();
      h.mockBackend.spawnSession.mockReturnValue(new Promise(() => {}));
      const landing = h.useStore.getState().newWorktreeSession("/p", SPEC);
      await vi.advanceTimersByTimeAsync(30_000);
      // Unlike a fast rejection, the settle timeout is a notice + null: the
      // dialog stays usable and the caller learns the launch never landed.
      expect(await landing).toBeNull();
      expect(h.errorMessages()).toEqual(["The new session did not start within 30 s. It may still be starting — check breadcrumbs.log in the app's logs folder."]);
      expect(h.useStore.getState().tabs).toEqual([]);
      expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lands a tab that settles after the timeout exactly once", async () => {
    vi.useFakeTimers();
    try {
      seed();
      const settle = h.deferred<{ tabId: string }>();
      h.mockBackend.spawnSession.mockReturnValue(settle.promise);
      const landing = h.useStore.getState().newWorktreeSession("/p", SPEC);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await landing).toBeNull();
      expect(h.errorMessages()).toEqual(["The new session did not start within 30 s. It may still be starting — check breadcrumbs.log in the app's logs folder."]);
      settle.resolve({ tabId: "wt-late" });
      await h.flushMicrotasks();
      const st = h.useStore.getState();
      expect(st.tabs.map((tab) => tab.tabId)).toEqual(["wt-late"]);
      expect(st.activeTabId).toBe("wt-late");
      expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the throw contract for a fast rejection", async () => {
    seed();
    h.mockBackend.spawnSession.mockRejectedValueOnce(new Error("branch already exists"));

    await expect(h.useStore.getState().newWorktreeSession("/p", SPEC)).rejects.toThrow("branch already exists");
    expect(h.errorMessages()).toEqual([]);
    expect(h.useStore.getState().tabs).toEqual([]);
  });
});

describe("launchSession (issue #900)", () => {
  const FRESH = "fresh";
  /** A registered project, no mounted tabs, and a spawn that always lands on FRESH. */
  const seed = (): void => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
  };

  /** Answers every outstanding command, returning the prompt messages. */
  const answerSent = (): string[] => {
    const prompts: string[] = [];
    for (const { tabId, cmd } of h.sent.splice(0)) {
      h.respond(tabId, cmd, {});
      if (cmd.type === "prompt") prompts.push(String(cmd.message));
    }
    return prompts;
  };

  it("returns the landed tab unchanged when no prompt was asked", async () => {
    seed();
    const id = await h.useStore.getState().launchSession("/p", {});
    await h.flushMicrotasks();

    expect(id).toBe(FRESH);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledTimes(1);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "new", projectCwd: "/p" }),
    );
    // Quick-launch contract: the tab alone is the whole ask — nothing reaches omp.
    expect(h.sent).toEqual([]);
  });

  it("sends the trimmed prompt exactly once the boot reports ready", async () => {
    seed();
    const launched = h.useStore.getState().launchSession("/p", { prompt: "  do the thing  " });
    await h.flushMicrotasks();
    // Nothing goes to omp before the process reports ready.
    expect(h.sent).toEqual([]);

    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    expect(answerSent()).toEqual(["do the thing"]);
    expect(await launched).toBe(FRESH);
    expect(h.sent).toEqual([]);
    // A launch without a title must not sneak in a rename.
    expect(h.mockBackend.setSessionAutoTitled).not.toHaveBeenCalled();
  });

  it("warns on the new tab and sends nothing when the boot never reaches ready", async () => {
    vi.useFakeTimers();
    try {
      seed();
      // A starting boot owns neither the failure banner nor the exit notice: it says so itself.
      h.useStore.setState({ rpc: { [FRESH]: rpcTabState({ status: "starting" }) } });
      const launched = h.useStore.getState().launchSession("/p", { prompt: "do the thing" });
      await vi.advanceTimersByTimeAsync(15_000);

      expect(await launched).toBe(FRESH);
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().rpc[FRESH]!.items.at(-1)).toMatchObject({
        kind: "notice",
        level: "warn",
        text: "The session is open, but the draft was not sent. Send it there yourself.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the title before the prompt is sent", async () => {
    seed();
    const launched = h.useStore.getState().launchSession("/p", {
      prompt: "do the thing",
      title: "Nightly triage",
    });
    await h.flushMicrotasks();
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();

    // renameSessionTo reaches the wire as set_session_name, and that frame
    // must precede the prompt — the launch awaits the rename before sending.
    expect(h.sent.map((s) => s.cmd.type)).toEqual(["set_session_name"]);
    const rename = h.sent.shift()!;
    expect(rename.tabId).toBe(FRESH);
    expect(rename.cmd).toMatchObject({ type: "set_session_name", name: "Nightly triage" });
    h.respond(rename.tabId, rename.cmd, {});
    await h.flushMicrotasks();

    expect(answerSent()).toEqual(["do the thing"]);
    expect(await launched).toBe(FRESH);
  });

  it("sends a titleless prompt with no rename attempt at all", async () => {
    seed();
    const launched = h.useStore.getState().launchSession("/p", {
      prompt: "do the thing",
      title: "   ",
    });
    await h.flushMicrotasks();
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();

    expect(answerSent()).toEqual(["do the thing"]);
    expect(await launched).toBe(FRESH);
    expect(h.mockBackend.setSessionAutoTitled).not.toHaveBeenCalled();
  });
});

describe("every tab-activation path focuses the tab (issue #99)", () => {
  const projectState = (
    sessions: BackendState["projects"][0]["sessions"],
  ): BackendState =>
    makeBackendState({
      projects: [
        {
          project: {
            path: "/p",
            name: "p",
            addedAt: "t",
            lastModel: null,
            lastThinkingLevel: null,
            lastAdvisor: null,
            lastAdvisorModel: null,
            defaultModel: null,
            defaultAdvisorModel: null,
            browserClock: false,
            councilRoster: null,
            knowledgeHome: null,
            repositoryKey: null,
            icon: null,
          },
          sessions,
        },
      ],
    });
  const rec = (tabId: string, live: LiveState = "live") => ({
    tabId,
    sessionId: `sid-${tabId}`,
    lineageDir: `omp-ui--p--${tabId}`,
    projectCwd: "/p",
    launchedAt: "t",
    mode: "rpc-ui" as const,
    worktree: null,
    planImplementationSource: null, experiment: null, fleet: null,
    agentMode: "build" as const,
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null, subagentModels: null,
 proposedPlans: [],
 autoTitled: false,
 snoozed: false,
 snoozedUntilMs: null,
 reminderAtMs: null,
 pinnedAtMs: null,
 settledAtMs: live === "live" ? null : 1_000,
 heldPrompt: null,
 scheduledPrompt: null,
 routine: null,
 pullRequests: [],
 autoSettleOnMerge: null,
 capabilityOverrides: null,
 private: false,
 chat: false,
 askSource: null,
    cachedTitle: null,
    cachedModified: null,
    title: "New session",
    status: null,
    live,
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  });

  it("newSession focuses the spawned tab", async () => {
    h.backendState = projectState([rec(h.TAB)]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh" });
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });

    await h.useStore.getState().newSession("/p");

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe("fresh");
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
    });
  });

  it("openSession on a dormant record resumes and focuses it", async () => {
    h.backendState = projectState([rec(h.TAB, "dormant")]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({ state: h.backendState });

    await h.useStore.getState().openSession(h.TAB);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(h.TAB);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
    });
  });

  it("openSession on an existing tab unhides and focuses it without reseeding", async () => {
    h.backendState = projectState([rec(h.TAB)]);
    h.useStore.setState({
      state: h.backendState,
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true }),
      ],
    });

    await h.useStore.getState().openSession(h.TAB);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(h.TAB);
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(false);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("focusTab unhides and focuses the tab", () => {
    h.useStore.setState({
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true }),
      ],
    });

    h.useStore.getState().focusTab(h.TAB);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(h.TAB);
  });

  it("resumeDead behind a dormant record focuses it", async () => {
    h.backendState = projectState([rec(h.TAB, "dormant")]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: h.backendState,
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true }),
      ],
    });

    await h.useStore.getState().resumeDead(h.TAB);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(h.TAB);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
    });
  });

  it("resumeDead behind a hibernated tab wakes it and clears the flag", async () => {
    h.backendState = projectState([rec(h.TAB, "dormant")]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: h.backendState,
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true }),
      ],
      exited: { [h.TAB]: 0 },
      hibernated: { [h.TAB]: true },
    });

    await h.useStore.getState().resumeDead(h.TAB);

    const st = h.useStore.getState();
    expect(st.exited[h.TAB]).toBeUndefined();
    expect(st.hibernated[h.TAB]).toBeUndefined();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
    });
  });

  // Issue #872: the dead-PTY Restore button rides resumeDead's opts; the
  // renderer stamps `restore` on the request for PTY records only.
  it("resumeDead with restore stamps the flag for a pty record", async () => {
    h.backendState = projectState([{ ...rec(h.TAB, "dormant"), mode: "pty" as const }]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({ state: h.backendState });

    await h.useStore.getState().resumeDead(h.TAB, { restore: true });

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
      restore: true,
    });
  });

  it("resumeDead with restore stays a plain resume for an rpc-ui record", async () => {
    h.backendState = projectState([rec(h.TAB, "dormant")]);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({ state: h.backendState });

    await h.useStore.getState().resumeDead(h.TAB, { restore: true });

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
    });
  });
});

describe("hiding or deleting the active tab moves focus to the last visible survivor (issue #99)", () => {
  const rec = (tabId: string) => ({
    tabId,
    sessionId: `sid-${tabId}`,
    lineageDir: `omp-ui--p--${tabId}`,
    projectCwd: "/p",
    launchedAt: "t",
    mode: "rpc-ui" as const,
    worktree: null,
    planImplementationSource: null, experiment: null, fleet: null,
    agentMode: "build" as const,
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null, subagentModels: null,
 proposedPlans: [],
 autoTitled: false,
 snoozed: false,
 snoozedUntilMs: null,
 reminderAtMs: null,
 pinnedAtMs: null,
 settledAtMs: null,
 heldPrompt: null,
 scheduledPrompt: null,
 routine: null,
 pullRequests: [],
 autoSettleOnMerge: null,
 capabilityOverrides: null,
 private: false,
 chat: false,
 askSource: null,
    cachedTitle: null,
    cachedModified: null,
    title: "New session",
    status: null,
    live: "live" as const,
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  });
  const twoSessionState = (): BackendState =>
    makeBackendState({
      skipDeleteConfirmation: true,
      projects: [
        {
          project: {
            path: "/p",
            name: "p",
            addedAt: "t",
            lastModel: null,
            lastThinkingLevel: null,
            lastAdvisor: null,
            lastAdvisorModel: null,
            defaultModel: null,
            defaultAdvisorModel: null,
            browserClock: false,
            councilRoster: null,
            knowledgeHome: null,
            repositoryKey: null,
            icon: null,
          },
          sessions: [rec(h.TAB), rec("other")],
        },
      ],
    });

  it("hideTab moves focus to the last non-hidden tab", () => {
    h.useStore.setState({
      state: twoSessionState(),
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
        tabInfo({
          tabId: "other",
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
    });

    h.useStore.getState().hideTab(h.TAB);

    expect(h.useStore.getState().activeTabId).toBe("other");
  });

  it("deleting the focused tab moves focus to the surviving sibling", async () => {
    h.useStore.setState({
      state: twoSessionState(),
      tabs: [
        tabInfo({
          tabId: h.TAB,
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
        tabInfo({
          tabId: "other",
          mode: "rpc-ui",
          projectCwd: "/p",
          hidden: false,
        }),
      ],
      activeTabId: h.TAB,
    });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    expect(h.useStore.getState().activeTabId).toBe("other");
  });
});

describe("a settling session hides its tab and releases focus (issue #926)", () => {
  const lifecycle = () => h.useStore.getState() as UiStore & LifecycleSlice;

  it("tearing down the active tab releases focus to the home screen", () => {
    h.useStore.setState({
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "other", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: h.TAB,
    });

    lifecycle().teardownProcess(h.TAB, 0);

    const st = h.useStore.getState();
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
    expect(st.activeTabId).toBeNull();
    expect(st.tabs.find((t) => t.tabId === "other")?.hidden).toBe(false);
  });

  it("tearing down the only visible tab parks focus on null and keeps the tab mounted hidden", () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false })],
      activeTabId: h.TAB,
    });

    lifecycle().teardownProcess(h.TAB, 1);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBeNull();
    expect(st.tabs.map((t) => t.tabId)).toEqual([h.TAB]);
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
  });

  it("tearing down a hidden background tab leaves focus untouched and the tab hidden", () => {
    h.useStore.setState({
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true }),
        tabInfo({ tabId: "other", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: "other",
    });

    lifecycle().teardownProcess(h.TAB, 3);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBe("other");
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
    expect(st.exited[h.TAB]).toBe(3);
  });

  it("hibernation hides and releases focus exactly like an exit and marks the tab hibernated", () => {
    h.useStore.setState({
      tabs: [
        tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false }),
        tabInfo({ tabId: "other", mode: "rpc-ui", projectCwd: "/p", hidden: false }),
      ],
      activeTabId: h.TAB,
    });

    lifecycle().teardownProcess(h.TAB, 0, true);

    const st = h.useStore.getState();
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
    expect(st.activeTabId).toBeNull();
    expect(st.hibernated[h.TAB]).toBe(true);
  });

  it("hibernation clears any unread mark for the settled tab (#1305)", () => {
    h.useStore.setState({
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true })],
      activeTabId: null,
    });
    h.useStore.getState().markUnread(h.TAB, "finished reply");
    expect(h.useStore.getState().unread[h.TAB]).toBeDefined();

    lifecycle().teardownProcess(h.TAB, 0, true);

    expect(h.useStore.getState().unread[h.TAB]).toBeUndefined();
  });

  it("settles a live spawned tab hidden and resumeDead brings it back focused with the marks cleared", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
      rpc: { [h.TAB]: rpcTabState({ status: "ready" }) },
    });
    // The suite's normal spawn path: newSession lands the spawned tab visible.
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: h.TAB });
    expect(await h.useStore.getState().newSession("/p")).toBe(h.TAB);
    expect(h.useStore.getState().tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(false);

    lifecycle().teardownProcess(h.TAB, 0, true);
    let st = h.useStore.getState();
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(true);
    expect(st.activeTabId).toBeNull();
    expect(st.exited[h.TAB]).toBe(0);
    expect(st.hibernated[h.TAB]).toBe(true);

    await h.useStore.getState().resumeDead(h.TAB);

    st = h.useStore.getState();
    expect(st.tabs.find((t) => t.tabId === h.TAB)?.hidden).toBe(false);
    expect(st.activeTabId).toBe(h.TAB);
    expect(st.exited[h.TAB]).toBeUndefined();
    expect(st.hibernated[h.TAB]).toBeUndefined();
  });
});

describe("spawnGitResolution (issue #675)", () => {
  const FRESH = "resolve-1";
  const diverged = {
    kind: "diverged" as const,
    branch: "main",
    upstream: "origin/main",
    cwd: "/p",
  };

  /** Registered local project "/p"; the spawn lands on FRESH. */
  function seedSpawn(): void {
    h.backendState = h.stateWithRecord("sess-1", "dormant");
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
  }

  /** Answers every command sent so far, returning the prompt messages. */
  function answerSent(): string[] {
    const prompts: string[] = [];
    for (const { tabId, cmd } of h.sent.splice(0)) {
      h.respond(tabId, cmd, {});
      if (cmd.type === "prompt") prompts.push(String(cmd.message));
    }
    return prompts;
  }

  it("spawns in the project checkout and seeds the playbook once the boot reports ready", async () => {
    seedSpawn();
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      planMode: false,
      worktree: null,
    });
    const mounted = h.useStore.getState();
    expect(mounted.tabs.map((tab) => tab.tabId)).toEqual([FRESH]);
    expect(mounted.activeTabId).toBe(FRESH);
    // Nothing goes to omp before the process reports ready.
    expect(h.sent).toEqual([]);

    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    const seeded = answerSent();
    expect(seeded).toHaveLength(1);
    expect(await launch).toBe(true);
    expect(h.sent).toEqual([]);
  });

  it("reuses the checkout's worktree and spawns under its registered project", async () => {
    const wt = { path: "/p/.omp-ui/wt/abc", branch: "wt/abc", base: "main" };
    h.backendState = h.stateWithRecord("sess-1", "dormant", wt);
    h.useStore.setState({
      state: h.backendState,
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });

    const launch = h.useStore.getState().spawnGitResolution(wt.path, {
      kind: "merge",
      branch: wt.branch,
      cwd: wt.path,
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ projectCwd: "/p", worktree: { reuse: wt } }),
    );

    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    const seeded = answerSent();
    expect(seeded).toHaveLength(1);
    expect(await launch).toBe(true);
  });

  it("reports a rejected spawn and mounts no tab", async () => {
    seedSpawn();
    h.mockBackend.spawnSession.mockRejectedValueOnce(
      new Error("no model provider configured"),
    );
    expect(await h.useStore.getState().spawnGitResolution("/p", diverged)).toBe(false);
    expect(h.useStore.getState().tabs).toEqual([]);
    expect(h.errorMessages()).toEqual([
      expect.stringContaining("no model provider configured"),
    ]);
    expect(h.sent).toEqual([]);
  });

  it("sends nothing when the boot exits before ready", async () => {
    seedSpawn();
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();
    h.useStore.setState({ exited: { [FRESH]: 1 } });
    expect(await launch).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.errorMessages()).toEqual([]);
  });

  it("reports a boot that never finishes starting and sends nothing", async () => {
    vi.useFakeTimers();
    try {
      seedSpawn();
      const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await launch).toBe(false);
      expect(h.sent).toEqual([]);
      expect(h.errorMessages().join("\n")).toContain("never finished starting");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([null, "same-path-host"])("reuses only the explicitly addressed instance's identical worktree path (%s)", async (instanceId) => {
    const path = "/shared/worktree";
    const localTree = { path, branch: "wt/local", base: "main" };
    const remoteTree = { path, branch: "wt/remote", base: "main" };
    const local = h.stateWithRecord("local", "dormant", localTree).projects[0]!;
    const remote = h.stateWithRecord("remote", "dormant", remoteTree).projects[0]!;
    local.project = { ...local.project, path: "/local" };
    local.sessions = [{ ...local.sessions[0]!, projectCwd: "/local" }];
    remote.project = { ...remote.project, path: "/remote" };
    remote.sessions = [{ ...remote.sessions[0]!, tabId: "remote-source", projectCwd: "/remote" }];
    h.useStore.setState({ state: makeBackendState({ projects: [local], remoteInstances: [remoteInstance({ id: "same-path-host", projects: [remote] })] }), advisorDefaults: {} });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
    h.mockBackend.remoteInstanceRequest.mockImplementation(async (_id, channel) =>
      channel === "session:spawn" ? { tabId: FRESH } : { enabled: false, model: null },
    );
    const launch = h.useStore.getState().spawnGitResolution("/requested", { kind: "merge", branch: null, cwd: path }, instanceId);
    await h.flushMicrotasks();
    const spawn = expect.objectContaining({ projectCwd: instanceId === null ? "/local" : "/remote", worktree: { reuse: instanceId === null ? localTree : remoteTree } });
    if (instanceId === null) {
      expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(spawn);
      expect(h.mockBackend.remoteInstanceRequest).not.toHaveBeenCalled();
    } else {
      expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
      expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(instanceId, "session:spawn", [spawn]);
    }
    expect(h.useStore.getState().tabs[0]!.instanceId).toBe(instanceId);
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    answerSent();
    expect(await launch).toBe(true);
  });

  it("an omitted instance stays local even when only a remote worktree owns the matching path", async () => {
    const remote = h.stateWithRecord("remote", "dormant", { path: "/p", branch: "wt/remote", base: "main" }).projects[0]!;
    h.useStore.setState({ state: makeBackendState({ remoteInstances: [remoteInstance({ projects: [remote] })] }), advisorDefaults: {} });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(expect.objectContaining({ projectCwd: "/p", worktree: null }));
    expect(h.mockBackend.remoteInstanceRequest).not.toHaveBeenCalled();
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    answerSent();
    expect(await launch).toBe(true);
  });

  it("waits for fresh boot commands to settle before sending the resolution seed", async () => {
    seedSpawn();
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState({ busy: true }) } });
    await h.flushMicrotasks();
    expect(h.sent).toEqual([]);
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState({ busy: false }) } });
    await h.flushMicrotasks();
    answerSent();
    expect(await launch).toBe(true);
  });

  it("returns false on a rejected ready seed and retains the visible native tab failure", async () => {
    seedSpawn();
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState() } });
    await h.flushMicrotasks();
    for (const entry of h.sent.splice(0)) {
      h.respond(entry.tabId, entry.cmd, entry.cmd.type === "prompt" ? "seed rejected" : {}, entry.cmd.type !== "prompt");
    }
    expect(await launch).toBe(false);
    expect(h.useStore.getState().activeTabId).toBe(FRESH);
    expect(h.useStore.getState().rpc[FRESH]!.failure!.message).toContain("seed rejected");
  });

  it("returns false for a boot failure without hiding its failure banner", async () => {
    seedSpawn();
    const launch = h.useStore.getState().spawnGitResolution("/p", diverged);
    await h.flushMicrotasks();
    const failure: RpcTabState["failure"] = { kind: "boot", fatal: true, message: "boot failed", recovery: "retry" };
    h.useStore.setState({ rpc: { [FRESH]: rpcTabState({ status: "error", failure }) } });
    expect(await launch).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().rpc[FRESH]!.failure).toBe(failure);
  });
});

describe("Finish worktree agent resolution (issue #727)", () => {
  const FRESH = "finish-resolve";
  const INSTANCE = "resolution-host";
  const worktree = { path: "/p/.omp-ui/wt/original", branch: "wt/original", base: "main" };
  const trigger = {
    kind: "merge" as const,
    branch: "main",
    cwd: "/p",
    finish: { sourceBranch: worktree.branch, destinationBranch: "main", files: ["src/conflict.ts"] },
  };

  function seedSource(
    patch: Partial<SessionSummary> = {},
    instanceId: string | null = null,
    mounted = true,
    rpc: Partial<RpcTabState> = {},
  ): SessionSummary {
    const state = h.stateWithRecord("original-session", "live", worktree);
    const project = state.projects[0]!;
    const record = { ...project.sessions[0]!, ...patch };
    project.sessions = [record];
    h.backendState = instanceId === null ? state : {
      ...state,
      projects: [],
      remoteInstances: [remoteInstance({ id: instanceId, projects: [project] })],
    };
    h.useStore.setState({
      state: h.backendState,
      tabs: mounted ? [tabInfo({ tabId: h.TAB, projectCwd: "/p", mode: record.mode, instanceId, hidden: true })] : [],
      rpc: record.mode === "rpc-ui" ? { [h.TAB]: rpcTabState({ initialPrompt: "Original worktree task", ...rpc }) } : {},
      activeTabId: null,
      handedOffFor: {},
      observedPlanHandoffs: {},
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
    h.mockBackend.remoteInstanceRequest.mockImplementation(async (_id, channel) =>
      channel === "session:spawn" ? { tabId: FRESH } : { enabled: false, model: null },
    );
    return record;
  }

  function changeRecord(patch: Partial<SessionSummary>): void {
    const state = h.useStore.getState().state!;
    const update = (project: BackendState["projects"][number]) => ({
      ...project,
      sessions: project.sessions.map((record) => record.tabId === h.TAB ? { ...record, ...patch } : record),
    });
    h.useStore.setState({ state: {
      ...state,
      projects: state.projects.map(update),
      remoteInstances: state.remoteInstances.map((instance) => ({ ...instance, projects: instance.projects.map(update) })),
    } });
  }

  function changeRpc(patch: Partial<RpcTabState>): void {
    h.useStore.setState((state) => ({ rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, ...patch } } }));
  }

  function publishPlan(enabled: boolean): void {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request", id: `plan-${enabled}`, method: "setStatus",
      statusKey: PLAN_STATUS_KEY,
      statusText: JSON.stringify({ enabled, planFilePath: null, planAbsPath: null, approved: false }),
    });
  }

  function acknowledgePrompt(success = true): string {
    let entry = h.sent.shift()!;
    while (entry.cmd.type !== "prompt") {
      h.respond(entry.tabId, entry.cmd, {});
      entry = h.sent.shift()!;
    }
    h.respond(entry.tabId, entry.cmd, success ? {} : "prompt refused", success);
    return String(entry.cmd.message);
  }

  function addTarget(instanceId: string | null, running = true, inWorktree = false, native = true): void {
    const state = h.useStore.getState().state!;
    const project = h.stateWithRecord("target-session").projects[0]!;
    project.sessions = [{ ...project.sessions[0]!, tabId: "target", title: "Target worker", mode: native ? "rpc-ui" : "pty", worktree: inWorktree ? { path: "/other-checkout", branch: "wt/other", base: "main" } : null }];
    h.useStore.setState((s) => ({
      state: {
        ...state,
        projects: instanceId === null ? [...state.projects, project] : state.projects,
        remoteInstances: instanceId === null ? state.remoteInstances :
          state.remoteInstances.some((instance) => instance.id === instanceId)
            ? state.remoteInstances.map((instance) => instance.id === instanceId
              ? { ...instance, projects: [...instance.projects, project] } : instance)
            : [...state.remoteInstances, remoteInstance({ id: instanceId, projects: [project] })],
      },
      tabs: [...s.tabs, tabInfo({ tabId: "target", projectCwd: "/p", instanceId, mode: native ? "rpc-ui" : "pty" })],
      rpc: { ...s.rpc, target: rpcTabState({ status: running ? "running" : "ready" }) },
    }));
  }

  it("prompts and focuses the original native session despite its different effective cwd, without spawning or handing off", async () => {
    const record = seedSource();
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.tabId).toBe(h.TAB);
    expect(h.useStore.getState().activeTabId).toBeNull();
    const prompt = acknowledgePrompt();
    expect(prompt).toContain("/p");
    expect(prompt).toContain("wt/original");
    expect(await pending).toBe(true);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    const state = h.useStore.getState();
    expect(state.activeTabId).toBe(h.TAB);
    expect(state.tabs[0]!.hidden).toBe(false);
    expect(state.state!.projects[0]!.sessions[0]).toBe(record);
    expect(state.rpc[h.TAB]!.items).toBe(items);
    expect(state.handedOffFor).toEqual({});
    expect(state.observedPlanHandoffs).toEqual({});
  });

  it("waits for the published Build acknowledgment and command completion before prompting", async () => {
    seedSource();
    publishPlan(true);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    expect(acknowledgePrompt()).toBe("/omp-ui-plan off");
    await h.flushMicrotasks();
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]!.plan!.enabled).toBe(true);
    publishPlan(false);
    await h.flushMicrotasks();
    expect(h.sent).toHaveLength(1);
    acknowledgePrompt();
    expect(await pending).toBe(true);
  });

  it("requires a new Build publication when the owning record is Plan but the renderer has a stale Build snapshot", async () => {
    seedSource({ agentMode: "plan" });
    publishPlan(false);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    expect(acknowledgePrompt()).toBe("/omp-ui-plan off");
    await h.flushMicrotasks();
    expect(h.sent).toEqual([]);
    publishPlan(false);
    await h.flushMicrotasks();
    acknowledgePrompt();
    expect(await pending).toBe(true);
  });

  it("sends no resolution when a stale Build snapshot never receives a fresh acknowledgment", async () => {
    vi.useFakeTimers();
    try {
      seedSource({ agentMode: "plan" });
      publishPlan(false);
      const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
      acknowledgePrompt();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toBe(false);
      expect(h.sent).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("does not prompt when Build is published while the mode command is still in flight", async () => {
    seedSource();
    publishPlan(true);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    const mode = h.sent.shift()!;
    publishPlan(false);
    await h.flushMicrotasks();
    expect(h.sent).toEqual([]);
    h.respond(mode.tabId, mode.cmd, {});
    await h.flushMicrotasks();
    acknowledgePrompt();
    expect(await pending).toBe(true);
  });

  it("times out after five seconds without a Build publication and sends no resolution", async () => {
    vi.useFakeTimers();
    try {
      seedSource();
      publishPlan(true);
      const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
      acknowledgePrompt();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(h.sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(false);
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().rpc[h.TAB]!.plan!.enabled).toBe(true);
      expect(h.errorMessages()).not.toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it.each(["exit", "dormant", "record", "worktree", "owner"])("rejects a changed original during the Build wait (%s)", async (change) => {
    seedSource();
    publishPlan(true);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    acknowledgePrompt();
    if (change === "exit") h.useStore.setState({ exited: { [h.TAB]: 0 } });
    if (change === "dormant") changeRecord({ live: "dormant" });
    if (change === "record") changeRecord({ sessionId: "successor-session" });
    if (change === "worktree") changeRecord({ worktree: null });
    if (change === "owner") {
      const state = h.useStore.getState().state!;
      h.useStore.setState({ state: { ...state, projects: [], remoteInstances: [remoteInstance({ id: INSTANCE, projects: state.projects })] } });
    }
    expect(await pending).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  const blockers: Array<[string, Partial<SessionSummary>, Partial<RpcTabState>]> = [
    ["main pending plan", { pendingPlan: { title: "Pending plan", planFilePath: "local://plan.md", planAbsPath: null, frameId: "pending", proposedAt: "t" } }, {}],
    ["main human answer", { awaitingHumanAnswer: true }, {}],
    ["plan review", {}, { planReview: { request: { title: "review", planFilePath: "local://plan.md", planAbsPath: null }, frame: { id: "review" } } }],
    ["tool approval", {}, { approvalPrompt: { frame: { id: "approval" } } as RpcTabState["approvalPrompt"] }],
    ["experiment proposal", {}, { experimentProposal: { frame: { id: "proposal" } } as RpcTabState["experimentProposal"] }],
    ["extension dialog", {}, { extensionQueue: [{ id: "dialog", method: "select" }] }],
    ["running", {}, { status: "running" }],
    ["starting", {}, { status: "starting" }],
    ["failed process", {}, { status: "error" }],
    ["in-flight command", {}, { busy: true }],
    ["admission blocked", {}, { commandAdmissionBlocked: true }],
    ["compaction", {}, { compacting: { startedAt: 1 } }],
    ["streaming", {}, { session: { ...rpcTabState().session, isStreaming: true } }],
    ["automatic compaction", {}, { session: { ...rpcTabState().session, isCompacting: true } }],
    ["queued turn", {}, { session: { ...rpcTabState().session, queuedMessageCount: 1 } }],
  ];

  it.each(blockers)("refuses %s without answering or dispatching", async (_name, recordPatch, rpcPatch) => {
    seedSource(recordPatch, null, true, rpcPatch);
    expect(worktreeMergeResolutionState(h.useStore.getState(), h.TAB)!.blockedReason).not.toBeNull();
    expect(await h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current")).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it.each(blockers)("rechecks %s immediately after Build acknowledgment", async (_name, recordPatch, rpcPatch) => {
    seedSource();
    publishPlan(true);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    acknowledgePrompt();
    changeRecord(recordPatch);
    changeRpc(rpcPatch);
    publishPlan(false);
    // A busy command cannot settle the mode subscription: stop the wait by
    // changing the record, and still assert that no prompt was sent.
    if (rpcPatch.busy) changeRecord({ sessionId: "changed-while-busy" });
    expect(await pending).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it.each([
    [null, "terminal"], [null, "dormant"], [null, "exited"],
    [INSTANCE, "terminal"], [INSTANCE, "dormant"], [INSTANCE, "exited"],
  ] as const)("launches a native Build project resolution for %s / %s, without worktree or handoff", async (instanceId, source) => {
    seedSource({ mode: source === "terminal" ? "pty" : "rpc-ui", live: source === "dormant" ? "dormant" : "live" }, instanceId, source !== "dormant");
    if (source === "exited") h.useStore.setState({ exited: { [h.TAB]: 0 } });
    expect(worktreeMergeResolutionState(h.useStore.getState(), h.TAB)).toEqual({ route: "fresh", blockedReason: null });
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "fresh");
    await h.flushMicrotasks();
    const spawn = expect.objectContaining({ origin: "new", projectCwd: "/p", mode: "rpc-ui", planMode: false, worktree: null });
    if (instanceId === null) expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(spawn);
    else {
      expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
      expect(h.mockBackend.remoteInstanceRequest).toHaveBeenCalledWith(instanceId, "session:spawn", [spawn]);
    }
    const mounted = h.useStore.getState().tabs.find((tab) => tab.tabId === FRESH)!;
    expect(mounted).toEqual(expect.objectContaining({ mode: "rpc-ui", projectCwd: "/p", instanceId }));
    h.useStore.setState((state) => ({ rpc: { ...state.rpc, [FRESH]: rpcTabState() } }));
    await h.flushMicrotasks();
    expect(h.sent[0]!.tabId).toBe(FRESH);
    acknowledgePrompt();
    expect(await pending).toBe(true);
    expect(h.useStore.getState().handedOffFor).toEqual({});
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    expect(h.mockBackend.switchMode).not.toHaveBeenCalled();
  });

  it.each([["current", null], ["fresh", null], ["current", INSTANCE], ["fresh", INSTANCE]] as const)("blocks a same-owner project-checkout worker on the %s route / %s instance", async (route, instanceId) => {
    seedSource({ live: route === "fresh" ? "dormant" : "live" }, instanceId);
    addTarget(instanceId);
    expect(worktreeMergeResolutionState(h.useStore.getState(), h.TAB)!.blockedReason).toContain("Target worker");
    expect(await h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, route)).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest).not.toHaveBeenCalled();
  });

  it.each(["remote", "local", "worktree", "idle", "terminal"])("does not block an unrelated target (%s)", async (target) => {
    seedSource({}, target === "local" ? INSTANCE : null);
    addTarget(target === "remote" ? INSTANCE : null, target !== "idle", target === "worktree", target !== "terminal");
    expect(worktreeMergeResolutionState(h.useStore.getState(), h.TAB)!.blockedReason).toBeNull();
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    expect(h.sent[0]!.tabId).toBe(h.TAB);
    acknowledgePrompt();
    expect(await pending).toBe(true);
  });

  it("rechecks a newly running target after Build acknowledgment", async () => {
    seedSource();
    publishPlan(true);
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
    acknowledgePrompt();
    addTarget(null);
    publishPlan(false);
    expect(await pending).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it.each(["current-to-fresh", "fresh-to-current", "wrong-cwd", "missing-worktree", "missing-record", "wrong-instance"])("rejects stale Finish dispatch (%s)", async (stale) => {
    seedSource({ live: stale === "fresh-to-current" ? "dormant" : "live" });
    const route = stale === "fresh-to-current" ? "current" : stale === "current-to-fresh" ? "fresh" : "current";
    if (stale === "missing-worktree") changeRecord({ worktree: null });
    if (stale === "missing-record") h.useStore.setState({ state: makeBackendState() });
    if (stale === "wrong-instance") h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p", instanceId: INSTANCE })] });
    expect(await h.useStore.getState().resolveWorktreeMerge(h.TAB, stale === "wrong-cwd" ? { ...trigger, cwd: worktree.path } : trigger, route)).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it.each(["record", "route", "target"])("keeps the fresh tab visible but sends no seed when the source becomes unsafe (%s)", async (change) => {
    seedSource({ live: "dormant" });
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "fresh");
    await h.flushMicrotasks();
    if (change === "record") changeRecord({ sessionId: "different-session" });
    if (change === "route") changeRecord({ live: "live" });
    if (change === "target") addTarget(null);
    h.useStore.setState((state) => ({ rpc: { ...state.rpc, [FRESH]: rpcTabState() } }));
    expect(await pending).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().activeTabId).toBe(FRESH);
    expect(h.useStore.getState().rpc[FRESH]!.items).not.toEqual([]);
  });

  it("rechecks the fresh route after asynchronous spawn parameters before creating a process", async () => {
    seedSource({ live: "dormant" });
    const defaults = h.deferred<{ enabled: boolean; model: null }>();
    h.mockBackend.getAdvisorDefaults.mockReturnValueOnce(defaults.promise);
    h.useStore.setState({ advisorDefaults: {} });
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "fresh");
    changeRecord({ worktree: null });
    defaults.resolve({ enabled: false, model: null });
    expect(await pending).toBe(false);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
  });

  it.each(["current", "fresh"] as const)("returns false when the %s prompt is refused and leaves a retryable failure", async (route) => {
    seedSource({ live: route === "fresh" ? "dormant" : "live" });
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, route);
    if (route === "fresh") {
      await h.flushMicrotasks();
      h.useStore.setState((state) => ({ rpc: { ...state.rpc, [FRESH]: rpcTabState() } }));
      await h.flushMicrotasks();
    }
    acknowledgePrompt(false);
    expect(await pending).toBe(false);
    const state = h.useStore.getState();
    expect(state.rpc[route === "current" ? h.TAB : FRESH]!.failure!.message).toContain("prompt refused");
    expect(state.activeTabId).toBe(route === "current" ? null : FRESH);
    expect(state.handedOffFor).toEqual({});
  });

  it.each(["admission", "answer", "plan", "streaming", "compaction", "exit"])("does not seed a fresh resolution process that becomes unsafe (%s)", async (blocker) => {
    seedSource({ live: "dormant" });
    const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "fresh");
    await h.flushMicrotasks();
    const fresh = rpcTabState();
    if (blocker === "admission") fresh.commandAdmissionBlocked = true;
    if (blocker === "answer") fresh.extensionQueue = [{ id: "pending-answer" }];
    if (blocker === "plan") fresh.plan = { enabled: true, planFilePath: null, planAbsPath: null, approved: false };
    if (blocker === "streaming") fresh.session.isStreaming = true;
    if (blocker === "compaction") fresh.compacting = { startedAt: 1 };
    h.useStore.setState((state) => ({ rpc: { ...state.rpc, [FRESH]: fresh }, exited: blocker === "exit" ? { [FRESH]: 0 } : state.exited }));
    expect(await pending).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().activeTabId).toBe(FRESH);
  });

  it.each(["starting", "error"] as const)("never replaces the mounted native original when its %s process precedes the live summary", async (status) => {
    seedSource({ live: "dormant" }, null, true, { status });
    expect(worktreeMergeResolutionState(h.useStore.getState(), h.TAB)).toEqual({ route: "current", blockedReason: expect.any(String) });
    expect(await h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current")).toBe(false);
    expect(await h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "fresh")).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
  });

  it("bounds the Build wait even when the plan-mode command never acknowledges", async () => {
    vi.useFakeTimers();
    try {
      seedSource();
      publishPlan(true);
      const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
      const mode = h.sent.shift()!;
      expect(mode.cmd.message).toBe("/omp-ui-plan off");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toBe(false);
      expect(h.sent).toEqual([]);
      h.respond(mode.tabId, mode.cmd, {});
      await h.flushMicrotasks();
    } finally { vi.useRealTimers(); }
  });

  it("never treats a missing plan snapshot as acknowledgment after explicitly exiting Plan", async () => {
    vi.useFakeTimers();
    try {
      seedSource();
      publishPlan(true);
      const pending = h.useStore.getState().resolveWorktreeMerge(h.TAB, trigger, "current");
      acknowledgePrompt();
      changeRpc({ plan: null });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toBe(false);
      expect(h.sent).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe("carryover context seed (issue #824)", () => {
  const rec = (tabId: string, live: LiveState, mode: "pty" | "rpc-ui" = "rpc-ui") => ({
    tabId,
    sessionId: `sid-${tabId}`,
    lineageDir: `omp-ui--p--${tabId}`,
    projectCwd: "/p",
    launchedAt: "t",
    mode,
    worktree: null,
    planImplementationSource: null, experiment: null, fleet: null,
    agentMode: "build" as const,
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null, subagentModels: null,
    proposedPlans: [],
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: live === "live" ? null : 1_000,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: null,
    cachedModified: null,
    title: "New session",
    status: null,
    live,
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  });

  const projectWith = (session: SessionSummary) =>
    makeBackendState({
      projects: [
        {
          project: {
            path: "/p",
            name: "p",
            addedAt: "t",
            lastModel: null,
            lastThinkingLevel: null,
            lastAdvisor: null,
            lastAdvisorModel: null,
            defaultModel: null,
            defaultAdvisorModel: null,
            browserClock: false,
            councilRoster: null,
            knowledgeHome: null,
            repositoryKey: null,
            icon: null,
          },
          sessions: [session],
        },
      ],
    });

  const transcript = () =>
    rpcTabState({
      status: "ready",
      items: [
        { kind: "user", id: "u1", text: "hello there" },
        { kind: "assistant", id: "a1", text: "hi", thinking: "", narration: "", streaming: false },
      ],
    });

  it("restartSession sends the digest composed from the live items", async () => {
    h.mockBackend.restartSession.mockResolvedValueOnce(undefined);
    h.useStore.setState({
      state: projectWith(rec(h.TAB, "live")),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      rpc: { [h.TAB]: transcript() },
    });

    await h.useStore.getState().restartSession(h.TAB);

    const [tabId, digest] = h.mockBackend.restartSession.mock.calls[0]!;
    expect(tabId).toBe(h.TAB);
    expect(digest).toContain('<turn role="user">\nhello there\n</turn>');
    expect(digest).toContain('<turn role="assistant">\nhi\n</turn>');
  });

  it("restartSession sends the empty string for a pty tab", async () => {
    h.mockBackend.restartSession.mockResolvedValueOnce(undefined);
    h.useStore.setState({
      state: projectWith(rec(h.TAB, "live", "pty")),
      tabs: [tabInfo({ tabId: h.TAB, mode: "pty", projectCwd: "/p" })],
      rpc: { [h.TAB]: transcript() },
    });

    await h.useStore.getState().restartSession(h.TAB);

    expect(h.mockBackend.restartSession.mock.calls[0]![1]).toBe("");
  });

  it("resumeDead rides the retained transcript when the dead rpc tab has items", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: projectWith(rec(h.TAB, "dormant")),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      rpc: { [h.TAB]: transcript() },
      exited: { [h.TAB]: 1 },
    });

    await h.useStore.getState().resumeDead(h.TAB);

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: h.TAB,
      cols: 80,
      rows: 24,
      carryoverContext: expect.stringContaining('<turn role="user">\nhello there\n</turn>'),
    });
  });

  it("resumeDead omits the seed when the transcript is empty", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: projectWith(rec(h.TAB, "dormant")),
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      rpc: { [h.TAB]: rpcTabState({ status: "ready" }) },
      exited: { [h.TAB]: 1 },
    });

    await h.useStore.getState().resumeDead(h.TAB);

    const request = h.mockBackend.spawnSession.mock.calls[0]![0];
    expect(request).not.toHaveProperty("carryoverContext");
  });

  it("resumeDead passes no seed for a pty record", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: projectWith(rec(h.TAB, "dormant", "pty")),
      tabs: [tabInfo({ tabId: h.TAB, mode: "pty", projectCwd: "/p" })],
      rpc: { [h.TAB]: transcript() },
      exited: { [h.TAB]: 1 },
    });

    await h.useStore.getState().resumeDead(h.TAB);

    const request = h.mockBackend.spawnSession.mock.calls[0]![0];
    expect(request).not.toHaveProperty("carryoverContext");
  });
});

describe("newChat (issue #894)", () => {
  const CHAT_DIR = "/data/chats/chat-1";
  /** A chat record the post-spawn getState returns under `chats`. */
  const seed = (): void => {
    const base = h.stateWithRecord("sess-1");
    const record = { ...base.projects[0]!.sessions[0]!, tabId: "fresh", projectCwd: CHAT_DIR, chat: true };
    h.backendState = { ...base, projects: [], chats: [record], defaultAdvisor: true };
    h.useStore.setState({ state: makeBackendState({ defaultAdvisor: true }), tabs: [], activeTabId: null });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: "fresh" });
  };

  it("spawns a project-free rpc-ui chat and lands its tab in the scratch dir", async () => {
    seed();
    const tabId = await h.useStore.getState().newChat();
    await h.flushMicrotasks();

    expect(tabId).toBe("fresh");
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      chat: true,
      mode: "rpc-ui",
      advisor: true,
      advisorModel: null,
      cols: 80,
      rows: 24,
    });
    const st = h.useStore.getState();
    expect(st.tabs.find((t) => t.tabId === "fresh")?.projectCwd).toBe(CHAT_DIR);
    expect(st.activeTabId).toBe("fresh");
    expect(h.mockBackend.listBranches).not.toHaveBeenCalled();
  });

  it("carries private when asked", async () => {
    seed();
    await h.useStore.getState().newChat({ private: true });
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "new", chat: true, private: true }),
    );
  });
});

describe("askAboutSession (issue #895)", () => {
  const CHAT_DIR = "/data/chats/chat-1";
  /** A source record titled "Fix the parser" (local unless instanceId) plus the chat the spawn lands. */
  const seed = (source: { sessionId?: string | null; instanceId?: string } = {}): void => {
    const base = h.stateWithRecord("sess-1");
    const sourceRec = {
      ...base.projects[0]!.sessions[0]!,
      title: "Fix the parser",
      sessionId: source.sessionId === undefined ? "sess-1" : source.sessionId,
    };
    const project = { ...base.projects[0]!, sessions: [sourceRec] };
    const chat = { ...sourceRec, tabId: "fresh", projectCwd: CHAT_DIR, chat: true };
    const state =
      source.instanceId === undefined
        ? { ...base, projects: [project] }
        : makeBackendState({ remoteInstances: [remoteInstance({ id: source.instanceId, projects: [project] })] });
    h.backendState = { ...base, projects: [], chats: [chat] };
    h.useStore.setState({ state, tabs: [], activeTabId: null });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: "fresh" });
  };

  it("spawns a chat carrying the source tab and an Ask title", async () => {
    seed();
    const tabId = h.useStore.getState().state!.projects[0]!.sessions[0]!.tabId;
    await h.useStore.getState().askAboutSession(tabId);
    await h.flushMicrotasks();

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: "new",
        chat: true,
        askSource: { tabId, title: "Ask: Fix the parser" },
      }),
    );
    expect(h.useStore.getState().activeTabId).toBe("fresh");
  });

  it("reports and does not spawn when the source has no saved transcript", async () => {
    seed({ sessionId: null });
    const tabId = h.useStore.getState().state!.projects[0]!.sessions[0]!.tabId;
    await h.useStore.getState().askAboutSession(tabId);

    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.errorMessages()).toEqual(["this session has no saved transcript to ask about yet"]);
  });

  it("reports and does not spawn for a session owned by another instance", async () => {
    seed({ instanceId: "inst-1" });
    const tabId = h.useStore.getState().state!.remoteInstances[0]!.projects[0]!.sessions[0]!.tabId;
    await h.useStore.getState().askAboutSession(tabId);

    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.errorMessages()).toEqual(["sessions on another instance can't be asked about here; chats are host-local"]);
  });
});

describe("Fleet remote version update gates (slice H)", () => {
  // The harness backend has no fleetUpdateMachine until this suite bolts one
  // on: the renderer bridge only ever sees what window.ompBackend supplies.
  const updateMachine = vi.fn(async (): Promise<unknown> => ({ status: "accepted", jobId: "job-1" }));
  Object.assign(h.mockBackend, { fleetUpdateMachine: updateMachine });
  const fleetSlice = () => h.useStore.getState() as UiStore & LifecycleSlice;

  beforeEach(() => {
    updateMachine.mockClear();
    updateMachine.mockResolvedValue({ status: "accepted", jobId: "job-1" });
    h.useStore.setState({ infoNotices: [], errorNotices: [] });
  });

  /** A joined member "studio" (id inst-a) plus a fleet machine row for it. */
  const seedMember = (joined: boolean): void => {
    h.useStore.setState({
      state: makeBackendState({
        remoteInstances: joined ? [remoteInstance({ id: "inst-a", nickname: "studio" })] : [],
      }),
      fleet: { machines: [{
        key: "inst-a", nickname: "studio", status: "ready", error: null, preference: "normal",
        report: null, receivedAt: 0,
        address: null, sshReachable: null,
        maintenance: null,
      }], audit: [], updateAll: null, loading: false, error: null },
    });
  };

  const stage = (choice: LifecycleConfirmationChoice): void => {
    fleetSlice().stageLifecycleConfirmation(choice);
  };

  it("updates omp on a still-joined member with exactly one stage request", async () => {
    seedMember(true);
    stage({
      kind: "fleet-update-omp", machineKey: "inst-a", machineNickname: "studio",
      currentVersion: "18.12.0", targetVersion: null,
    });
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(updateMachine).toHaveBeenCalledTimes(1);
    expect(updateMachine).toHaveBeenCalledWith("inst-a", {
      target: "omp", action: "stage", version: null, allowLiveSessions: false,
    });
    // Quiet success breadcrumb: the machine list re-reads (the row's
    // maintenance state is the record); no notice or error dialog appears.
    expect(h.useStore.getState().infoNotices).toEqual([]);
    expect(h.errorMessages()).toEqual([]);
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("re-checks membership at acceptance: a forgotten member dispatches nothing", async () => {
    seedMember(true);
    stage({
      kind: "fleet-update-omp", machineKey: "inst-a", machineNickname: "studio",
      currentVersion: null, targetVersion: "18.13.1",
    });
    const id = h.useStore.getState().lifecycleConfirmation!.id;
    // Forgotten from another window while the dialog sat open — and the Fleet
    // view's machine row is gone too, exactly like rollout's re-check target.
    h.useStore.setState({ state: makeBackendState(), fleet: null });

    await h.useStore.getState().confirmLifecycleAction(id);
    expect(updateMachine).not.toHaveBeenCalled();
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
  });

  it("stages the app package with the chosen version", async () => {
    seedMember(true);
    stage({ kind: "fleet-stage-app", machineKey: "inst-a", machineNickname: "studio", version: "1.4.0" });
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(updateMachine).toHaveBeenCalledTimes(1);
    expect(updateMachine).toHaveBeenCalledWith("inst-a", {
      target: "app", action: "stage", version: "1.4.0", allowLiveSessions: false,
    });
  });

  it("applies with allowLiveSessions only when live sessions were named", async () => {
    seedMember(true);
    stage({ kind: "fleet-apply-app", machineKey: "inst-a", machineNickname: "studio", liveSessions: 2 });
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    await h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expect(updateMachine).toHaveBeenCalledTimes(1);
    // Accepting the body that named the two sessions IS "Install when I quit".
    expect(updateMachine).toHaveBeenCalledWith("inst-a", {
      target: "app", action: "apply", version: null, allowLiveSessions: true,
    });

    h.useStore.setState({ lifecycleConfirmation: null });
    stage({ kind: "fleet-apply-app", machineKey: "inst-a", machineNickname: "studio", liveSessions: 0 });
    await h.useStore.getState().confirmLifecycleAction(h.useStore.getState().lifecycleConfirmation!.id);
    expect(updateMachine).toHaveBeenLastCalledWith("inst-a", {
      target: "app", action: "apply", version: null, allowLiveSessions: false,
    });
  });

  it("surfaces a refusal through the error notices like rollout does", async () => {
    seedMember(true);
    updateMachine.mockResolvedValueOnce({
      status: "refused", reason: "omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin",
    });
    stage({
      kind: "fleet-update-omp", machineKey: "inst-a", machineNickname: "studio",
      currentVersion: "18.12.0", targetVersion: null,
    });
    await h.useStore.getState().confirmLifecycleAction(h.useStore.getState().lifecycleConfirmation!.id);
    expect(h.errorMessages()).toEqual([
      "omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin",
    ]);
    expect(h.useStore.getState().infoNotices).toEqual([]);
  });

  it("lets the local sentinel through without a join (it cannot be forgotten)", async () => {
    h.useStore.setState({ state: makeBackendState(), fleet: null });
    stage({
      kind: "fleet-update-omp", machineKey: "local", machineNickname: null,
      currentVersion: "18.12.0", targetVersion: null,
    });
    await h.useStore.getState().confirmLifecycleAction(h.useStore.getState().lifecycleConfirmation!.id);
    expect(updateMachine).toHaveBeenCalledWith("local", {
      target: "omp", action: "stage", version: null, allowLiveSessions: false,
    });
  });
});

describe("moveUnpromptedSession (issue #936)", () => {
  const INSTANCE = "inst-b";
  const FRESH = "fresh";
  const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  const pdf = { type: "document" as const, name: "spec.pdf", mimeType: "application/pdf", data: "JVBERi0=" };
  const pathOnly = { type: "document" as const, name: "notes.pdf", mimeType: "application/pdf", path: "/p/notes.pdf" };
  const toRemote = { projectCwd: "/p", instanceId: INSTANCE };
  const toLocal = { projectCwd: "/q", instanceId: null };

  /** A private plan-mode unprompted source tab on local /p; the same
   *  repository is also registered locally at /q and on a joined remote. */
  const seed = (sessionId: string | null = null): void => {
    const base = h.stateWithRecord(sessionId, "live");
    const group = base.projects[0]!;
    const source = { ...group.sessions[0]!, private: true, agentMode: "plan" as const };
    const state = makeBackendState({
      projects: [
        { ...group, sessions: [source] },
        { project: { ...group.project, path: "/q", name: "q" }, sessions: [] },
      ],
      remoteInstances: [
        remoteInstance({
          id: INSTANCE,
          nickname: "box-b",
          projects: [{ project: group.project, sessions: [] }],
        }),
      ],
    });
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      activeTabId: h.TAB,
      // The fresh tab is already booted, so pollUntilSettled resolves at once.
      rpc: { [h.TAB]: rpcTabState(), [FRESH]: rpcTabState() },
      advisorDefaults: {
        "/q": { enabled: false, model: null },
        [`${INSTANCE}::/p`]: { enabled: false, model: null },
      },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
    h.mockBackend.fleetSpawnInteractive.mockResolvedValue({
      tabId: FRESH,
      mode: "rpc-ui",
      projectCwd: "/p",
      ephemeralWorkspace: null,
      forwardedKeys: false,
    });
    h.mockBackend.remoteInstanceRequest.mockImplementation(async (_id, channel) =>
      channel === "session:spawn" ? { tabId: FRESH } : undefined,
    );
  };

  it("respawns on the target machine with the source's privacy and plan mode, hands over the draft, and erases the source", async () => {
    seed();
    const next = await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toRemote, { text: "fix the login bug", images: [image], documents: [pdf], annotations: [], references: [] });

    expect(next).toBe(FRESH);
    // Routed through fleetSpawnInteractive for the target remote instance, not local spawnSession.
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.fleetSpawnInteractive).toHaveBeenCalledWith(
      expect.objectContaining({
        machineKey: INSTANCE,
        projectCwd: "/p",
        remoteProjectCwd: "/p",
        mode: "rpc-ui",
        private: true,
        planMode: true,
        worktree: null,
      }),
    );
    const st = h.useStore.getState();
    expect(st.rpc[FRESH]!.composerQueue).toEqual({
      images: [image],
      documents: [pdf],
      text: ["fix the login bug"],
    });
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
    expect(st.tabs.map((tab) => tab.tabId)).toEqual([FRESH]);
    expect(st.tabs[0]!.instanceId).toBe(INSTANCE);
  });

  it("moves an unprompted local session onto a joined peer via ephemeral workspace and back to local checkout", async () => {
    seed();
    const EPHEM_CWD = "/remote/fleet-workspaces/ws-11111111-2222-4333-8444-555555555555";
    const ew = {
      workspacePath: EPHEM_CWD,
      projectName: "p",
      originRepositoryKey: "github.com/acme/p",
      originProjectCwd: "/p",
      originInstanceId: "inst-local",
      originBaseSha: "a".repeat(40),
      ephemeralBaseSha: "b".repeat(40),
      branch: "omp-ui/p",
      syncId: "sync-1",
    };
    h.mockBackend.fleetSpawnInteractive.mockResolvedValueOnce({
      tabId: FRESH,
      mode: "rpc-ui",
      projectCwd: EPHEM_CWD,
      ephemeralWorkspace: ew,
      forwardedKeys: true,
    });

    const movedToRemote = await h.useStore
      .getState()
      .moveUnpromptedSession(
        h.TAB,
        { projectCwd: "/p", instanceId: INSTANCE, ephemeral: true },
        { text: "run remotely", images: [], documents: [], annotations: [], references: [] },
      );

    expect(movedToRemote).toBe(FRESH);
    expect(h.mockBackend.fleetSpawnInteractive).toHaveBeenCalledWith(
      expect.objectContaining({
        machineKey: INSTANCE,
        projectCwd: "/p",
        remoteProjectCwd: null,
        mode: "rpc-ui",
        worktree: null,
      }),
    );
    // Tab mounts with the actual remote ephemeral workspace projectCwd returned by fleetSpawnInteractive.
    expect(h.useStore.getState().tabs[0]).toMatchObject({
      tabId: FRESH,
      mode: "rpc-ui",
      projectCwd: EPHEM_CWD,
      instanceId: INSTANCE,
    });

    // Now move that unprompted ephemeral session back to This computer.
    const BACK = "tab-back-local";
    const base = h.useStore.getState().state!;
    const ephemRec = {
      ...base.projects[0]!.sessions[0]!,
      tabId: FRESH,
      sessionId: null,
      projectCwd: EPHEM_CWD,
      ephemeralWorkspace: ew,
    };
    h.useStore.setState({
      state: {
        ...base,
        remoteInstances: [
          remoteInstance({
            id: INSTANCE,
            projects: [{ project: { ...base.projects[0]!.project, path: EPHEM_CWD }, sessions: [ephemRec] }],
          }),
        ],
      },
      rpc: { ...h.useStore.getState().rpc, [BACK]: rpcTabState() },
    });
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: BACK });

    const movedBack = await h.useStore
      .getState()
      .moveUnpromptedSession(
        FRESH,
        { projectCwd: "/p", instanceId: null, ephemeral: false },
        { text: "back locally", images: [], documents: [], annotations: [], references: [] },
      );

    expect(movedBack).toBe(BACK);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "new", projectCwd: "/p", mode: "rpc-ui" }),
    );
    expect(h.useStore.getState().tabs.find((t) => t.tabId === BACK)).toMatchObject({
      tabId: BACK,
      projectCwd: "/p",
      instanceId: null,
    });
  });

  it("moves between local checkouts through the local backend", async () => {
    seed();
    const next = await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toLocal, { text: "hi", images: [], documents: [], annotations: [], references: [] });

    expect(next).toBe(FRESH);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "new", projectCwd: "/q", private: true, planMode: true }),
    );
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
  });

  it("leaves the source untouched when the spawn rejects", async () => {
    seed();
    h.mockBackend.spawnSession.mockRejectedValueOnce(new Error("pty spawn failed"));
    const next = await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toLocal, { text: "hi", images: [], documents: [], annotations: [], references: [] });

    expect(next).toBeNull();
    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
    expect(h.useStore.getState().tabs.map((tab) => tab.tabId)).toEqual([h.TAB]);
    expect(h.errorMessages()).toEqual([expect.stringContaining("pty spawn failed")]);
  });

  it("refuses a source that already materialized a session", async () => {
    seed("sess-1");
    const next = await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toLocal, { text: "hi", images: [], documents: [], annotations: [], references: [] });

    expect(next).toBeNull();
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.remoteInstanceRequest).not.toHaveBeenCalled();
    expect(h.mockBackend.deleteSession).not.toHaveBeenCalled();
  });

  it("drops a path-only document with a warn notice naming it on the new tab", async () => {
    seed();
    await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toRemote, { text: "read these", images: [], documents: [pdf, pathOnly], annotations: [], references: [] });

    const fresh = h.useStore.getState().rpc[FRESH]!;
    expect(fresh.composerQueue?.documents).toEqual([pdf]);
    expect(fresh.items.at(-1)).toMatchObject({
      kind: "notice",
      level: "warn",
      text: expect.stringContaining("notes.pdf"),
    });
  });

  it("carries no reference to another machine: the chip is dropped with a notice naming it", async () => {
    seed();
    const local = { sessionId: "s-1", title: "Deploy fix", machine: "box", path: "/s/a.jsonl", instanceId: null };
    await h.useStore
      .getState()
      .moveUnpromptedSession(h.TAB, toRemote, { text: "compare", images: [], documents: [], annotations: [], references: [local] });

    const fresh = h.useStore.getState().rpc[FRESH]!;
    expect(fresh.composerQueue?.references).toBeUndefined();
    expect(fresh.items.at(-1)).toMatchObject({ kind: "notice", level: "warn", text: expect.stringContaining("Deploy fix") });
  });
});

describe("snooze-park teardown and seamless one-click resume (issue #1323)", () => {
  const lifecycle = () => h.useStore.getState() as UiStore & LifecycleSlice;

  it("drops a materialized snoozed tab from renderer state on snooze-park hibernation", () => {
    const base = h.stateWithRecord("sess-1");
    const snoozedRec = { ...base.projects[0]!.sessions[0]!, snoozed: true, settledAtMs: null };
    h.useStore.setState({
      state: { ...base, projects: [{ ...base.projects[0]!, sessions: [snoozedRec] }] },
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState() },
    });

    lifecycle().teardownProcess(h.TAB, 0, true);

    const st = h.useStore.getState();
    expect(st.activeTabId).toBeNull();
    expect(st.rpc[h.TAB]).toBeUndefined();
    expect(st.hibernated[h.TAB]).toBeUndefined();
  });

  it("auto-resumes a still-mounted unsettled hibernated tab via openSession without showing the Settled overlay", async () => {
    const base = h.stateWithRecord("sess-1");
    const unsettledRec = { ...base.projects[0]!.sessions[0]!, live: "dormant" as const, settledAtMs: null, reminderAtMs: Date.now() };
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: { ...base, projects: [{ ...base.projects[0]!, sessions: [unsettledRec] }] },
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p", hidden: true })],
      activeTabId: null,
      exited: { [h.TAB]: 0 },
      hibernated: { [h.TAB]: true },
      rpc: { [h.TAB]: rpcTabState() },
    });

    await h.useStore.getState().openSession(h.TAB);

    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "resume", resumeTabId: h.TAB }),
    );
    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(h.TAB);
    expect(st.exited[h.TAB]).toBeUndefined();
    expect(st.hibernated[h.TAB]).toBeUndefined();
  });
});

describe("silent reclaim of empty/clean worktrees on delete (Slice 3.2)", () => {
  it("silently deletes an unprompted empty/clean worktree without staging confirmation, and allows skipConfirmationCovers for empty/clean worktrees", async () => {
    const base = h.stateWithRecord(null);
    const wtRec = {
      ...base.projects[0]!.sessions[0]!,
      sessionId: null,
      worktree: { path: "/wt/empty", branch: "p/main/deadbeef", base: "main" },
    };
    h.mockBackend.deleteSessionPreview.mockResolvedValueOnce({
      descendants: [],
      worktreeEmptyClean: true,
    });
    h.mockBackend.deleteSession.mockResolvedValueOnce({ deleted: [h.TAB], failed: [] });
    h.useStore.setState({
      state: {
        ...base,
        skipDeleteConfirmation: false,
        projects: [{ ...base.projects[0]!, sessions: [wtRec] }],
      },
      deleteConfirmation: null,
    });

    await h.useStore.getState().deleteSession(h.TAB);

    expect(h.useStore.getState().deleteConfirmation).toBeNull();
    expect(h.mockBackend.deleteSession).toHaveBeenCalledWith(h.TAB, false);
  });
});

describe("moved-session click chain (issue #1858)", () => {
  const SOURCE = "moved-source";
  const TARGET = "moved-target";
  const INSTANCE = "inst-move";

  const sourceRef = { instanceId: INSTANCE, tabId: TARGET, label: "box-a", movedAtMs: 1_700_000_000_000 };
  const backRef = { instanceId: null, tabId: SOURCE, label: "This computer", movedAtMs: 1_700_000_000_000 };

  function movedState(status: "joined" | "unreachable" = "joined", includeTarget = true): BackendState {
    const base = h.stateWithRecord("sess-1", "dormant");
    const group = base.projects[0]!;
    const source = { ...group.sessions[0]!, tabId: SOURCE, movedTo: sourceRef };
    const target = { ...group.sessions[0]!, tabId: TARGET, movedFrom: backRef };
    return makeBackendState({
      projects: [{ ...group, sessions: [source] }],
      remoteInstances: [
        remoteInstance({
          id: INSTANCE,
          nickname: "box-a",
          status,
          projects: [{ ...group, sessions: includeTarget ? [target] : [] }],
        }),
      ],
    });
  }

  beforeEach(() => {
    h.mockBackend.spawnSession.mockReset();
    h.useStore.setState({
      state: movedState(),
      tabs: [],
      activeTabId: null,
      exited: {},
      hibernated: {},
      errorNotices: [],
    });
  });

  it("follows movedTo to a remote target row and resumes that tab instead of the read-only source", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: TARGET });
    await h.useStore.getState().openSession(SOURCE);
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "resume",
      resumeTabId: TARGET,
      cols: 80,
      rows: 24,
    });
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalledWith(expect.objectContaining({ resumeTabId: SOURCE }));
    const st = h.useStore.getState();
    expect(st.activeTabId).toBe(TARGET);
    expect(st.tabs).toEqual([tabInfo({ tabId: TARGET, mode: "rpc-ui", projectCwd: "/p", instanceId: INSTANCE })]);
  });

  it("reports a loop in the moved chain before any resume", async () => {
    const base = h.stateWithRecord("sess-1", "dormant");
    const group = base.projects[0]!;
    const a = { ...group.sessions[0]!, tabId: SOURCE, movedTo: { instanceId: null, tabId: TARGET, label: "This computer", movedAtMs: 1 } };
    const b = { ...group.sessions[0]!, tabId: TARGET, movedTo: { instanceId: null, tabId: SOURCE, label: "This computer", movedAtMs: 1 } };
    h.useStore.setState({ state: makeBackendState({ projects: [{ ...group, sessions: [a, b] }] }) });
    await h.useStore.getState().openSession(SOURCE);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.errorMessages().at(-1)).toBe("The moved-session chain loops back on itself.");
  });

  it("reports an unreachable target host immediately without polling", async () => {
    h.useStore.setState({ state: movedState("unreachable", false), errorNotices: [] });
    await h.useStore.getState().openSession(SOURCE);
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(h.mockBackend.refreshRemoteInstanceState).not.toHaveBeenCalled();
    expect(h.errorMessages().at(-1)).toBe("box-a is not joined");
  });
});

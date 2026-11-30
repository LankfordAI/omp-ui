// Guided Routine authoring (/guided-routine slash command & startGuidedRoutine launcher).
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GUIDED_ROUTINE_COMMAND,
  GUIDED_ROUTINE_INTERVIEW,
} from "@omp-ui/core/routine";
import { backendState as makeBackendState, remoteInstance, rpcTabState, tabInfo } from "../../test/fixtures";
import { h } from "../../test/store-harness";

function allPrompts(): string[] {
  return h.sent
    .filter(({ cmd }) => cmd.type === "prompt" && typeof cmd.message === "string")
    .map(({ cmd }) => String(cmd.message));
}

function commandRows(tabId = h.TAB): Array<{ name: string; args: string; status: string; output?: string; error?: string }> {
  return (h.useStore.getState().rpc[tabId]?.items ?? [])
    .filter((item) => item.kind === "command")
    .map((item) =>
      item.kind === "command"
        ? { name: item.name, args: item.args, status: item.status, output: item.output, error: item.error }
        : null,
    )
    .filter((row): row is NonNullable<typeof row> => row !== null);
}

async function runLine(tabId: string, line: string): Promise<void> {
  const answered = new Set<unknown>();
  const promise = h.useStore.getState().runSlashCommand(tabId, line);
  let settled = false;
  void promise.finally(() => (settled = true));
  for (let wave = 0; wave < 8 && !settled; wave++) {
    await h.flushMicrotasks();
    for (const { tabId: targetTab, cmd } of [...h.sent]) {
      if (answered.has(cmd)) continue;
      answered.add(cmd);
      h.respond(targetTab, cmd, { agentInvoked: false });
    }
  }
  await promise;
}

describe("runGuidedRoutineCommand (/guided-routine)", () => {
  beforeEach(() => {
    h.sent.length = 0;
    const base = h.stateWithRecord("sess-1");
    h.backendState = { ...base, routinesEnabled: true };
  });

  it("sends guidedRoutinePrompt with default project and local timezone in a local Project session", async () => {
    h.useStore.setState({
      state: h.backendState,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/p" })],
      rpc: { [h.TAB]: rpcTabState() },
    });

    await runLine(h.TAB, "/guided-routine   check open PRs weekdays at 9am  ");

    const prompts = allPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(GUIDED_ROUTINE_INTERVIEW);
    expect(prompts[0]).toContain("- Default project: /p");
    expect(prompts[0]).toContain("<routine-draft>\ncheck open PRs weekdays at 9am\n</routine-draft>");
    expect(commandRows()[0]).toMatchObject({
      name: GUIDED_ROUTINE_COMMAND,
      args: "check open PRs weekdays at 9am",
      status: "done",
      output: "Guided routine interview started. The agent will ask before creating a routine.",
    });
  });

  it("sends bare guidedRoutinePrompt without default project in a local Chat", async () => {
    const base = h.stateWithRecord("sess-1");
    const chatRec = { ...base.projects[0]!.sessions[0]!, tabId: h.TAB, projectCwd: "/data/chats/c1", chat: true };
    const state = { ...base, projects: [], chats: [chatRec], routinesEnabled: true };
    h.backendState = state;
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui", projectCwd: "/data/chats/c1" })],
      rpc: { [h.TAB]: rpcTabState() },
    });

    await runLine(h.TAB, "/guided-routine");

    const prompts = allPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(GUIDED_ROUTINE_INTERVIEW);
    expect(prompts[0]).not.toContain("- Default project:");
    expect(prompts[0]).not.toContain("<routine-draft>");
    expect(commandRows()[0]).toMatchObject({ name: GUIDED_ROUTINE_COMMAND, args: "", status: "done" });
  });

  it("refuses when local routinesEnabled is false and sends no prompt", async () => {
    const state = { ...h.backendState, routinesEnabled: false };
    h.useStore.setState({
      state,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      rpc: { [h.TAB]: rpcTabState() },
    });

    await runLine(h.TAB, "/guided-routine daily check");

    expect(allPrompts()).toEqual([]);
    expect(commandRows()[0]).toMatchObject({
      name: GUIDED_ROUTINE_COMMAND,
      status: "failed",
      error: "Routines are turned off. Enable Settings → Routines first.",
    });
  });

  it("checks the owning remote host's routinesEnabled and omits local timezone on remote sessions", async () => {
    const base = h.stateWithRecord("sess-remote");
    const remoteRec = { ...base.projects[0]!.sessions[0]!, tabId: "tab-rem", projectCwd: "/remote/repo" };
    const remoteOff = remoteInstance({
      id: "inst-off",
      nickname: "box-off",
      routinesEnabled: false,
      projects: [{ project: { ...base.projects[0]!.project, path: "/remote/repo" }, sessions: [remoteRec] }],
    });
    const stateOff = makeBackendState({ routinesEnabled: true, remoteInstances: [remoteOff] });
    h.useStore.setState({
      state: stateOff,
      tabs: [tabInfo({ tabId: "tab-rem", mode: "rpc-ui", projectCwd: "/remote/repo", instanceId: "inst-off" })],
      rpc: { "tab-rem": rpcTabState() },
    });

    await runLine("tab-rem", "/guided-routine check builds");
    expect(allPrompts()).toEqual([]);
    expect(commandRows("tab-rem")[0]).toMatchObject({
      status: "failed",
      error: "Routines are turned off on this host.",
    });

    const remoteOn = remoteInstance({
      id: "inst-on",
      nickname: "box-on",
      routinesEnabled: true,
      projects: [{ project: { ...base.projects[0]!.project, path: "/remote/repo" }, sessions: [{ ...remoteRec, tabId: "tab-rem-on" }] }],
    });
    const stateOn = makeBackendState({ routinesEnabled: false, remoteInstances: [remoteOn] });
    h.useStore.setState({
      state: stateOn,
      tabs: [tabInfo({ tabId: "tab-rem-on", mode: "rpc-ui", projectCwd: "/remote/repo", instanceId: "inst-on" })],
      rpc: { "tab-rem-on": rpcTabState() },
    });

    await runLine("tab-rem-on", "/guided-routine check builds");
    const prompts = allPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("- Default project: /remote/repo");
    expect(prompts[0]).not.toContain("- Local time zone:");
    expect(commandRows("tab-rem-on")[0]).toMatchObject({ status: "done" });
  });

  it("refuses in plan mode, for outside-sender sessions, and when the session is not ready", async () => {
    // 1) Plan mode active
    h.useStore.setState({
      state: h.backendState,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      rpc: { [h.TAB]: rpcTabState({ plan: { enabled: true, planFilePath: "local://test-plan.md", planAbsPath: "/p/plan.md", approved: false } }) },
    });
    await runLine(h.TAB, "/guided-routine nightly tests");
    expect(allPrompts()).toEqual([]);
    expect(commandRows()[0]).toMatchObject({
      status: "failed",
      error: "Exit plan mode before starting a guided routine.",
    });

    // 2) Outside sender (routine run)
    const base = h.stateWithRecord("sess-routine");
    const routineRec = {
      ...base.projects[0]!.sessions[0]!,
      fleet: {
        batchId: "b1",
        dispatchId: "d1",
        dispatchedAt: "2026-11-30T00:00:00.000Z",
        requestedBy: { kind: "routine" as const, label: "Morning overview", instanceId: "local", sourceTabId: null },
      },
    };
    h.useStore.setState({
      state: { ...base, projects: [{ ...base.projects[0]!, sessions: [routineRec] }], routinesEnabled: true },
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      rpc: { [h.TAB]: rpcTabState() },
    });
    await runLine(h.TAB, "/guided-routine nested");
    expect(allPrompts()).toEqual([]);
    expect(commandRows()[0]).toMatchObject({
      status: "failed",
      error: "Routine authoring tools are not available in this session.",
    });

    // 3) Session not ready
    h.useStore.setState({
      state: h.backendState,
      tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
      rpc: { [h.TAB]: rpcTabState({ status: "starting" }) },
    });
    await runLine(h.TAB, "/guided-routine early");
    expect(allPrompts()).toEqual([]);
    expect(commandRows()[0]).toMatchObject({
      status: "failed",
      error: "The session is not ready for commands yet.",
    });
  });
});

describe("startGuidedRoutine", () => {
  const CHAT_DIR = "/data/chats/guided-1";
  const FRESH = "chat-guided-1";

  function seedChatSpawn(routinesEnabled = true): void {
    const base = h.stateWithRecord("sess-1");
    const record = { ...base.projects[0]!.sessions[0]!, tabId: FRESH, projectCwd: CHAT_DIR, chat: true };
    h.backendState = { ...base, projects: [], chats: [record], routinesEnabled };
    h.useStore.setState({
      state: makeBackendState({ routinesEnabled }),
      tabs: [],
      activeTabId: null,
      routinesOpen: true,
      exited: {},
      rpc: { [FRESH]: rpcTabState({ status: "ready" }) },
    });
    h.mockBackend.spawnSession.mockResolvedValue({ tabId: FRESH });
  }

  it("refuses and reports error without spawning when routinesEnabled is false", async () => {
    seedChatSpawn(false);
    const reportError = vi.fn();
    h.useStore.setState({ reportError });

    const tabId = await h.useStore.getState().startGuidedRoutine();

    expect(tabId).toBeNull();
    expect(h.mockBackend.spawnSession).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(h.useStore.getState().routinesOpen).toBe(true);
  });

  it("spawns a local Chat, waits for RPC boot to settle, and queues '/guided-routine '", async () => {
    seedChatSpawn(true);
    // Start in "starting" so pollUntilSettled actually waits until boot finishes.
    h.useStore.setState({
      rpc: { [FRESH]: rpcTabState({ status: "starting" }) },
    });

    const promise = h.useStore.getState().startGuidedRoutine();
    await h.flushMicrotasks();
    // Not queued while still booting.
    expect(h.useStore.getState().rpc[FRESH]?.composerQueue).toBeUndefined();

    // Simulate bootRpcTab completing.
    h.useStore.setState((s) => ({
      rpc: { ...s.rpc, [FRESH]: rpcTabState({ status: "ready" }) },
    }));

    const tabId = await promise;
    expect(tabId).toBe(FRESH);
    const st = h.useStore.getState();
    expect(st.routinesOpen).toBe(false);
    expect(st.activeTabId).toBe(FRESH);
    expect(st.rpc[FRESH]?.composerQueue?.text).toEqual([`/${GUIDED_ROUTINE_COMMAND} `]);
  });

  it("does not queue text if the new Chat errored or exited during boot", async () => {
    seedChatSpawn(true);
    h.useStore.setState({
      rpc: { [FRESH]: rpcTabState({ status: "error" }) },
    });

    const tabId = await h.useStore.getState().startGuidedRoutine();
    expect(tabId).toBe(FRESH);
    expect(h.useStore.getState().rpc[FRESH]?.composerQueue).toBeUndefined();
    seedChatSpawn(true);
    h.useStore.setState({
      rpc: { [FRESH]: rpcTabState({ status: "starting" }) },
    });
    const exitRun = h.useStore.getState().startGuidedRoutine();
    await h.flushMicrotasks();
    // Exit occurs after newChat mounted the tab, before boot settles.
    h.useStore.setState((s) => ({
      exited: { ...s.exited, [FRESH]: 0 },
      rpc: { ...s.rpc, [FRESH]: rpcTabState({ status: "ready" }) },
    }));
    await exitRun;
    expect(h.useStore.getState().rpc[FRESH]?.composerQueue).toBeUndefined();
  });
});

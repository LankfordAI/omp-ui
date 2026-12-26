// RPC command slice tests (moved verbatim from store.test.ts for #295).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoticeItem } from "../../lib/transcript";
import { emptySessionRuntime } from "../../lib/rpc-types";
import { rpcTabState } from "../../test/fixtures";
import { h } from "../../test/store-harness";
import { peekTabRuntime } from "./shared";
import type { StoreMachinery, TabRuntime } from "./shared";
import type { SessionCommand } from "@omp-ui/core/session-command";
import type { RpcTabState } from "../types";
import type {
  CapabilitySection,
  CapabilitySnapshot,
  CapabilityTool,
  SessionCapabilitiesResult,
  SetSessionToolEnabledResult,
} from "@omp-ui/core/capabilities";
import { CAPABILITIES_STATUS_KEY } from "@omp-ui/core/capabilities";
import { PLAN_STATUS_KEY } from "@omp-ui/core/plan";
import { effectivePlanEnabled } from "./view";
describe("native RPC relaunch preparation", () => {
  const staleRpc = () =>
    rpcTabState({
      status: "running",
      items: [{ kind: "marker", id: "kept", label: "kept", tone: "neutral" }],
      session: { ...emptySessionRuntime(), isStreaming: true },
      plan: { enabled: true, planFilePath: null, planAbsPath: null, approved: false },
      extensionQueue: [{ id: "question" }],
      planReview: {
        request: {
          title: "review",
          planFilePath: "local://p.md",
          planAbsPath: null,
        },
        frame: { id: "plan" },
      },
      planText: "# stale plan",
      planHtml: "<h1>stale plan</h1>",
      failure: {
        message: "stale failure",
        kind: "command",
        fatal: false,
        recovery: "refresh state",
      },
    });

  const expectPrepared = () => {
    const rpc = h.useStore.getState().rpc[h.TAB]!;
    expect(rpc.status).toBe("starting");
    expect(rpc.plan).toBeNull();
    expect(rpc.session.isStreaming).toBe(false);
    expect(rpc.extensionQueue).toEqual([]);
    expect(rpc.planReview).toBeNull();
    expect(rpc.planText).toBeNull();
    expect(rpc.planHtml).toBeNull();
    expect(rpc.failure).toBeUndefined();
    expect(rpc.items).toEqual([expect.objectContaining({ id: "kept" })]);
  };

  it("prepares an exited native tab before its resume promise settles", async () => {
    h.backendState = h.stateWithRecord("sess-1", "dormant");
    const spawn = h.deferred<{ tabId: string }>();
    h.mockBackend.spawnSession.mockReturnValueOnce(spawn.promise);
    h.useStore.setState({
      state: h.backendState,
      exited: { [h.TAB]: 0 },
      rpc: { [h.TAB]: staleRpc() },
    });

    const resume = h.useStore.getState().resumeDead(h.TAB);
    expectPrepared();
    expect(h.useStore.getState().exited[h.TAB]).toBe(0);
    spawn.resolve({ tabId: h.TAB });
    await resume;
    expect(h.useStore.getState().exited[h.TAB]).toBeUndefined();
  });

  it("prepares a live mode switch involving native RPC only after acceptance, before IPC settles", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    const switched = h.deferred<void>();
    h.mockBackend.switchMode.mockReturnValueOnce(switched.promise);
    h.useStore.setState({ state: h.backendState });
    await h.flushMicrotasks();
    h.useStore.getState().switchMode(h.TAB, "pty");
    await h.flushMicrotasks();
    // Staging alone must not prepare anything: the approval owns the restart.
    expect(h.useStore.getState().rpc[h.TAB]).toBeUndefined();
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    expect(confirmation).toMatchObject({
      kind: "switch-mode",
      tabId: h.TAB,
      fromMode: "rpc-ui",
      mode: "pty",
      busy: false,
    });
    h.useStore.setState({ rpc: { [h.TAB]: staleRpc() } });

    const change = h.useStore.getState().confirmLifecycleAction(confirmation.id);
    expectPrepared();
    switched.resolve(undefined);
    await change;
    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(h.mockBackend.switchMode).toHaveBeenCalledWith(h.TAB, "pty");
  });

  it("leaves the previous RPC state intact when a live mode switch is cancelled", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    const before = staleRpc();
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: before } });

    await h.useStore.getState().switchMode(h.TAB, "pty");
    const confirmation = h.useStore.getState().lifecycleConfirmation!;
    h.useStore.getState().cancelLifecycleAction(confirmation.id);

    expect(h.useStore.getState().lifecycleConfirmation).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]).toBe(before);
    expect(h.mockBackend.switchMode).not.toHaveBeenCalled();
  });

  it("prepares a changed live native advisor tuple before IPC settles", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    const changed = h.deferred<void>();
    h.mockBackend.setSessionAdvisor.mockReturnValueOnce(changed.promise);
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: staleRpc() } });

    const update = h.useStore
      .getState()
      .setSessionAdvisor(h.TAB, true, "openrouter/a/b:high");
    expect(h.useStore.getState().rpc[h.TAB]).toMatchObject({
      status: "running",
      commandAdmissionBlocked: true,
    });
    await h.flushMicrotasks();
    expectPrepared();
    changed.resolve(undefined);
    await update;
    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/a/b:high",
    );
  });

  it("drains a pending thinking change through persistence before relaunch", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "qwen", name: "Qwen", provider: "openrouter" },
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: false },
        }),
      },
    });

    const level = h.useStore.getState().setThinkingLevel(h.TAB, "medium");
    const command = h.sent.find((entry) => entry.cmd.type === "set_thinking_level")!;
    const relaunch = h.useStore
      .getState()
      .setSessionAdvisor(h.TAB, true, "openrouter/openai/gpt-5.6-sol:low");
    expect(h.mockBackend.setSessionAdvisor).not.toHaveBeenCalled();
    expect(h.useStore.getState().rpc[h.TAB]).toMatchObject({
      status: "ready",
      commandAdmissionBlocked: true,
    });

    h.useStore.setState((state) => ({
      rpc: {
        ...state.rpc,
        [h.TAB]: {
          ...state.rpc[h.TAB]!,
          plan: { enabled: true, planFilePath: null, planAbsPath: null, approved: false },
        },
      },
    }));
    h.respond(h.TAB, command.cmd, {});
    await Promise.all([level, relaunch]);

    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(
      h.TAB,
      "openrouter/qwen",
      "medium",
    );
    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/openai/gpt-5.6-sol:low",
    );
    expect(h.mockBackend.setSessionModel.mock.invocationCallOrder[0]).toBeLessThan(
      h.mockBackend.setSessionAdvisor.mock.invocationCallOrder[0]!,
    );
  });

  it("preserves known Build posture when no newer status arrives", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          plan: { enabled: false, planFilePath: null, planAbsPath: null, approved: false },
        }),
      },
    });

    await h.useStore.getState().setSessionAdvisor(h.TAB, true, "openrouter/a/b:high");

    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/a/b:high",
    );
  });

  it("restores prior mode when an unsettled command cancels advisor relaunch", async () => {
    vi.useFakeTimers();
    try {
      h.backendState = h.stateWithRecord("sess-1");
      const priorPlan = {
        enabled: true,
        planFilePath: "local://plan.md",
        planAbsPath: "/plan.md",
        approved: false,
      };
      const rpc = staleRpc();
      rpc.plan = priorPlan;
      h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: rpc } });
      const blocked = h.useStore
        .getState()
        .rpcCommand(h.TAB, { type: "compact" });
      const blockedCommand = h.sent.pop()!.cmd;

      const relaunch = h.useStore.getState().setSessionAdvisor(h.TAB, true, "openrouter/a/b:high");
      expect(h.useStore.getState().rpc[h.TAB]).toMatchObject({
        status: "running",
        commandAdmissionBlocked: true,
        plan: priorPlan,
      });
      await vi.advanceTimersByTimeAsync(25_000);
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "session_info_update" });
      await vi.advanceTimersByTimeAsync(6_000);
      await relaunch;

      expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("running");
      expect(h.useStore.getState().rpc[h.TAB]!.session.isStreaming).toBe(true);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toEqual(priorPlan);
      expect(h.useStore.getState().rpc[h.TAB]!.commandAdmissionBlocked).toBe(false);
      expect(h.errorMessages()).toEqual([
        "Could not restart the advisor because an in-flight session command did not settle. The session is still running.",
      ]);
      expect(h.mockBackend.setSessionAdvisor).not.toHaveBeenCalled();
      h.respond(h.TAB, blockedCommand, {});
      await blocked;
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks user-facing process commands while a relaunch is starting", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "starting" }) },
    });

    await Promise.all([
      h.useStore.getState().sendPrompt(h.TAB, "prompt"),
      h.useStore.getState().abortAndPrompt(h.TAB, "replace"),
      h.useStore.getState().setModel(h.TAB, { id: "m", name: "M", provider: "p" }),
      h.useStore.getState().setThinkingLevel(h.TAB, "medium"),
      h.useStore.getState().setPlanMode(h.TAB, true),
      h.useStore.getState().setSessionAdvisor(h.TAB, true, "p/a:low"),
    ]);

    expect(h.sent).toEqual([]);
    expect(h.mockBackend.setSessionModel).not.toHaveBeenCalled();
    expect(h.mockBackend.setSessionAdvisor).not.toHaveBeenCalled();
  });

  it("leaves RPC state alone for an unchanged advisor tuple and a PTY resume", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: staleRpc() } });
    await h.useStore.getState().setSessionAdvisor(h.TAB, false, null);
    expect(h.useStore.getState().rpc[h.TAB]).toEqual(staleRpc());

    h.backendState = h.stateWithRecord("sess-1", "dormant");
    h.backendState.projects[0]!.sessions[0]!.mode = "pty";
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: h.TAB });
    h.useStore.setState({
      state: h.backendState,
      exited: { [h.TAB]: 1 },
      rpc: { [h.TAB]: staleRpc() },
    });
    await h.useStore.getState().resumeDead(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]).toEqual(staleRpc());
  });
});

describe("bootRpcTab", () => {
  it("unwraps data payloads for state, models, commands, stats, and history", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState });
    const commands = await h.driveBoot(h.TAB, {
      get_state: {
        data: {
          todoPhases: [
            { phase: "P", tasks: [{ content: "do it", status: "pending" }] },
          ],
          model: { id: "m1", name: "M One", provider: "p" },
          thinkingLevel: "high",
          messageCount: 4,
          contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 },
        },
      },
      get_available_models: {
        data: { models: [{ id: "m1", name: "M One", provider: "p" }] },
      },
      get_available_commands: {
        data: {
          commands: [
            { name: "stats", description: "session stats", source: "builtin" },
          ],
        },
      },
      get_session_stats: {
        data: {
          userMessages: 2,
          assistantMessages: 3,
          tokens: { input: 10, output: 20, total: 30 },
          cost: 0.5,
        },
      },
      get_messages: {
        data: {
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        },
      },
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("ready");
    expect(tab.todos).toEqual([
      { phase: "P", tasks: [{ content: "do it", status: "pending" }] },
    ]);
    expect(tab.model).toMatchObject({ id: "m1", name: "M One", provider: "p" });
    expect(tab.availableModels).toHaveLength(1);
    expect(tab.commands).toEqual([
      { name: "stats", description: "session stats", source: "builtin" },
    ]);
    expect(tab.stats).toMatchObject({ userMessages: 2, cost: 0.5 });
    expect(tab.stats?.tokens).toEqual({
      input: 10,
      output: 20,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 30,
    });
    expect(tab.session).toMatchObject({
      thinkingLevel: "high",
      messageCount: 4,
      contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 },
    });
    expect(tab.items).toEqual([
      expect.objectContaining({ kind: "user", text: "hi" }),
    ]);
    expect(commands).toContain("set_subagent_subscription");
    expect(tab.subagentAckLevel).toBe("progress");
  });

  it("delivers a notice raised across the relaunch after history loads (issue #334)", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "starting" }) },
    });
    // The worktree release appends its notice while the respawn is in flight;
    // boot resets `items` and replaces them with fetched history.
    h.useStore.getState().appendNotice(h.TAB, "merged omp-ui/deadbeef", "info");
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);

    await h.driveBoot(h.TAB, {
      get_messages: {
        data: { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
      },
    });

    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({ kind: "user", text: "hi" }),
      expect.objectContaining({ kind: "notice", text: "merged omp-ui/deadbeef", level: "info" }),
    ]);
  });

  it("subscribes to subagent progress and never wedges boot on a failed extra", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({ state: h.backendState });
    const levels: unknown[] = [];
    const boot = h.useStore.getState().bootRpcTab(h.TAB);
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) {
        if (cmd.type === "set_subagent_subscription") levels.push(cmd.level);
        // Every optional boot command fails; only get_state decides readiness.
        const ok = cmd.type === "get_state";
        h.respond(h.TAB, cmd, ok ? {} : "unavailable", ok);
      }
    }
    await boot;
    expect(levels).toEqual(["progress"]);
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
    expect(h.useStore.getState().rpc[h.TAB]!.subagentAckLevel).toBeUndefined();
  });

  it("fetches backend state when store state is null, then loads history", async () => {
    // Regression: boot outrunning init()'s first getState must not skip
    // get_messages — the record decides, so state is pulled from the backend.
    h.backendState = h.stateWithRecord("sess-2");
    const commands = await h.driveBoot(h.TAB, {
      get_messages: { data: { messages: [] } },
    });
    expect(h.mockBackend.getState).toHaveBeenCalled();
    expect(commands).toContain("get_messages");
  });

  it("seeds auto from the backend when ready beats the spawn broadcast", async () => {
    // The backend already holds the fresh auto record; the renderer's state
    // predates it (non-null, record absent) — the ready-first race (#847).
    const withRecord = h.stateWithRecord(null);
    const group = withRecord.projects[0]!;
    h.backendState = {
      ...withRecord,
      projects: [{ ...group, sessions: [{ ...group.sessions[0]!, thinkingLevel: "auto" }] }],
    };
    h.useStore.setState({ state: { ...withRecord, projects: [] } });

    await h.driveBoot(h.TAB, {
      get_state: {
        data: { thinkingLevel: "high", model: { id: "m1", name: "M1", provider: "p" } },
      },
    });

    const session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.thinkingConfigured).toBe("auto");
    expect(session.thinkingLevel).toBe("high");
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(h.TAB, "p/m1", "auto");
    expect(h.mockBackend.setSessionModel).not.toHaveBeenCalledWith(h.TAB, "p/m1", "high");
  });

  it("never sends bridge prompts on guest bootRpcTab with history", async () => {
    const guestSession = {
      guestId: "g1",
      shareId: "s1",
      tabId: h.TAB,
      role: "participant" as const,
      displayName: "Alex",
      hostLabel: "Host",
    };
    h.backendState = { ...h.stateWithRecord("shared"), guestSession };
    h.useStore.setState({ state: h.backendState });

    const commands = await h.driveBoot(h.TAB, {
      get_available_commands: {
        data: {
          commands: [
            { name: "omp-ui-step-summaries", source: "extension" },
            { name: "omp-ui-limits", source: "extension" },
            { name: "omp-ui-advisor-stats", source: "extension" },
          ],
        },
      },
      get_messages: { data: { messages: [] } },
    });
    await h.flushMicrotasks();

    expect(commands).toContain("get_messages");
    expect(commands).not.toContain("prompt");
    expect(commands).not.toContain("set_subagent_subscription");
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toEqual([]);
  });

  it("never sends bridge prompts on guest bootRpcTab when initial state is null", async () => {
    const guestSession = {
      guestId: "g1",
      shareId: "s1",
      tabId: h.TAB,
      role: "participant" as const,
      displayName: "Alex",
      hostLabel: "Host",
    };
    h.backendState = { ...h.stateWithRecord("shared"), guestSession };
    h.useStore.setState({ state: null });

    const commands = await h.driveBoot(h.TAB, {
      get_available_commands: {
        data: {
          commands: [
            { name: "omp-ui-step-summaries", source: "extension" },
            { name: "omp-ui-limits", source: "extension" },
            { name: "omp-ui-advisor-stats", source: "extension" },
          ],
        },
      },
      get_messages: { data: { messages: [] } },
    });
    await h.flushMicrotasks();

    expect(h.mockBackend.getState).toHaveBeenCalled();
    expect(commands).toContain("get_messages");
    expect(commands).not.toContain("prompt");
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toEqual([]);
  });

  it("never sends /rename prompts from refreshAutoTitle on a guest session", async () => {
    const guestSession = {
      guestId: "g1",
      shareId: "s1",
      tabId: h.TAB,
      role: "participant" as const,
      displayName: "Alex",
      hostLabel: "Host",
    };
    const base = h.stateWithRecord("shared");
    const group = base.projects[0]!;
    h.backendState = {
      ...base,
      guestSession,
      projects: [
        {
          ...group,
          sessions: [{ ...group.sessions[0]!, title: "Auto title", autoTitled: true }],
        },
      ],
    };
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "ready", titleAttempt: null, initialPrompt: null }) },
    });
    h.sent.length = 0;

    h.useStore.getState().refreshAutoTitle(h.TAB);
    await h.flushMicrotasks();

    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toEqual([]);
  });

  it("does not request history for a never-materialized session", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({ state: h.backendState });
    const commands = await h.driveBoot(h.TAB);
    expect(commands).not.toContain("get_messages");
  });

  /** The catalog a session answers when every named bridge is loaded. */
  const catalogOf = (...names: string[]) => ({
    data: { commands: names.map((name) => ({ name, description: "", source: "extension" })) },
  });

  it("arms the advisor-stats extension even when the record's advisor flag is false", async () => {
    // A stale/false record (race with the broadcast after an advisor-toggle
    // relaunch) must not skip the arm: the runtime readout depends on it.
    // driveBoot drains `sent` wave-by-wave, so the fire-and-forget arm (pushed
    // after Promise.allSettled) must be captured during the drain, not after.
    h.backendState = h.stateWithRecord(null); // records built with advisor:false
    h.useStore.setState({ state: h.backendState });
    const boot = h.useStore.getState().bootRpcTab(h.TAB);
    const arms: unknown[] = [];
    const answer = (cmd: Record<string, unknown>): void => {
      if (cmd.type === "prompt" && cmd.message === "/omp-ui-advisor-stats") arms.push(cmd);
      h.respond(
        h.TAB,
        cmd,
        cmd.type === "get_available_commands" ? catalogOf("omp-ui-advisor-stats").data : {},
      );
    };
    for (let wave = 0; wave < 5; wave++) {
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) answer(cmd);
    }
    await boot;
    for (const { cmd } of h.sent.splice(0)) answer(cmd);
    expect(arms).toHaveLength(1);
  });

  it("arms only the bridges the session's catalog advertises (issue #960)", async () => {
    // A Remote instance viewer newer than the owning host knows bridges the
    // host never loaded; omp would run an unregistered arm as a user prompt.
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState });
    const sent = await h.driveBoot(h.TAB, {
      get_available_commands: catalogOf("omp-ui-limits"),
    });
    const prompts = sent.filter((entry) => entry.startsWith("/"));
    expect(prompts).toEqual(["/omp-ui-limits"]);
  });

  it("reports error, not ready, when get_state fails", async () => {
    h.backendState = h.stateWithRecord("s");
    h.useStore.setState({ state: h.backendState });
    await h.driveBoot(h.TAB, {
      get_state: { success: false, data: "process dead" },
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("error");
    expect(tab.failure).toMatchObject({
      message: expect.stringMatching(/process dead/),
      kind: "boot",
      fatal: true,
      command: "get_state",
      sessionStatus: "error",
      liveState: "live",
    });
  });

  it("carries the model-recovery marker through the boot failure patch (issue #774)", async () => {
    // The death lands mid-boot: the omp_ui_error frame stamps the failed
    // model while get_state is in flight, and the dropped command rephrases
    // the failure — the marker must survive the rephrasing or the model
    // picker never appears on the failure surface.
    h.backendState = h.stateWithRecord("s");
    h.useStore.setState({ state: h.backendState });
    const boot = h.useStore.getState().bootRpcTab(h.TAB);
    // get_state leaves with wave one; the process-death frame settles it as
    // dropped, and boot continues into the failure patch — answer the boot
    // commands issued after the rejection or allSettled waits on a real timer.
    await h.flushMicrotasks();
    for (const { cmd } of h.sent.splice(0)) {
      if (cmd.type !== "get_state") h.respond(h.TAB, cmd, {});
    }
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "omp_ui_error",
      message: "omp exited with code 1; stderr: Could not restore model x/y",
      failedModel: "x/y",
    });
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) h.respond(h.TAB, cmd, {});
    }
    await boot;
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("error");
    expect(tab.failure).toMatchObject({
      kind: "boot",
      command: "get_state",
      failedModel: "x/y",
    });
  });

  it("clears the prior failure after a successful boot retry", async () => {
    h.backendState = h.stateWithRecord("s");
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [h.TAB]: rpcTabState({
          status: "error",
          failure: {
            message: "old boot failure",
            kind: "boot",
            fatal: true,
            recovery: "Retry boot.",
          },
        }),
      },
    });

    await h.driveBoot(h.TAB);

    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
  });

  it("seeds advisorReply from the persisted advisorAutoReply setting (issue #111)", async () => {
    h.backendState = { ...h.stateWithRecord(null), advisorAutoReply: false };
    h.useStore.setState({ state: h.backendState });
    await h.driveBoot(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]!.advisorReply).toBe(false);
  });

  it("sweeps advisorReply across open tabs when the setting flips (issue #111)", async () => {
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ advisorReply: true }) },
    });
    h.useStore.setState({ state: { ...h.backendState, advisorAutoReply: false } });
    expect(h.useStore.getState().rpc[h.TAB]!.advisorReply).toBe(false);
    h.useStore.setState({ state: { ...h.backendState, advisorAutoReply: true } });
    expect(h.useStore.getState().rpc[h.TAB]!.advisorReply).toBe(true);
  });

  describe("attach mid-turn (issue #692)", () => {
    // Dedicated tab ids: rpcBooting short-circuits a second boot of one id.
    const boot = async (
      tabId: string,
      streaming: boolean,
      beforeState?: () => void,
    ) => {
      h.backendState = h.stateWithRecord(null);
      h.useStore.setState({ state: h.backendState });
      const p = h.useStore.getState().bootRpcTab(tabId);
      for (let wave = 0; wave < 6; wave++) {
        await h.flushMicrotasks();
        for (const { cmd } of h.sent.splice(0)) {
          if (cmd.type === "get_state") {
            beforeState?.();
            h.respond(tabId, cmd, { isStreaming: streaming });
          } else {
            h.respond(tabId, cmd, {});
          }
        }
      }
      await p;
    };
    const rpcOf = (tabId: string) => h.useStore.getState().rpc[tabId]!;

    it("boots running when get_state reports a turn in flight", async () => {
      const tab = `${h.TAB}-midturn-a`;
      await boot(tab, true);
      expect(rpcOf(tab).status).toBe("running");
      expect(rpcOf(tab).session.isStreaming).toBe(true);
    });

    it("still settles to ready when that turn ends", async () => {
      const tab = `${h.TAB}-midturn-b`;
      await boot(tab, true);
      h.useStore.getState().handleRpcFrame(tab, { type: "agent_end" });
      expect(rpcOf(tab).status).toBe("ready");
    });

    it("boots ready when get_state reports an idle session", async () => {
      const tab = `${h.TAB}-midturn-c`;
      await boot(tab, false);
      expect(rpcOf(tab).status).toBe("ready");
    });

    it("keeps a running status set by an agent_start that lands mid-boot", async () => {
      const tab = `${h.TAB}-midturn-d`;
      await boot(tab, false, () =>
        h.useStore.getState().handleRpcFrame(tab, { type: "agent_start" }),
      );
      expect(rpcOf(tab).status).toBe("running");
    });
  });

  describe("live PlanStatus hydration and generation ordering (issue #1457)", () => {
    const setRecordPatch = (patch: Record<string, unknown>) => {
      const base = h.stateWithRecord(null);
      const group = base.projects[0]!;
      const next = {
        ...base,
        projects: [{ ...group, sessions: [{ ...group.sessions[0]!, ...patch }] }],
      };
      h.backendState = next;
      h.useStore.setState({ state: next });
      return next;
    };

    it("hydrates rpc.plan from SessionSummary.plan on bootRpcTab and applies bridgeAvailability first", async () => {
      setRecordPatch({
        agentMode: "plan",
        plan: {
          enabled: true,
          planFilePath: "local://a-plan.md",
          planAbsPath: "/a-plan.md",
          approved: false,
          processKey: "P1",
          revision: 1,
        },
      });
      await h.driveBoot(h.TAB);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({
        enabled: true,
        processKey: "P1",
        revision: 1,
      });

      // When bridgeAvailability.plan is false, bootRpcTab marks bridge-unavailable
      // before reconcilePlan so summary hydration never clears it.
      setRecordPatch({
        agentMode: "plan",
        bridgeAvailability: { plan: false, advisorStats: true },
        plan: {
          enabled: true,
          planFilePath: null,
          planAbsPath: null,
          approved: false,
          processKey: "P2",
          revision: 1,
        },
      });
      await h.driveBoot(h.TAB);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({
        enabled: false,
        unavailable: "bridge-unavailable",
      });
    });

    it("rejects retired P1 after P2 for both live frames and summary broadcasts", async () => {
      setRecordPatch({ agentMode: "plan" });
      await h.driveBoot(h.TAB);
      const sendPlanFrame = (id: string, enabled: boolean, processKey: string, revision: number) =>
        h.useStore.getState().handleRpcFrame(h.TAB, {
          type: "extension_ui_request",
          id,
          method: "setStatus",
          statusKey: PLAN_STATUS_KEY,
          statusText: JSON.stringify({
            enabled,
            planFilePath: null,
            planAbsPath: null,
            approved: false,
            processKey,
            revision,
          }),
        });

      sendPlanFrame("f1", true, "P1", 1);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: true, processKey: "P1", revision: 1 });

      sendPlanFrame("f2", false, "P2", 1);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });

      // Late live frame from retired P1 is rejected.
      sendPlanFrame("f3", true, "P1", 9);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });

      // Late summary broadcast carrying retired P1 is also rejected.
      const staleState = setRecordPatch({
        agentMode: "plan",
        plan: {
          enabled: true,
          planFilePath: null,
          planAbsPath: null,
          approved: false,
          processKey: "P1",
          revision: 10,
        },
      });
      h.mockBackend.getState.mockResolvedValueOnce(staleState);
      await h.useStore.getState().resyncAfterReconnect();
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });
    });

    it("never regresses rev 2 to cached rev 1 across same-process bootRpcTab", async () => {
      setRecordPatch({
        agentMode: "plan",
        plan: {
          enabled: true,
          planFilePath: null,
          planAbsPath: null,
          approved: false,
          processKey: "P1",
          revision: 1,
        },
      });
      await h.driveBoot(h.TAB);
      // Live toggle to Build at revision 2.
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "rev2",
        method: "setStatus",
        statusKey: PLAN_STATUS_KEY,
        statusText: JSON.stringify({
          enabled: false,
          planFilePath: null,
          planAbsPath: null,
          approved: false,
          processKey: "P1",
          revision: 2,
        }),
      });
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: false, processKey: "P1", revision: 2 });

      // Same-process re-boot while cached state still carries rev 1.
      await h.driveBoot(h.TAB);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: false, processKey: "P1", revision: 2 });
      expect(effectivePlanEnabled(h.useStore.getState(), h.TAB)).toBe(false);
    });

    it("reflects Build cleanly on older-host hidden-tab reconnect without fabricated PlanStatus", async () => {
      // Older host: SessionSummary.plan is absent, record starts in Plan.
      setRecordPatch({ agentMode: "plan" });
      await h.driveBoot(h.TAB);
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toBeNull();
      expect(effectivePlanEnabled(h.useStore.getState(), h.TAB)).toBe(true);

      // While disconnected, remote record flips to Build.
      const flipped = setRecordPatch({ agentMode: "build" });
      h.mockBackend.getState.mockResolvedValueOnce(flipped);
      await h.useStore.getState().resyncAfterReconnect();
      expect(h.useStore.getState().rpc[h.TAB]!.plan).toBeNull();
      expect(effectivePlanEnabled(h.useStore.getState(), h.TAB)).toBe(false);
    });
  });
});

describe("flagBootStall boot-stall watchdog (issue #892)", () => {
  it("stamps a fatal boot failure on a tab still stuck in starting", () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "starting" }) },
    });

    h.useStore.getState().flagBootStall(h.TAB);

    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("error");
    expect(tab.failure).toMatchObject({
      kind: "boot",
      fatal: true,
      sessionStatus: "error",
      liveState: "live",
    });
    expect(tab.failure?.message).toContain("never reported ready");
    expect(tab.failure?.recovery).toContain("Retry boot");
  });

  it("leaves a tab a ready frame already owns untouched", () => {
    h.backendState = h.stateWithRecord("sess-1");
    const ready = rpcTabState({ status: "ready" });
    h.useStore.setState({ state: h.backendState, rpc: { [h.TAB]: ready } });

    h.useStore.getState().flagBootStall(h.TAB);

    expect(h.useStore.getState().rpc[h.TAB]).toBe(ready);
  });

  it("creates the runtime slot when frames raced ahead of landTab", () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState });
    // The harness resets `rpc` per test: no slot exists at all here.
    expect(h.useStore.getState().rpc[h.TAB]).toBeUndefined();

    h.useStore.getState().flagBootStall(h.TAB);

    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("error");
    expect(tab.failure?.kind).toBe("boot");
    expect(tab.failure?.fatal).toBe(true);
  });
});

describe("rpcCommand / handleRpcFrame correlation", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("resolves a command by matching response id", async () => {
    const promise = h.useStore.getState().rpcCommand(h.TAB, { type: "get_state" });
    const cmd = h.sent.pop()!.cmd;
    h.respond(h.TAB, cmd, { ok: 1 });
    await expect(promise).resolves.toMatchObject({
      command: "get_state",
      data: { ok: 1 },
    });
  });

  it("rejects with the server error on success:false", async () => {
    const promise = h.useStore.getState().rpcCommand(h.TAB, { type: "set_model" });
    const cmd = h.sent.pop()!.cmd;
    h.respond(h.TAB, cmd, "unknown model", false);
    await expect(promise).rejects.toThrow("unknown model");
  });

  it("rejects a typed timeout and warns once with a safe diagnostic snapshot", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      h.backendState = h.stateWithRecord("s");
      h.useStore.setState({
        state: h.backendState,
        rpc: {
          [h.TAB]: rpcTabState({
            status: "running",
            session: { ...emptySessionRuntime(), isStreaming: true },
          }),
        },
      });
      const promise = h.useStore
        .getState()
        .rpcCommand(h.TAB, { type: "prompt", message: "private" });
      const cmd = h.sent.pop()!.cmd;
      expect(
        h.rpcCommandMachinery.hasPending(h.TAB, String(cmd.id)),
      ).toBe(true);
      const typed = expect(promise).rejects.toBeInstanceOf(
        h.RpcCommandTimeoutError,
      );
      const fields = expect(promise).rejects.toMatchObject({
        name: "RpcCommandTimeoutError",
        command: "prompt",
        timeoutMs: 30_000,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.all([typed, fields]);

      expect(h.rpcCommandMachinery.snapshotPending(h.TAB).size).toBe(0);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith("[rpc] command timeout", {
        tabId: h.TAB,
        commandId: cmd.id,
        command: "prompt",
        timeoutMs: 30_000,
        elapsedMs: 30_000,
        lateAck: false,
        // The silence clock is per tab and outlives a single case; the
        // re-arm contract itself is asserted in the late-ack budget suite.
        quietForMs: expect.any(Number),
        pendingCommandCount: 0,
        pending: [],
        sessionStatus: "running",
        isStreaming: true,
        liveState: "live",
      });
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a fresh ready frame re-boots the tab", async () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "ready", maxFrameBytes: 1048576 });
    await h.flushMicrotasks();
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(true);
    // Let the re-boot finish: an in-flight boot blocks a later
    // bootRpcTab on the same tab via the module-level rpcBooting set.
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    }
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
  });

  // Issue #1200: the ready frame is the process's exclude-capability evidence;
  // boot's dispose/recreate must carry it, and a fresh ready without the field
  // must clear a value from the previous process.
  it("records supportsBashExcludeFromContext from the ready frame across boot", async () => {
    const finishBoot = async (): Promise<void> => {
      for (let wave = 0; wave < 4; wave++) {
        await h.flushMicrotasks();
        for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
      }
    };
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "ready", maxFrameBytes: 1048576, supportsBashExcludeFromContext: true });
    await h.flushMicrotasks();
    await finishBoot();
    expect(peekTabRuntime(h.TAB)!.supportsBashExcludeFromContext).toBe(true);

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "ready", maxFrameBytes: 1048576 });
    await h.flushMicrotasks();
    await finishBoot();
    expect(peekTabRuntime(h.TAB)!.supportsBashExcludeFromContext).toBe(false);
  });

  it("boots an early ready frame before its renderer runtime exists", async () => {
    const earlyTab = "early-ready-tab";
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({ state: h.backendState, rpc: {} });

    h.useStore
      .getState()
      .handleRpcFrame(earlyTab, { type: "ready", maxFrameBytes: 1048576 });
    await h.flushMicrotasks();

    expect(h.useStore.getState().rpc[earlyTab]).toBeDefined();
    expect(
      h.sent.some(
        (entry) => entry.tabId === earlyTab && entry.cmd.type === "get_state",
      ),
    ).toBe(true);
  });

  it("clears stale exited and hibernated entries when a ready frame boots the tab", async () => {
    h.useStore.setState({
      exited: { [h.TAB]: 0 },
      hibernated: { [h.TAB]: true },
    });

    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "ready", maxFrameBytes: 1048576 });
    await h.flushMicrotasks();

    expect(h.useStore.getState().exited[h.TAB]).toBeUndefined();
    expect(h.useStore.getState().hibernated[h.TAB]).toBeUndefined();
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    }
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
  });
});

describe("late-ack command classification (issue #335)", () => {
  it("classifies commands omp awaits before its ack as late-ack", () => {
    // omp awaits these handlers before acking: a model call, a provider
    // refresh, a turn unwind, file/network work, or a UI round-trip.
    for (const type of [
      "compact",
      "handoff",
      "abort",
      "abort_and_prompt",
      "abort_and_restore_queue",
      "export_html",
      "login",
      "new_session",
      "switch_session",
      "branch",
      "fork",
      "set_model",
      "cycle_model",
      "get_available_models",
      "bash",
    ]) {
      expect(h.isLateAckCommand({ type })).toBe(true);
    }
  });

  it("keeps commands omp answers from memory strict", () => {
    for (const type of [
      "get_state",
      "get_session_stats",
      "get_subagents",
      "get_messages",
      "get_available_commands",
      "set_todos",
      "set_thinking_level",
      "set_steering_mode",
      "set_fast_mode",
      "goal",
      "remove_queued_message",
    ]) {
      expect(h.isLateAckCommand({ type })).toBe(false);
    }
  });

  it("splits prompt by message: slash and /skill: are late-ack, plain text is not", () => {
    // omp awaits tryRunRpcSkillCommand and the builtin slash dispatcher before
    // acking a prompt; a plain-text prompt acks immediately.
    expect(h.isLateAckCommand({ type: "prompt", message: "/skill:research go" })).toBe(true);
    expect(h.isLateAckCommand({ type: "prompt", message: "please run /skill:tdd now" })).toBe(true);
    expect(h.isLateAckCommand({ type: "prompt", message: "/usage" })).toBe(true);
    expect(h.isLateAckCommand({ type: "prompt", message: "  /compact" })).toBe(true);
    expect(h.isLateAckCommand({ type: "prompt", message: "fix the bug" })).toBe(false);
    expect(h.isLateAckCommand({ type: "prompt", message: "use http://x/y" })).toBe(false);
    expect(h.isLateAckCommand({ type: "prompt" })).toBe(false);
  });
});

describe("late-ack silence budget (issue #335)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("keeps a late-ack command pending while the process keeps emitting frames", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const promise = h.useStore.getState().rpcCommand(h.TAB, { type: "compact" });
      let settled = false;
      void promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      const cmd = h.sent.pop()!.cmd;
      await vi.advanceTimersByTimeAsync(25_000);
      // Any frame proves omp is alive and the chain is merely slow.
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      await vi.advanceTimersByTimeAsync(25_000);

      expect(settled).toBe(false);
      expect(warn).not.toHaveBeenCalled();
      expect(h.rpcCommandMachinery.snapshotPending(h.TAB).size).toBe(1);

      h.respond(h.TAB, cmd, { summary: "…" });
      await expect(promise).resolves.toMatchObject({ type: "response" });
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("fails a late-ack command once the process has been silent for a full window", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const promise = h.useStore.getState().rpcCommand(h.TAB, { type: "compact" });
      const typed = expect(promise).rejects.toMatchObject({
        name: "RpcCommandTimeoutError",
        command: "compact",
        kind: "silence",
      });
      await vi.advanceTimersByTimeAsync(10_000);
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      await vi.advanceTimersByTimeAsync(41_000);
      await typed;
      await expect(promise).rejects.toThrow(
        /stopped responding — no session activity for 30\.0s/,
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not re-arm a strict command when frames arrive", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const promise = h.useStore.getState().rpcCommand(h.TAB, { type: "get_state" });
      const typed = expect(promise).rejects.toMatchObject({
        name: "RpcCommandTimeoutError",
        command: "get_state",
        kind: "response",
      });
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      }
      await typed;
      await expect(promise).rejects.toThrow(
        'RPC command "get_state" timed out after its 30.0s response budget',
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("off-chain timeout exemption (issues #678, #715)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it.each<{ cmd: SessionCommand; data: Record<string, unknown> }>([
    { cmd: { type: "bash", command: "sleep 45" }, data: { exitCode: 0, output: "done\n" } },
    { cmd: { type: "predict_word", text: "the featu", cursor: 9 }, data: { suffix: "res" } },
  ])(
    "never fails a pending $cmd.type on silence, even while a strict command expires",
    async ({ cmd, data }) => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const offChain = h.useStore.getState().rpcCommand(h.TAB, cmd, { quiet: true });
        let offChainSettled = false;
        void offChain.then(
          () => (offChainSettled = true),
          () => (offChainSettled = true),
        );
        // The serial chain keeps its normal budget in the same tab.
        const strict = h.useStore.getState().rpcCommand(h.TAB, { type: "get_state" });
        const typed = expect(strict).rejects.toMatchObject({
          name: "RpcCommandTimeoutError",
          command: "get_state",
        });
        const offChainCmd = h.sent.find((s) => s.cmd.type === cmd.type)!.cmd;
        // A quiet tab: lastFrameAt stays stale, so the #335 re-arm would fail
        // the command at the 30 s mark without the exemption. Past 2× the
        // window it is still pending while the strict command has expired.
        await vi.advanceTimersByTimeAsync(61_000);
        await typed;
        expect(offChainSettled).toBe(false);
        expect(h.rpcCommandMachinery.snapshotPending(h.TAB).size).toBe(1);

        h.respond(h.TAB, offChainCmd, data);
        await expect(offChain).resolves.toMatchObject({ type: "response", data });
      } finally {
        warn.mockRestore();
        vi.useRealTimers();
      }
    },
  );
});

describe("pending commands are abandoned when the process goes away (issue #338)", () => {
  /**
   * Sends a loud prompt on `store`, tears its process down, then outlives the
   * budget: an orphaned wait would fire here and paint a phantom banner.
   */
  const outliveBudget = async (
    store: typeof h.useStore,
    teardown: () => void,
  ): Promise<void> => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const promise = store
        .getState()
        .rpcCommand(h.TAB, { type: "prompt", message: "do the thing" });
      const rejected = expect(promise).rejects.toMatchObject({
        name: "RpcCommandAbandonedError",
        command: "prompt",
      });
      teardown();
      await rejected;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(store.getState().rpc[h.TAB]?.failure).toBeUndefined();
      expect(store.getState().rpc[h.TAB]?.busy).toBe(false);
      expect(warn).not.toHaveBeenCalledWith(
        "[rpc] command timeout",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
    }
  };

  /** init latches per module evaluation, so a listener capture needs a fresh one. */
  const freshStoreWithListeners = async (): Promise<{
    store: typeof h.useStore;
    exit: (tabId: string, code: number) => void;
    hibernate: (tabId: string) => void;
  }> => {
    vi.resetModules();
    const { useStore: fresh } = await import("../../store");
    fresh.setState({ rpc: { [h.TAB]: rpcTabState() } });
    const init = fresh.getState().init();
    const exit = h.mockBackend.onPtyExit.mock.calls.at(-1)![0] as (
      tabId: string,
      code: number,
    ) => void;
    const hibernate = h.mockBackend.onSessionHibernated.mock.calls.at(-1)![0] as (
      tabId: string,
    ) => void;
    await init;
    return { store: fresh, exit, hibernate };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops the wait on process exit with no banner", async () => {
    const { store, exit } = await freshStoreWithListeners();
    await outliveBudget(store, () => exit(h.TAB, 1));
  });

  it("drops the wait on hibernation with no banner", async () => {
    const { store, hibernate } = await freshStoreWithListeners();
    await outliveBudget(store, () => hibernate(h.TAB));
  });

  it("drops the wait when a relaunched process boots", async () => {
    // prepareRpcRelaunch runs while the old process is still alive (the
    // advisor drain depends on that); the wait dies when the fresh process
    // announces itself and boots.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      h.backendState = h.stateWithRecord(null);
      h.useStore.setState({ state: h.backendState });
      const promise = h.useStore
        .getState()
        .rpcCommand(h.TAB, { type: "prompt", message: "do the thing" });
      const rejected = expect(promise).rejects.toMatchObject({
        name: "RpcCommandAbandonedError",
        command: "prompt",
      });
      h.sent.splice(0);
      await h.driveBoot(h.TAB);
      await rejected;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
      expect(h.useStore.getState().rpc[h.TAB]!.failure).toBeUndefined();
      expect(warn).not.toHaveBeenCalledWith(
        "[rpc] command timeout",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
describe("auto-titling dispatch (issue #788)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
    });
    h.sent.length = 0;
  });

  /** Acknowledges every command sent so far without draining the log:
   *  the wire order stays observable for the send-order assertions. */
  const ackAll = async (data: unknown = {}): Promise<void> => {
    const acked = new Set<Record<string, unknown>>();
    for (let wave = 0; wave < 4; wave++) {
      await h.flushMicrotasks();
      for (const { tabId, cmd } of h.sent) {
        if (acked.has(cmd)) continue;
        acked.add(cmd);
        h.respond(tabId, cmd, data);
      }
    }
  };

  /** The human-send path: send a substantive first prompt, ack succeeds,
   *  then let the reducer see the user message's `message_start` — the
   *  frame at which omp's history holds it and the shot goes out. */
  const sendFirstPrompt = async (message = "Refactor the auth module"): Promise<void> => {
    const sent = h.useStore.getState().sendPrompt(h.TAB, message);
    await ackAll();
    await expect(sent).resolves.toBe(true);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "message_start", message: { role: "user" } });
    await h.flushMicrotasks();
  };

  const renames = (): Array<Record<string, unknown>> =>
    h.sent.filter(
      (s) =>
        s.cmd.type === "set_session_name" ||
        (s.cmd.type === "prompt" && String(s.cmd.message).startsWith("/rename")),
    );

  it("arms a substantive first prompt without dispatching at arm time", () => {
    // The arm alone spends nothing: the dispatch rides the turn's user
    // `message_start`, the frame that proves omp admitted the message.
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Refactor the auth module",
    );
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
    expect(h.sent).toHaveLength(0);
  });

  it("titles at the user message commit, before the first turn ends", async () => {
    // issue #795: the ack alone must NOT dispatch — omp's digest reads
    // `session.messages`, which only holds the prompt from the user
    // `message_start` frame. The reducer fires the shot there.
    const sent = h.useStore.getState().sendPrompt(h.TAB, "Refactor the auth module");
    await ackAll();
    await expect(sent).resolves.toBe(true);
    expect(renames()).toHaveLength(0);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "message_start", message: { role: "user" } });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
    const mark = h.sent.length;

    // The first untitled agent_end is now the retry rung, not the trigger:
    // the attempt stays parked inside the floor, and nothing re-dispatches.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
    expect(h.sent.slice(mark).filter((s) => renames().includes(s.cmd))).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt!.n).toBe(1);

    // A declined early generation re-dispatches past the floor (issue #791).
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        [h.TAB]: {
          ...h.useStore.getState().rpc[h.TAB]!,
          titleAttempt: { at: Date.now() - 20_000, n: 1 },
        },
      },
    });
    const beforeRetry = h.sent.length;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(
      h.sent.slice(beforeRetry).filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 2 });
  });

  it("fires the one shot from a failed prompt ack at the armed turn end", async () => {
    // A rejected ack returns null: the arm stays live and the unchanged
    // agent_end first-shot branch remains the safety net.
    const sent = h.useStore.getState().sendPrompt(h.TAB, "Refactor the auth module");
    await h.flushMicrotasks();
    const promptFrame = h.sent.find((s) => s.cmd.type === "prompt")!;
    h.respond(h.TAB, promptFrame.cmd, "prompt rejected", false);
    await expect(sent).resolves.toBe(false);
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Refactor the auth module",
    );
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
  });

  it("clears the attempt at the first agent_end when the early shot titled", async () => {
    await sendFirstPrompt();
    const mark = h.sent.length;
    // The watcher hydrated the prompt-derived title: the first turn end
    // clears the attempt and spends nothing further (title ASAP is done).
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Auth module refactor";
    h.backendState = titled;
    h.useStore.setState({ state: titled });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(h.sent.slice(mark).filter((s) => renames().includes(s.cmd))).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
  });

  it("dispatches one shot for two prompts in quick succession", async () => {
    // The second commit's dispatch call is a no-op: the first consumed
    // the arm and latched the session.
    await sendFirstPrompt("Fix the login redirect");
    expect(renames()).toHaveLength(1);
    h.sent.length = 0;
    const second = h.useStore.getState().sendPrompt(h.TAB, "Actually, fix logout too");
    await ackAll();
    await expect(second).resolves.toBe(true);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "message_start", message: { role: "user" } });
    await h.flushMicrotasks();
    expect(
      h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
  });

  it("stops after the final attempt, clears the attempt, and appends the give-up notice", async () => {
    // issue #859: an exhausted untitled ladder must say so and point at
    // the modelRoles title chain, not stop silently.
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        [h.TAB]: {
          ...h.useStore.getState().rpc[h.TAB]!,
          titleAttempt: { at: Date.now() - 20_000, n: 4 },
        },
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
    const notices = h.useStore
      .getState()
      .rpc[h.TAB]!.items.filter((i): i is NoticeItem => i.kind === "notice" && i.level === "warn");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("auto-title gave up after 4 attempts");
    expect(notices[0]!.text).toContain("Model roles");
  });

  it("notices the give-up exactly once — later turn ends stay silent", async () => {
    // The cleared attempt stops the reducer from pushing the rename effect,
    // so no second notice and no further dispatch can fire (issue #859).
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        [h.TAB]: {
          ...h.useStore.getState().rpc[h.TAB]!,
          titleAttempt: { at: Date.now() - 20_000, n: 4 },
        },
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.filter((i) => i.kind === "notice" && i.level === "warn"),
    ).toHaveLength(1);
  });

  it("never notices the give-up when the record titled by exhaustion time", async () => {
    // A title hydrated late (watcher) clears the attempt silently: the
    // titled branch runs before the exhaustion branch (issue #859).
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Auth module refactor";
    h.backendState = titled;
    h.useStore.setState({
      state: titled,
      rpc: {
        ...h.useStore.getState().rpc,
        [h.TAB]: {
          ...h.useStore.getState().rpc[h.TAB]!,
          titleAttempt: { at: Date.now() - 20_000, n: 4 },
        },
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.filter((i) => i.kind === "notice"),
    ).toHaveLength(0);
  });

  it("clears the attempt once the record's title lands", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).not.toBeNull();

    // The watcher hydrated a title (auto or via the manual retitle): the next
    // turn end clears the attempt, whichever path produced the name.
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Auth module refactor";
    h.backendState = titled;
    h.useStore.setState({ state: titled });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
  });

  it("latches without dispatching when the record is already titled at the armed turn end", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    // A manual rename or a prior generation lands between arm and turn end:
    // dispatching would spend a model call on a name omp then refuses.
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Named mid-flight";
    h.backendState = titled;
    h.useStore.setState({ state: titled });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
  });

  it("defers on a greeting: neither the shot nor the deferral spends early, and the next real prompt still titles", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
    // The decline holds an assistant-context deferral (issue #1090), not an arm.
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toEqual({ words: 0 });

    // agent_end on the greeting turn must not spend the one shot.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);

    h.useStore
      .getState()
      .setInitialPrompt(h.TAB, "Add pagination to the sessions list");
    // A substantive arm owns the one shot: the deferral retires with it.
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toBeUndefined();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(
      h.sent.find(
        (s) => s.cmd.type === "prompt" && s.cmd.message === "/rename",
      ),
    ).toBeTruthy();
  });

  it("keeps the first substantive prompt's latch against a second prompt", () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Fix the login redirect");
    h.useStore.getState().setInitialPrompt(h.TAB, "Actually, fix logout too");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Fix the login redirect",
    );
  });

  it("never titles a session that already has a user-visible name", async () => {
    const base = h.stateWithRecord("sess-1");
    h.backendState = {
      ...base,
      projects: [
        {
          ...base.projects[0]!,
          sessions: [
            { ...base.projects[0]!.sessions[0]!, title: "My Named Session" },
          ],
        },
      ],
    };
    h.useStore.setState({ state: h.backendState });

    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");

    // Latched closed at prompt time: a resumed/named session's title is
    // final, and no later prompt can reopen the shot.
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
  });

  it("titles a session whose record is still the 'New session' placeholder", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Create a login page with OAuth");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(
      h.sent.find((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toBeTruthy();
  });

  it("does not fire after a manual rename cleared the latch source", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Refactor the auth module");
    const manual = h.useStore.getState().renameSessionTo(h.TAB, "My name");
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    await manual;

    // The user's name is final: renameSessionTo cleared initialPrompt and
    // latched hasRenamed, and it retired any auto-title retry budget.
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    // The user's name is final: renameSessionTo cleared initialPrompt and
    // latched hasRenamed, so agent_end is a no-op.
    expect(renames()).toHaveLength(0);
  });

  it("titles a plan-seeded implementation session from the plan, not /rename", async () => {
    // The first prompt is the constant seed sentence plus the whole plan
    // body; the record already names what the session is: the plan title.
    const seeded = structuredClone(h.stateWithRecord("sess-1"));
    seeded.projects[0]!.sessions[0]!.planImplementationSource = {
      sourceTabId: "plan-tab",
      planTitle: "Ship dark mode",
      planFilePath: "local://plan.html",
    };
    h.backendState = seeded;
    h.useStore.setState({ state: seeded });
    h.useStore
      .getState()
      .setInitialPrompt(h.TAB, "ultrathink. A plan was approved. Implement it now.");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();

    const rename = h.sent.find((s) => s.cmd.type === "set_session_name");
    expect(rename!.cmd.name).toBe("Ship dark mode");
    expect(
      h.sent.find((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toBeUndefined();
  });

  it("retries a failed plan-title send at a later turn end", async () => {
    // The plan-title branch records its attempt like any other: a rejected
    // `set_session_name` must not strand the session untitled.
    const seeded = structuredClone(h.stateWithRecord("sess-1"));
    seeded.projects[0]!.sessions[0]!.planImplementationSource = {
      sourceTabId: "plan-tab",
      planTitle: "Ship dark mode",
      planFilePath: "local://plan.html",
    };
    h.backendState = seeded;
    h.useStore.setState({ state: seeded });
    h.useStore
      .getState()
      .setInitialPrompt(h.TAB, "ultrathink. A plan was approved. Implement it now.");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    const send = h.sent.find((s) => s.cmd.type === "set_session_name");
    expect(send).toBeTruthy();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.respond(h.TAB, send!.cmd, "gone", false);
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
    warn.mockRestore();

    // Past the floor the next turn end re-sends the plan title.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        [h.TAB]: {
          ...h.useStore.getState().rpc[h.TAB]!,
          titleAttempt: { at: Date.now() - 20_000, n: 1 },
        },
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(h.sent.find((s) => s.cmd.type === "set_session_name")!.cmd).toMatchObject({
      name: "Ship dark mode",
    });
  });

  it("settles without a latch release when the dispatch fails", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Add a new API endpoint");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, "gone", false);
    await h.flushMicrotasks();

    // A failed send parks the attempt (n 1): the floor keeps the immediate
    // second turn end from double-dispatching; a floor-elapsed turn end
    // re-dispatches (covered by the plan-title retry test, issue #791).
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    warn.mockRestore();
  });
});

describe("assistant-context Auto-title deferral (issue #1090)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
    });
    h.sent.length = 0;
    // Fake-main default: this renderer alone exists, so every claim is free.
    // The cross-renderer suite below swaps in a one-winner slot.
    h.mockBackend.claimFirstTitle.mockImplementation(async () => true);
  });

  const renames = (): Array<Record<string, unknown>> =>
    h.sent.filter(
      (s) => s.cmd.type === "prompt" && String(s.cmd.message) === "/rename",
    );

  /** `n` whitespace-separated words — digest-visible filler for counting. */
  const words = (n: number): string =>
    Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

  const assistantEnd = (content: unknown, stopReason?: string): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_end",
      message: { role: "assistant", content, ...(stopReason ? { stopReason } : {}) },
    });
  };

  const deferredWords = (): number | undefined =>
    peekTabRuntime(h.TAB)?.deferredTitle?.words;

  it("titles from meaningful assistant context without another human prompt", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");

    // Below the threshold: thinking alone doesn't fire yet (it does count).
    assistantEnd([{ type: "thinking", thinking: words(20) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(deferredWords()).toBe(20);

    // A turn end mid-deferral spends nothing: no arm, no attempt.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();

    // Crossing the threshold on reply text spends the one deferred shot.
    assistantEnd([{ type: "text", text: words(21) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toBeUndefined();

    // One shot per session: later context can't spend a second deferral, and
    // the parked attempt inside its floor re-dispatches nothing.
    assistantEnd([{ type: "text", text: words(60) }]);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
  });

  it("accumulates across turns and counts an aborted or errored tail as nothing", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "42");

    for (const stopReason of ["aborted", "error"]) {
      assistantEnd([{ type: "text", text: words(50) }], stopReason);
      await h.flushMicrotasks();
      expect(deferredWords()).toBe(0);
    }
    expect(renames()).toHaveLength(0);

    assistantEnd([{ type: "thinking", thinking: words(30) }]);
    await h.flushMicrotasks();
    expect(deferredWords()).toBe(30);
    expect(renames()).toHaveLength(0);

    assistantEnd([{ type: "text", text: words(12) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
  });

  it("a greeting answered with a greeting stays unnamed, with no unbounded attempts", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    for (let turn = 0; turn < 3; turn++) {
      assistantEnd([{ type: "text", text: "Hey! What can I help you with today?" }]);
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      await h.flushMicrotasks();
    }
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
    // The deferral lingers, counting, for a later substantive prompt or context.
    expect(deferredWords()).toBeGreaterThan(0);
  });

  it("a second declined prompt keeps the counted context", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    assistantEnd([{ type: "thinking", thinking: words(20) }]);
    await h.flushMicrotasks();
    expect(deferredWords()).toBe(20);

    h.useStore.getState().setInitialPrompt(h.TAB, "okay thanks");
    expect(deferredWords()).toBe(20);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();

    assistantEnd([{ type: "thinking", thinking: words(20) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(1);
  });

  it("a manual rename during the deferral retires it", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    assistantEnd([{ type: "thinking", thinking: words(10) }]);
    await h.flushMicrotasks();
    expect(deferredWords()).toBe(10);

    const manual = h.useStore.getState().renameSessionTo(h.TAB, "My name");
    for (const { tabId, cmd } of h.sent.splice(0)) h.respond(tabId, cmd, {});
    await manual;
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toBeUndefined();

    assistantEnd([{ type: "text", text: words(60) }]);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
  });

  it("costs a title that landed mid-deferral nothing and just latches", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    // A watcher-hydrated (or manual) title lands between decline and context.
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Named mid-flight";
    h.backendState = titled;
    h.useStore.setState({ state: titled });

    assistantEnd([{ type: "thinking", thinking: words(60) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toBeNull();
  });

  it("a renderer that never sent the declined prompt never spends the deferral", async () => {
    // The deferral is the sender's renderer-local state; a second renderer
    // viewing the same tab holds no deferral, so its assistant `message_end`
    // reductions dispatch nothing (the #803 live-voice dedupe shape).
    assistantEnd([{ type: "text", text: words(60) }]);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(peekTabRuntime(h.TAB)?.deferredTitle).toBeUndefined();
  });

  it("never defers for a resumed or user-named session", async () => {
    const named = structuredClone(h.backendState);
    named.projects[0]!.sessions[0]!.title = "My Named Session";
    h.backendState = named;
    h.useStore.setState({ state: named });

    h.useStore.getState().setInitialPrompt(h.TAB, "hi!");
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    // The named-record gate returns before any runtime slot is taken.
    expect(peekTabRuntime(h.TAB)?.deferredTitle).toBeUndefined();

    assistantEnd([{ type: "text", text: words(60) }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
  });

  // The multi-renderer guarantee is main's one atomic per-tab claim, not the
  // local flag: two independent store evaluations (two renderers of the same
  // tab) share one fake backend, and that fake holds the slot exactly as
  // `SessionManager.claimFirstTitle` does. Both orderings matter — the
  // deferred context reaching the arbiter first and the substantive early arm
  // reaching it first must each end with exactly one `/rename`.
  describe("cross-renderer first-title arbitration (issue #1090)", () => {
    /** The fake main's slot: the first claim takes it, every later one loses. */
    const slot = new Set<string>();

    /** Fresh store module evaluation = fresh renderer; the runtime peek is
     *  the same evaluation's, so each renderer owns its own deferral state. */
    const freshRenderer = async (): Promise<{
      store: typeof h.useStore;
      deferredWords: () => number | undefined;
    }> => {
      // Dynamic import is the module-boundary test itself: a second renderer
      // IS a second store/shared-module evaluation (same convention as the
      // #811 suite in store.test.ts) — a static import would peek the first
      // renderer's runtime map and collapse the two into one.
      vi.resetModules();
      const { useStore: fresh } = await import("../../store");
      const { peekTabRuntime: peek } = await import("./shared");
      await fresh.getState().init();
      h.sent.length = 0;
      fresh.setState({
        state: h.backendState,
        rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
      });
      return { store: fresh, deferredWords: () => peek(h.TAB)?.deferredTitle?.words };
    };

    const assistantEnd = (store: typeof h.useStore, text: string): void => {
      store.getState().handleRpcFrame(h.TAB, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    };
    const wordy = (n: number): string =>
      Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
    const renames = (): Array<Record<string, unknown>> =>
      h.sent.filter(
        (s) => s.cmd.type === "prompt" && String(s.cmd.message) === "/rename",
      );
    const userCommit = (store: typeof h.useStore): void => {
      store.getState().handleRpcFrame(h.TAB, {
        type: "message_start",
        message: { role: "user" },
      });
    };

    beforeEach(() => {
      slot.clear();
      h.backendState = h.stateWithRecord("sess-1");
      h.sent.length = 0;
      // Fake main porting `SessionManager.claimFirstTitle`'s semantics: a
      // titled record (hydrated from any window's typed name) refuses, then
      // the one-winner slot decides. Stale/native checks are the real arbiter's
      // own (covered in session-manager.test.ts); here every tab is native.
      h.mockBackend.claimFirstTitle.mockImplementation(async (tabId: string) => {
        const record = h.backendState.projects[0]?.sessions.find((s) => s.tabId === tabId);
        const title = record?.title.trim();
        if (title !== undefined && title !== "" && title.toLowerCase() !== "new session")
          return false;
        if (slot.has(tabId)) return false;
        slot.add(tabId);
        return true;
      });
    });

    afterEach(() => {
      // Leave the shared mock in the grant-by-default shape for suites that
      // run after this one and hold no slot.
      h.mockBackend.claimFirstTitle.mockImplementation(async () => true);
    });

    /** Settle every send recorded so far against one renderer's machinery. */
    const settleAgainst = async (renderer: {
      store: typeof h.useStore;
    }): Promise<void> => {
      for (let wave = 0; wave < 3; wave++) {
        await h.flushMicrotasks();
        for (const { tabId, cmd } of h.sent) {
          renderer.store.getState().handleRpcFrame(tabId, {
            type: "response",
            id: cmd.id,
            command: cmd.type,
            success: true,
            data: {},
          });
        }
      }
    };

    it("early-arm-first: B's substantive commit wins the claim; A's deferred fire retires denied", async () => {
      const a = await freshRenderer();
      const b = await freshRenderer();

      // A sent the declined low-signal first prompt; B then sends the
      // substantive one. B's user commit fires the first claim, so B's early
      // route (issue #795 timing) wins the shot at the arbiter.
      a.store.getState().setInitialPrompt(h.TAB, "hi!");
      expect(a.deferredWords()).toBe(0);
      b.store.getState().setInitialPrompt(h.TAB, "Add pagination to the sessions list");
      for (const r of [a, b]) userCommit(r.store);
      await h.flushMicrotasks();
      expect(renames()).toHaveLength(1);

      // The assistant reply now crosses A's threshold: A's deferred fire
      // races the same claim, is denied by B's ownership, and retires.
      for (const r of [a, b]) {
        assistantEnd(r.store, wordy(60));
        await h.flushMicrotasks();
      }
      expect(renames()).toHaveLength(1);
      expect(a.deferredWords()).toBeUndefined();
      expect(a.store.getState().rpc[h.TAB]!.titleAttempt).toBeNull();

      // B's declined generation keeps its ladder; a later turn end past the
      // floor re-dispatches from B alone — retries ride `dispatchTitle` under
      // the winner's ownership, never a second claim.
      b.store.setState({
        rpc: {
          ...b.store.getState().rpc,
          [h.TAB]: {
            ...b.store.getState().rpc[h.TAB]!,
            titleAttempt: { at: Date.now() - 20_000, n: 1 },
          },
        },
      });
      for (const r of [a, b]) {
        r.store.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
        await h.flushMicrotasks();
      }
      expect(renames()).toHaveLength(2);
      expect(a.store.getState().rpc[h.TAB]!.titleAttempt).toBeNull();

      // Settle every dispatch through its own sender's machinery.
      await settleAgainst(b);
      await settleAgainst(a);
    });

    it("deferred-first: A wins the claim from assistant context; B's later early route retires denied", async () => {
      const a = await freshRenderer();
      const b = await freshRenderer();

      // The parent's counterexample ordering: A's deferred fire claims FIRST —
      // before B's substantive prompt ever reaches its commit.
      a.store.getState().setInitialPrompt(h.TAB, "hi!");
      assistantEnd(a.store, wordy(60));
      // No flush between the claim dispatch and B's arm + commit: A's claim
      // call is already at the arbiter when B's early route races it.
      b.store.getState().setInitialPrompt(h.TAB, "Add pagination to the sessions list");
      userCommit(b.store);
      await h.flushMicrotasks();

      // Exactly one `/rename` — A's deferred shot. B's denied early route
      // latches its own copy closed with no attempt and dispatches nothing.
      expect(renames()).toHaveLength(1);
      expect(a.store.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
      expect(a.store.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });
      expect(b.store.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
      expect(b.store.getState().rpc[h.TAB]!.titleAttempt).toBeNull();

      // A owns the ladder: a declined first generation re-dispatches from A's
      // turn ends only, past the floor — B adds nothing.
      h.sent.length = 0;
      a.store.setState({
        rpc: {
          ...a.store.getState().rpc,
          [h.TAB]: {
            ...a.store.getState().rpc[h.TAB]!,
            titleAttempt: { at: Date.now() - 20_000, n: 1 },
          },
        },
      });
      for (const r of [a, b]) {
        r.store.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
        await h.flushMicrotasks();
      }
      expect(renames()).toHaveLength(1);
      await settleAgainst(a);
    });

    it("two renderers holding deferrals spend exactly one deferred shot through the shared claim", async () => {
      const a = await freshRenderer();
      const b = await freshRenderer();

      // Each renderer sent a declined prompt (e.g. a re-open second client):
      // both hold local deferrals — the local flag alone cannot dedupe these.
      a.store.getState().setInitialPrompt(h.TAB, "hi!");
      b.store.getState().setInitialPrompt(h.TAB, "hello");

      for (const r of [a, b]) {
        assistantEnd(r.store, wordy(60));
        await h.flushMicrotasks();
      }
      expect(renames()).toHaveLength(1);

      // Both copies latch closed — neither fires again — but only the winner
      // owns the attempt and therefore the bounded retry ladder. The loser
      // retires with no attempt, no notice, and no second dispatch.
      expect([a, b].every((r) => r.store.getState().rpc[h.TAB]!.hasRenamed)).toBe(true);
      const owned = [a, b].filter(
        (r) => r.store.getState().rpc[h.TAB]?.titleAttempt?.n === 1,
      );
      const denied = [a, b].filter(
        (r) => r.store.getState().rpc[h.TAB]!.titleAttempt === null,
      );
      expect(owned).toHaveLength(1);
      expect(denied).toHaveLength(1);
      expect(denied[0]!.deferredWords()).toBeUndefined();

      // The loser's later turn ends add nothing: only the owner re-dispatches.
      owned[0]!.store.setState({
        rpc: {
          ...owned[0]!.store.getState().rpc,
          [h.TAB]: {
            ...owned[0]!.store.getState().rpc[h.TAB]!,
            titleAttempt: { at: Date.now() - 20_000, n: 1 },
          },
        },
      });
      for (const r of [a, b]) {
        r.store.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
        await h.flushMicrotasks();
      }
      expect(renames()).toHaveLength(2);
    });

    it("a manual rename in any renderer retires other renderers' deferrals", async () => {
      const a = await freshRenderer();
      const b = await freshRenderer();
      a.store.getState().setInitialPrompt(h.TAB, "hi!");
      b.store.getState().setInitialPrompt(h.TAB, "hello");

      const manual = b.store.getState().renameSessionTo(h.TAB, "My name");
      // The pending command lives in B's own machinery copy: only B's frames
      // can settle it (h.respond would drive the first renderer's).
      await settleAgainst(b);
      await manual;

      // The watcher hydrates the typed name into every renderer's state, as
      // the real app does from the session file.
      const titled = structuredClone(h.backendState);
      titled.projects[0]!.sessions[0]!.title = "My name";
      h.backendState = titled;
      a.store.setState({ state: titled });

      assistantEnd(a.store, wordy(60));
      await h.flushMicrotasks();
      expect(renames()).toHaveLength(0);
      expect(a.deferredWords()).toBeUndefined();
    });
  });
});

describe("replan auto-title refresh (issue #804)", () => {
  beforeEach(() => {
    h.mockBackend.setSessionAutoTitled.mockClear();
  });

  /** A settled, titled, omp-ui-generated session: every gate open. */
  const seedAutoTitled = (patch?: {
    title?: string;
    autoTitled?: boolean;
    rpc?: Partial<RpcTabState>;
  }): void => {
    const base = h.stateWithRecord("sess-1");
    const state = structuredClone(base);
    const record = state.projects[0]!.sessions[0]!;
    record.title = patch?.title ?? "Refactor the auth module";
    record.autoTitled = patch?.autoTitled ?? true;
    h.backendState = state;
    h.useStore.setState({
      state,
      rpc: {
        [h.TAB]: rpcTabState({
          status: "ready",
          hasRenamed: true,
          ...patch?.rpc,
        }),
      },
    });
    h.sent.length = 0;
  };

  const replanFrame = (): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "tool_execution_end",
      toolName: "todo",
      isError: false,
      result: {
        content: [],
        details: { op: "init", phases: [{ title: "Ship", todos: [] }], storage: "file" },
      },
    });
  };

  const renameDispatches = () =>
    h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename");

  it("re-dispatches the quiet /rename from a todo init frame", async () => {
    seedAutoTitled();
    replanFrame();
    await h.flushMicrotasks();
    expect(renameDispatches()).toHaveLength(1);
    // The refresh rides dispatchTitle's bare branch, which re-marks the
    // title as generator output.
    expect(h.mockBackend.setSessionAutoTitled).toHaveBeenCalledWith(h.TAB, true);

    // A second replan inside the floor pays for one generator, not two.
    const mark = h.sent.length;
    replanFrame();
    await h.flushMicrotasks();
    expect(h.sent.slice(mark).filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
  });

  it("never touches a session whose title is not omp-ui-generated", async () => {
    seedAutoTitled({ autoTitled: false });
    replanFrame();
    await h.flushMicrotasks();
    expect(renameDispatches()).toHaveLength(0);
  });

  it("defers while the initial title ladder still owns the tab", async () => {
    seedAutoTitled({ rpc: { titleAttempt: { at: Date.now(), n: 1 } } });
    replanFrame();
    await h.flushMicrotasks();
    expect(renameDispatches()).toHaveLength(0);

    h.useStore.setState((s) => ({
      rpc: { [h.TAB]: { ...s.rpc[h.TAB]!, titleAttempt: null, initialPrompt: "pending" } },
    }));
    replanFrame();
    await h.flushMicrotasks();
    expect(renameDispatches()).toHaveLength(0);
  });

  it("never refreshes an untitled record", async () => {
    seedAutoTitled({ title: "New session" });
    replanFrame();
    await h.flushMicrotasks();
    expect(renameDispatches()).toHaveLength(0);
  });

  it("refreshes again once the floor has elapsed", async () => {
    vi.useFakeTimers();
    try {
      seedAutoTitled();
      replanFrame();
      await h.flushMicrotasks();
      expect(renameDispatches()).toHaveLength(1);
      const mark = h.sent.length;
      replanFrame();
      await h.flushMicrotasks();
      // Inside the floor the runtime stamp dedups the burst (issue #804).
      expect(h.sent.slice(mark).filter((s) => s.cmd.type === "prompt")).toHaveLength(0);

      // Past the floor the next replan pays for a generator again.
      vi.advanceTimersByTime(20_000);
      replanFrame();
      await h.flushMicrotasks();
      expect(h.sent.slice(mark).filter((s) => s.cmd.message === "/rename")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("live voice Auto-title (issue #803)", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      activeTabId: h.TAB,
      rpc: {
        [h.TAB]: rpcTabState({
          status: "running",
          capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
        }),
      },
    });
    h.sent.length = 0;
  });

  /** Starts live voice the way the composer does: dispatch `live_start`,
   *  ack it, and leave the log empty so the rename assertions below see
   *  only the frames the case feeds. */
  const startLive = async (): Promise<void> => {
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const cmd = h.sent.find((s) => s.cmd.type === "live_connect")!.cmd;
    h.respond(h.TAB, cmd, {});
    await starting;
    h.sent.length = 0;
  };

  /** omp's live voice request arrives as a `live-delegation` custom
   *  message, never a user prompt (issue #803). */
  const delegate = (text: string): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: {
        role: "custom",
        customType: "live-delegation",
        display: true,
        attribution: "agent",
        content: text,
      },
    });
  };

  const assistantEnd = (content: unknown): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_end",
      message: { role: "assistant", content, stopReason: "toolUse" },
    });
  };

  const renames = (): Array<Record<string, unknown>> =>
    h.sent.filter(
      (s) =>
        s.cmd.type === "set_session_name" ||
        (s.cmd.type === "prompt" && String(s.cmd.message).startsWith("/rename")),
    );

  it("titles a voice-started session at the first readable assistant reply", async () => {
    await startLive();
    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Add a CSV export button to the reports page",
    );
    expect(renames()).toHaveLength(0);

    // Tool calls alone are invisible to omp's title digest: no shot yet.
    assistantEnd([{ type: "toolCall", name: "read", args: { path: "reports.ts" }, id: "t1" }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);

    // The first message the digest can read — thinking counts — spends it.
    assistantEnd([{ type: "thinking", thinking: "The user wants a CSV export on reports." }]);
    await h.flushMicrotasks();
    expect(
      h.sent.filter(
        (s) => s.cmd.type === "prompt" && s.cmd.message === "/rename",
      ),
    ).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]!.titleAttempt).toMatchObject({ n: 1 });

    // The turn end stays a no-op: the shot was already spent.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(
      h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === "/rename"),
    ).toHaveLength(1);
  });

  it("a renderer that did not start live voice never titles from a delegation", async () => {
    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    assistantEnd([{ type: "thinking", thinking: "The user wants a CSV export." }]);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
  });

  it("a failed live_start grants no ownership", async () => {
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const cmd = h.sent.find((s) => s.cmd.type === "live_connect")!.cmd;
    h.respond(h.TAB, cmd, "no audio input device", false);
    await starting;
    h.sent.length = 0;

    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    assistantEnd([{ type: "thinking", thinking: "The user wants a CSV export." }]);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
  });

  it("a titled session latches at the delegation", async () => {
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Reports export";
    h.backendState = titled;
    h.useStore.setState({ state: titled });
    await startLive();

    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);

    assistantEnd([{ type: "thinking", thinking: "The user wants a CSV export." }]);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
  });

  it("a greeting delegation defers to the next substantive one", async () => {
    await startLive();
    delegate("okay thanks");
    await h.flushMicrotasks();
    assistantEnd([{ type: "text", text: "Anything else I can help with?" }]);
    await h.flushMicrotasks();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);

    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    assistantEnd([{ type: "text", text: "I'll add the export button now." }]);
    await h.flushMicrotasks();
    expect(
      h.sent.filter(
        (s) => s.cmd.type === "prompt" && s.cmd.message === "/rename",
      ),
    ).toHaveLength(1);
  });

  it("falls back to the turn end", async () => {
    await startLive();
    delegate("Add a CSV export button to the reports page");
    await h.flushMicrotasks();
    assistantEnd([{ type: "toolCall", name: "read", args: { path: "reports.ts" }, id: "t1" }]);
    await h.flushMicrotasks();
    expect(renames()).toHaveLength(0);

    // No assistant message carried digest text: agent_end is the safety net.
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(
      h.sent.filter(
        (s) => s.cmd.type === "prompt" && s.cmd.message === "/rename",
      ),
    ).toHaveLength(1);
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(true);
  });
});

describe("subagent marker coalescing, buffers, and drill-down (issues #62, #63)", () => {
  const THROTTLE_TAB = `${h.TAB}-throttle`;

  beforeEach(() => {
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState(), [THROTTLE_TAB]: rpcTabState() },
    });
  });

  const heartbeat = (tabId: string, id: string, agent: string) =>
    h.useStore.getState().handleRpcFrame(tabId, {
      type: "subagent_progress",
      payload: { id, agent, progress: { status: "running" } },
    });

  const markerLabels = (tabId: string) =>
    h.useStore
      .getState()
      .rpc[tabId]!.items.filter((i) => i.kind === "marker")
      .map((i) => i.label);

  it("interleaved running heartbeats from two agents stamp exactly one marker each", () => {
    heartbeat(h.TAB, "a", "scout");
    heartbeat(h.TAB, "b", "task");
    heartbeat(h.TAB, "a", "scout");
    heartbeat(h.TAB, "b", "task");
    heartbeat(h.TAB, "a", "scout");
    expect(markerLabels(h.TAB)).toEqual([
      "subagent scout: running",
      "subagent task: running",
    ]);
  });

  it("a status change for one agent appends exactly one more marker, for that agent only", () => {
    heartbeat(h.TAB, "a", "scout");
    heartbeat(h.TAB, "b", "task");
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "subagent_lifecycle",
      payload: { id: "a", agent: "scout", status: "finished" },
    });
    heartbeat(h.TAB, "b", "task");
    expect(markerLabels(h.TAB)).toEqual([
      "subagent scout: running",
      "subagent task: running",
      "subagent scout: finished",
    ]);
  });

  it("heartbeat-driven roster refresh coalesces to one in-flight get_subagents, with a trailing call", async () => {
    vi.useFakeTimers();
    try {
      const rosterCalls = () =>
        h.sent.filter((s) => s.cmd.type === "get_subagents");
      heartbeat(THROTTLE_TAB, "a", "scout");
      expect(rosterCalls()).toHaveLength(1);
      // Frames landing mid-request only schedule the trailing call.
      heartbeat(THROTTLE_TAB, "a", "scout");
      heartbeat(THROTTLE_TAB, "b", "task");
      expect(rosterCalls()).toHaveLength(1);
      h.respond(THROTTLE_TAB, rosterCalls()[0]!.cmd, { subagents: [] });
      await h.flushMicrotasks();
      await vi.advanceTimersByTimeAsync(500);
      expect(rosterCalls()).toHaveLength(2);
      h.respond(THROTTLE_TAB, rosterCalls()[1]!.cmd, { subagents: [] });
      await h.flushMicrotasks();
      await vi.advanceTimersByTimeAsync(2000);
      expect(rosterCalls()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("event frames append to the per-agent buffer with dedupe and a 500-item cap", () => {
    const text = (t: string) =>
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "subagent_event",
        payload: { id: "a", text: t },
      });
    text("hello");
    text("hello");
    expect(h.useStore.getState().rpc[h.TAB]!.subagentItems?.a).toHaveLength(1);
    for (let i = 0; i < 505; i++) text(`note ${i}`);
    const buffer = h.useStore.getState().rpc[h.TAB]!.subagentItems!.a!;
    expect(buffer).toHaveLength(500);
    expect(buffer.at(-1)).toMatchObject({ text: "note 504" });
  });

  it("opening a detail escalates the subscription to events; closing drops back, without redundant sends", async () => {
    const levels = () =>
      h.sent
        .filter((s) => s.cmd.type === "set_subagent_subscription")
        .map((s) => s.cmd.level);
    h.useStore.getState().openSubagent(h.TAB, "a");
    expect(h.useStore.getState().rpc[h.TAB]!.selectedSubagent).toBe("a");
    h.useStore.getState().openSubagent(h.TAB, "a");
    expect(levels()).toEqual(["events"]);
    h.respond(h.TAB, h.sent[0]!.cmd, {});
    await h.flushMicrotasks();
    h.useStore.getState().closeSubagent(h.TAB);
    h.useStore.getState().closeSubagent(h.TAB);
    expect(levels()).toEqual(["events", "progress"]);
    expect(h.useStore.getState().rpc[h.TAB]!.selectedSubagent).toBeNull();
  });

  it("a ready-frame re-boot sends progress, then re-escalates while a detail is open", async () => {
    // A dedicated tab id: an earlier suite leaves TAB's boot latch held, and
    // rpcBooting short-circuits a second bootRpcTab for the same tab.
    const REBOOT_TAB = `${h.TAB}-reboot`;
    h.backendState = h.stateWithRecord(null);
    h.useStore.setState({
      state: h.backendState,
      rpc: {
        [REBOOT_TAB]: rpcTabState({
          selectedSubagent: "a",
          subagentAckLevel: "events",
        }),
      },
    });
    const levels: unknown[] = [];
    const boot = h.useStore.getState().bootRpcTab(REBOOT_TAB);
    for (let wave = 0; wave < 6; wave++) {
      await h.flushMicrotasks();
      for (const { cmd } of h.sent.splice(0)) {
        if (cmd.type === "set_subagent_subscription") levels.push(cmd.level);
        h.respond(REBOOT_TAB, cmd, {});
      }
    }
    await boot;
    expect(levels).toEqual(["progress", "events"]);
    expect(h.useStore.getState().rpc[REBOOT_TAB]!.selectedSubagent).toBe("a");
    expect(h.useStore.getState().rpc[REBOOT_TAB]!.subagentAckLevel).toBe("events");
  });

  it("openSubagent backfills the run's history from its transcript file", async () => {
    h.useStore.getState().openSubagent(h.TAB, "s1");
    expect(h.useStore.getState().rpc[h.TAB]!.selectedSubagent).toBe("s1");
    await h.flushMicrotasks();
    const cmds = h.sent.splice(0);
    const levels = cmds.filter((c) => c.cmd.type === "set_subagent_subscription");
    expect(levels.map((c) => c.cmd.level)).toEqual(["events"]);
    const backfill = cmds.find((c) => c.cmd.type === "get_subagent_messages");
    expect(backfill?.cmd.subagentId).toBe("s1");
    h.respond(h.TAB, backfill!.cmd, {
      sessionFile: "/x/s1.jsonl",
      fromByte: 0,
      nextByte: 100,
      reset: false,
      entries: [],
      messages: [
        { role: "user", content: [{ type: "text", text: "map the store" }] },
        { role: "assistant", content: [{ type: "text", text: "done" }] },
      ],
    });
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.subagentItems?.["s1"]).toEqual([
      expect.objectContaining({ kind: "user", text: "map the store" }),
      expect.objectContaining({ kind: "assistant", text: "done" }),
    ]);
  });

  it("openSubagent keeps the live buffer and raises no panel when backfill fails", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "subagent_event",
      payload: { id: "s1", text: "live line" },
    });
    const before = h.useStore.getState().rpc[h.TAB]!.subagentItems?.["s1"];
    h.useStore.getState().openSubagent(h.TAB, "s1");
    await h.flushMicrotasks();
    const backfill = h.sent.splice(0).find((c) => c.cmd.type === "get_subagent_messages");
    h.respond(h.TAB, backfill!.cmd, "Unknown subagent or session file unavailable: s1", false);
    await h.flushMicrotasks();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.subagentItems?.["s1"]).toEqual(before);
    expect(tab.failure).toBeUndefined();
  });

  it("drops a late backfill response when the selection moved on", async () => {
    h.useStore.getState().openSubagent(h.TAB, "s1");
    await h.flushMicrotasks();
    const stale = h.sent.splice(0).find((c) => c.cmd.type === "get_subagent_messages");
    h.useStore.getState().openSubagent(h.TAB, "s2");
    await h.flushMicrotasks();
    h.respond(h.TAB, stale!.cmd, {
      messages: [{ role: "user", content: [{ type: "text", text: "stale" }] }],
    });
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.subagentItems?.["s1"]).toBeUndefined();
  });

  it("re-selecting the open agent is a no-op", async () => {
    h.useStore.getState().openSubagent(h.TAB, "s1");
    await h.flushMicrotasks();
    h.sent.splice(0);
    h.useStore.getState().openSubagent(h.TAB, "s1");
    await h.flushMicrotasks();
    expect(h.sent.splice(0)).toEqual([]);
  });

  it("live frames for the viewed agent grow past the retained-buffer cap; others stay capped", () => {
    h.useStore.getState().openSubagent(h.TAB, "s1");
    for (let i = 0; i < 510; i++) {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "subagent_event",
        payload: { id: "s1", text: `live ${i}` },
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "subagent_event",
        payload: { id: "s2", text: `bg ${i}` },
      });
    }
    const buffers = h.useStore.getState().rpc[h.TAB]!.subagentItems!;
    expect(buffers["s1"]).toHaveLength(510);
    expect(buffers["s2"]).toHaveLength(500);
  });
});

describe("session capability roster (issue #374)", () => {
  const roster = (
    processKey: string,
    revision: number,
    sessionId: string | null = "sess-1",
    tools: CapabilitySection<CapabilityTool> = {
      status: "unavailable",
      reason: "read-failed",
    },
  ): CapabilitySnapshot => ({
    version: 1,
    processKey,
    sessionId,
    revision,
    updatedAt: 1_700_000_000_000 + revision,
    ompVersion: "18.0.4",
    skillCommandsEnabled: true,
    skills: {
      status: "available",
      items: [
        {
          name: `${processKey}-${revision}`,
          description: "a skill",
          descriptionTruncated: false,
          filePath: `/skills/${processKey}-${revision}/SKILL.md`,
          source: "project",
          scope: "project",
          hidden: false,
        },
      ],
    },
    // Tool control is on so a mutation may bind to this roster; the roster's
    // own membership stays unread until a case supplies it (#379).
    magicKeywords: { status: "unavailable", reason: "missing-api" },
    mcpResources: { status: "unavailable", reason: "missing-api" },
    toolControl: "available",
    toolMutation: null,
    overrideMutation: null,
    tools,
  });

  /** The bridge's own publication channel: a setStatus frame. */
  const publish = (snapshot: CapabilitySnapshot): void =>
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "capabilities",
      method: "setStatus",
      statusKey: CAPABILITIES_STATUS_KEY,
      statusText: JSON.stringify(snapshot),
    });

  const tab = () => h.useStore.getState().rpc[h.TAB]!;

  it("takes one optional roster read while booting", async () => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({ state: h.backendState });
    h.mockBackend.getSessionCapabilities.mockResolvedValueOnce({
      status: "available",
      snapshot: roster("proc-boot", 1),
    });
    await h.driveBoot(h.TAB);

    expect(h.mockBackend.getSessionCapabilities).toHaveBeenCalledWith(h.TAB);
    expect(tab().capabilities?.processKey).toBe("proc-boot");
    expect(tab().capabilitiesLoad).toBe("available");
  });

  it("lets a push that lands mid-read own the roster", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    const read = h.deferred<SessionCapabilitiesResult>();
    h.mockBackend.getSessionCapabilities.mockReturnValueOnce(read.promise);
    const refreshing = h.useStore.getState().refreshCapabilities(h.TAB);
    await h.flushMicrotasks();
    expect(tab().capabilitiesLoad).toBe("loading");

    publish(roster("proc-push", 4));
    read.resolve({ status: "available", snapshot: roster("proc-fetch", 9) });
    await refreshing;

    // The pushed snapshot survives untouched; only its load state is affirmed.
    expect(tab().capabilities?.processKey).toBe("proc-push");
    expect(tab().capabilities?.revision).toBe(4);
    expect(tab().capabilitiesLoad).toBe("available");
  });

  it("drops the roster a read carried across the process teardown", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    const read = h.deferred<SessionCapabilitiesResult>();
    h.mockBackend.getSessionCapabilities.mockReturnValueOnce(read.promise);
    const refreshing = h.useStore.getState().refreshCapabilities(h.TAB);
    await h.flushMicrotasks();

    // Process death runs the runtime teardown, which retires the roster.
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "omp_ui_error", message: "stopped" });
    read.resolve({ status: "available", snapshot: roster("proc-dead", 1) });
    await refreshing;

    expect(tab().capabilities).toBeNull();
    expect(tab().capabilitiesLoad).toBe("idle");
  });

  it("reports a failed read without touching the roster or the session", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ capabilities: roster("proc-push", 2) }) } });
    h.mockBackend.getSessionCapabilities.mockRejectedValueOnce(new Error("ipc down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await h.useStore.getState().refreshCapabilities(h.TAB);
    warn.mockRestore();

    expect(tab().capabilitiesLoad).toBe("error");
    expect(tab().capabilities?.processKey).toBe("proc-push");
    expect(tab().status).toBe("ready");
    expect(tab().failure).toBeUndefined();
  });

  it("clears the roster when the session itself has none", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ capabilities: roster("proc-old", 1) }) } });
    h.mockBackend.getSessionCapabilities.mockResolvedValueOnce({ status: "not-live" });
    await h.useStore.getState().refreshCapabilities(h.TAB);

    expect(tab().capabilities).toBeNull();
    expect(tab().capabilitiesLoad).toBe("not-live");
  });

  it("re-reads the roster when the session identity changes mid-tab", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ capabilities: roster("proc-1", 3, "sess-old") }) } });
    h.mockBackend.getSessionCapabilities.mockResolvedValueOnce({
      status: "available",
      snapshot: roster("proc-1", 4, "sess-new"),
    });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "session_info_update", sessionId: "sess-new" });
    await h.flushMicrotasks();

    expect(tab().session.sessionId).toBe("sess-new");
    expect(tab().capabilities?.sessionId).toBe("sess-new");
    expect(tab().capabilities?.revision).toBe(4);
  });
});

describe("session-local tool control (issue #379)", () => {
  const toolOf = (name: string, enabled: boolean | null): CapabilityTool => ({
    name,
    description: "",
    descriptionTruncated: false,
    source: "builtin",
    sourcePath: null,
    enabled,
    direct: enabled,
    mounted: null,
    evalBridge: null,
    mcpServerName: null,
    mcpToolName: null,
  });
  const rosterWithTools = (
    processKey: string,
    revision: number,
    items: CapabilityTool[],
    sessionId: string | null = "sess-1",
  ): CapabilitySnapshot => ({
    version: 1,
    processKey,
    sessionId,
    revision,
    updatedAt: 1_700_000_000_000 + revision,
    ompVersion: "18.1.10",
    skillCommandsEnabled: true,
    skills: { status: "unavailable", reason: "missing-api" },
    tools: { status: "available", items },
    magicKeywords: { status: "unavailable", reason: "missing-api" },
    mcpResources: { status: "unavailable", reason: "missing-api" },
    toolControl: "available",
    toolMutation: null,
    overrideMutation: null,
  });
  const withoutToolControl = (snapshot: CapabilitySnapshot): CapabilitySnapshot => ({
    ...snapshot,
    toolControl: "unsupported",
  });

  const tab = () => h.useStore.getState().rpc[h.TAB]!;
  const mount = (snapshot: CapabilitySnapshot | null): void =>
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ capabilities: snapshot, capabilitiesLoad: snapshot ? "available" : "idle" }) },
    });
  /** The bridge's own publication channel: a setStatus frame. */
  const publish = (snapshot: CapabilitySnapshot): void =>
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "capabilities",
      method: "setStatus",
      statusKey: CAPABILITIES_STATUS_KEY,
      statusText: JSON.stringify(snapshot),
    });
  const toolItems = (): CapabilityTool[] => {
    const section = tab().capabilities?.tools;
    return section !== undefined && section.status === "available"
      ? section.items
      : [];
  };
  const membership = (name: string): boolean | null | undefined =>
    toolItems().find((item) => item.name === name)?.enabled;

  it("lets the published roster, not the reply, prove the change", async () => {
    mount(rosterWithTools("proc-1", 3, [toolOf("bash", true), toolOf("write", true)]));
    const call = h.deferred<SetSessionToolEnabledResult>();
    h.mockBackend.setSessionToolEnabled.mockReturnValueOnce(call.promise);
    const done = h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    await h.flushMicrotasks();

    // Bound to the identity the viewer was looking at, and pending only: the
    // switch still reports OMP's last confirmed state, never the requested one.
    expect(h.mockBackend.setSessionToolEnabled).toHaveBeenCalledWith(
      h.TAB,
      "proc-1",
      "sess-1",
      "write",
      false,
    );
    expect(tab().capabilitiesToolPending).toEqual({
      name: "write",
      enabled: false,
      processKey: "proc-1",
      sessionId: "sess-1",
    });
    expect(tab().capabilitiesToolFeedback).toBeNull();
    expect(membership("write")).toBe(true);

    // The completion arrives as a whole roster: whatever else OMP now reports
    // replaces what was on screen, so this also proves no row was patched.
    call.resolve({
      status: "applied",
      snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]),
    });
    expect((await done).status).toBe("applied");
    expect(tab().capabilities?.revision).toBe(4);
    expect(toolItems()).toHaveLength(1);
    expect(membership("write")).toBe(false);
    expect(tab().capabilitiesToolPending).toBeNull();
    expect(tab().capabilitiesToolFeedback).toBeNull();
  });

  it("keeps a reopening of the modal from issuing a second mutation", async () => {
    mount(rosterWithTools("proc-1", 3, [toolOf("write", true)]));
    const call = h.deferred<SetSessionToolEnabledResult>();
    h.mockBackend.setSessionToolEnabled.mockReturnValueOnce(call.promise);
    const done = h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    await h.flushMicrotasks();

    const second = await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    expect(second).toEqual({ status: "busy" });
    expect(h.mockBackend.setSessionToolEnabled).toHaveBeenCalledTimes(1);
    expect(tab().capabilitiesToolFeedback).toBeNull();

    call.resolve({ status: "applied", snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]) });
    await done;
    expect(tab().capabilitiesToolPending).toBeNull();
  });

  it("will not retarget the tab with an older applied snapshot", async () => {
    // A push owns a newer roster than the one the reply carries (#374's rule).
    mount(rosterWithTools("proc-1", 9, [toolOf("write", true)]));
    h.mockBackend.setSessionToolEnabled.mockResolvedValueOnce({
      status: "applied",
      snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]),
    });

    const result = await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    expect(result).toEqual({ status: "not-applied" });
    expect(tab().capabilities?.revision).toBe(9);
    expect(membership("write")).toBe(true);
    expect(tab().capabilitiesToolFeedback).toEqual({
      name: "write",
      enabled: false,
      status: "not-applied",
    });
    expect(tab().capabilitiesToolPending).toBeNull();
  });

  it("confirms the attempt from a roster that already carries the change", async () => {
    // The completion publishes before main replies, so the push usually wins.
    mount(rosterWithTools("proc-1", 9, [toolOf("write", false)]));
    h.mockBackend.setSessionToolEnabled.mockResolvedValueOnce({
      status: "applied",
      snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]),
    });

    const result = await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    expect(result.status).toBe("applied");
    expect(tab().capabilities?.revision).toBe(9);
    expect(membership("write")).toBe(false);
    expect(tab().capabilitiesToolFeedback).toBeNull();
  });

  it("drops the attempt and its answer when the process is replaced", async () => {
    mount(rosterWithTools("proc-1", 3, [toolOf("write", true)]));
    const call = h.deferred<SetSessionToolEnabledResult>();
    h.mockBackend.setSessionToolEnabled.mockReturnValueOnce(call.promise);
    const done = h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    await h.flushMicrotasks();

    publish(rosterWithTools("proc-2", 1, [toolOf("write", true)]));
    expect(tab().capabilitiesToolPending).toBeNull();

    call.resolve({ status: "applied", snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]) });
    expect(await done).toEqual({ status: "stale" });
    expect(tab().capabilities?.processKey).toBe("proc-2");
    expect(membership("write")).toBe(true);
    expect(tab().capabilitiesToolFeedback).toBeNull();
  });

  it("drops the attempt and its answer when the session changes", async () => {
    mount(rosterWithTools("proc-1", 3, [toolOf("write", true)]));
    const call = h.deferred<SetSessionToolEnabledResult>();
    h.mockBackend.setSessionToolEnabled.mockReturnValueOnce(call.promise);
    h.mockBackend.getSessionCapabilities.mockResolvedValueOnce({ status: "bridge-unavailable" });
    const done = h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
    await h.flushMicrotasks();

    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "session_info_update", sessionId: "sess-new" });
    await h.flushMicrotasks();
    expect(tab().capabilitiesToolPending).toBeNull();

    call.resolve({ status: "applied", snapshot: rosterWithTools("proc-1", 4, [toolOf("write", false)]) });
    expect(await done).toEqual({ status: "stale" });
    expect(tab().capabilities).toBeNull();
    expect(tab().capabilitiesToolFeedback).toBeNull();
  });

  it("keeps a refusal as feedback for the tool that was attempted", async () => {
    for (const status of ["busy", "unconfirmed", "stale"] as const) {
      mount(rosterWithTools("proc-1", 3, [toolOf("write", true)]));
      h.mockBackend.setSessionToolEnabled.mockResolvedValueOnce({ status });

      const result = await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false);
      expect(result).toEqual({ status });
      expect(tab().capabilitiesToolFeedback).toEqual({ name: "write", enabled: false, status });
      expect(tab().capabilitiesToolPending).toBeNull();
      // A refusal never edits the roster: what is on screen is still OMP's word.
      expect(tab().capabilities?.revision).toBe(3);
      expect(membership("write")).toBe(true);
    }
  });

  it("reports a lost reply as unconfirmed, never as a failure that undid it", async () => {
    mount(rosterWithTools("proc-1", 3, [toolOf("write", true)]));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.mockBackend.setSessionToolEnabled.mockRejectedValueOnce(new Error("ipc channel gone"));

    expect(await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false)).toEqual({
      status: "unconfirmed",
    });
    expect(tab().capabilitiesToolFeedback).toEqual({
      name: "write",
      enabled: false,
      status: "unconfirmed",
    });
    expect(tab().capabilitiesToolPending).toBeNull();
    warn.mockRestore();
  });

  it("never probes a bridge that publishes no tool control", async () => {
    mount(withoutToolControl(rosterWithTools("proc-1", 3, [toolOf("write", true)])));
    expect(await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false)).toEqual({
      status: "unsupported",
    });
    expect(h.mockBackend.setSessionToolEnabled).not.toHaveBeenCalled();

    // No roster means no observed identity to bind the request to.
    mount(null);
    expect(await h.useStore.getState().setSessionToolEnabled(h.TAB, "write", false)).toEqual({
      status: "bridge-unavailable",
    });
    expect(h.mockBackend.setSessionToolEnabled).not.toHaveBeenCalled();
  });
});

describe("late-response observation (issue #302, #625)", () => {
  // Only `settle`'s attribution bookkeeping is under test; this stub stands
  // in for the machinery whose runtime rows the command bus reads and writes.
  const stubMachinery = (
    runtime: Pick<TabRuntime, "timedOutCommands">,
  ): StoreMachinery =>
    ({
      runtime: () => runtime,
      patchRuntime: (_tabId: string, patch: Partial<TabRuntime>): void => {
        Object.assign(runtime, patch);
      },
    }) as unknown as StoreMachinery;

  it("reports the command a late response completes and retires its row", () => {
    const timedOutCommands: TabRuntime["timedOutCommands"] = [
      { id: "late-1", command: "compact", startedAt: 1, timedOutAt: 2 },
    ];
    const m = stubMachinery({ timedOutCommands });
    expect(
      h.rpcCommandMachinery.settle(h.TAB, "late-1", { success: true, frame: {} }, m),
    ).toBe("compact");
    expect(m.runtime(h.TAB).timedOutCommands).toEqual([]);
  });

  it("claims nothing for an untracked id and leaves the attribution row standing", () => {
    const timedOutCommands: TabRuntime["timedOutCommands"] = [
      { id: "late-2", command: "handoff", startedAt: 1, timedOutAt: 2 },
    ];
    const m = stubMachinery({ timedOutCommands });
    expect(
      h.rpcCommandMachinery.settle(h.TAB, "unknown", { success: true, frame: {} }, m),
    ).toBeNull();
    expect(m.runtime(h.TAB).timedOutCommands).toHaveLength(1);
  });

  it("never retires an earlier timed-out strict command on an off-chain completion", async () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    const timedOutCommands: TabRuntime["timedOutCommands"] = [
      {
        id: "late-3",
        command: "get_state",
        startedAt: Date.now() - 60_000,
        timedOutAt: Date.now() - 30_000,
      },
    ];
    const predict = h.useStore
      .getState()
      .rpcCommand(h.TAB, { type: "predict_word", text: "the featu", cursor: 9 }, { quiet: true });
    const sent = h.sent.find((s) => s.cmd.type === "predict_word")!.cmd;
    const m = stubMachinery({ timedOutCommands });
    // omp answers predict_word outside the serial chain, so its completion
    // says nothing about the get_state still holding the chain.
    expect(
      h.rpcCommandMachinery.settle(
        h.TAB,
        sent.id as string,
        { success: true, frame: { type: "response", data: { suffix: "res" } } },
        m,
      ),
    ).toBeNull();
    await expect(predict).resolves.toMatchObject({ data: { suffix: "res" } });
    expect(m.runtime(h.TAB).timedOutCommands).toEqual([
      expect.objectContaining({ id: "late-3", command: "get_state" }),
    ]);
  });
});

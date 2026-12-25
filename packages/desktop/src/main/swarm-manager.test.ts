import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LIMITS_STATUS_KEY,
  OMP_ERROR_FLAG_USAGE_LIMIT,
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
  SWARM_WAKE_CUSTOM_TYPE,
  parseModelRole,
  swarmsRootDir,
  resolveAllSwarmRoleModels,
  type ModelCatalogSnapshot,
  type OwnedSessionRecord,
  type RpcFrame,
  type SwarmEvent,
  type NewRpcSpawnRequest,
  type SwarmRoleModels,
} from "@omp-ui/core";
import { SwarmManager, type SwarmManagerDeps } from "./swarm-manager";
import type { SwarmNotificationPayload } from "./desktop-notifier";
import { ownedSessionRecord } from "./test/fixtures";

const tempDirs: string[] = [];
const managers: SwarmManager[] = [];

afterEach(() => {
  for (const m of managers.splice(0)) m.dispose();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function createHarness(opts: {
  swarmEnabled?: boolean;
  hostToolsAck?: boolean;
  modeConflict?: string | null;
  checkoutDirty?: boolean | null;
  landedOk?: boolean;
  failSpawn?: boolean;
  resumeFailCount?: number;
  coordWorktree?: { path: string; branch: string; base: string | null } | null;
  limits?: SwarmManagerDeps["limits"];
  coordModel?: string | null;
  coordThinkingLevel?: string | null;
  getRoleModels?: SwarmManagerDeps["getRoleModels"];
  getFavorites?: SwarmManagerDeps["getFavorites"];
  getModelCatalog?: SwarmManagerDeps["getModelCatalog"];
  isProviderReachable?: SwarmManagerDeps["isProviderReachable"];
  resolveModelChoice?: SwarmManagerDeps["resolveModelChoice"];
  coordPlanSource?: { sourceTabId: string; planTitle: string; planFilePath: string } | null;
  renameDuringStart?: string;
  getSessionSpendCost?: SwarmManagerDeps["getSessionSpendCost"];
  hostToolsImpl?: (tabId: string, role: "coordinator" | "none") => Promise<boolean>;
  onResume?: (tabId: string, initialCommands: RpcFrame[]) => void | Promise<void>;
  landedFinishWorktree?: SwarmManagerDeps["landedFinishWorktree"];
  resolveRemotePlacement?: SwarmManagerDeps["resolveRemotePlacement"];
  spawnRemoteWorker?: SwarmManagerDeps["spawnRemoteWorker"];
  resumeRemoteWorker?: SwarmManagerDeps["resumeRemoteWorker"];
  parkRemoteWorker?: SwarmManagerDeps["parkRemoteWorker"];
  settleRemoteMember?: SwarmManagerDeps["settleRemoteMember"];
  abortRemoteMember?: SwarmManagerDeps["abortRemoteMember"];
  setRemoteSessionModel?: SwarmManagerDeps["setRemoteSessionModel"];
  sendRemoteRpc?: SwarmManagerDeps["sendRemoteRpc"];
  pullRemoteWorkerBranch?: SwarmManagerDeps["pullRemoteWorkerBranch"];
  localInstanceId?: SwarmManagerDeps["localInstanceId"];
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarm-mgr-"));
  tempDirs.push(dir);
  const registryFile = path.join(dir, "registry.json");
  let enabled = opts.swarmEnabled ?? true;
  let nowMs = 10_000;
  let workerSeq = 0;
  let resumeFailuresRemaining = opts.resumeFailCount ?? 0;

  const sessions = new Map<string, OwnedSessionRecord>();
  const liveTabs = new Set<string>();
  const runningTabs = new Set<string>();
  const awaitingAsyncTabs = new Set<string>();
  const awaitingHumanTabs = new Set<string>();
  const viewedTabs = new Set<string>();

  const coordRec = ownedSessionRecord({
    tabId: "tab-coord",
    sessionId: "sess-coord",
    projectCwd: "/repo",
    worktree: opts.coordWorktree ?? null,
    mode: "rpc-ui",
    planImplementationSource: opts.coordPlanSource ?? null,
    model: opts.coordModel !== undefined ? opts.coordModel : "anthropic/claude-opus-5.5",
    thinkingLevel: opts.coordThinkingLevel !== undefined ? opts.coordThinkingLevel : null,
  });
  sessions.set(coordRec.tabId, coordRec);
  liveTabs.add(coordRec.tabId);

  const sentRpc: Array<{ tabId: string; cmd: RpcFrame }> = [];
  const spawnedWorkers: Array<{ request: Parameters<SwarmManagerDeps["spawnWorker"]>[0]["request"]; commands: RpcFrame[] }> = [];
  const dirtyCheckPaths: string[] = [];
  const headRefPaths: string[] = [];
  const resumed: Array<{ tabId: string; initialCommands: RpcFrame[] }> = [];
  const parked: string[] = [];
  const settled: string[] = [];
  const aborted: string[] = [];
  const modelSwaps: Array<{ tabId: string; model: string; thinkingLevel: string | null }> = [];
  const callOrder: string[] = [];
  const broadcastSnapshots: string[][] = [];
  const events: SwarmEvent[] = [];
  const notifications: SwarmNotificationPayload[] = [];
  const clearedSwarmNotifications: string[] = [];
  let hostToolsAck = opts.hostToolsAck ?? true;
  let landedOk = opts.landedOk ?? true;
  let modeConflict: string | null = opts.modeConflict ?? null;

  const mgr = new SwarmManager({
    registryFile,
    isEnabled: () => enabled,
    getRoleModels: opts.getRoleModels,
    getFavorites: opts.getFavorites,
    getModelCatalog: opts.getModelCatalog,
    isProviderReachable: opts.isProviderReachable,
    getSessions: () => [...sessions.values()],
    getSession: (tabId) => sessions.get(tabId),
    updateSession: (tabId, patch) => {
      if ("cachedTitle" in patch) callOrder.push(`updateSession:cachedTitle:${patch.cachedTitle}`);
      const existing = sessions.get(tabId);
      if (existing) sessions.set(tabId, { ...existing, ...patch });
    },
    isLive: (tabId) => liveTabs.has(tabId),
    isTurnRunning: (tabId) => runningTabs.has(tabId),
    isTurnAwaitingAsyncWork: (tabId) => awaitingAsyncTabs.has(tabId),
    awaitingHumanAnswer: (tabId) => awaitingHumanTabs.has(tabId),
    isViewed: (tabId) => viewedTabs.has(tabId),
    getSessionSpendCost: opts.getSessionSpendCost,
    activeModeConflict: () => modeConflict,
    setCoordinatorHostTools: async (tabId, role) => {
      callOrder.push("setCoordinatorHostTools");
      if (opts.hostToolsImpl) return opts.hostToolsImpl(tabId, role);
      if (opts.renameDuringStart !== undefined) {
        const rec = sessions.get("tab-coord");
        if (rec) sessions.set("tab-coord", { ...rec, cachedTitle: opts.renameDuringStart });
      }
      return hostToolsAck;
    },
    sendRpc: (tabId, cmd) => {
      if (cmd.type === "prompt") callOrder.push(`prompt:${tabId}`);
      if (cmd.type === "set_session_name") callOrder.push(`set_session_name:${cmd.name}`);
      sentRpc.push({ tabId, cmd });
    },
    spawnWorker: async ({ request, initialCommands, buildInitialCommands, model, thinkingLevel, approvalMode }) => {
      if (opts.failSpawn) throw new Error("worktree mint failed");
      const tabId = `tab-w-${++workerSeq}`;
      const wt =
        request.worktree && "mint" in request.worktree
          ? { path: `/tmp/wt-${tabId}`, branch: request.worktree.mint.branch, base: request.worktree.mint.baseBranch }
          : request.worktree && "reuse" in request.worktree
            ? { ...request.worktree.reuse }
            : null;
      const commands = buildInitialCommands ? buildInitialCommands(wt) : (initialCommands ?? []);
      spawnedWorkers.push({ request, commands });
      const rec = ownedSessionRecord({
        tabId,
        sessionId: `sess-${tabId}`,
        projectCwd: request.projectCwd,
        worktree: wt,
        model: model ?? null,
        thinkingLevel: thinkingLevel ?? null,
        approvalMode,
        private: request.private === true,
        swarm: request.swarm
          ? {
              swarmId: request.swarm.swarmId,
              role: request.swarm.role,
              handle: request.swarm.handle,
              group: request.swarm.group,
              coordinatorTabId: request.swarm.coordinatorTabId,
            }
          : null,
      });
      sessions.set(tabId, rec);
      liveTabs.add(tabId);
      return { tabId };
    },
    resumeWorker: async (tabId, initialCommands) => {
      await opts.onResume?.(tabId, initialCommands);
      if (resumeFailuresRemaining > 0) {
        resumeFailuresRemaining--;
        throw new Error("transient spawn failure");
      }
      resumed.push({ tabId, initialCommands });
      liveTabs.add(tabId);
    },
    parkWorker: async (tabId) => {
      parked.push(tabId);
      liveTabs.delete(tabId);
      return true;
    },
    settleMember: async (tabId) => {
      settled.push(tabId);
      liveTabs.delete(tabId);
      return true;
    },
    abortMember: (tabId) => aborted.push(tabId),
    setSessionModel: async (tabId, model, thinkingLevel) => {
      callOrder.push(`setSessionModel:${tabId}:${model}:${thinkingLevel ?? ""}`);
      modelSwaps.push({ tabId, model, thinkingLevel });
      const rec = sessions.get(tabId);
      if (rec) sessions.set(tabId, { ...rec, model, thinkingLevel });
    },
    resolveModelChoice:
      opts.resolveModelChoice ??
      (async (model, thinkingLevel, _projectCwd, resolveOpts) => {
        if (resolveOpts?.allowEmbeddedLevel) {
          const parsed = parseModelRole(model);
          if (parsed?.level !== undefined) {
            return { ok: true, model: parsed.model, thinkingLevel: thinkingLevel ?? parsed.level };
          }
        }
        return { ok: true, model, thinkingLevel };
      }),
    checkCheckoutDirty: async (cwd) => {
      dirtyCheckPaths.push(cwd);
      return opts.checkoutDirty === undefined ? false : opts.checkoutDirty;
    },
    getHeadRef: async (cwd) => {
      headRefPaths.push(cwd);
      return { baseRef: "deadbeef", baseBranch: "main" };
    },
    landedFinishWorktree:
      opts.landedFinishWorktree ??
      (async (tabId) => {
        if (!landedOk) return { ok: false, reason: "branch has 2 unlanded commits" };
        settled.push(tabId);
        liveTabs.delete(tabId);
        const rec = sessions.get(tabId);
        if (rec) sessions.set(tabId, { ...rec, worktree: null });
        return { ok: true, destination: "main" };
      }),
    resolveRemotePlacement: opts.resolveRemotePlacement,
    spawnRemoteWorker: opts.spawnRemoteWorker,
    resumeRemoteWorker: opts.resumeRemoteWorker,
    parkRemoteWorker: opts.parkRemoteWorker,
    settleRemoteMember: opts.settleRemoteMember,
    abortRemoteMember: opts.abortRemoteMember,
    setRemoteSessionModel: opts.setRemoteSessionModel,
    sendRemoteRpc: opts.sendRemoteRpc,
    pullRemoteWorkerBranch: opts.pullRemoteWorkerBranch,
    localInstanceId: opts.localInstanceId,
    broadcast: () => {
      broadcastSnapshots.push([...callOrder]);
    },
    emitEvent: (ev) => events.push(ev),
    notifySwarm: (payload) => notifications.push(payload),
    clearSwarmNotification: (tabId) => clearedSwarmNotifications.push(tabId),
    now: () => nowMs,
    limits: opts.limits,
  });
  managers.push(mgr);

  return {
    mgr,
    registryFile,
    sessions,
    liveTabs,
    runningTabs,
    awaitingAsyncTabs,
    awaitingHumanTabs,
    viewedTabs,
    sentRpc,
    spawnedWorkers,
    dirtyCheckPaths,
    headRefPaths,
    resumed,
    parked,
    settled,
    aborted,
    modelSwaps,
    callOrder,
    broadcastSnapshots,
    events,
    notifications,
    clearedSwarmNotifications,
    setEnabled: (v: boolean) => { enabled = v; },
    setHostToolsAck: (v: boolean) => { hostToolsAck = v; },
    setLandedOk: (v: boolean) => { landedOk = v; },
    setModeConflict: (v: string | null) => { modeConflict = v; },
    advanceNow: (ms: number) => { nowMs += ms; },
  };
}

describe("SwarmManager", () => {
  it("refuses admission when flag off, Chat, Routine, Plan/Vibe/Goal active, mid-turn, or host-tool ack fails", async () => {
    const h = createHarness({ swarmEnabled: false });
    await expect(h.mgr.start("tab-coord", "Build feature")).rejects.toThrow(/disabled/i);

    h.setEnabled(true);
    h.sessions.set("tab-chat", ownedSessionRecord({ tabId: "tab-chat", chat: true }));
    h.liveTabs.add("tab-chat");
    await expect(h.mgr.start("tab-chat", "Task")).rejects.toThrow(/Chat/i);

    h.sessions.set(
      "tab-routine",
      ownedSessionRecord({
        tabId: "tab-routine",
        routine: { id: "r1", name: "Daily", approvalEntries: {}, deniedBuiltins: [], warnCostUsd: 0, maxCostUsd: 0 },
      }),
    );
    h.liveTabs.add("tab-routine");
    await expect(h.mgr.start("tab-routine", "Task")).rejects.toThrow(/Routine/i);

    h.runningTabs.add("tab-coord");
    await expect(h.mgr.start("tab-coord", "Task")).rejects.toThrow(/turn/i);
    h.runningTabs.delete("tab-coord");

    h.setModeConflict("Exit Plan mode before starting /swarm.");
    await expect(h.mgr.start("tab-coord", "Task")).rejects.toThrow(/Plan/i);
    h.setModeConflict(null);

    // Rollback cleanly if host tools registration fails
    h.setHostToolsAck(false);
    await expect(h.mgr.start("tab-coord", "Task")).rejects.toThrow(/rejected|timed out/i);
    expect(h.sessions.get("tab-coord")?.swarm).toBeNull();
    expect(h.mgr.getDetailByTab("tab-coord")).toBeNull();
  });

  it("handles idempotent add_member/post, fences changed sessionId, coalesces wakes (400ms), and advances lastReadSeq only on message_end", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Refactor parser");
    expect(summary.status).toBe("active");
    expect(h.sentRpc).toHaveLength(1); // coordinator kickoff

    // Idempotent add_member
    const add1 = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "parser", role: "worker", brief: "Rewrite parser" },
    });
    expect(add1.ok).toBe(true);
    const add2 = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "parser", role: "worker", brief: "Rewrite parser" },
    });
    expect(add2.ok).toBe(true);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members).toHaveLength(2);

    // Session identity fence: /new or /switch rejects authority
    const fenced = await h.mgr.handleHostToolCall("tab-coord", "sess-different", {
      id: "c3",
      toolCallId: "t3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["parser"], body: "Spoofed" },
    });
    expect(fenced.ok).toBe(false);

    // Idempotent post + 400ms wake coalescing
    const p1 = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c4",
      toolCallId: "t4",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["parser"], body: "First update", postId: "dedupe-1" },
    });
    expect(p1.ok).toBe(true);
    const p1Dup = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c5",
      toolCallId: "t5",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["parser"], body: "First update", postId: "dedupe-1" },
    });
    expect(p1Dup.ok).toBe(true);
    expect(p1Dup.ok && p1Dup.text).toContain("Already posted");

    // Second post within 400ms coalesces into ONE wake
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c6",
      toolCallId: "t6",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["parser"], body: "Second update", postId: "dedupe-2" },
    });

    const parser = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "parser")!;
    const beforeLastRead = parser.lastReadSeq;
    const sentBefore = h.sentRpc.length;

    await vi.advanceTimersByTimeAsync(450);
    // Exactly one coalesced wake sent to parser
    const wakesToParser = h.sentRpc.slice(sentBefore).filter((s) => s.tabId === parser.tabId);
    expect(wakesToParser).toHaveLength(1);
    // lastReadSeq must NOT advance yet before message_end confirmation
    expect(
      h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "parser")!.lastReadSeq,
    ).toBe(beforeLastRead);

    // Confirm delivery via message_end frame
    const latestSeq = h.mgr.getDetailByTab("tab-coord")!.meta.postCount;
    h.mgr.onFrame(parser.tabId, {
      type: "message_end",
      message: {
        role: "custom",
        customType: SWARM_WAKE_CUSTOM_TYPE,
        details: {
          wakeId: `swarm.${summary.swarmId}.${parser.memberId}.${latestSeq}`,
          swarmId: summary.swarmId,
          swarmTitle: summary.title,
          memberId: parser.memberId,
          handle: "parser",
          fromSeq: 3,
          toSeq: latestSeq,
          postCount: 2,
          kind: "mention",
        },
      },
    });
    expect(
      h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "parser")!.lastReadSeq,
    ).toBe(latestSeq);

    // Explicit read advances lastReadSeq too
    const readRes = await h.mgr.handleHostToolCall(parser.tabId, `sess-${parser.tabId}`, {
      id: "c7",
      toolCallId: "t7",
      toolName: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0, limit: 10 },
    });
    expect(readRes.ok).toBe(true);
  });

  it("warm-parks idle workers after grace and resumes dormant workers immediately on mention", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { warmParkGraceMs: 5_000, wakeDebounceMs: 100 } });
    await h.mgr.start("tab-coord", "Park test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Do work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(h.mgr.preventsSettleHibernation(worker.tabId)).toBe(true);
    expect(h.mgr.suppressesTurnEnded(worker.tabId)).toBe(true);

    // Worker finishes turn -> arms warm park timer
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.parked).toContain(worker.tabId);
    expect(h.liveTabs.has(worker.tabId)).toBe(false);

    // Mention wakes dormant-parked worker immediately via resumeWorker
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Follow up!" },
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(h.resumed.map((r) => r.tabId)).toContain(worker.tabId);
  });

  it("quiescence watchdog pauses during streaming, async work, and human approval, and fires once on true silence", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { quiescenceMs: 5_000, wakeDebounceMs: 50 } });
    await h.mgr.start("tab-coord", "Quiescence test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Coordinator finishes, worker emits non-terminal agent_end (awaitingAsyncWork)
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: false, awaitingAsyncWork: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(
      h.mgr.listPostsByTab("tab-coord", 0, 50).posts.some((p) => p.kind === "system" && p.body.toLowerCase().includes("quiescence")),
    ).toBe(false);

    // Worker finishes while awaiting human approval -> still no quiescence
    h.awaitingHumanTabs.add(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(
      h.mgr.listPostsByTab("tab-coord", 0, 50).posts.some((p) => p.kind === "system" && p.body.toLowerCase().includes("quiescence")),
    ).toBe(false);

    // Human answers, worker finishes cleanly -> quiescence fires ONCE after 5s
    h.awaitingHumanTabs.delete(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await vi.advanceTimersByTimeAsync(5_100);
    const postsAfter = h.mgr.listPostsByTab("tab-coord", 0, 50).posts.filter(
      (p) => p.kind === "system" && p.body.toLowerCase().includes("quiescence"),
    );
    expect(postsAfter).toHaveLength(1);

    // Does NOT fire a second time for the same silence
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    await vi.advanceTimersByTimeAsync(10_000);
    const postsLater = h.mgr.listPostsByTab("tab-coord", 0, 50).posts.filter(
      (p) => p.kind === "system" && p.body.toLowerCase().includes("quiescence"),
    );
    expect(postsLater).toHaveLength(1);
  });

  it("pauses a member on usage-limit error, withholds wakes, alerts coordinator, and clears on set_model", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 50 } });
    await h.mgr.start("tab-coord", "Quota test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Simulate limits status + usage-limit assistant error + terminal agent_end
    h.mgr.onFrame(worker.tabId, {
      type: "extension_ui_request",
      id: "s1",
      method: "setStatus",
      statusKey: LIMITS_STATUS_KEY,
      statusText: JSON.stringify({ windows: [{ label: "5h", utilization: 1, resetsAt: "2026-12-01T12:00:00Z" }] }),
    });
    h.mgr.onFrame(worker.tabId, {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "You have exceeded your usage limit for this plan",
      },
    });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });

    const pausedMember = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(pausedMember.state).toBe("paused");
    expect(pausedMember.pauseReason).toContain("usage limit");

    // Coordinator swap clears pause
    const swapped = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-a", model: "openai/gpt-6.2-sol", thinkingLevel: "high" },
    });
    expect(swapped.ok).toBe(true);
    const resumedMember = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(resumedMember.state).toBe("waiting");
    expect(resumedMember.model).toBe("openai/gpt-6.2-sol");
    expect(h.modelSwaps).toHaveLength(1);
  });

  it("enforces spend cap circuit breaker, remove_member unlanded worktree refusal, and coordinator delete cleanup", async () => {
    const h = createHarness({ landedOk: false });
    await h.mgr.start("tab-coord", "Safety test", { spendCapUsd: 2.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // remove_member refuses unlanded worktree
    const rmRefused = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "remove_member", handle: "worker-a" },
    });
    expect(rmRefused.ok).toBe(false);
    expect(!rmRefused.ok && rmRefused.error).toContain("unlanded");

    // Spend cap pauses swarm and notifies user
    h.mgr.onSpendChanged(worker.tabId, 2.5);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
    expect(h.notifications).toHaveLength(1);

    // Coordinator delete settles worker WITHOUT deleting its unlanded worktree
    await h.mgr.onCoordinatorDeletedOrArchived("tab-coord");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");
    expect(h.settled).toContain(worker.tabId);
    expect(h.sessions.get(worker.tabId)?.worktree).not.toBeNull();
  });

  it("does not leave orphan brief posts on failed spawn, warns when dirty check is unknown, and counts wake budget once across resume retries", async () => {
    vi.useFakeTimers();
    // 1. Failed spawn leaves zero orphan posts and unchanged postCount
    const hFail = createHarness({ failSpawn: true });
    await hFail.mgr.start("tab-coord", "Spawn failure test");
    await expect(
      hFail.mgr.handleHostToolCall("tab-coord", "sess-coord", {
        id: "c1",
        toolCallId: "t1",
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "add_member", handle: "broken", role: "worker", brief: "Will fail" },
      }),
    ).rejects.toThrow(/worktree mint failed/);
    expect(hFail.mgr.getDetailByTab("tab-coord")!.meta.postCount).toBe(1);
    expect(hFail.mgr.listPostsByTab("tab-coord", 0, 50).posts).toHaveLength(1);

    // 2. Unknown dirty check surfaces explicit warning in add_member reply
    const hUnknown = createHarness({ checkoutDirty: null, resumeFailCount: 2, limits: { wakeDebounceMs: 50 } });
    await hUnknown.mgr.start("tab-coord", "Retry and dirty check test");
    const addRes = await hUnknown.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Do work" },
    });
    expect(addRes.ok).toBe(true);
    expect(addRes.ok && addRes.text).toContain("could not verify");

    // 3. Dormant resume failing twice before succeeding on attempt 3 counts exactly 1 wake (not 3)
    const worker = hUnknown.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    hUnknown.liveTabs.delete(worker.tabId);
    await hUnknown.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c3",
      toolCallId: "t3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake with retries" },
    });
    // Debounce (50ms) -> attempt 1 fails -> backoff 2000ms -> attempt 2 fails -> backoff 5000ms -> attempt 3 succeeds
    await vi.advanceTimersByTimeAsync(100);
    expect(hUnknown.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(0);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(hUnknown.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(0);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(hUnknown.resumed).toHaveLength(1);
    expect(hUnknown.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(1);
    expect(
      hUnknown.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!.wakeCount,
    ).toBe(1);
  });

  it("serializes concurrent add_member calls so maxMembers cannot be exceeded and prunes wake tracking on exit", async () => {
    const h = createHarness({ limits: { maxMembers: 2 } }); // coordinator + 1 worker max
    await h.mgr.start("tab-coord", "Concurrency test");

    // Fire two add_member calls in parallel before either resolves
    const [r1, r2] = await Promise.all([
      h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
        id: "c-par-1",
        toolCallId: "t-par-1",
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "add_member", handle: "worker-1", role: "worker", brief: "Slice 1" },
      }),
      h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
        id: "c-par-2",
        toolCallId: "t-par-2",
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "add_member", handle: "worker-2", role: "worker", brief: "Slice 2" },
      }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(!r2.ok && r2.error).toContain("member limit");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members).toHaveLength(2);
  });

  it("allows starting a new swarm in a coordinator session after its previous swarm is closed, while refusing retired workers", async () => {
    const h = createHarness();
    const first = await h.mgr.start("tab-coord", "First swarm");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-add",
      toolCallId: "t-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    await h.mgr.stopFromUi("tab-coord");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");

    // Coordinator session can start a fresh swarm after closing the previous one
    const second = await h.mgr.start("tab-coord", "Second swarm");
    expect(second.swarmId).not.toBe(first.swarmId);
    expect(second.status).toBe("active");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.swarmId).toBe(second.swarmId);

    // Retired worker still cannot host a swarm
    h.liveTabs.add(worker.tabId);
    await expect(h.mgr.start(worker.tabId, "Unauthorized swarm")).rejects.toThrow(/already belongs to a swarm/);
  });

  it("persists per-member spend across restarts and enforces spendCapUsd without dropping other members", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Spend persistence test", { spendCapUsd: 2.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sp-1",
      toolCallId: "t-sp-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Slice A" },
    });
    const workerA = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.mgr.onSpendChanged(workerA.tabId, 1.4);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBe(1.4);
    // Flush debounced spend write on shutdown before hydrating reloaded manager
    h.mgr.dispose();

    // Simulate restart: new SwarmManager hydrating from the same registryFile
    const reloaded = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => Array.from(h.sessions.values()),
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "deadbeef", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(reloaded);
    reloaded.loadFromDisk();

    // Coordinator reports $0.70 after restart: must combine with worker-a's persisted $1.40 -> $2.10 >= $2.00 cap!
    reloaded.onSpendChanged("tab-coord", 0.7);
    expect(reloaded.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBe(2.1);
    expect(reloaded.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
  });

  it("resolves hostToolRoleForRecord for freshly spawning workers and pauses a worker once on per-member wake cap", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { maxWakesPerMember: 1, wakeDebounceMs: 20 } });
    const summary = await h.mgr.start("tab-coord", "Wake cap & role test");

    // Fresh worker record not yet pushed to runtime.meta.members still gets "member" host tools
    const pendingWorkerRec = ownedSessionRecord({
      tabId: "tab-fresh-worker",
      swarm: {
        swarmId: summary.swarmId,
        role: "worker",
        handle: "fresh",
        group: null,
        coordinatorTabId: "tab-coord",
      },
    });
    expect(h.mgr.hostToolRoleForRecord(pendingWorkerRec)).toBe("member");

    // Add a real worker and exhaust its per-member wake cap (1)
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wc-1",
      toolCallId: "t-wc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wc-2",
      toolCallId: "t-wc-2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 1" },
    });
    await vi.advanceTimersByTimeAsync(50);

    // Mention #2 trips the per-member wake cap -> pauses worker-a and posts ONE notice
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wc-3",
      toolCallId: "t-wc-3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 2 (hits cap)" },
    });
    await vi.advanceTimersByTimeAsync(50);
    const workerAfterCap = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(workerAfterCap.state).toBe("paused");
    const capNotices1 = h.mgr
      .listPostsByTab("tab-coord", 0, 50)
      .posts.filter((p) => p.kind === "system" && p.body.includes("withheld"));
    expect(capNotices1).toHaveLength(1);

    // Mention #3 must NOT post a second cap notice
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wc-4",
      toolCallId: "t-wc-4",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 3 (withheld)" },
    });
    await vi.advanceTimersByTimeAsync(50);
    const capNotices2 = h.mgr
      .listPostsByTab("tab-coord", 0, 50)
      .posts.filter((p) => p.kind === "system" && p.body.includes("withheld"));
    expect(capNotices2).toHaveLength(1);
  });

  it("pauses active swarms, cancels pending wakes, and releases settle-hibernation when swarmEnabled is disabled", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 50 } });
    await h.mgr.start("tab-coord", "Disable gate test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dis-1",
      toolCallId: "t-dis-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(h.mgr.preventsSettleHibernation(worker.tabId)).toBe(true);

    // Queue a pending mention wake, then disable the feature flag before it fires
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dis-2",
      toolCallId: "t-dis-2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Should not fire after disable" },
    });
    h.setEnabled(false);
    h.mgr.onEnabledChanged(false);
    await vi.advanceTimersByTimeAsync(100);

    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
    expect(h.mgr.preventsSettleHibernation(worker.tabId)).toBe(false);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(0);
  });

  it("forces planMode=false, builds member brief after worktree minting, and respects coordinator worktree as baseCwd", async () => {
    const coordWt = { path: "/tmp/wt-coord", branch: "feat/coord", base: "main" };
    const h = createHarness({ coordWorktree: coordWt });
    await h.mgr.start("tab-coord", "Worktree base test");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.baseCwd).toBe("/tmp/wt-coord");

    const addWorker = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wt-1",
      toolCallId: "t-wt-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "core-worker", role: "worker", brief: "Implement slice" },
    });
    expect(addWorker.ok).toBe(true);
    expect(h.dirtyCheckPaths).toEqual(["/tmp/wt-coord"]);
    expect(h.headRefPaths).toEqual(["/tmp/wt-coord"]);

    const workerSpawn = h.spawnedWorkers[0]!;
    expect(workerSpawn.request.planMode).toBe(false);
    const briefMsg = String(workerSpawn.commands[0]?.message ?? "");
    expect(briefMsg).toContain("isolated git worktree");
    expect(briefMsg).toContain("/tmp/wt-tab-w-1");
    expect(briefMsg).not.toContain("shared project checkout");

    const addVerifier = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wt-2",
      toolCallId: "t-wt-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "verifier", role: "verifier", brief: "Verify slice" },
    });
    expect(addVerifier.ok).toBe(true);
    const verifierSpawn = h.spawnedWorkers[1]!;
    expect(verifierSpawn.request.planMode).toBe(false);
    expect(verifierSpawn.request.worktree).toEqual({ reuse: coordWt });
    expect(String(verifierSpawn.commands[0]?.message ?? "")).toContain("shared project checkout at `/tmp/wt-coord`");
  });

  it("defers & coalesces busy/awaiting wakes, flushes on agent_end or answer-cleared, skips already-read, and cancels on close", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 50 } });
    await h.mgr.start("tab-coord", "Deferred wake test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-1",
      toolCallId: "t-dw-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // 1. Worker is busy: two mentions coalesce and do NOT send while turn is running
    h.runningTabs.add(worker.tabId);
    const sentBefore = h.sentRpc.length;
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-2",
      toolCallId: "t-dw-2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Note 1" },
    });
    await vi.advanceTimersByTimeAsync(100);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-3",
      toolCallId: "t-dw-3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Note 2" },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(0);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(0);

    // Turn ends -> exactly ONE coalesced wake fires immediately
    h.runningTabs.delete(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await Promise.resolve();
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(1);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(1);

    // 2. Awaiting human answer defers wake and flushes on onHumanAnswerCleared
    h.awaitingHumanTabs.add(worker.tabId);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-4",
      toolCallId: "t-dw-4",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "While awaiting approval" },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(1);

    h.awaitingHumanTabs.delete(worker.tabId);
    h.mgr.onHumanAnswerCleared(worker.tabId);
    await Promise.resolve();
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(2);

    // 3. If member reads the board while busy, deferred wake drops without burning wake budget
    h.runningTabs.add(worker.tabId);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-5",
      toolCallId: "t-dw-5",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Already read note" },
    });
    await vi.advanceTimersByTimeAsync(100);
    await h.mgr.handleHostToolCall(worker.tabId, `sess-${worker.tabId}`, {
      id: "c-dw-read",
      toolCallId: "t-dw-read",
      toolName: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0, limit: 50 },
    });
    const wakesBeforeEnd = h.mgr.getDetailByTab("tab-coord")!.meta.totalWakes;
    h.runningTabs.delete(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await Promise.resolve();
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalWakes).toBe(wakesBeforeEnd);
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(2);

    // 3b. Abnormal process exit while busy flushes deferred wake via resumeWorker instead of leaking pendingWake
    h.runningTabs.add(worker.tabId);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-crash",
      toolCallId: "t-dw-crash",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake before crash" },
    });
    await vi.advanceTimersByTimeAsync(100);
    const resumedBeforeCrash = h.resumed.length;
    h.runningTabs.delete(worker.tabId);
    h.liveTabs.delete(worker.tabId);
    h.mgr.onExit(worker.tabId);
    await Promise.resolve();
    expect(h.resumed.length).toBe(resumedBeforeCrash + 1);
    expect(h.resumed.at(-1)?.tabId).toBe(worker.tabId);

    // 4. Closing swarm cancels deferred wake so zero post-close ghost turns fire
    h.runningTabs.add(worker.tabId);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dw-6",
      toolCallId: "t-dw-6",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Before close" },
    });
    await vi.advanceTimersByTimeAsync(100);
    await h.mgr.stopFromUi("tab-coord");
    h.runningTabs.delete(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await Promise.resolve();
    expect(h.sentRpc.slice(sentBefore).filter((s) => s.tabId === worker.tabId)).toHaveLength(2);
  });

  it("long-polls status with waitMs, returning early on board post or state change and timing out cleanly", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 50 } });
    await h.mgr.start("tab-coord", "Status waitMs test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-st-1",
      toolCallId: "t-st-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    // Advance coordinator's lastReadSeq past brief #2 so unread === 0
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-st-read",
      toolCallId: "t-st-read",
      toolName: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0, limit: 50 },
    });

    // 1. Returns early when worker posts to board
    let resolved1 = false;
    const wait1 = h.mgr
      .handleHostToolCall("tab-coord", "sess-coord", {
        id: "c-st-2",
        toolCallId: "t-st-2",
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "status", waitMs: 30_000 },
      })
      .then((res) => {
        resolved1 = true;
        return res;
      });
    await vi.advanceTimersByTimeAsync(500);
    expect(resolved1).toBe(false);

    await h.mgr.handleHostToolCall(worker.tabId, `sess-${worker.tabId}`, {
      id: "c-st-3",
      toolCallId: "t-st-3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["coordinator"], body: "Done!" },
    });
    const res1 = await wait1;
    expect(res1.ok).toBe(true);
    expect(res1.ok && res1.text).toContain("Unread posts for @coordinator: 1");

    // Read the new post, then verify timeout works cleanly
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-st-read2",
      toolCallId: "t-st-read2",
      toolName: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0, limit: 50 },
    });
    let resolved2 = false;
    const wait2 = h.mgr
      .handleHostToolCall("tab-coord", "sess-coord", {
        id: "c-st-4",
        toolCallId: "t-st-4",
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "status", waitMs: 2_000 },
      })
      .then((res) => {
        resolved2 = true;
        return res;
      });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resolved2).toBe(false);
    await vi.advanceTimersByTimeAsync(1_100);
    const res2 = await wait2;
    expect(res2.ok).toBe(true);
    expect(res2.ok && res2.text).toContain("Unread posts for @coordinator: 0");
  });

  it("resumes paused swarms (spend cap and wake cap headroom) and syncs live model/thinking and coordinator title", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { maxWakesPerSwarm: 1, wakeDebounceMs: 20 } });
    await h.mgr.start("tab-coord", "Initial task title", { spendCapUsd: 1.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-res-1",
      toolCallId: "t-res-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Live model & thinking sync via config_update and set_thinking_level response
    h.mgr.onFrame(worker.tabId, {
      type: "config_update",
      model: { provider: "openai", id: "gpt-6.2-sol" },
      thinkingLevel: "high",
    });
    expect(
      h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a"),
    ).toMatchObject({ model: "openai/gpt-6.2-sol", thinkingLevel: "high" });

    h.mgr.onFrame(worker.tabId, {
      type: "response",
      command: "set_thinking_level",
      success: true,
      data: { thinkingLevel: "medium" },
    });
    expect(
      h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")?.thinkingLevel,
    ).toBe("medium");

    // Coordinator auto-title sync updates initial title once, then stays stable
    h.mgr.onCoordinatorTitleChanged("tab-coord", "Auto-titled Swarm");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.title).toBe("Auto-titled Swarm");
    h.mgr.onCoordinatorTitleChanged("tab-coord", "Later Manual Rename");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.title).toBe("Auto-titled Swarm");

    // Spend cap pauses swarm; resume without raising/clearing cap is refused
    h.mgr.onSpendChanged(worker.tabId, 1.5);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
    await expect(h.mgr.resumeFromUi("tab-coord")).rejects.toThrow(/spend cap/i);

    // Clearing spend cap resumes swarm cleanly
    const resumedSpend = await h.mgr.resumeFromUi("tab-coord", { spendCapUsd: null });
    expect(resumedSpend.status).toBe("active");
    expect(resumedSpend.spendCapUsd).toBeNull();
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.pauseReason).toBeNull();

    // Wake cap pauses swarm; resume grants +40 wake headroom so next wake succeeds
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-res-2",
      toolCallId: "t-res-2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 1" },
    });
    await vi.advanceTimersByTimeAsync(50);
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-res-3",
      toolCallId: "t-res-3",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 2 trips swarm budget" },
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");

    const resumedWake = await h.mgr.resumeFromUi("tab-coord");
    expect(resumedWake.status).toBe("active");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.extraWakeHeadroom).toBe(40);
  });

  it("start() applies configured global and project coordinator role models before kickoff and rejects failing coordinator models without persisting", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: "openai/gpt-5.6:high",
      worker: "anthropic/claude-sonnet-5:medium",
      verifier: "google/gemini-3-pro",
    };
    const hGlobal = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
    });

    await hGlobal.mgr.start("tab-coord", "Ship feature with global coordinator default");

    expect(hGlobal.modelSwaps).toEqual([
      { tabId: "tab-coord", model: "openai/gpt-5.6", thinkingLevel: "high" },
    ]);
    expect(hGlobal.callOrder).toEqual([
      "setCoordinatorHostTools",
      "setSessionModel:tab-coord:openai/gpt-5.6:high",
      "prompt:tab-coord",
    ]);
    const coordGlobal = hGlobal.mgr.getDetailByTab("tab-coord")!.meta.members[0];
    expect(coordGlobal.model).toBe("openai/gpt-5.6");
    expect(coordGlobal.thinkingLevel).toBe("high");
    const kickoffGlobal = hGlobal.sentRpc.find((r) => r.cmd.type === "prompt")!.cmd as {
      message: string;
    };
    expect(kickoffGlobal.message).toContain("coordinator=openai/gpt-5.6:high (global)");
    expect(kickoffGlobal.message).toContain("worker=anthropic/claude-sonnet-5:medium (global)");
    expect(kickoffGlobal.message).toContain("verifier=google/gemini-3-pro (global)");

    const projectModels: SwarmRoleModels = {
      coordinator: "anthropic/claude-opus-5.5:max",
      worker: null,
      verifier: "openai/gpt-5.6-mini:low",
    };
    const hProject = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, projectModels),
    });

    await hProject.mgr.start("tab-coord", "Ship feature with project coordinator override");

    expect(hProject.modelSwaps).toEqual([
      { tabId: "tab-coord", model: "anthropic/claude-opus-5.5", thinkingLevel: "max" },
    ]);
    const coordProject = hProject.mgr.getDetailByTab("tab-coord")!.meta.members[0];
    expect(coordProject.model).toBe("anthropic/claude-opus-5.5");
    expect(coordProject.thinkingLevel).toBe("max");
    const kickoffProject = hProject.sentRpc.find((r) => r.cmd.type === "prompt")!.cmd as {
      message: string;
    };
    expect(kickoffProject.message).toContain("coordinator=anthropic/claude-opus-5.5:max (project)");
    expect(kickoffProject.message).toContain("worker=anthropic/claude-sonnet-5:medium (global)");
    expect(kickoffProject.message).toContain("verifier=openai/gpt-5.6-mini:low (project)");

    const hFail = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, projectModels),
      resolveModelChoice: async (model) => ({ ok: false, reason: `model ${model} unavailable` }),
    });

    await expect(hFail.mgr.start("tab-coord", "Fail before persist")).rejects.toThrow(
      /project.*anthropic\/claude-opus-5\.5:max.*unavailable/i,
    );
    expect(hFail.mgr.getDetailByTab("tab-coord")).toBeNull();
    expect(hFail.mgr.listSummaries()).toHaveLength(0);
    expect(hFail.sessions.get("tab-coord")?.swarm ?? null).toBeNull();
    expect(hFail.modelSwaps).toHaveLength(0);
    expect(hFail.sentRpc).toHaveLength(0);
    expect(hFail.callOrder).toEqual([]);
  });

  it("start() skips setSessionModel when coordinator tab already matches the configured model and thinking level", async () => {
    const hExact = createHarness({
      coordModel: "anthropic/claude-opus-5.5",
      coordThinkingLevel: "high",
      getRoleModels: () =>
        resolveAllSwarmRoleModels(
          { coordinator: "anthropic/claude-opus-5.5:high", worker: null, verifier: null },
          null,
        ),
    });

    await hExact.mgr.start("tab-coord", "Already on matching coordinator model and level");

    expect(hExact.modelSwaps).toHaveLength(0);
    expect(hExact.callOrder).toEqual(["setCoordinatorHostTools", "prompt:tab-coord"]);
    expect(hExact.mgr.getDetailByTab("tab-coord")!.meta.members[0]).toMatchObject({
      model: "anthropic/claude-opus-5.5",
      thinkingLevel: "high",
    });

    const hNoLevel = createHarness({
      coordModel: "anthropic/claude-opus-5.5",
      coordThinkingLevel: "high",
      getRoleModels: () =>
        resolveAllSwarmRoleModels(
          { coordinator: "anthropic/claude-opus-5.5", worker: null, verifier: null },
          null,
        ),
    });

    await hNoLevel.mgr.start("tab-coord", "Already on matching coordinator model without explicit level");

    expect(hNoLevel.modelSwaps).toHaveLength(0);
    expect(hNoLevel.mgr.getDetailByTab("tab-coord")!.meta.members[0]).toMatchObject({
      model: "anthropic/claude-opus-5.5",
      thinkingLevel: "high",
    });
  });

  it("add_member applies distinct worker and verifier role defaults, lets explicit args.model override, and lets explicit args.thinkingLevel override only the level", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: null,
      worker: "anthropic/claude-sonnet-5:medium",
      verifier: "openai/gpt-5.6:high",
    };
    const h = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
    });
    await h.mgr.start("tab-coord", "Role default member spawning");

    const wRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-rm-1",
      toolCallId: "t-rm-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-default", role: "worker", workspace: "shared", brief: "Implement slice" },
    });
    expect(wRes.ok).toBe(true);

    const vRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-rm-2",
      toolCallId: "t-rm-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "verifier-default", role: "verifier", workspace: "shared", brief: "Verify slice" },
    });
    expect(vRes.ok).toBe(true);

    const explicitModelRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-rm-3",
      toolCallId: "t-rm-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-explicit",
        role: "worker",
        workspace: "shared",
        model: "google/gemini-3-flash",
        thinkingLevel: "low",
        brief: "Quick task",
      },
    });
    expect(explicitModelRes.ok).toBe(true);

    const explicitThinkingRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-rm-4",
      toolCallId: "t-rm-4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-level-override",
        role: "worker",
        workspace: "shared",
        thinkingLevel: "xhigh",
        brief: "Deep task on role default model",
      },
    });
    expect(explicitThinkingRes.ok).toBe(true);

    const members = h.mgr.getDetailByTab("tab-coord")!.meta.members;
    const workerDefault = members.find((m) => m.handle === "worker-default")!;
    const verifierDefault = members.find((m) => m.handle === "verifier-default")!;
    const workerExplicit = members.find((m) => m.handle === "worker-explicit")!;
    const workerLevelOverride = members.find((m) => m.handle === "worker-level-override")!;

    expect(workerDefault).toMatchObject({ model: "anthropic/claude-sonnet-5", thinkingLevel: "medium" });
    expect(h.sessions.get(workerDefault.tabId)).toMatchObject({
      model: "anthropic/claude-sonnet-5",
      thinkingLevel: "medium",
    });

    expect(verifierDefault).toMatchObject({ model: "openai/gpt-5.6", thinkingLevel: "high" });
    expect(h.sessions.get(verifierDefault.tabId)).toMatchObject({
      model: "openai/gpt-5.6",
      thinkingLevel: "high",
    });

    expect(workerExplicit).toMatchObject({ model: "google/gemini-3-flash", thinkingLevel: "low" });
    expect(workerLevelOverride).toMatchObject({
      model: "anthropic/claude-sonnet-5",
      thinkingLevel: "xhigh",
    });
  });

  it("add_member returns a clear error naming configured worker or verifier role model and source when resolution fails", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: null,
      worker: "anthropic/claude-missing:high",
      verifier: null,
    };
    const projectModels: SwarmRoleModels = {
      coordinator: null,
      worker: null,
      verifier: "openai/gpt-unreachable",
    };
    const h = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, projectModels),
      resolveModelChoice: async (model) => ({ ok: false, reason: `provider down for ${model}` }),
    });
    await h.mgr.start("tab-coord", "Invalid worker and verifier models");

    const wRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-bad-1",
      toolCallId: "t-bad-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-bad", role: "worker", workspace: "shared", brief: "Work" },
    });
    expect(wRes.ok).toBe(false);
    if (!wRes.ok) {
      expect(wRes.error).toContain("global");
      expect(wRes.error).toContain("worker");
      expect(wRes.error).toContain("anthropic/claude-missing:high");
      expect(wRes.error).toContain("provider down for anthropic/claude-missing");
    }

    const vRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-bad-2",
      toolCallId: "t-bad-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "verifier-bad", role: "verifier", workspace: "shared", brief: "Verify" },
    });
    expect(vRes.ok).toBe(false);
    if (!vRes.ok) {
      expect(vRes.error).toContain("project");
      expect(vRes.error).toContain("verifier");
      expect(vRes.error).toContain("openai/gpt-unreachable");
      expect(vRes.error).toContain("provider down for openai/gpt-unreachable");
    }
  });

  it("start rolls back swarm state and host tools cleanly if setSessionModel rejects for the configured coordinator model", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: "anthropic/claude-opus-5:high",
      worker: null,
      verifier: null,
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarm-rollback-"));
    tempDirs.push(dir);
    const registryFile = path.join(dir, "registry.json");
    const sessions = new Map<string, OwnedSessionRecord>();
    sessions.set(
      "tab-coord",
      ownedSessionRecord({
        tabId: "tab-coord",
        sessionId: "sess-coord",
        projectCwd: "/proj",
        mode: "rpc-ui",
        model: "openai/gpt-6",
        thinkingLevel: "medium",
      }),
    );
    const hostRoles: Array<"coordinator" | "none"> = [];
    const sentRpc: RpcFrame[] = [];
    const mgr = new SwarmManager({
      registryFile,
      isEnabled: () => true,
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
      getSessions: () => [...sessions.values()],
      getSession: (tabId) => sessions.get(tabId),
      updateSession: (tabId, patch) => {
        const rec = sessions.get(tabId);
        if (rec) sessions.set(tabId, { ...rec, ...patch });
      },
      isLive: () => true,
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => true,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async (_tabId, role) => {
        hostRoles.push(role);
        return true;
      },
      sendRpc: (_tabId, cmd) => sentRpc.push(cmd),
      spawnWorker: async () => ({ tabId: "tab-w" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {
        throw new Error("RPC model switch timed out");
      },
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "abc123", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });

    await expect(mgr.start("tab-coord", "Should roll back cleanly")).rejects.toThrow(
      "RPC model switch timed out",
    );
    expect(hostRoles).toEqual(["coordinator", "none"]);
    expect(mgr.listSummaries()).toEqual([]);
    expect(mgr.getDetailByTab("tab-coord")).toBeNull();
    expect(sessions.get("tab-coord")?.swarm).toBeNull();
    expect(sentRpc).toEqual([]);
    mgr.dispose();
  });

  it("start() rejects concurrent starts and mid-probe turns while resolving a configured coordinator model", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: "anthropic/claude-opus-5:high",
      worker: null,
      verifier: null,
    };
    const gate = Promise.withResolvers<{ ok: true; model: string; thinkingLevel: string | null }>();
    const h1 = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
      resolveModelChoice: () => gate.promise,
    });

    const first = h1.mgr.start("tab-coord", "First swarm");
    await expect(h1.mgr.start("tab-coord", "Duplicate concurrent swarm")).rejects.toThrow(
      /already in progress/i,
    );
    gate.resolve({ ok: true, model: "anthropic/claude-opus-5", thinkingLevel: "high" });
    await expect(first).resolves.toMatchObject({ status: "active" });
    expect(h1.mgr.listSummaries()).toHaveLength(1);

    // A turn starting while resolveModelChoice is pending causes start() to abort cleanly.
    const gate2 = Promise.withResolvers<{ ok: true; model: string; thinkingLevel: string | null }>();
    const h2 = createHarness({
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
      resolveModelChoice: () => gate2.promise,
    });
    const pendingStart = h2.mgr.start("tab-coord", "Swarm raced by turn");
    h2.runningTabs.add("tab-coord");
    gate2.resolve({ ok: true, model: "anthropic/claude-opus-5", thinkingLevel: "high" });
    await expect(pendingStart).rejects.toThrow(/Wait for the current turn to finish/i);
    expect(h2.mgr.listSummaries()).toHaveLength(0);
    expect(h2.mgr.getDetailByTab("tab-coord")).toBeNull();
    expect(h2.modelSwaps).toHaveLength(0);
    expect(h2.sentRpc).toHaveLength(0);
  });

  it("start() uses explicit opts.title and delivers opts.kickoffContext only in the coordinator kickoff prompt", async () => {
    const h = createHarness();
    const summary = await h.mgr.start(
      "tab-coord",
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).',
      {
        title: "Ship auth",
        kickoffContext: "Full approved implementation plan\n\nStep 1: Add auth.",
      },
    );
    expect(summary.title).toBe("Ship auth");
    const page = h.mgr.listPostsByTab("tab-coord", 0, 10);
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]!.body).toBe(
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).',
    );
    expect(page.posts[0]!.body).not.toContain("Step 1: Add auth.");

    const kickoff = h.sentRpc.find((entry) => entry.tabId === "tab-coord" && entry.cmd.type === "prompt");
    expect(kickoff).toBeDefined();
    const msg = String(kickoff!.cmd.message);
    expect(msg).toContain('[omp-ui swarm mode activated — "Ship auth"');
    expect(msg).toContain("Approved implementation brief:\nFull approved implementation plan\n\nStep 1: Add auth.");
  });

  it("start() honors preserveSessionModel: true and keeps role-model override when omitted or false", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: "anthropic/claude-opus-5:high",
      worker: null,
      verifier: null,
    };
    const resolveChoice = vi.fn(async (model: string, thinkingLevel: string | null) => ({
      ok: true as const,
      model: model.split(":")[0]!,
      thinkingLevel: thinkingLevel ?? "high",
    }));
    const hPreserved = createHarness({
      coordModel: "openai/gpt-6",
      coordThinkingLevel: "medium",
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
      resolveModelChoice: resolveChoice,
    });

    await hPreserved.mgr.start("tab-coord", "Use staged model", { preserveSessionModel: true });
    expect(resolveChoice).not.toHaveBeenCalled();
    expect(hPreserved.modelSwaps).toEqual([]);
    const preservedDetail = hPreserved.mgr.getDetailByTab("tab-coord");
    expect(preservedDetail?.meta.members[0]).toMatchObject({
      model: "openai/gpt-6",
      thinkingLevel: "medium",
    });

    const hDefault = createHarness({
      coordModel: "openai/gpt-6",
      coordThinkingLevel: "medium",
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, null),
      resolveModelChoice: resolveChoice,
    });
    await hDefault.mgr.start("tab-coord", "Use role default", { preserveSessionModel: false });
    expect(resolveChoice).toHaveBeenCalledTimes(1);
    expect(hDefault.modelSwaps).toEqual([
      { tabId: "tab-coord", model: "anthropic/claude-opus-5", thinkingLevel: "high" },
    ]);
  });

  it("start() applies per-run roleModels overrides over preserveSessionModel and project/global defaults, persists on meta, and uses them at runtime and after rehydration", async () => {
    const globalModels: SwarmRoleModels = {
      coordinator: "anthropic/claude-opus-4:high",
      worker: "anthropic/claude-sonnet-4:medium",
      verifier: "anthropic/claude-haiku-4",
    };
    const projectModels: SwarmRoleModels = {
      coordinator: null,
      worker: "openrouter/google/gemini-4-neon:auto",
      verifier: null,
    };
    const resolveChoice = vi.fn(async (model: string, thinkingLevel: string | null) => {
      const [m, embedded] = model.includes(":") ? model.split(":") : [model, null];
      return {
        ok: true as const,
        model: m!,
        thinkingLevel: thinkingLevel ?? embedded ?? null,
      };
    });
    const h = createHarness({
      coordModel: "openai/gpt-5",
      coordThinkingLevel: "low",
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, projectModels),
      resolveModelChoice: resolveChoice,
    });

    await h.mgr.start("tab-coord", "Ship per-run models", {
      preserveSessionModel: true,
      roleModels: {
        coordinator: "openai/gpt-6:high",
        worker: "xai/grok-4:medium",
      },
    });

    // Explicit per-run coordinator model beats preserveSessionModel: true
    expect(h.modelSwaps).toEqual([
      { tabId: "tab-coord", model: "openai/gpt-6", thinkingLevel: "high" },
    ]);

    // Persisted on meta.roleModels
    const detail = h.mgr.getDetailByTab("tab-coord")!;
    expect(detail.meta.roleModels).toEqual({
      coordinator: "openai/gpt-6:high",
      worker: "xai/grok-4:medium",
      verifier: null,
    });

    // Kickoff prompt shows (run) for overridden roles and (global) for inherited verifier
    const kickoff = h.sentRpc.find(
      (r) => r.tabId === "tab-coord" && r.cmd.type === "prompt",
    );
    const msg = String(kickoff?.cmd.message ?? "");
    expect(msg).toContain("coordinator=openai/gpt-6:high (run)");
    expect(msg).toContain("worker=xai/grok-4:medium (run)");
    expect(msg).toContain("verifier=anthropic/claude-haiku-4 (global)");

    // coordinatorAddMember uses per-run worker override over project/global
    const addWorker = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-w",
      toolCallId: "tc-w",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "builder", role: "worker", brief: "Build it" },
    });
    expect(addWorker.ok).toBe(true);
    const builder = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "builder")!;
    expect(builder.model).toBe("xai/grok-4");
    expect(builder.thinkingLevel).toBe("medium");

    // coordinatorModels reports per-run overrides
    const modelsRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "models-1",
      toolCallId: "tc-m",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models" },
    });
    expect(modelsRes.ok).toBe(true);
    if (modelsRes.ok) {
      expect(modelsRes.text).toContain("xai/grok-4");
      expect(modelsRes.text).toContain("openai/gpt-6");
    }

    // alertCoordinatorPaused uses per-run overrides in fallbacks when builder pauses on quota
    h.mgr.onFrame(builder.tabId, {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit reached",
      },
    });
    h.mgr.onFrame(builder.tabId, { type: "agent_end", isTerminal: true });
    const pausePost = h.mgr
      .listPostsByTab("tab-coord", 0, 50)
      .posts.find((p) => p.kind === "system" && p.body.includes("@builder paused"));
    expect(pausePost?.body).toContain("openai/gpt-6");

    // Rehydration preserves meta.roleModels for subsequent add_member
    h.mgr.dispose();
    const reloaded = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getRoleModels: () => resolveAllSwarmRoleModels(globalModels, projectModels),
      getSessions: () => Array.from(h.sessions.values()),
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async ({ request, model, thinkingLevel }) => {
        const handle = request.swarm?.handle ?? "worker";
        const tabId = `tab-reloaded-${handle}`;
        h.sessions.set(
          tabId,
          ownedSessionRecord({
            tabId,
            sessionId: `sess-${handle}`,
            model: model ?? null,
            thinkingLevel: thinkingLevel ?? null,
            swarm: request.swarm
              ? {
                  swarmId: request.swarm.swarmId,
                  role: request.swarm.role,
                  handle: request.swarm.handle,
                  group: request.swarm.group,
                  coordinatorTabId: request.swarm.coordinatorTabId,
                }
              : null,
          }),
        );
        h.liveTabs.add(tabId);
        return { tabId };
      },
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: resolveChoice,
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "deadbeef", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(reloaded);
    reloaded.loadFromDisk();
    const rehydrated = reloaded.getDetailByTab("tab-coord");
    expect(rehydrated?.meta.roleModels).toEqual({
      coordinator: "openai/gpt-6:high",
      worker: "xai/grok-4:medium",
      verifier: null,
    });
    await reloaded.resumeFromUi("tab-coord");
    const addWorker2 = await reloaded.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-w2",
      toolCallId: "tc-w2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "builder-2", role: "worker", brief: "Build more" },
    });
    expect(addWorker2.ok).toBe(true);
    const builder2 = reloaded.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "builder-2")!;
    expect(builder2.model).toBe("xai/grok-4");
    expect(builder2.thinkingLevel).toBe("medium");
  });

  it("start() rejects invalid per-run coordinator model before persisting meta or switching host tools", async () => {
    const h = createHarness({
      resolveModelChoice: async (model) => ({
        ok: false,
        reason: `model ${model} not found`,
      }),
    });

    await expect(
      h.mgr.start("tab-coord", "Fail fast", {
        roleModels: { coordinator: "openai/missing-model" },
      }),
    ).rejects.toThrow('Selected swarm coordinator model "openai/missing-model" failed: model openai/missing-model not found');

    expect(h.mgr.getDetailByTab("tab-coord")).toBeNull();
    expect(h.mgr.listSummaries()).toEqual([]);
    expect(h.callOrder).toEqual([]);
  });

  it("logs Thinking and Standing by on agent_start/agent_end with activity event revision matching meta revision", async () => {
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Ship stage");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "parser", role: "worker", brief: "Parse AST" },
    });
    const parser = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "parser")!;

    h.events.length = 0;
    h.advanceNow(500);
    h.mgr.onFrame(parser.tabId, { type: "agent_start" });
    const revAfterStart = h.mgr.getDetailByTab("tab-coord")!.meta.revision;
    const startAct = h.events.find(
      (e) => e.kind === "activity" && e.activity?.memberId === parser.memberId && e.activity.label === "Thinking",
    );
    expect(startAct).toBeDefined();
    expect(startAct!.revision).toBe(revAfterStart);

    h.events.length = 0;
    h.advanceNow(500);
    h.mgr.onFrame(parser.tabId, { type: "agent_end" });
    const revAfterEnd = h.mgr.getDetailByTab("tab-coord")!.meta.revision;
    const endAct = h.events.find(
      (e) => e.kind === "activity" && e.activity?.memberId === parser.memberId && e.activity.label === "Standing by",
    );
    expect(endAct).toBeDefined();
    expect(endAct!.revision).toBe(revAfterEnd);

    const entries = h.mgr
      .listActivityByTab("tab-coord", summary.swarmId, 0, 500)
      .filter((e) => e.memberId === parser.memberId);
    expect(entries.map((e) => e.label)).toEqual(["Booting", "Thinking", "Standing by"]);
  });

  it("logs immediate tool label after agent_start, throttles bursts to trailing label, suppresses A-B-A, and re-arms after firing", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Throttle test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!;
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });

    // Immediate label A right after agent_start (not throttled by state change)
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label A" });
    const workerLabels = () =>
      h.mgr
        .listActivityByTab("tab-coord", summary.swarmId, 0, 500)
        .filter((e) => e.memberId === worker.memberId)
        .map((e) => e.label);
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A"]);

    // Burst B then C within 2s -> logs only C when timer fires
    h.advanceNow(500);
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label B" });
    h.advanceNow(400);
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label C" });
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A"]);

    h.advanceNow(1_200);
    await vi.advanceTimersByTimeAsync(1_600);
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A", "Label C"]);

    // Burst C -> D -> C within 2s (C already logged) -> cancels pending, logs nothing further
    h.advanceNow(200);
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label D" });
    h.advanceNow(200);
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label C" });
    h.advanceNow(2_500);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A", "Label C"]);

    // After throttle window, E logs immediately and a subsequent burst F arms a fresh timer
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label E" });
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A", "Label C", "Label E"]);
    h.advanceNow(300);
    h.mgr.onFrame(worker.tabId, { type: "tool_execution_start", toolName: "read", intent: "Label F" });
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A", "Label C", "Label E"]);
    h.advanceNow(1_800);
    await vi.advanceTimersByTimeAsync(1_800);
    expect(workerLabels()).toEqual(["Booting", "Thinking", "Label A", "Label C", "Label E", "Label F"]);
  });

  it("tracks awaitingHuman across pending/cleared edges, listSummaries reconciliation, and onExit", async () => {
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Approval tracking");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!;
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });

    // Pending edge
    h.awaitingHumanTabs.add(worker.tabId);
    h.mgr.onHumanAnswerPending(worker.tabId);
    // Cleared edge
    h.awaitingHumanTabs.delete(worker.tabId);
    h.mgr.onHumanAnswerCleared(worker.tabId);

    // Reconciled via listSummaries without explicit edge call
    h.awaitingHumanTabs.add(worker.tabId);
    h.mgr.listSummaries();

    // Exited while blocked -> no longer live -> ends Waiting on you
    h.liveTabs.delete(worker.tabId);
    h.mgr.onExit(worker.tabId, { exitCode: 0, intentional: true });

    const entries = h.mgr
      .listActivityByTab("tab-coord", summary.swarmId, 0, 500)
      .filter((e) => e.memberId === worker.memberId);
    expect(entries.map((e) => ({ label: e.label, awaitingHuman: e.awaitingHuman }))).toEqual([
      { label: "Booting", awaitingHuman: false },
      { label: "Thinking", awaitingHuman: false },
      { label: "Waiting on you", awaitingHuman: true },
      { label: "Thinking", awaitingHuman: false },
      { label: "Waiting on you", awaitingHuman: true },
      { label: "Thinking", awaitingHuman: false },
      { label: "Standing by", awaitingHuman: false },
    ]);
  });

  it("logs coordinator start entry, enforces closed fence, persists across reload, and guards mismatched swarmId", async () => {
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Persist activity");
    const initial = h.mgr.listActivityByTab("tab-coord", summary.swarmId, 0, 500);
    expect(initial).toHaveLength(1);
    expect(initial[0]!.label).toBe("Thinking");

    await h.mgr.stopFromUi("tab-coord");
    const countAfterClose = h.mgr.listActivityByTab("tab-coord", summary.swarmId, 0, 500).length;

    // Post-close coordinator frames must not append
    h.mgr.onFrame("tab-coord", { type: "agent_start" });
    h.mgr.onFrame("tab-coord", { type: "tool_execution_start", toolName: "bash", intent: "After close" });
    expect(h.mgr.listActivityByTab("tab-coord", summary.swarmId, 0, 500)).toHaveLength(countAfterClose);

    // Mismatched swarmId returns empty
    expect(h.mgr.listActivityByTab("tab-coord", "sw-other", 0, 500)).toEqual([]);

    // Second manager hydrating from disk returns persisted entries and appends nothing for closed swarm
    const mgr2 = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => [...h.sessions.values()],
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (m, l) => ({ ok: true, model: m, thinkingLevel: l }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "HEAD", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(mgr2);
    mgr2.loadFromDisk();
    const reloaded = mgr2.listActivityByTab("tab-coord", summary.swarmId, 0, 500);
    expect(reloaded).toHaveLength(countAfterClose);
    expect(mgr2.listActivityByTab("tab-coord", "sw-wrong", 0, 500)).toEqual([]);
  });

  it("normalizes a multi-line overlong pause reason into one bounded activity line that reloads cleanly", async () => {
    const h = createHarness();
    const summary = await h.mgr.start("tab-coord", "Pause label test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!;
    const rawPause = `Line one\nLine two\n${"x".repeat(150)}`;
    // Mutate member pause via internal runtime state via a usage limit, then test reload with multiline pauseReason
    const metaPath = path.join(path.dirname(h.registryFile), "swarms", summary.swarmId, "meta.json");
    const diskMeta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    const diskWorker = diskMeta.members.find((m: { memberId: string }) => m.memberId === worker.memberId);
    diskWorker.state = "paused";
    diskWorker.pauseReason = rawPause;
    fs.writeFileSync(metaPath, JSON.stringify(diskMeta, null, 2), "utf8");

    const mgr2 = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => [...h.sessions.values()],
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (m, l) => ({ ok: true, model: m, thinkingLevel: l }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "HEAD", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(mgr2);
    mgr2.loadFromDisk();

    const entries = mgr2
      .listActivityByTab("tab-coord", summary.swarmId, 0, 500)
      .filter((e) => e.memberId === worker.memberId && e.state === "paused");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.label).not.toContain("\n");
    expect(entries[0]!.label.length).toBeLessThanOrEqual(120);
    expect(entries[0]!.label.endsWith("…")).toBe(true);
  });

  it("messageMemberFromUi posts user-steer, chooses steer vs prompt, resumes parked, and unpauses paused members", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Direct message test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!;

    // Live + running turn -> atomic prompt + streamingBehavior: "steer" (#1885)
    h.runningTabs.add(worker.tabId);
    h.sentRpc.length = 0;
    await h.mgr.messageMemberFromUi("tab-coord", worker.memberId, "Check nulls");
    expect(h.sentRpc).toHaveLength(1);
    expect(h.sentRpc[0]!.cmd).toMatchObject({ type: "prompt", streamingBehavior: "steer" });
    const latest1 = h.mgr.listPostsByTab("tab-coord", 0, 10).posts.at(-1)!;
    expect(latest1).toMatchObject({ kind: "user-steer", to: ["worker"], body: "Check nulls" });

    // Live + idle -> atomic prompt + streamingBehavior: "steer" (#1885)
    h.runningTabs.delete(worker.tabId);
    h.sentRpc.length = 0;
    await h.mgr.messageMemberFromUi("tab-coord", worker.memberId, "Start next step");
    expect(h.sentRpc).toHaveLength(1);
    expect(h.sentRpc[0]!.cmd).toMatchObject({ type: "prompt", streamingBehavior: "steer" });

    // Non-live + paused -> unpauses and resumes
    h.mgr.onFrame(worker.tabId, {
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorId: OMP_ERROR_FLAG_USAGE_LIMIT },
    });
    h.mgr.onFrame(worker.tabId, { type: "agent_end" });
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!.state).toBe("paused");
    h.liveTabs.delete(worker.tabId);
    h.resumed.length = 0;
    await h.mgr.messageMemberFromUi("tab-coord", worker.memberId, "Try again");
    expect(h.resumed).toHaveLength(1);
    expect(h.resumed[0]!.tabId).toBe(worker.tabId);
    expect(h.resumed[0]!.initialCommands[0]).toMatchObject({ type: "prompt", message: "Try again" });
    expect(h.resumed[0]!.initialCommands[0]).not.toHaveProperty("streamingBehavior");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker")!.state).toBe("waiting");
  });

  it("steerFromUi supports group, all, direct paused member unpause, empty/retired rejection, and disabled gate", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Group steer test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "fix-a", role: "worker", group: "fix", brief: "Fix A" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-2",
      toolCallId: "tc-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "fix-b", role: "worker", group: "fix", brief: "Fix B" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-3",
      toolCallId: "tc-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "fix-paused", role: "worker", group: "fix", brief: "Fix P" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-4",
      toolCallId: "tc-4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "old-one", role: "worker", group: "retired-grp", brief: "Old" },
    });

    const members = h.mgr.getDetailByTab("tab-coord")!.meta.members;
    const fixA = members.find((m) => m.handle === "fix-a")!;
    const fixB = members.find((m) => m.handle === "fix-b")!;
    const fixP = members.find((m) => m.handle === "fix-paused")!;
    const oldOne = members.find((m) => m.handle === "old-one")!;

    // Pause fix-paused, park fix-b, retire old-one
    h.mgr.onFrame(fixP.tabId, {
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorId: OMP_ERROR_FLAG_USAGE_LIMIT },
    });
    h.mgr.onFrame(fixP.tabId, { type: "agent_end" });
    h.liveTabs.delete(fixB.tabId);
    await h.mgr.removeMemberFromUi("tab-coord", oldOne.memberId, true);

    // Group steer reaches fix-a (live) and fix-b (parked -> resumed), skips fix-paused
    h.sentRpc.length = 0;
    h.resumed.length = 0;
    await h.mgr.steerFromUi("tab-coord", "group:fix", "Keep error shape");
    const steerPost = h.mgr.listPostsByTab("tab-coord", 0, 20).posts.at(-1)!;
    expect(steerPost).toMatchObject({
      kind: "user-steer",
      to: ["group:fix"],
      resolvedMemberIds: [fixA.memberId, fixB.memberId],
    });
    expect(h.sentRpc.map((s) => s.tabId)).toEqual([fixA.tabId]);
    expect(h.resumed.map((r) => r.tabId)).toEqual([fixB.tabId]);

    // Retired-only group rejects
    await expect(
      h.mgr.steerFromUi("tab-coord", "group:retired-grp", "Anyone home?"),
    ).rejects.toThrow(/No eligible recipients/);

    // "all" includes coordinator
    h.sentRpc.length = 0;
    await h.mgr.steerFromUi("tab-coord", "all", "Status check");
    expect(h.sentRpc.some((s) => s.tabId === "tab-coord")).toBe(true);

    // Directly named paused member is unpaused and receives command
    h.sentRpc.length = 0;
    await h.mgr.steerFromUi("tab-coord", "fix-paused", "Resume now");
    expect(h.sentRpc.map((s) => s.tabId)).toEqual([fixP.tabId]);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "fix-paused")!.state).toBe("waiting");

    // Disabled gate rejects
    h.setEnabled(false);
    await expect(h.mgr.steerFromUi("tab-coord", "all", "Nope")).rejects.toThrow(/disabled/i);
  });

  it("preserves lastReadSeq for a recipient with a queued mention wake and logs a system post on partial resume failure", async () => {
    vi.useFakeTimers();
    const h = createHarness({ resumeFailCount: 1 });
    await h.mgr.start("tab-coord", "Wake & partial failure test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-1",
      toolCallId: "tc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "alpha", role: "worker", group: "fix", brief: "Alpha" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "add-2",
      toolCallId: "tc-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "beta", role: "worker", group: "fix", brief: "Beta" },
    });

    const members = h.mgr.getDetailByTab("tab-coord")!.meta.members;
    const alpha = members.find((m) => m.handle === "alpha")!;
    const beta = members.find((m) => m.handle === "beta")!;

    // Queue a mention wake for alpha (400ms debounce not yet flushed)
    const alphaReadBefore = alpha.lastReadSeq;
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "post-1",
      toolCallId: "tc-p1",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["alpha"], body: "Important unread mention" },
    });

    // Park beta so its resume will fail once (resumeFailCount: 1)
    h.liveTabs.delete(beta.tabId);
    h.sentRpc.length = 0;

    // Group steer must resolve (not reject), deliver to alpha, preserve alpha's lastReadSeq, and append system post naming @beta
    await h.mgr.steerFromUi("tab-coord", "group:fix", "Group guidance");
    expect(h.sentRpc.some((s) => s.tabId === alpha.tabId && s.cmd.message === "Group guidance")).toBe(true);
    const alphaAfterSteer = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "alpha")!;
    expect(alphaAfterSteer.lastReadSeq).toBe(alphaReadBefore);

    const postsAfter = h.mgr.listPostsByTab("tab-coord", 0, 20).posts;
    const failNotice = postsAfter.find((p) => p.kind === "system" && p.body.includes("did not reach @beta"));
    expect(failNotice).toBeDefined();

    // Flushing the queued mention wake still delivers the unread mention to alpha
    const sentBeforeFlush = h.sentRpc.length;
    await vi.advanceTimersByTimeAsync(500);
    const flushedToAlpha = h.sentRpc.slice(sentBeforeFlush).filter((s) => s.tabId === alpha.tabId);
    expect(flushedToAlpha).toHaveLength(1);
  });

  it("start() claims an untitled coordinator with opts.title and sends set_session_name before the kickoff prompt", async () => {
    for (const cachedTitle of [null, "New session"]) {
      const h = createHarness();
      h.sessions.set("tab-coord", { ...h.sessions.get("tab-coord")!, cachedTitle });

      await h.mgr.start("tab-coord", "Ship the feature", { title: "Ship It Weekly" });

      expect(h.sessions.get("tab-coord")!.cachedTitle).toBe("Ship It Weekly");
      const order = h.callOrder;
      const titleUpdate = order.indexOf("updateSession:cachedTitle:Ship It Weekly");
      const setName = order.indexOf("set_session_name:Ship It Weekly");
      const prompt = order.indexOf("prompt:tab-coord");
      expect(titleUpdate).toBeGreaterThanOrEqual(0);
      // cachedTitle updated strictly before the first broadcast()
      const firstBroadcast = h.broadcastSnapshots.findIndex((snap) =>
        snap.includes("updateSession:cachedTitle:Ship It Weekly"),
      );
      expect(firstBroadcast).toBeGreaterThanOrEqual(0);
      expect(setName).toBeGreaterThan(titleUpdate);
      expect(setName).toBeLessThan(prompt);
      const setNameCmd = h.sentRpc.find((s) => s.cmd.type === "set_session_name")!;
      expect(setNameCmd.cmd.name).toBe("Ship It Weekly");
      expect(String(setNameCmd.cmd.id)).toMatch(/^omp-ui-swarm-title-sw-/);
      const kickoffCmd = h.sentRpc.find((s) => s.cmd.type === "prompt")!;
      expect(String(kickoffCmd.cmd.id)).toMatch(/^omp-ui-swarm-kickoff-sw-/);
    }
  });

  it("start() falls back to planImplementationSource.planTitle when opts.title is omitted", async () => {
    const h = createHarness({
      coordPlanSource: {
        sourceTabId: "tab-planner",
        planTitle: "Implement Swarm Naming",
        planFilePath: "local://swarm-naming-plan.md",
      },
    });

    await h.mgr.start("tab-coord", "Execute the approved plan");

    expect(h.sessions.get("tab-coord")!.cachedTitle).toBe("Implement Swarm Naming");
    const order = h.callOrder;
    expect(order.indexOf("set_session_name:Implement Swarm Naming")).toBeLessThan(
      order.indexOf("prompt:tab-coord"),
    );
    expect(order).toContain("updateSession:cachedTitle:Implement Swarm Naming");
  });

  it("start() never overwrites a titled coordinator and respects a rename landing during startup awaits", async () => {
    const h = createHarness();
    h.sessions.set("tab-coord", { ...h.sessions.get("tab-coord")!, cachedTitle: "My rename" });

    await h.mgr.start("tab-coord", "Task", { title: "Ignored Title" });

    expect(h.sessions.get("tab-coord")!.cachedTitle).toBe("My rename");
    expect(h.sentRpc.some((s) => s.cmd.type === "set_session_name")).toBe(false);
    expect(h.callOrder).not.toContain("updateSession:cachedTitle:Ignored Title");
  });

  it("start() with a mid-start rename leaves the renamed title untouched and sends no set_session_name", async () => {
    const h = createHarness({ renameDuringStart: "Renamed Mid-Start" });

    await h.mgr.start("tab-coord", "Task", { title: "Ignored Title" });

    expect(h.sessions.get("tab-coord")!.cachedTitle).toBe("Renamed Mid-Start");
    expect(h.sentRpc.some((s) => s.cmd.type === "set_session_name")).toBe(false);
    expect(h.callOrder).not.toContain("updateSession:cachedTitle:Ignored Title");
  });

  it("start() with no explicit title leaves cachedTitle null and sends only the kickoff prompt", async () => {
    const h = createHarness();

    await h.mgr.start("tab-coord", "Direct swarm task");

    expect(h.sessions.get("tab-coord")!.cachedTitle).toBeNull();
    expect(h.sentRpc.filter((s) => s.tabId === "tab-coord").map((s) => s.cmd.type)).toEqual([
      "prompt",
    ]);
    expect(h.callOrder).not.toContain("set_session_name:Direct swarm task");
  });

  it("suppresses turnEnded for the coordinator too, latches through close until terminal agent_end", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Suppress test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Active swarm: coordinator AND worker are suppressed.
    expect(h.mgr.suppressesTurnEnded("tab-coord")).toBe(true);
    expect(h.mgr.suppressesTurnEnded(worker.tabId)).toBe(true);

    // Paused swarm keeps suppression.
    h.mgr.onSpendChanged(worker.tabId, 999);
    await h.mgr.stopFromUi("tab-coord");
    // (closed: base rule off, but see latch below via coordinator close path)
    const closedDetail = h.mgr.getDetailByTab("tab-coord")!.meta;
    expect(closedDetail.status).toBe("closed");

    // Re-open by starting a fresh swarm and tripping a spend pause.
    const h2 = createHarness();
    await h2.mgr.start("tab-coord", "Suppress test 2", { spendCapUsd: 1.0 });
    await h2.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker2 = h2.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h2.mgr.onSpendChanged(worker2.tabId, 2.0);
    expect(h2.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
    expect(h2.mgr.suppressesTurnEnded("tab-coord")).toBe(true);
    expect(h2.mgr.suppressesTurnEnded(worker2.tabId)).toBe(true);

    // Coordinator closes the swarm mid its own turn: the closing turn stays
    // suppressed until its terminal agent_end lands.
    const h3 = createHarness();
    await h3.mgr.start("tab-coord", "Suppress test 3");
    await h3.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    h3.runningTabs.add("tab-coord");
    await h3.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "All done." },
    });
    expect(h3.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");
    expect(h3.mgr.suppressesTurnEnded("tab-coord")).toBe(true);

    h3.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    h3.runningTabs.delete("tab-coord");
    expect(h3.mgr.suppressesTurnEnded("tab-coord")).toBe(false);
  });

  it("stopFromUi latches live workers through the aborted turn and clears on terminal agent_end", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Stop latch test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.runningTabs.add(worker.tabId);

    await h.mgr.stopFromUi("tab-coord");
    expect(h.aborted).toContain(worker.tabId);
    // Aborted turn's end must not notify: latch holds even though retired+closed.
    expect(h.mgr.suppressesTurnEnded(worker.tabId)).toBe(true);

    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    expect(h.mgr.suppressesTurnEnded(worker.tabId)).toBe(false);
  });

  it("hasInFlightWork tracks member turns, the wake window, and the wake->agent_start handoff", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 100 } });
    await h.mgr.start("tab-coord", "Working badge test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Booting member keeps the coordinator Working even after its own turn ends.
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);

    // Worker running a turn (state active).
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);

    // Awaiting async work keeps it true after terminal agent_end via live flag.
    h.runningTabs.add(worker.tabId);
    h.awaitingAsyncTabs.add(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!.state).toBe("waiting");
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);
    h.runningTabs.delete(worker.tabId);
    h.awaitingAsyncTabs.delete(worker.tabId);

    // All idle: false.
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);

    // Mention wake: true through the debounce window (pendingWake)…
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Follow up!" },
    });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);

    // …and across flushWake -> agent_start handoff (wakingPromptSent)…
    await vi.advanceTimersByTimeAsync(150);
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);

    // …agent_start makes it active; terminal end returns to idle false.
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);

    // Blocked member (awaiting human input) is not in flight.
    h.awaitingHumanTabs.add(worker.tabId);
    h.runningTabs.add(worker.tabId);
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);

    // ...but one blocked member must not mask another member's live turn.
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c3",
      toolCallId: "t3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-b", role: "worker", brief: "More work" },
    });
    const workerB = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-b")!;
    h.mgr.onFrame(workerB.tabId, { type: "agent_start" });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);
    h.mgr.onFrame(workerB.tabId, { type: "agent_end", isTerminal: true });
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);
    h.awaitingHumanTabs.delete(worker.tabId);
    h.runningTabs.delete(worker.tabId);

    // Non-coordinator tabs and closed swarms are never flagged.
    expect(h.mgr.hasInFlightWork(worker.tabId)).toBe(false);
    await h.mgr.stopFromUi("tab-coord");
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);
  });

  it("hasInFlightWork flips false while paused", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Paused badge test", { spendCapUsd: 1.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);
    h.mgr.onSpendChanged(worker.tabId, 2.0);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);
  });

  it("notifies completion once on close only, and never on stop or delete", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Notify test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });

    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "All\nwork landed." },
    });
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]).toEqual({
      tabId: "tab-coord",
      title: "Notify test",
      body: "All work landed.",
      cue: "turn",
    });
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.closeReason).toBe("completed");
    expect(h.clearedSwarmNotifications).toContain("tab-coord");

    // stopFromUi: closeReason stopped, no banner.
    const h2 = createHarness();
    await h2.mgr.start("tab-coord", "Stop notify test");
    await h2.mgr.stopFromUi("tab-coord");
    expect(h2.mgr.getDetailByTab("tab-coord")!.meta.closeReason).toBe("stopped");
    expect(h2.notifications).toHaveLength(0);

    // Delete/archive: closeReason deleted, no banner.
    const h3 = createHarness();
    await h3.mgr.start("tab-coord", "Delete notify test");
    await h3.mgr.onCoordinatorDeletedOrArchived("tab-coord");
    expect(h3.mgr.getDetailByTab("tab-coord")!.meta.closeReason).toBe("deleted");
    expect(h3.notifications).toHaveLength(0);
  });

  it("notifies with plan cue on dialog open, skips non-dialog pending, clears on answer", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Dialog notify test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Non-dialog pending (plain prompt queue): no banner.
    h.mgr.onHumanAnswerPending(worker.tabId);
    expect(h.notifications).toHaveLength(0);

    // Dialog open: plan-cue banner naming the member.
    h.mgr.onHumanAnswerPending(worker.tabId, true);
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]).toEqual({
      tabId: worker.tabId,
      title: "Dialog notify test",
      body: "@worker-a needs your input",
      cue: "plan",
    });

    // Answered: banner cleared.
    h.mgr.onHumanAnswerCleared(worker.tabId);
    expect(h.clearedSwarmNotifications).toContain(worker.tabId);
  });

  it("alert cue on spend-cap pause and coordinator quota pause", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Pause alert test", { spendCapUsd: 1.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.mgr.onSpendChanged(worker.tabId, 2.5);
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]!.cue).toBe("alert");
    expect(h.notifications[0]!.title).toBe("Swarm paused: Pause alert test");

    // resumeFromUi clears the coordinator banner.
    await h.mgr.resumeFromUi("tab-coord", { spendCapUsd: 10 });
    expect(h.clearedSwarmNotifications).toContain("tab-coord");
  });

  it("pauses the coordinator itself on quota exhaustion with an alert banner and clears banner via set_model", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Coord quota test");
    const coord = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!;
    h.mgr.onFrame("tab-coord", {
      type: "extension_ui_request",
      id: "s1",
      method: "setStatus",
      statusKey: LIMITS_STATUS_KEY,
      statusText: JSON.stringify({ windows: [{ label: "5h", utilization: 1, resetsAt: "2026-12-01T12:00:00Z" }] }),
    });
    h.mgr.onFrame("tab-coord", {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit",
      },
    });
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });

    const pausedCoord = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!;
    expect(pausedCoord.state).toBe("paused");
    expect(h.notifications.filter((n) => n.cue === "alert")).toHaveLength(1);
    expect(h.notifications[0]!.body).toContain(`@${coord.handle} paused`);

    // set_model on the paused coordinator resumes it and clears its banner.
    h.clearedSwarmNotifications.length = 0;
    await h.mgr.setMemberModelFromUi("tab-coord", coord.memberId, "anthropic/claude-opus-5.5", null);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!.state).not.toBe("paused");
    expect(h.clearedSwarmNotifications).toContain("tab-coord");
  });

  it("broadcasts when the coordinator hits its per-member wake cap so swarmWorking drops", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { maxWakesPerMember: 0, wakeDebounceMs: 20 } });
    await h.mgr.start("tab-coord", "Coord wake cap test");
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });

    // Mention to worker-a trips its per-member cap (0) -> worker paused +
    // system notice appended + coordinator wake queued for the notice.
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-cap-1",
      toolCallId: "t-cap-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-cap-2",
      toolCallId: "t-cap-2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake (hits worker cap)" },
    });
    await vi.advanceTimersByTimeAsync(30);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!.state).toBe("paused");

    // The coordinator's own wake (queued with the notice at ~20ms, its own
    // debounce expiring at ~40ms) is pending here.
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(true);
    const broadcastsBefore = h.broadcastSnapshots.length;
    await vi.advanceTimersByTimeAsync(30);
    expect(h.mgr.hasInFlightWork("tab-coord")).toBe(false);
    expect(h.broadcastSnapshots.length).toBeGreaterThan(broadcastsBefore);

    // Coordinator per-member wake cap trips a swarm-wide pause so the user can Resume with extraWakes.
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("paused");
  });

  it("emits zero completion notifications when coordinatorClose races a closed swarm", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Double close test");
    await h.mgr.stopFromUi("tab-coord");
    expect(h.notifications).toHaveLength(0);

    // Coordinator's queued close lands after the user stopped the swarm: no spurious banner.
    const res = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-dc-1",
      toolCallId: "t-dc-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "Too late." },
    });
    expect(res.ok).toBe(true);
    expect(h.notifications).toHaveLength(0);
  });

  it("steerFromUi on a quota-paused coordinator clears its swarm banner", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Steer unpause test");
    const coord = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!;

    h.mgr.onFrame("tab-coord", {
      type: "extension_ui_request",
      id: "s1",
      method: "setStatus",
      statusKey: LIMITS_STATUS_KEY,
      statusText: JSON.stringify({ windows: [{ label: "5h", utilization: 1, resetsAt: "2026-12-01T12:00:00Z" }] }),
    });
    h.mgr.onFrame("tab-coord", {
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorId: OMP_ERROR_FLAG_USAGE_LIMIT, errorMessage: "usage limit" },
    });
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!.state).toBe("paused");
    h.clearedSwarmNotifications.length = 0;

    await h.mgr.steerFromUi("tab-coord", coord.handle, "Switched models, keep going");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.role === "coordinator")!.state).not.toBe("paused");
    expect(h.clearedSwarmNotifications).toContain("tab-coord");
  });

  it("does not fire a quota-pause banner on a closed swarm's coordinator follow-up turn", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Closed quota test");
    await h.mgr.stopFromUi("tab-coord");
    h.notifications.length = 0;

    // Post-swarm follow-up turn on the coordinator hits a usage limit: the
    // member-level pause bookkeeping still runs, but no swarm banner may fire.
    h.mgr.onFrame("tab-coord", {
      type: "extension_ui_request",
      id: "s1",
      method: "setStatus",
      statusKey: LIMITS_STATUS_KEY,
      statusText: JSON.stringify({ windows: [{ label: "5h", utilization: 1, resetsAt: "2026-12-01T12:00:00Z" }] }),
    });
    h.mgr.onFrame("tab-coord", {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit",
      },
    });
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });

    expect(h.notifications).toHaveLength(0);
  });

  it("action: models returns bounded ranked output, probes each distinct provider once, filters unreachable, handles discovered:false, and refuses workers", async () => {
    const probe = vi.fn(async (provider: string) => {
      if (provider === "xai") return false;
      if (provider === "deepseek") throw new Error("probe timeout");
      return true;
    });
    const catalog: ModelCatalogSnapshot = {
      discovered: true,
      error: null,
      models: [
        { provider: "openai", id: "cand-1", name: "Cand 1", thinking: { efforts: ["low", "high"] } },
        { provider: "openai", id: "cand-2", name: "Cand 2" },
        { provider: "openai", id: "cand-3", name: "Cand 3" },
        { provider: "openai", id: "cand-4", name: "Cand 4" },
        { provider: "openai", id: "cand-5", name: "Cand 5" },
        { provider: "anthropic", id: "claude-sonnet-5", name: "Claude Sonnet 5" },
        { provider: "anthropic", id: "claude-opus-5.5", name: "Claude Opus 5.5" },
        { provider: "google", id: "gemini-4-neon", name: "Gemini 4 Neon" },
        { provider: "xai", id: "grok-3", name: "Grok 3" },
        { provider: "deepseek", id: "deepseek-r1", name: "DeepSeek R1" },
      ],
    };

    const h = createHarness({
      coordModel: "anthropic/claude-opus-5.5",
      getFavorites: () => ["openai/cand-5"],
      getRoleModels: () =>
        resolveAllSwarmRoleModels(
          { coordinator: null, worker: null, verifier: "google/gemini-4-neon" },
          null,
        ),
      getModelCatalog: async () => catalog,
      isProviderReachable: probe,
    });
    await h.mgr.start("tab-coord", "Models discovery test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-m-add",
      toolCallId: "t-m-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-a",
        role: "worker",
        model: "openai/cand-1",
        brief: "Work",
      },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Unfiltered query probes each distinct provider ONCE across multiple models per provider
    const allRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-m-1",
      toolCallId: "t-m-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models" },
    });
    expect(allRes.ok).toBe(true);
    if (!allRes.ok) throw new Error("expected ok");
    expect(probe).toHaveBeenCalledTimes(5);
    expect(probe.mock.calls.map(([p]) => p).sort()).toEqual([
      "anthropic",
      "deepseek",
      "google",
      "openai",
      "xai",
    ]);
    // Unreachable providers (false and thrown) are filtered out of candidates and surfaced
    expect(allRes.text).toContain("openai/cand-5");
    expect(allRes.text).not.toContain("xai/grok-3");
    expect(allRes.text).not.toContain("deepseek/deepseek-r1");
    expect(allRes.text).toContain("xai");
    expect(allRes.text).toContain("deepseek");

    // Bounded ranked output with provider filter + limit: probes only openai once, ranks favorite in top 2
    probe.mockClear();
    const limitedRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-m-2",
      toolCallId: "t-m-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models", provider: "openai", limit: 2 },
    });
    expect(limitedRes.ok).toBe(true);
    if (!limitedRes.ok) throw new Error("expected ok");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("openai");
    const shownOpenAi = new Set(limitedRes.text.match(/openai\/cand-\d/g) ?? []);
    expect(shownOpenAi.has("openai/cand-5")).toBe(true);
    expect(shownOpenAi.size).toBeLessThanOrEqual(2);

    // excludeProvider + query pre-filter before probing
    probe.mockClear();
    const filteredRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-m-3",
      toolCallId: "t-m-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models", excludeProvider: "anthropic", query: "gemini" },
    });
    expect(filteredRes.ok).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("google");

    // Non-coordinator member is refused
    const workerRes = await h.mgr.handleHostToolCall(worker.tabId, worker.sessionId, {
      id: "c-m-4",
      toolCallId: "t-m-4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models" },
    });
    expect(workerRes.ok).toBe(false);
    if (!workerRes.ok) {
      expect(workerRes.error).toMatch(/Only @coordinator/);
    }

    // discovered: false skips reachability probes and still surfaces healthy roster/role defaults
    const probeUnavailable = vi.fn(async () => true);
    const hUnavail = createHarness({
      coordModel: "anthropic/claude-opus-5.5",
      getRoleModels: () =>
        resolveAllSwarmRoleModels(
          { coordinator: null, worker: null, verifier: "google/gemini-4-neon" },
          null,
        ),
      getModelCatalog: async () => ({
        models: [],
        discovered: false,
        error: "omp catalog probe failed",
      }),
      isProviderReachable: probeUnavailable,
    });
    await hUnavail.mgr.start("tab-coord", "Catalog unavailable test");
    await hUnavail.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-mu-add",
      toolCallId: "t-mu-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-b",
        role: "worker",
        model: "openai/gpt-6.2-sol",
        brief: "Work",
      },
    });
    const unavailRes = await hUnavail.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-mu-1",
      toolCallId: "t-mu-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "models" },
    });
    expect(unavailRes.ok).toBe(true);
    expect(probeUnavailable).not.toHaveBeenCalled();
    if (unavailRes.ok) {
      expect(unavailRes.text).toMatch(/omp catalog probe failed|unavailable|not discovered/i);
      expect(unavailRes.text).toContain("anthropic/claude-opus-5.5");
      expect(unavailRes.text).toContain("openai/gpt-6.2-sol");
      expect(unavailRes.text).toContain("google/gemini-4-neon");
    }
  });

  it("alertCoordinatorPaused includes sync fallback hints excluding paused provider, models/set_model guidance, and coordinator UI copy", async () => {
    const h = createHarness({
      coordModel: "openai/gpt-6.2-sol",
      getRoleModels: () =>
        resolveAllSwarmRoleModels(
          { coordinator: null, worker: null, verifier: "google/gemini-4-neon" },
          null,
        ),
      getFavorites: () => ["anthropic/claude-opus-5.5", "openrouter/moonshot/kimi-k2"],
    });
    await h.mgr.start("tab-coord", "Pause alert guidance test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-pa-1",
      toolCallId: "t-pa-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-a",
        role: "worker",
        model: "anthropic/claude-sonnet-5",
        brief: "Work",
      },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    h.mgr.onFrame(worker.tabId, {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit reached",
      },
    });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });

    const workerNotice = h.mgr
      .listPostsByTab("tab-coord", 0, 50)
      .posts.find((p) => p.kind === "system" && p.body.includes("@worker-a paused"));
    expect(workerNotice).toBeDefined();
    expect(workerNotice!.body).toContain("Suggested alternatives (different provider; quota not verified):");
    expect(workerNotice!.body).toContain("openai/gpt-6.2-sol");
    expect(workerNotice!.body).toContain("google/gemini-4-neon");
    expect(workerNotice!.body).toContain("openrouter/moonshot/kimi-k2");
    expect(workerNotice!.body).not.toContain("anthropic/claude-opus-5.5");
    expect(workerNotice!.body).toContain('action="models" excludeProvider="anthropic"');
    expect(workerNotice!.body).toContain('action="set_model"');
    expect(workerNotice!.body).toContain("post a mention to @worker-a");

    // Coordinator itself pausing uses Swarm UI copy instead of coordinator tool hints
    h.mgr.onFrame("tab-coord", {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit reached",
      },
    });
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });

    const coordNotice = h.mgr
      .listPostsByTab("tab-coord", 0, 50)
      .posts.find((p) => p.kind === "system" && p.body.includes("@coordinator paused"));
    expect(coordNotice).toBeDefined();
    expect(coordNotice!.body).toContain("switch @coordinator's model in the Swarm UI to resume.");
    expect(coordNotice!.body).not.toContain('action="models"');
    expect(coordNotice!.body).not.toContain('action="set_model"');
  });

  it("set_model inherits coordinator model when omitted without copying thinkingLevel, refuses invalid inheritance, and reminds to re-mention after clearing pause", async () => {
    const h = createHarness({
      coordModel: "openai/gpt-6.2-sol",
      coordThinkingLevel: "high",
    });
    await h.mgr.start("tab-coord", "Model inheritance test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-add",
      toolCallId: "t-sm-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-a",
        role: "worker",
        model: "anthropic/claude-sonnet-5",
        thinkingLevel: "medium",
        brief: "Work",
      },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Omitting model for a non-paused worker copies coordinator model with thinkingLevel=null (not coordinator's "high")
    const inheritedRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-1",
      toolCallId: "t-sm-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-a" },
    });
    expect(inheritedRes.ok).toBe(true);
    if (inheritedRes.ok) {
      expect(inheritedRes.text).toContain("openai/gpt-6.2-sol");
      expect(inheritedRes.text).not.toContain("Cleared pause");
    }
    expect(h.modelSwaps.at(-1)).toEqual({
      tabId: worker.tabId,
      model: "openai/gpt-6.2-sol",
      thinkingLevel: null,
    });

    // Pause worker-a and switch with explicit thinkingLevel while omitting model -> clears pause with re-mention reminder
    h.mgr.onFrame(worker.tabId, {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit",
      },
    });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!.state).toBe("paused");

    const unpauseRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-2",
      toolCallId: "t-sm-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-a", thinkingLevel: "low" },
    });
    expect(unpauseRes.ok).toBe(true);
    if (unpauseRes.ok) {
      expect(unpauseRes.text).toContain(
        "Cleared pause (state=waiting); post a mention to @worker-a on the board to resume withheld work.",
      );
    }
    expect(h.modelSwaps.at(-1)).toEqual({
      tabId: worker.tabId,
      model: "openai/gpt-6.2-sol",
      thinkingLevel: "low",
    });

    // Targeting @coordinator with omitted model is refused
    const coordOmitted = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-3",
      toolCallId: "t-sm-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "coordinator" },
    });
    expect(coordOmitted.ok).toBe(false);
    if (!coordOmitted.ok) {
      expect(coordOmitted.error).toBe("model (provider/id) is required.");
    }

    // Omitting model when @coordinator is paused is refused
    h.mgr.onFrame("tab-coord", {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit",
      },
    });
    h.mgr.onFrame("tab-coord", { type: "agent_end", isTerminal: true });
    const pausedCoordInherit = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-4",
      toolCallId: "t-sm-4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-a" },
    });
    expect(pausedCoordInherit.ok).toBe(false);
    if (!pausedCoordInherit.ok) {
      expect(pausedCoordInherit.error).toMatch(/coordinator has no active model to inherit/i);
    }

    // Omitting model when @coordinator has no model is refused
    const hNoCoordModel = createHarness({ coordModel: null });
    await hNoCoordModel.mgr.start("tab-coord", "No coord model test");
    await hNoCoordModel.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-5",
      toolCallId: "t-sm-5",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-b", role: "worker", brief: "Work" },
    });
    const noModelInherit = await hNoCoordModel.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-sm-6",
      toolCallId: "t-sm-6",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-b" },
    });
    expect(noModelInherit.ok).toBe(false);
    if (!noModelInherit.ok) {
      expect(noModelInherit.error).toMatch(/coordinator has no active model to inherit/i);
    }
  });

  it("action: title updates, sanitizes, truncates, locks, no-ops idempotently, refuses invalid/closed/worker calls, and survives restart", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Direct task");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-add",
      toolCallId: "t-t-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;

    // Initially unlocked -> setting the same title locks once and bumps revision
    const initialMeta = h.mgr.getDetailByTab("tab-coord")!.meta;
    expect(initialMeta.title).toBe("Direct task");
    expect(initialMeta.titleLocked).toBeUndefined();
    const revBeforeLock = initialMeta.revision;
    const postsBefore = h.mgr.listPostsByTab("tab-coord", 0, 50).posts.length;
    const activityBefore = h.events.filter((e) => e.kind === "activity").length;
    const setNameBefore = h.sentRpc.filter((s) => s.cmd.type === "set_session_name").length;

    const lockSameRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-1",
      toolCallId: "t-t-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "Direct task" },
    });
    expect(lockSameRes.ok).toBe(true);
    if (lockSameRes.ok) {
      expect(lockSameRes.text).toBe('Swarm title updated to "Direct task".');
    }
    const afterLock = h.mgr.getDetailByTab("tab-coord")!.meta;
    expect(afterLock.titleLocked).toBe(true);
    expect(afterLock.revision).toBe(revBeforeLock + 1);

    // Calling again with same title when already locked is a pure no-op (no revision bump, no event)
    const eventsBeforeNoop = h.events.length;
    const broadcastsBeforeNoop = h.broadcastSnapshots.length;
    const noopRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-2",
      toolCallId: "t-t-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "Direct task" },
    });
    expect(noopRes.ok).toBe(true);
    if (noopRes.ok) {
      expect(noopRes.text).toBe('Swarm title unchanged ("Direct task").');
    }
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.revision).toBe(afterLock.revision);
    expect(h.events.length).toBe(eventsBeforeNoop);
    expect(h.broadcastSnapshots.length).toBe(broadcastsBeforeNoop);

    // Sanitizes newlines/control chars and emits meta without board post, activity entry, or set_session_name
    const sanitizeRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-3",
      toolCallId: "t-t-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "  Auth\n\x07\tCutover  " },
    });
    expect(sanitizeRes.ok).toBe(true);
    const sanitizedTitle = h.mgr.getDetailByTab("tab-coord")!.meta.title;
    expect(sanitizedTitle).toBe("Auth Cutover");
    expect(h.mgr.listPostsByTab("tab-coord", 0, 50).posts.length).toBe(postsBefore);
    expect(h.events.filter((e) => e.kind === "activity").length).toBe(activityBefore);
    expect(h.sentRpc.filter((s) => s.cmd.type === "set_session_name").length).toBe(setNameBefore);

    // Truncates titles longer than 80 chars
    const longRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-4",
      toolCallId: "t-t-4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "A".repeat(120) },
    });
    expect(longRes.ok).toBe(true);
    const longTitle = h.mgr.getDetailByTab("tab-coord")!.meta.title;
    expect(longTitle.length).toBeLessThanOrEqual(80);

    // Refuses empty, whitespace-only, control-only, non-string, and worker calls
    for (const badTitle of ["", "   \n\t ", "\x00\x07", 42, undefined]) {
      const badRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
        id: `c-t-bad-${String(badTitle)}`,
        toolCallId: `t-t-bad-${String(badTitle)}`,
        toolName: SWARM_COORDINATOR_TOOL_NAME,
        args: { action: "title", title: badTitle },
      });
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.error).toBe("title must be a non-empty string.");
      }
    }
    const workerTitleRes = await h.mgr.handleHostToolCall(worker.tabId, worker.sessionId, {
      id: "c-t-worker",
      toolCallId: "t-t-worker",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "Worker Hijack" },
    });
    expect(workerTitleRes.ok).toBe(false);
    if (!workerTitleRes.ok) {
      expect(workerTitleRes.error).toMatch(/Only @coordinator/);
    }

    // Survives restart (loadFromDisk) and blocks late onCoordinatorTitleChanged overwrites
    const setFinal = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-final",
      toolCallId: "t-t-final",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "Locked Swarm Title" },
    });
    expect(setFinal.ok).toBe(true);

    const reloaded = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => [...h.sessions.values()],
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "deadbeef", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(reloaded);
    reloaded.loadFromDisk();

    expect(reloaded.getDetailByTab("tab-coord")!.meta.title).toBe("Locked Swarm Title");
    expect(reloaded.getDetailByTab("tab-coord")!.meta.titleLocked).toBe(true);
    const revAfterReload = reloaded.getDetailByTab("tab-coord")!.meta.revision;
    reloaded.onCoordinatorTitleChanged("tab-coord", "Late Auto Title");
    expect(reloaded.getDetailByTab("tab-coord")!.meta.title).toBe("Locked Swarm Title");
    expect(reloaded.getDetailByTab("tab-coord")!.meta.revision).toBe(revAfterReload);

    // Refuses title change on closed swarm
    await h.mgr.stopFromUi("tab-coord");
    const closedRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-t-closed",
      toolCallId: "t-t-closed",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "title", title: "Too Late" },
    });
    expect(closedRes.ok).toBe(false);
    if (!closedRes.ok) {
      expect(closedRes.error).toBe("Cannot change title of a closed swarm.");
    }
  });

  it("start() with explicit opts.title sets titleLocked and blocks late onCoordinatorTitleChanged after loadFromDisk()", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Long task description", { title: "Explicit\nSwarm Title" });
    const meta = h.mgr.getDetailByTab("tab-coord")!.meta;
    expect(meta.titleLocked).toBe(true);
    expect(meta.title).not.toMatch(/[\r\n]/);

    const reloaded = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => [...h.sessions.values()],
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "deadbeef", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(reloaded);
    reloaded.loadFromDisk();

    const lockedTitle = reloaded.getDetailByTab("tab-coord")!.meta.title;
    expect(reloaded.getDetailByTab("tab-coord")!.meta.titleLocked).toBe(true);
    reloaded.onCoordinatorTitleChanged("tab-coord", "Late Session Auto Title");
    expect(reloaded.getDetailByTab("tab-coord")!.meta.title).toBe(lockedTitle);
  });

  it("start() records baselineSpendUsd for delta spend tracking and rolls back cleanly on failure", async () => {
    const h = createHarness({
      getSessionSpendCost: (id) => (id === "tab-coord" ? 1.23456 : null),
    });
    await h.mgr.start("tab-coord", "Ship delta spend");
    const detail = h.mgr.getDetailByTab("tab-coord")!;
    const coord = detail.meta.members.find((m) => m.role === "coordinator")!;
    expect(coord.baselineSpendUsd).toBe(1.2346);
    expect(coord.spendUsd).toBe(0);
    expect(detail.meta.totalSpendUsd).toBe(0);
    expect(detail.summary.totalSpendUsd).toBe(0);

    // Spend below baseline stays 0; spend above baseline counts only the delta.
    h.mgr.onSpendChanged("tab-coord", 1.1);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBe(0);
    h.mgr.onSpendChanged("tab-coord", 1.75);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBeCloseTo(0.5154, 4);

    // Non-positive or non-finite values omit baselineSpendUsd and start at 0.
    const hZero = createHarness({ getSessionSpendCost: () => Number.NaN });
    await hZero.mgr.start("tab-coord", "NaN spend");
    const zeroDetail = hZero.mgr.getDetailByTab("tab-coord")!;
    expect(zeroDetail.meta.totalSpendUsd).toBe(0);
    expect(zeroDetail.meta.members[0]!.baselineSpendUsd).toBeUndefined();

    // Rollback on host-tool failure clears swarm state and memberRuntime cleanly.
    const hFail = createHarness({
      hostToolsAck: false,
      getSessionSpendCost: () => 2.5,
    });
    await expect(hFail.mgr.start("tab-coord", "Fail host tools")).rejects.toThrow(
      /registering swarm coordinator host tools/i,
    );
    expect(hFail.mgr.getDetailByTab("tab-coord")).toBeNull();
    expect(hFail.sessions.get("tab-coord")?.swarm ?? null).toBeNull();
  });

  it("handles unexpected onExit, non-quota assistant error, and stall-abort by pausing and alerting coordinator", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Error visibility test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-err-1",
      toolCallId: "t-err-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    h.mgr.onExit(worker.tabId, { exitCode: 137, intentional: false });
    let updated = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(updated.state).toBe("paused");
    expect(updated.pauseReason).toContain("code 137");

    // Unpause via UI, then hit non-quota assistant error
    await h.mgr.unpauseMemberFromUi("tab-coord", worker.memberId);
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    h.mgr.onFrame(worker.tabId, {
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorMessage: "upstream 502 bad gateway" },
    });
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    updated = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(updated.state).toBe("paused");
    expect(updated.pauseReason).toContain("upstream 502 bad gateway");

    // Unpause via UI, then hit stall-abort
    await h.mgr.unpauseMemberFromUi("tab-coord", worker.memberId);
    h.mgr.onFrame(worker.tabId, { type: "agent_start" });
    h.mgr.onStallAbort(worker.tabId);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    updated = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    expect(updated.state).toBe("paused");
    expect(updated.pauseReason).toBe("Stream stalled and aborted by watchdog");
  });

  it("supports pauseFromUi, abortMemberFromUi, unpauseMemberFromUi, preserveWorktree, and branch suffixing", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Controls & branch suffix test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-ctl-1",
      toolCallId: "t-ctl-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "worktree", brief: "First" },
    });
    const w1 = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    const firstBranch = w1.worktreeBranch!;
    expect(firstBranch).toMatch(/^swarm\/.+-worker-a$/);

    // pauseFromUi + resumeFromUi
    const paused = await h.mgr.pauseFromUi("tab-coord");
    expect(paused.status).toBe("paused");
    const resumed = await h.mgr.resumeFromUi("tab-coord");
    expect(resumed.status).toBe("active");

    // abortMemberFromUi
    await h.mgr.abortMemberFromUi("tab-coord", w1.memberId);
    expect(h.aborted).toContain(w1.tabId);

    // remove_member with preserveWorktree: true
    const remRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-ctl-2",
      toolCallId: "t-ctl-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "remove_member", handle: "worker-a", preserveWorktree: true },
    });
    expect(remRes.ok).toBe(true);
    expect(remRes.ok && remRes.text).toContain("preserved its worktree");

    // Re-adding same handle gets -2 branch suffix
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-ctl-3",
      toolCallId: "t-ctl-3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "worktree", brief: "Second" },
    });
    const w2 = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a" && m.state !== "retired")!;
    expect(w2.worktreeBranch).toBe(`${firstBranch}-2`);
  });

  it("cold-restart pauses active swarm with in-flight members and resumeFromUi replays undelivered mentions", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { wakeDebounceMs: 20 } });
    await h.mgr.start("tab-coord", "Cold restart test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-cr-1",
      toolCallId: "t-cr-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    h.mgr.dispose();

    // Simulate fresh boot with no live tabs
    h.liveTabs.clear();
    const reloaded = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => Array.from(h.sessions.values()),
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: () => false,
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async () => true,
      sendRpc: () => {},
      spawnWorker: async () => ({ tabId: "tab-unused" }),
      resumeWorker: async () => {},
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "deadbeef", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(reloaded);
    reloaded.loadFromDisk();
    const detail = reloaded.getDetailByTab("tab-coord")!;
    expect(detail.meta.status).toBe("paused");
    expect(detail.meta.pauseReason).toContain("App restarted while swarm was active");
  });

  it("prevents agent set_model from bypassing a worker wake-limit pause while UI unpause grants extraWakes", async () => {
    vi.useFakeTimers();
    const h = createHarness({ limits: { maxWakesPerMember: 1, wakeDebounceMs: 20 } });
    await h.mgr.start("tab-coord", "Wake cap fence test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wf-add",
      toolCallId: "t-wf-add",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "shared", brief: "Work" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });

    // Trigger 2 mentions so worker hits the 1-wake limit and pauses
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wf-p1",
      toolCallId: "t-wf-p1",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 1" },
    });
    await vi.advanceTimersByTimeAsync(25);
    h.mgr.onFrame(worker.tabId, { type: "agent_end", isTerminal: true });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wf-p2",
      toolCallId: "t-wf-p2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker-a"], body: "Wake 2" },
    });
    await vi.advanceTimersByTimeAsync(25);

    let m = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((x) => x.memberId === worker.memberId)!;
    expect(m.state).toBe("paused");
    expect(m.pauseReason).toMatch(/wake limit/i);

    // Coordinator agent set_model must NOT clear the wake-limit pause or grant extraWakes
    const swapRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c-wf-swap",
      toolCallId: "t-wf-swap",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "set_model", handle: "worker-a", model: "anthropic/claude-sonnet-4" },
    });
    expect(swapRes.ok).toBe(true);
    m = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((x) => x.memberId === worker.memberId)!;
    expect(m.model).toBe("anthropic/claude-sonnet-4");
    expect(m.state).toBe("paused");
    expect(m.extraWakes).toBeUndefined();

    // Explicit UI unpause clears the pause and grants +20 extraWakes headroom
    const unpaused = await h.mgr.unpauseMemberFromUi("tab-coord", worker.memberId);
    expect(unpaused.state).toBe("waiting");
    expect(unpaused.extraWakes).toBe(20);
  });
});

describe("SwarmManager reopen on user follow-up", () => {
  type Harness = ReturnType<typeof createHarness>;

  function restartManager(h: Harness): SwarmManager {
    h.mgr.dispose();
    const mgr = new SwarmManager({
      registryFile: h.registryFile,
      isEnabled: () => true,
      getSessions: () => [...h.sessions.values()],
      getSession: (id) => h.sessions.get(id),
      updateSession: () => {},
      isLive: (id) => h.liveTabs.has(id),
      isTurnRunning: (id) => h.runningTabs.has(id),
      isTurnAwaitingAsyncWork: () => false,
      awaitingHumanAnswer: () => false,
      isViewed: () => false,
      activeModeConflict: () => null,
      setCoordinatorHostTools: async (_tabId, role) => {
        h.callOrder.push(`restarted:setCoordinatorHostTools:${role}`);
        return true;
      },
      sendRpc: (tabId, cmd) => {
        if (cmd.type === "prompt") h.callOrder.push(`restarted:prompt:${tabId}`);
        h.sentRpc.push({ tabId, cmd });
      },
      spawnWorker: async () => ({ tabId: "unused" }),
      resumeWorker: async (tabId, initialCommands) => {
        h.callOrder.push(`restarted:resume:${mgr.getDetailByTab(tabId)?.meta.status}`);
        h.resumed.push({ tabId, initialCommands });
        h.liveTabs.add(tabId);
      },
      parkWorker: async () => true,
      settleMember: async () => true,
      abortMember: () => {},
      setSessionModel: async () => {},
      resolveModelChoice: async (m, l) => ({ ok: true, model: m, thinkingLevel: l }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async () => ({ baseRef: "HEAD", baseBranch: "main" }),
      landedFinishWorktree: async () => ({ ok: true, destination: "main" }),
      broadcast: () => {},
      emitEvent: () => {},
    });
    managers.push(mgr);
    mgr.loadFromDisk();
    return mgr;
  }

  async function addWorker(h: Harness, handle: string): Promise<void> {
    const res = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: `add-${handle}`,
      toolCallId: `t-add-${handle}`,
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle, role: "worker", workspace: "shared", brief: "Work" },
    });
    expect(res.ok).toBe(true);
  }

  async function closeViaTool(h: Harness): Promise<void> {
    const res = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: `close-${h.sentRpc.length}`,
      toolCallId: `t-close-${h.sentRpc.length}`,
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "All done." },
    });
    expect(res.ok).toBe(true);
  }

  async function startAndClose(
    opts: Parameters<typeof createHarness>[0],
    how: "completed" | "stopped",
    startOpts?: Parameters<SwarmManager["start"]>[2],
  ): Promise<Harness> {
    const h = createHarness(opts);
    await h.mgr.start("tab-coord", "Ship it", startOpts);
    await addWorker(h, "worker-a");
    if (how === "completed") await closeViaTool(h);
    else await h.mgr.stopFromUi("tab-coord");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");
    h.sentRpc.length = 0;
    h.callOrder.length = 0;
    return h;
  }

  function lastPrompt(h: Harness): string {
    const prompts = h.sentRpc.filter((r) => r.tabId === "tab-coord" && r.cmd.type === "prompt");
    return String((prompts.at(-1)!.cmd as { message: string }).message);
  }

  function postsOf(h: Harness, mgr: SwarmManager = h.mgr) {
    return mgr.listPostsByTab("tab-coord", 0, 200).posts;
  }

  it.each(["completed", "stopped"] as const)(
    "reopens a live coordinator after %s: host tools precede the framed prompt, board keeps clean text, and a second close never collides",
    async (how) => {
      const h = await startAndClose({}, how);
      const before = h.mgr.getDetailByTab("tab-coord")!.meta;
      expect(before.closeReason).toBe(how);
      const postsBefore = before.postCount;

      await h.mgr.steerFromUi("tab-coord", "@coordinator", "Also handle the edge case");

      expect(h.callOrder).toEqual(["setCoordinatorHostTools", "prompt:tab-coord"]);
      const meta = h.mgr.getDetailByTab("tab-coord")!.meta;
      expect(meta.status).toBe("active");
      expect(meta.closedAtMs).toBeNull();
      expect(meta.closeReason).toBeNull();
      expect(meta.postCount).toBe(postsBefore + 1);
      const steer = postsOf(h).at(-1)!;
      expect(steer.kind).toBe("user-steer");
      expect(steer.body).toBe("Also handle the edge case");
      const prompt = lastPrompt(h);
      expect(prompt).toContain("[omp-ui swarm reopened");
      expect(prompt).toContain("Also handle the edge case");
      expect(h.clearedSwarmNotifications).toContain("tab-coord");

      // Fresh workers can be added again and the swarm can close a second time at the same now().
      await addWorker(h, "worker-b");
      await closeViaTool(h);
      expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");
      const closePosts = postsOf(h).filter((p) => p.postId.startsWith("close-"));
      expect(closePosts).toHaveLength(2);
      expect(new Set(closePosts.map((p) => p.postId)).size).toBe(2);
    },
  );

  it("reopens a dormant coordinator by booting it with no initial commands, acknowledging host tools while still closed, then delivering through sendRpc", async () => {
    const statusAtResume: string[] = [];
    let mgrRef: SwarmManager | null = null;
    const h = await startAndClose(
      {
        onResume: (tabId, cmds) => {
          statusAtResume.push(`${mgrRef!.getDetailByTab(tabId)!.meta.status}:${cmds.length}`);
        },
      },
      "completed",
    );
    mgrRef = h.mgr;
    h.liveTabs.delete("tab-coord");

    await h.mgr.steerFromUi("tab-coord", "coordinator", "Continue please");

    // The swarm stays closed through boot and host-tool acknowledgment; it only flips active at delivery.
    expect(statusAtResume).toEqual(["closed:0"]);
    expect(h.resumed).toEqual([{ tabId: "tab-coord", initialCommands: [] }]);
    expect(h.callOrder).toEqual(["setCoordinatorHostTools", "prompt:tab-coord"]);
    expect(lastPrompt(h)).toContain("Continue please");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("active");
  });

  it("reopens a post-restart closed swarm after lazily hydrating posts and activity", async () => {
    const h = await startAndClose({}, "stopped");
    const retiredBefore = h.mgr
      .listActivityByTab("tab-coord", h.mgr.getDetailByTab("tab-coord")!.meta.swarmId, 0, 500)
      .filter((e) => e.state === "retired").length;
    expect(retiredBefore).toBe(1);
    const postsBefore = postsOf(h).length;
    h.liveTabs.delete("tab-coord");
    const reloaded = restartManager(h);
    expect(reloaded.getDetailByTab("tab-coord")!.meta.status).toBe("closed");

    await reloaded.steerFromUi("tab-coord", "coordinator", "Post-restart follow-up");

    expect(h.callOrder).toEqual([
      "restarted:resume:closed",
      "restarted:setCoordinatorHostTools:coordinator",
      "restarted:prompt:tab-coord",
    ]);
    const posts = postsOf(h, reloaded);
    expect(posts).toHaveLength(postsBefore + 1);
    expect(posts.at(-1)!.body).toBe("Post-restart follow-up");
    expect(posts.at(-1)!.seq).toBe(postsBefore + 1);
    // lastActivity was re-seeded, so reopening does not duplicate the retired worker's activity entry.
    const swarmId = reloaded.getDetailByTab("tab-coord")!.meta.swarmId;
    const activity = reloaded.listActivityByTab("tab-coord", swarmId, 0, 500);
    expect(activity.filter((e) => e.state === "retired")).toHaveLength(retiredBefore);
  });

  it.each([
    ["host tools rejected", { hostToolsImpl: async (): Promise<boolean> => false }, /re-registering/],
    [
      "host tools throw",
      {
        hostToolsImpl: async (): Promise<boolean> => {
          throw new Error("rpc broke");
        },
      },
      /rpc broke/,
    ],
  ] as const)("rolls back fully when live reopen fails: %s", async (_label, extra, pattern) => {
    let failing = false;
    const h = await startAndClose(
      {
        hostToolsImpl: (tabId, role) =>
          failing ? extra.hostToolsImpl() : Promise.resolve(role === "none" || tabId === "tab-coord"),
      },
      "completed",
      { spendCapUsd: 5 },
    );
    const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    failing = true;
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "Nope")).rejects.toThrow(pattern);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta).toEqual(snapshot);
    expect(postsOf(h).some((p) => p.body === "Nope")).toBe(false);
    expect(h.sentRpc.filter((r) => r.cmd.type === "prompt")).toHaveLength(0);
    expect(h.mgr.hostToolRoleForRecord(h.sessions.get("tab-coord")!)).toBe("none");

    // The swarm is still reopenable once the coordinator can accept host tools.
    failing = false;
    await h.mgr.steerFromUi("tab-coord", "coordinator", "Retry");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("active");
  });

  it("rolls back fully when the dormant coordinator fails to boot", async () => {
    let failResume = false;
    const h = await startAndClose(
      {
        onResume: () => {
          if (failResume) throw new Error("spawn failed");
        },
      },
      "stopped",
    );
    h.liveTabs.delete("tab-coord");
    const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    failResume = true;
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "Wake up")).rejects.toThrow(/spawn failed/);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta).toEqual(snapshot);
    expect(postsOf(h).some((p) => p.body === "Wake up")).toBe(false);
    expect(h.mgr.hostToolRoleForRecord(h.sessions.get("tab-coord")!)).toBe("none");
  });

  it("keeps a dormant swarm closed and unpublished when the booted coordinator refuses or loses its host tools", async () => {
    let tools: "ok" | "refuse" | "throw" = "ok";
    const h = await startAndClose(
      {
        hostToolsImpl: async () => {
          if (tools === "throw") throw new Error("child exited during negotiation");
          return tools === "ok";
        },
      },
      "completed",
    );
    h.liveTabs.delete("tab-coord");
    const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    const eventsBefore = h.events.length;
    for (const mode of ["refuse", "throw"] as const) {
      tools = mode;
      h.liveTabs.delete("tab-coord");
      await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "Wake up")).rejects.toThrow(
        mode === "refuse" ? /re-registering/ : /exited during negotiation/,
      );
      expect(h.mgr.getDetailByTab("tab-coord")!.meta).toEqual(snapshot);
      expect(postsOf(h).some((p) => p.body === "Wake up")).toBe(false);
      expect(h.sentRpc.filter((r) => r.cmd.type === "prompt")).toHaveLength(0);
    }
    // Nothing was published or persisted while the swarm stayed closed.
    expect(h.events).toHaveLength(eventsBefore);
    expect(h.mgr.hostToolRoleForRecord(h.sessions.get("tab-coord")!)).toBe("none");
  });

  it("reserves the coordinator tab for the whole reopen: a concurrent New swarm is refused while host-tool registration is pending", async () => {
    const gate = Promise.withResolvers<boolean>();
    let hold = false;
    const h = await startAndClose(
      { hostToolsImpl: (_tab, role) => (hold && role === "coordinator" ? gate.promise : Promise.resolve(true)) },
      "completed",
    );
    const closedMeta = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    hold = true;
    const reopen = h.mgr.steerFromUi("tab-coord", "coordinator", "Continue");
    await Promise.resolve();
    await Promise.resolve();

    await expect(h.mgr.start("tab-coord", "Replacement swarm")).rejects.toThrow(/already in progress/);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.swarmId).toBe(closedMeta.swarmId);

    gate.resolve(true);
    await reopen;
    const meta = h.mgr.getDetailByTab("tab-coord")!.meta;
    expect(meta.swarmId).toBe(closedMeta.swarmId);
    expect(meta.status).toBe("active");
    expect(h.sentRpc.filter((r) => r.cmd.type === "prompt")).toHaveLength(1);

    // The fence is released afterwards: once the reopened swarm closes again, a fresh start is allowed.
    hold = false;
    await closeViaTool(h);
    const next = await h.mgr.start("tab-coord", "Replacement swarm");
    expect(next.swarmId).not.toBe(closedMeta.swarmId);
  });

  it("rechecks admission after the host-tool wait: a turn, mode, identity, dialog, or Swarm-disabled change during registration keeps the swarm closed", async () => {
    for (const change of ["turn", "mode", "identity", "dialog", "disabled"] as const) {
      const gate = Promise.withResolvers<boolean>();
      let hold = false;
      const h = await startAndClose(
        { hostToolsImpl: (_tab, role) => (hold && role === "coordinator" ? gate.promise : Promise.resolve(true)) },
        "stopped",
      );
      const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
      hold = true;
      const reopen = h.mgr.steerFromUi("tab-coord", "coordinator", "Continue");
      const settled = reopen.then(
        () => null,
        (err: Error) => err,
      );
      await Promise.resolve();
      await Promise.resolve();
      if (change === "turn") h.runningTabs.add("tab-coord");
      if (change === "mode") h.setModeConflict("Exit Plan mode first.");
      if (change === "dialog") h.awaitingHumanTabs.add("tab-coord");
      if (change === "disabled") h.setEnabled(false);
      if (change === "identity") {
        const rec = h.sessions.get("tab-coord")!;
        h.sessions.set("tab-coord", { ...rec, sessionId: "sess-after-new" });
      }
      gate.resolve(true);
      const err = await settled;
      expect(err, change).toBeInstanceOf(Error);
      expect(h.mgr.getDetailByTab("tab-coord")!.meta, change).toEqual(snapshot);
      expect(postsOf(h).some((p) => p.body === "Continue"), change).toBe(false);
      expect(h.sentRpc.filter((r) => r.cmd.type === "prompt"), change).toHaveLength(0);
    }
  });

  it("rebases coordinator spend over the closed interval so reopen never trips the cap, live and dormant", async () => {
    let cost = 1.0;
    const live = await startAndClose({ getSessionSpendCost: () => cost }, "completed", { spendCapUsd: 2 });
    live.mgr.onSpendChanged("tab-coord", 1.0);
    expect(live.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBe(0);
    cost = 9.0; // spend accrued in the session while the swarm was closed
    await live.mgr.steerFromUi("tab-coord", "coordinator", "More");
    live.mgr.onSpendChanged("tab-coord", 9.5);
    const liveMeta = live.mgr.getDetailByTab("tab-coord")!.meta;
    expect(liveMeta.status).toBe("active");
    expect(liveMeta.totalSpendUsd).toBeCloseTo(0.5, 4);

    const dormant = await startAndClose({ getSessionSpendCost: () => 1.0 }, "stopped", { spendCapUsd: 2 });
    dormant.liveTabs.delete("tab-coord");
    await dormant.mgr.steerFromUi("tab-coord", "coordinator", "More");
    // Spend snapshots are ignored while closed; the first post-reopen snapshot absorbs the gap.
    dormant.mgr.onSpendChanged("tab-coord", 9.0);
    expect(dormant.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBe(0);
    expect(dormant.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("active");
    dormant.mgr.onSpendChanged("tab-coord", 9.2);
    const dormantMeta = dormant.mgr.getDetailByTab("tab-coord")!.meta;
    expect(dormantMeta.status).toBe("active");
    expect(dormantMeta.totalSpendUsd).toBeCloseTo(0.2, 4);
  });

  it("refuses to reopen a swarm that is genuinely over its spend cap", async () => {
    const h = createHarness();
    await h.mgr.start("tab-coord", "Costly", { spendCapUsd: 1 });
    await addWorker(h, "worker-a");
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    h.mgr.onSpendChanged(worker.tabId, 1.2);
    await h.mgr.stopFromUi("tab-coord");
    const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "Again")).rejects.toThrow(/spend cap/i);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta).toEqual(snapshot);
  });

  it("enforces reopen admission guards without mutating the closed swarm", async () => {
    const h = await startAndClose({}, "completed");
    const snapshot = structuredClone(h.mgr.getDetailByTab("tab-coord")!.meta);
    const closedStill = () => {
      expect(h.mgr.getDetailByTab("tab-coord")!.meta).toEqual(snapshot);
      expect(h.sentRpc).toHaveLength(0);
    };

    await expect(h.mgr.steerFromUi("tab-coord", "worker-a", "hi")).rejects.toThrow(/only be reopened by messaging @coordinator/);
    await expect(h.mgr.steerFromUi("tab-coord", "all", "hi")).rejects.toThrow(/only be reopened by messaging @coordinator/);
    closedStill();

    h.runningTabs.add("tab-coord");
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/current turn/);
    h.runningTabs.delete("tab-coord");
    h.awaitingAsyncTabs.add("tab-coord");
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/current turn/);
    h.awaitingAsyncTabs.delete("tab-coord");
    h.awaitingHumanTabs.add("tab-coord");
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/pending dialog/);
    h.awaitingHumanTabs.delete("tab-coord");
    h.setModeConflict("Exit Plan mode first.");
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/Plan mode/);
    h.setModeConflict(null);
    closedStill();

    const rec = h.sessions.get("tab-coord")!;
    h.sessions.set("tab-coord", { ...rec, mode: "pty" });
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/native \(rpc-ui\)/);
    h.sessions.set("tab-coord", { ...rec, sessionId: "sess-after-new" });
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/Session identity changed/);
    h.sessions.set("tab-coord", { ...rec, swarm: { ...rec.swarm!, swarmId: "sw-newer" } });
    await expect(h.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/no longer belongs/);
    h.sessions.set("tab-coord", rec);
    closedStill();

    await h.mgr.steerFromUi("tab-coord", "coordinator", "hi");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("active");
  });

  it("refuses to reopen swarms closed by coordinator deletion or with a legacy missing closeReason, and keeps messageMemberFromUi strict", async () => {
    const deleted = createHarness();
    await deleted.mgr.start("tab-coord", "Doomed");
    await deleted.mgr.onCoordinatorDeletedOrArchived("tab-coord");
    expect(deleted.mgr.getDetailByTab("tab-coord")!.meta.closeReason).toBe("deleted");
    await expect(deleted.mgr.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/cannot be reopened/);
    expect(deleted.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");

    const legacy = await startAndClose({}, "completed");
    const swarmId = legacy.mgr.getDetailByTab("tab-coord")!.meta.swarmId;
    const metaFile = path.join(swarmsRootDir(legacy.registryFile), swarmId, "meta.json");
    const raw = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    delete raw.closeReason;
    fs.writeFileSync(metaFile, JSON.stringify(raw));
    const reloaded = restartManager(legacy);
    await expect(reloaded.steerFromUi("tab-coord", "coordinator", "hi")).rejects.toThrow(/cannot be reopened/);

    const worker = reloaded.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    await expect(reloaded.messageMemberFromUi("tab-coord", worker.memberId, "hi")).rejects.toThrow(/closed/i);
  });

  it("tops up post, swarm-wake, and coordinator-wake headroom only when reopening near the limits", async () => {
    const near = await startAndClose(
      { limits: { maxPostsPerSwarm: 21, maxWakesPerSwarm: 9, maxWakesPerMember: 4 } },
      "completed",
    );
    await near.mgr.steerFromUi("tab-coord", "coordinator", "Near limits");
    const nearMeta = near.mgr.getDetailByTab("tab-coord")!.meta;
    expect(nearMeta.extraPostHeadroom).toBe(60);
    expect(nearMeta.extraWakeHeadroom).toBe(40);
    expect(nearMeta.members.find((m) => m.role === "coordinator")!.extraWakes).toBe(20);

    const far = await startAndClose({}, "completed");
    await far.mgr.steerFromUi("tab-coord", "coordinator", "Far from limits");
    const farMeta = far.mgr.getDetailByTab("tab-coord")!.meta;
    expect(farMeta.extraPostHeadroom).toBeUndefined();
    expect(farMeta.extraWakeHeadroom).toBeUndefined();
    expect(farMeta.members.find((m) => m.role === "coordinator")!.extraWakes).toBeUndefined();
  });
});

describe("SwarmManager close/stop worktree cleanup", () => {
  it("close cleans landed worker worktrees (passing landedOn), preserves unlanded ones, and skips shared members", async () => {
    const calls: Array<{ tabId: string; landedOn?: string }> = [];
    const h = createHarness({
      coordWorktree: { path: "/wt/coord", branch: "feat/coord", base: "main" },
      landedFinishWorktree: async (tabId, landedOn) => {
        calls.push({ tabId, landedOn });
        const rec = h.sessions.get(tabId);
        if (rec?.swarm?.handle === "landed-w") {
          h.settled.push(tabId);
          h.liveTabs.delete(tabId);
          h.sessions.set(tabId, { ...rec, worktree: null });
          return { ok: true, destination: landedOn ?? "main" };
        }
        return { ok: false, reason: "branch has unlanded commits" };
      },
    });
    await h.mgr.start("tab-coord", "Ship feature");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "landed-w", role: "worker", workspace: "worktree", brief: "Work 1" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "dirty-w", role: "worker", workspace: "worktree", brief: "Work 2" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c3",
      toolCallId: "t3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "verifier", role: "verifier", workspace: "shared", brief: "Verify" },
    });

    const detailBefore = h.mgr.getDetailByTab("tab-coord")!;
    const landedMember = detailBefore.meta.members.find((m) => m.handle === "landed-w")!;
    const dirtyMember = detailBefore.meta.members.find((m) => m.handle === "dirty-w")!;
    const verifierMember = detailBefore.meta.members.find((m) => m.handle === "verifier")!;
    // Shared verifier reuses coordinator worktree on its session record
    expect(h.sessions.get(verifierMember.tabId)?.worktree?.path).toBe("/wt/coord");

    const closeRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c4",
      toolCallId: "t4",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "Done.", landedOn: "release/1.0" },
    });
    expect(closeRes.ok).toBe(true);
    if (closeRes.ok) {
      expect(closeRes.text).toContain(`Cleaned up landed worker worktrees: @landed-w (${landedMember.worktreeBranch}).`);
      expect(closeRes.text).toContain(`Unlanded worker worktrees preserved for user review/Finish: @dirty-w (${dirtyMember.worktreeBranch}).`);
      expect(closeRes.text).not.toContain("@verifier");
    }
    expect(calls).toEqual([
      { tabId: landedMember.tabId, landedOn: "release/1.0" },
      { tabId: dirtyMember.tabId, landedOn: "release/1.0" },
    ]);
    expect(h.sessions.get(landedMember.tabId)?.worktree).toBeNull();
    expect(h.sessions.get(dirtyMember.tabId)?.worktree).not.toBeNull();
    expect(h.sessions.get(verifierMember.tabId)?.worktree?.path).toBe("/wt/coord");
    expect(h.liveTabs.has(dirtyMember.tabId)).toBe(false);
    expect(h.liveTabs.has(verifierMember.tabId)).toBe(false);
  });

  it("stopFromUi cleans landed worker worktrees with default destination and preserves unlanded ones", async () => {
    const calls: Array<{ tabId: string; landedOn?: string }> = [];
    const h = createHarness({
      landedFinishWorktree: async (tabId, landedOn) => {
        calls.push({ tabId, landedOn });
        const rec = h.sessions.get(tabId);
        if (rec?.swarm?.handle === "landed-w") {
          h.settled.push(tabId);
          h.liveTabs.delete(tabId);
          h.sessions.set(tabId, { ...rec, worktree: null });
          return { ok: true, destination: "main" };
        }
        return { ok: false, reason: "dirty checkout" };
      },
    });
    await h.mgr.start("tab-coord", "Stop test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "landed-w", role: "worker", workspace: "worktree", brief: "Work 1" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "unlanded-w", role: "worker", workspace: "worktree", brief: "Work 2" },
    });

    const detailBefore = h.mgr.getDetailByTab("tab-coord")!;
    const landedMember = detailBefore.meta.members.find((m) => m.handle === "landed-w")!;
    const unlandedMember = detailBefore.meta.members.find((m) => m.handle === "unlanded-w")!;

    await h.mgr.stopFromUi("tab-coord");
    expect(calls).toEqual([
      { tabId: landedMember.tabId, landedOn: undefined },
      { tabId: unlandedMember.tabId, landedOn: undefined },
    ]);
    expect(h.sessions.get(landedMember.tabId)?.worktree).toBeNull();
    expect(h.sessions.get(unlandedMember.tabId)?.worktree).not.toBeNull();
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("closed");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.closeReason).toBe("stopped");
  });

  it("survives a throw from one worker's landedFinishWorktree without blocking remaining workers or finalization", async () => {
    const h = createHarness({
      landedFinishWorktree: async (tabId) => {
        const rec = h.sessions.get(tabId);
        if (rec?.swarm?.handle === "exploding-w") {
          throw new Error("git crashed");
        }
        h.settled.push(tabId);
        h.liveTabs.delete(tabId);
        if (rec) h.sessions.set(tabId, { ...rec, worktree: null });
        return { ok: true, destination: "main" };
      },
    });
    await h.mgr.start("tab-coord", "Resilience test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "exploding-w", role: "worker", workspace: "worktree", brief: "Work 1" },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "healthy-w", role: "worker", workspace: "worktree", brief: "Work 2" },
    });

    const detailBefore = h.mgr.getDetailByTab("tab-coord")!;
    const exploding = detailBefore.meta.members.find((m) => m.handle === "exploding-w")!;
    const healthy = detailBefore.meta.members.find((m) => m.handle === "healthy-w")!;

    const closeRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c3",
      toolCallId: "t3",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "Finished with one failure." },
    });
    expect(closeRes.ok).toBe(true);
    if (closeRes.ok) {
      expect(closeRes.text).toContain(`Cleaned up landed worker worktrees: @healthy-w (${healthy.worktreeBranch}).`);
      expect(closeRes.text).toContain(`Unlanded worker worktrees preserved for user review/Finish: @exploding-w (${exploding.worktreeBranch}).`);
    }
    expect(h.liveTabs.has(exploding.tabId)).toBe(false);
    expect(h.sessions.get(exploding.tabId)?.worktree).not.toBeNull();
    expect(h.sessions.get(healthy.tabId)?.worktree).toBeNull();
    const detailAfter = h.mgr.getDetailByTab("tab-coord")!;
    expect(detailAfter.meta.status).toBe("closed");
    expect(detailAfter.meta.members.find((m) => m.handle === "exploding-w")!.state).toBe("retired");
    expect(detailAfter.meta.members.find((m) => m.handle === "healthy-w")!.state).toBe("retired");
  });

  it("onCoordinatorDeletedOrArchived never calls landedFinishWorktree", async () => {
    const landedSpy = vi.fn(async () => ({ ok: true as const, destination: "main" }));
    const h = createHarness({ landedFinishWorktree: landedSpy });
    await h.mgr.start("tab-coord", "Delete test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "add_member", handle: "worker-a", role: "worker", workspace: "worktree", brief: "Work 1" },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "worker-a")!;
    await h.mgr.onCoordinatorDeletedOrArchived("tab-coord");
    expect(landedSpy).not.toHaveBeenCalled();
    expect(h.liveTabs.has(worker.tabId)).toBe(false);
    expect(h.sessions.get(worker.tabId)?.worktree).not.toBeNull();
  });
});

describe("SwarmManager cross-host remote workers (Phase 8)", () => {
  it("resolves remote placement for machine/requires, spawns with remoteCoordinator, and stores host metadata", async () => {
    const placements: Array<{ projectCwd: string; machine?: string; requires?: string[] }> = [];
    const remoteSpawns: Array<{ machineKey: string; req: NewRpcSpawnRequest }> = [];
    const h = createHarness({
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async (opts) => {
        placements.push(opts);
        return {
          ok: true,
          machineKey: "inst-gpu-1",
          machineLabel: "gpu-box",
          projectCwd: "/srv/repo",
          syncBaseRef: "refs/omp-ui-sync/abc123",
        };
      },
      spawnRemoteWorker: async (machineKey, req) => {
        remoteSpawns.push({ machineKey, req });
        return { tabId: `tab-remote-${remoteSpawns.length}` };
      },
    });

    await h.mgr.start("tab-coord", "Run cross-host build");
    const addRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "gpu-worker",
        role: "worker",
        workspace: "worktree",
        machine: "gpu-box",
        requires: ["gpu:nvidia"],
        brief: "Compile CUDA kernels",
      },
    });

    expect(addRes.ok).toBe(true);
    expect(placements).toEqual([
      {
        projectCwd: "/repo",
        machine: "gpu-box",
        requires: ["gpu:nvidia"],
        branch: expect.stringMatching(/^swarm\/.*-gpu-worker$/),
      },
    ]);
    expect(remoteSpawns).toHaveLength(1);
    expect(remoteSpawns[0]!.machineKey).toBe("inst-gpu-1");
    expect(remoteSpawns[0]!.req.projectCwd).toBe("/srv/repo");
    expect(remoteSpawns[0]!.req.worktree).toEqual({
      mint: {
        branch: expect.stringMatching(/^swarm\/.*-gpu-worker$/),
        baseRef: "refs/omp-ui-sync/abc123",
        baseBranch: null,
      },
    });
    const detail = h.mgr.getDetailByTab("tab-coord")!;
    const member = detail.meta.members.find((m) => m.handle === "gpu-worker")!;
    expect(member.tabId).toBe("tab-remote-1");
    expect(member.machineKey).toBe("inst-gpu-1");
    expect(member.machineLabel).toBe("gpu-box");
    expect(member.projectCwd).toBe("/srv/repo");
    expect(remoteSpawns[0]!.req.swarm?.remoteCoordinator).toEqual({
      instanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: member.memberId,
    });
    expect(h.spawnedWorkers).toHaveLength(0);
  });

  it("executes relayed board tools atomically and enforces machineKey, sessionId binding, and retired checks", async () => {
    const h = createHarness({
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async () => ({
        ok: true,
        machineKey: "inst-gpu-1",
        machineLabel: "gpu-box",
        projectCwd: "/srv/repo",
        syncBaseRef: null,
      }),
      spawnRemoteWorker: async () => ({ tabId: "tab-remote-1" }),
      settleRemoteMember: async () => true,
    });

    await h.mgr.start("tab-coord", "Cross-host board test");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "gpu-worker",
        role: "worker",
        workspace: "shared",
        machine: "gpu-box",
        brief: "Run remote checks",
      },
    });

    const detail = h.mgr.getDetailByTab("tab-coord")!;
    const worker = detail.meta.members.find((m) => m.handle === "gpu-worker")!;

    // Wrong machineKey is rejected.
    const wrongHost = await h.mgr.handleRemoteWorkerToolCall("inst-other", {
      callId: "call-1",
      coordinatorInstanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: worker.memberId,
      tabId: worker.tabId,
      sessionId: "sess-remote-1",
      tool: SWARM_POST_TOOL_NAME,
      args: { to: ["coordinator"], body: "spoofed" },
    });
    expect(wrongHost.ok).toBe(false);

    // First valid call binds sessionId and appends post atomically.
    const postRes = await h.mgr.handleRemoteWorkerToolCall("inst-gpu-1", {
      callId: "call-2",
      coordinatorInstanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: worker.memberId,
      tabId: worker.tabId,
      sessionId: "sess-remote-1",
      tool: SWARM_POST_TOOL_NAME,
      args: { postId: "remote-post-1", to: ["coordinator"], body: "[done] Built on gpu-box" },
    });
    expect(postRes.ok).toBe(true);
    expect(
      h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.memberId === worker.memberId)?.sessionId,
    ).toBe("sess-remote-1");

    // Valid read with the same sessionId succeeds and sees the board.
    const readRes = await h.mgr.handleRemoteWorkerToolCall("inst-gpu-1", {
      callId: "call-3",
      coordinatorInstanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: worker.memberId,
      tabId: worker.tabId,
      sessionId: "sess-remote-1",
      tool: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0 },
    });
    expect(readRes.ok).toBe(true);
    if (readRes.ok) {
      expect(readRes.text).toContain("[done] Built on gpu-box");
    }

    // Mismatched sessionId is fenced.
    const fenced = await h.mgr.handleRemoteWorkerToolCall("inst-gpu-1", {
      callId: "call-4",
      coordinatorInstanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: worker.memberId,
      tabId: worker.tabId,
      sessionId: "sess-switched",
      tool: SWARM_POST_TOOL_NAME,
      args: { to: ["coordinator"], body: "should fail" },
    });
    expect(fenced.ok).toBe(false);
    if (!fenced.ok) expect(fenced.error).toMatch(/fenced/i);

    // Retiring the member rejects further relayed tool calls.
    await h.mgr.removeMemberFromUi("tab-coord", worker.memberId);
    const afterRetire = await h.mgr.handleRemoteWorkerToolCall("inst-gpu-1", {
      callId: "call-5",
      coordinatorInstanceId: "inst-coord-1",
      swarmId: detail.meta.swarmId,
      memberId: worker.memberId,
      tabId: worker.tabId,
      sessionId: "sess-remote-1",
      tool: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0 },
    });
    expect(afterRetire.ok).toBe(false);
    if (!afterRetire.ok) expect(afterRetire.error).toMatch(/retired/i);
  });

  it("pauses remote workers on host disconnect without closing swarm, and resumes + flushes pending wakes on rejoin", async () => {
    vi.useFakeTimers();
    const remoteRpcSent: Array<{ machineKey: string; tabId: string; cmd: RpcFrame }> = [];
    const remoteResumed: Array<{ machineKey: string; tabId: string; cmds: RpcFrame[] }> = [];
    const h = createHarness({
      limits: { wakeDebounceMs: 50, quiescenceMs: 500 },
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async () => ({
        ok: true,
        machineKey: "inst-gpu-1",
        machineLabel: "gpu-box",
        projectCwd: "/srv/repo",
        syncBaseRef: null,
      }),
      spawnRemoteWorker: async () => {
        h.liveTabs.add("tab-remote-1");
        return { tabId: "tab-remote-1" };
      },
      sendRemoteRpc: (machineKey, tabId, cmd) => {
        remoteRpcSent.push({ machineKey, tabId, cmd });
      },
      resumeRemoteWorker: async (machineKey, tabId, cmds) => {
        remoteResumed.push({ machineKey, tabId, cmds });
        h.liveTabs.add(tabId);
      },
    });

    await h.mgr.start("tab-coord", "Disconnect resilience");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "gpu-worker",
        role: "worker",
        workspace: "shared",
        machine: "gpu-box",
        brief: "Build remote target",
      },
    });
    // Coordinator and worker settle into waiting.
    h.mgr.onFrame("tab-coord", { type: "agent_end" });
    h.mgr.onFrame("tab-remote-1", { type: "agent_end" });

    // Host drops: worker transitions to paused ("host unreachable"), swarm stays active and does not fire quiescence.
    h.mgr.onRemoteHostStatusChanged("inst-gpu-1", false);
    const duringDrop = h.mgr.getDetailByTab("tab-coord")!;
    expect(duringDrop.meta.status).toBe("active");
    const droppedWorker = duringDrop.meta.members.find((m) => m.handle === "gpu-worker")!;
    expect(droppedWorker.state).toBe("paused");
    expect(droppedWorker.pauseReason).toBe("host unreachable");

    // Coordinator posts a mention while remote host is offline.
    const postRes = await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["gpu-worker"], body: "Please re-run tests once back online" },
    });
    expect(postRes.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(remoteRpcSent).toHaveLength(0);
    expect(remoteResumed).toHaveLength(0);
    // Quiescence must NOT have fired while a worker is host unreachable.
    expect(h.mgr.listPostsByTab("tab-coord", 0, 50).posts.some((p) => p.body.includes("quiescence"))).toBe(false);

    // Host rejoins: worker returns to waiting and pending unread mention flushes immediately.
    h.mgr.onRemoteHostStatusChanged("inst-gpu-1", true);
    await vi.advanceTimersByTimeAsync(100);
    const afterRejoin = h.mgr.getDetailByTab("tab-coord")!;
    const rejoinedWorker = afterRejoin.meta.members.find((m) => m.handle === "gpu-worker")!;
    expect(rejoinedWorker.state).toBe("waiting");
    expect(rejoinedWorker.pauseReason).toBeNull();
    expect(remoteRpcSent.length + remoteResumed.length).toBeGreaterThan(0);
    const deliveredCmd = remoteRpcSent[0]?.cmd ?? remoteResumed[0]?.cmds[0];
    expect(String(deliveredCmd?.message ?? "")).toContain("Please re-run tests once back online");
  });

  it("counts remote worker spend toward totalSpendUsd and aborts both local and remote workers when spendCapUsd trips", async () => {
    const remoteAborts: Array<{ machineKey: string; tabId: string }> = [];
    const h = createHarness({
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async () => ({
        ok: true,
        machineKey: "inst-gpu-1",
        machineLabel: "gpu-box",
        projectCwd: "/srv/repo",
        syncBaseRef: null,
      }),
      spawnRemoteWorker: async () => {
        h.liveTabs.add("tab-remote-1");
        h.runningTabs.add("tab-remote-1");
        return { tabId: "tab-remote-1" };
      },
      abortRemoteMember: (machineKey, tabId) => {
        remoteAborts.push({ machineKey, tabId });
      },
    });

    await h.mgr.start("tab-coord", "Spend cap test", { spendCapUsd: 2.0 });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "local-w",
        role: "worker",
        workspace: "shared",
        brief: "Local work",
      },
    });
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c2",
      toolCallId: "t2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "remote-w",
        role: "worker",
        workspace: "shared",
        machine: "gpu-box",
        brief: "Remote work",
      },
    });

    const detailBefore = h.mgr.getDetailByTab("tab-coord")!;
    const localWorker = detailBefore.meta.members.find((m) => m.handle === "local-w")!;
    const remoteWorker = detailBefore.meta.members.find((m) => m.handle === "remote-w")!;
    h.runningTabs.add(localWorker.tabId);
    h.runningTabs.add(remoteWorker.tabId);

    // Local worker spends $0.80 (still under $2.00 cap).
    h.mgr.onSpendChanged(localWorker.tabId, 0.8);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.status).toBe("active");
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.totalSpendUsd).toBeCloseTo(0.8, 4);

    // Remote worker spends $1.30 -> total $2.10 trips $2.00 cap and aborts both local & remote workers.
    h.mgr.onSpendChanged(remoteWorker.tabId, 1.3);
    const detailAfter = h.mgr.getDetailByTab("tab-coord")!;
    expect(detailAfter.meta.status).toBe("paused");
    expect(detailAfter.meta.totalSpendUsd).toBeCloseTo(2.1, 4);
    expect(detailAfter.meta.pauseReason).toMatch(/spend cap/i);
    expect(h.aborted).toContain(localWorker.tabId);
    expect(remoteAborts).toEqual([{ machineKey: "inst-gpu-1", tabId: remoteWorker.tabId }]);
  });

  it("refuses to retire a remote worktree member when branch pull fails unless forceKeepWorktree is set", async () => {
    const settledRemote: string[] = [];
    const h = createHarness({
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async () => ({
        ok: true,
        machineKey: "inst-gpu-1",
        machineLabel: "gpu-box",
        projectCwd: "/srv/repo",
        syncBaseRef: null,
      }),
      spawnRemoteWorker: async () => {
        h.liveTabs.add("tab-remote-wt");
        return { tabId: "tab-remote-wt" };
      },
      settleRemoteMember: async (_machineKey, tabId) => {
        settledRemote.push(tabId);
        return true;
      },
      pullRemoteWorkerBranch: async () => ({ ok: false, reason: "diverged branch" }),
    });

    await h.mgr.start("tab-coord", "Remote pull guard");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "gpu-wt",
        role: "worker",
        workspace: "worktree",
        machine: "gpu-box",
        brief: "Work in remote worktree",
      },
    });
    const worker = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-wt")!;

    await expect(h.mgr.removeMemberFromUi("tab-coord", worker.memberId, false)).rejects.toThrow(
      /Refusing to remove remote @gpu-wt's worktree: failed to pull branch \(diverged branch\)/,
    );
    expect(settledRemote).toEqual([]);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-wt")!.state).not.toBe("retired");

    await h.mgr.removeMemberFromUi("tab-coord", worker.memberId, true);
    expect(settledRemote).toEqual(["tab-remote-wt"]);
    expect(h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-wt")!.state).toBe("retired");
  });

  it("preserves prior pause reason across remote host disconnect and reconnect", async () => {
    const h = createHarness({
      localInstanceId: () => "inst-coord-1",
      resolveRemotePlacement: async () => ({
        ok: true,
        machineKey: "inst-gpu-1",
        machineLabel: "gpu-box",
        projectCwd: "/srv/repo",
        syncBaseRef: null,
      }),
      spawnRemoteWorker: async () => {
        h.liveTabs.add("tab-remote-paused");
        return { tabId: "tab-remote-paused" };
      },
    });

    await h.mgr.start("tab-coord", "Preserve pause reason");
    await h.mgr.handleHostToolCall("tab-coord", "sess-coord", {
      id: "c1",
      toolCallId: "t1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "gpu-w",
        role: "worker",
        workspace: "shared",
        machine: "gpu-box",
        brief: "Work remotely",
      },
    });

    // Pause the remote worker due to a usage limit error.
    h.mgr.onFrame("tab-remote-paused", {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorId: OMP_ERROR_FLAG_USAGE_LIMIT,
        errorMessage: "usage limit exceeded",
      },
    });
    h.mgr.onFrame("tab-remote-paused", { type: "agent_end", isTerminal: true });
    const beforeDrop = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-w")!;
    expect(beforeDrop.state).toBe("paused");
    const originalReason = beforeDrop.pauseReason;
    expect(originalReason).not.toBe("host unreachable");

    // Transient disconnect and reconnect must not overwrite or clear the existing pause condition.
    h.mgr.onRemoteHostStatusChanged("inst-gpu-1", false);
    const duringDrop = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-w")!;
    expect(duringDrop.state).toBe("paused");
    expect(duringDrop.pauseReason).toBe(originalReason);

    h.mgr.onRemoteHostStatusChanged("inst-gpu-1", true);
    const afterRejoin = h.mgr.getDetailByTab("tab-coord")!.meta.members.find((m) => m.handle === "gpu-w")!;
    expect(afterRejoin.state).toBe("paused");
    expect(afterRejoin.pauseReason).toBe(originalReason);
  });
});

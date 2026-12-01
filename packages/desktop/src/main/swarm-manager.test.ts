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
  type OwnedSessionRecord,
  type RpcFrame,
  type SwarmEvent,
} from "@omp-ui/core";
import { SwarmManager, type SwarmManagerDeps } from "./swarm-manager";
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
    model: "anthropic/claude-opus-5.5",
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
  const events: SwarmEvent[] = [];
  const notifications: Array<{ tabId: string; title: string; message: string }> = [];
  let hostToolsAck = opts.hostToolsAck ?? true;
  let landedOk = opts.landedOk ?? true;
  let modeConflict: string | null = opts.modeConflict ?? null;

  const mgr = new SwarmManager({
    registryFile,
    isEnabled: () => enabled,
    getSessions: () => [...sessions.values()],
    getSession: (tabId) => sessions.get(tabId),
    updateSession: (tabId, patch) => {
      const existing = sessions.get(tabId);
      if (existing) sessions.set(tabId, { ...existing, ...patch });
    },
    isLive: (tabId) => liveTabs.has(tabId),
    isTurnRunning: (tabId) => runningTabs.has(tabId),
    isTurnAwaitingAsyncWork: (tabId) => awaitingAsyncTabs.has(tabId),
    awaitingHumanAnswer: (tabId) => awaitingHumanTabs.has(tabId),
    isViewed: (tabId) => viewedTabs.has(tabId),
    activeModeConflict: () => modeConflict,
    setCoordinatorHostTools: async () => hostToolsAck,
    sendRpc: (tabId, cmd) => sentRpc.push({ tabId, cmd }),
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
      modelSwaps.push({ tabId, model, thinkingLevel });
      const rec = sessions.get(tabId);
      if (rec) sessions.set(tabId, { ...rec, model, thinkingLevel });
    },
    resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
    checkCheckoutDirty: async (cwd) => {
      dirtyCheckPaths.push(cwd);
      return opts.checkoutDirty === undefined ? false : opts.checkoutDirty;
    },
    getHeadRef: async (cwd) => {
      headRefPaths.push(cwd);
      return { baseRef: "deadbeef", baseBranch: "main" };
    },
    landedFinishWorktree: async (tabId) => {
      if (!landedOk) return { ok: false, reason: "branch has 2 unlanded commits" };
      settled.push(tabId);
      liveTabs.delete(tabId);
      const rec = sessions.get(tabId);
      if (rec) sessions.set(tabId, { ...rec, worktree: null });
      return { ok: true, destination: "main" };
    },
    broadcast: () => {},
    emitEvent: (ev) => events.push(ev),
    notifyUser: (tabId, title, message) => notifications.push({ tabId, title, message }),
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
    events,
    notifications,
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
});

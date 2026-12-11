import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_ASK_PLANNER_TOOL_NAME,
  PLAN_REVIEW_COMPLETE_TOOL_NAME,
  PLAN_SEND_BUILDER_TOOL_NAME,
  type OwnedSessionRecord,
  type RpcFrame,
  type SessionStatus,
  type SessionWorktree,
} from "@omp-ui/core";
import { ownedSessionRecord } from "./test/fixtures";
import { PlanReviewManager, planReviewsRootDir, type PlanReviewManagerDeps } from "./plan-review-manager";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-plan-review-mgr-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface HarnessOpts {
  enabled?: boolean;
  maxExchanges?: number;
  plannerWorktree?: SessionWorktree | null;
  plannerLaunchedCwd?: string;
}

function makeHarness(opts: HarnessOpts = {}) {
  const dir = makeTempDir();
  const registryFile = path.join(dir, "registry.json");
  const sessions = new Map<string, OwnedSessionRecord>();
  const liveTabs = new Set<string>(["tab-planner"]);
  const runningTabs = new Set<string>();
  const awaitingHumanTabs = new Set<string>();
  const launchedCwds = new Map<string, string>([
    ["tab-planner", opts.plannerLaunchedCwd ?? opts.plannerWorktree?.path ?? "/proj"],
  ]);
  const wakeBridgeLoaded = new Set<string>(["tab-planner"]);
  const wakesSent = new Map<string, Set<string>>();
  const sentRpc: Array<{ tabId: string; cmd: RpcFrame }> = [];
  const resumed: Array<{ tabId: string; cmds: RpcFrame[]; planMode?: boolean }> = [];
  const relaunched: Array<{ tabId: string; cmds: RpcFrame[]; planMode?: boolean }> = [];
  const settled: Array<{ tabId: string; opts: unknown }> = [];
  const releasedCheckoutClaims: string[] = [];
  const roles: Array<{ tabId: string; role: string }> = [];
  const notifications: Array<{ tabId: string; title: string; body: string; cue: string }> = [];
  let builderCounter = 0;
  let builderStatus: SessionStatus | null = "complete";
  const planner = ownedSessionRecord({
    tabId: "tab-planner",
    sessionId: "sess-planner",
    projectCwd: "/proj",
    worktree: opts.plannerWorktree ?? null,
    mode: "rpc-ui",
    agentMode: "plan",
  });
  sessions.set(planner.tabId, planner);

  const deps: PlanReviewManagerDeps = {
    registryFile,
    isEnabled: () => opts.enabled ?? true,
    getMaxExchanges: () => opts.maxExchanges ?? 5,
    getSessions: () => [...sessions.values()],
    getSession: (tabId) => sessions.get(tabId),
    updateSession: (tabId, patch) => {
      const cur = sessions.get(tabId);
      if (cur) sessions.set(tabId, { ...cur, ...patch });
    },
    isLive: (tabId) => liveTabs.has(tabId),
    isTurnRunning: (tabId) => runningTabs.has(tabId),
    awaitingHumanAnswer: (tabId) => awaitingHumanTabs.has(tabId),
    isSwarmActive: () => false,
    getLaunchedCwd: (tabId) => launchedCwds.get(tabId) ?? null,
    isWakeBridgeLoaded: (tabId) => wakeBridgeLoaded.has(tabId),
    isWakeAlreadySent: (tabId, wakeId) => wakesSent.get(tabId)?.has(wakeId) === true,
    markWakeSent: (tabId, wakeId) => {
      const s = wakesSent.get(tabId) ?? new Set<string>();
      s.add(wakeId);
      wakesSent.set(tabId, s);
    },
    releaseCheckoutClaim: vi.fn((tabId) => {
      releasedCheckoutClaims.push(tabId);
    }),
    spawnBuilder: vi.fn(async ({ request, approvalMode }) => {
      const tabId = `tab-builder-${++builderCounter}`;
      let wt: SessionWorktree | null = null;
      if (request.worktree) {
        if ("reuse" in request.worktree) {
          wt = request.worktree.reuse;
        } else if ("mint" in request.worktree) {
          wt = {
            path: `/worktrees/${request.worktree.mint.branch}`,
            branch: request.worktree.mint.branch,
            base: request.worktree.mint.baseRef,
          };
        } else if ("checkout" in request.worktree) {
          wt = {
            path: `/worktrees/${request.worktree.checkout.branch}`,
            branch: request.worktree.checkout.branch,
            base: null,
          };
        }
      }
      const rec = ownedSessionRecord({
        tabId,
        sessionId: `sess-builder-${builderCounter}`,
        projectCwd: request.projectCwd,
        worktree: wt,
        planImplementationSource: request.planImplementationSource ?? null,
        planReview: request.planReview ?? null,
        approvalMode,
        private: request.private === true,
      });
      sessions.set(tabId, rec);
      liveTabs.add(tabId);
      wakeBridgeLoaded.add(tabId);
      launchedCwds.set(tabId, wt?.path ?? request.projectCwd);
      return { tabId };
    }),
    setPlanReviewRole: vi.fn(async (tabId, role) => {
      roles.push({ tabId, role });
      return true;
    }),
    sendRpc: (tabId, cmd) => {
      sentRpc.push({ tabId, cmd });
    },
    resumeTab: vi.fn(async (tabId, cmds, rOpts) => {
      resumed.push({ tabId, cmds, planMode: rOpts?.planMode });
      liveTabs.add(tabId);
      wakeBridgeLoaded.add(tabId);
      const rec = sessions.get(tabId);
      if (rec) launchedCwds.set(tabId, rec.worktree?.path ?? rec.projectCwd);
    }),
    relaunchTab: vi.fn(async (tabId, cmds, rOpts) => {
      relaunched.push({ tabId, cmds, planMode: rOpts?.planMode });
      liveTabs.add(tabId);
      wakeBridgeLoaded.add(tabId);
      const rec = sessions.get(tabId);
      if (rec) launchedCwds.set(tabId, rec.worktree?.path ?? rec.projectCwd);
    }),
    settleTab: vi.fn(async (tabId, sOpts) => {
      settled.push({ tabId, opts: sOpts });
      liveTabs.delete(tabId);
      return true;
    }),
    readSessionSummary: vi.fn(async () => "Implemented all requirements and verified tests."),
    readSessionStatus: vi.fn(async () => builderStatus),
    readGitDiffSummary: vi.fn(async () => ({ diffStat: " src/a.ts | 10 +++", gitStatus: " M src/a.ts" })),
    broadcast: vi.fn(),
    notifyAttention: (payload) => {
      notifications.push(payload);
    },
  };

  const manager = new PlanReviewManager(deps);
  return {
    dir,
    registryFile,
    sessions,
    liveTabs,
    runningTabs,
    awaitingHumanTabs,
    launchedCwds,
    sentRpc,
    resumed,
    relaunched,
    settled,
    releasedCheckoutClaims,
    roles,
    notifications,
    deps,
    manager,
    setBuilderStatus: (st: SessionStatus | null) => {
      builderStatus = st;
    },
  };
}

const BASE_START_REQ = {
  planImplementationSource: {
    sourceTabId: "tab-planner",
    planFilePath: "local://feature-plan.html",
    planTitle: "Feature Plan",
  },
  advisor: false,
  advisorModel: null,
  cols: 80,
  rows: 24,
  worktreeMint: null,
};

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("PlanReviewManager", () => {
  it("runs a full bidirectional loop: ask_planner → send_builder (answer) → build complete → send_builder (feedback) → build complete → review_complete", async () => {
    const h = makeHarness({ maxExchanges: 5 });
    const started = await h.manager.start("tab-planner", BASE_START_REQ);
    expect(started.builderTabId).toBe("tab-builder-1");
    expect(h.sessions.get("tab-planner")?.planReview).toEqual({
      linkId: started.linkId,
      role: "planner",
      partnerTabId: "tab-builder-1",
    });
    expect(h.manager.hasInFlightWork("tab-builder-1")).toBe(true);
    expect(h.manager.hasInFlightWork("tab-planner")).toBe(false);
    expect(h.manager.preventsModeTransition("tab-planner")).toBe(true);

    // 1. Builder asks planner mid-build
    h.manager.onTurnStarted("tab-builder-1");
    const askRes = await h.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "call-1",
      toolCallId: "tc-1",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Should we support CSV export?", context: "src/export.ts" },
    });
    expect(askRes.ok).toBe(true);
    expect(h.manager.listSummaries()[0]).toMatchObject({ phase: "awaiting-planner", exchanges: 1 });
    expect(h.sentRpc.at(-1)?.tabId).toBe("tab-planner");
    const qWakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", qWakeId);
    expect(h.manager.listSummaries()[0]?.phase).toBe("reviewing");

    // 2. Planner answers without double-charging exchanges
    const answerRes = await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-2",
      toolCallId: "tc-2",
      toolName: PLAN_SEND_BUILDER_TOOL_NAME,
      args: { message: "Yes, support CSV export using RFC 4180." },
    });
    expect(answerRes.ok).toBe(true);
    expect(h.manager.listSummaries()[0]).toMatchObject({ phase: "building", exchanges: 1 });
    expect(h.sentRpc.at(-1)?.tabId).toBe("tab-builder-1");
    const aWakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-builder-1", aWakeId);

    // 3. Builder completes run → planner wakes with diff summary
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    expect(h.manager.listSummaries()[0]?.phase).toBe("awaiting-planner");
    expect(h.sentRpc.at(-1)?.tabId).toBe("tab-planner");
    const rev1WakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", rev1WakeId);
    expect(h.manager.listSummaries()[0]?.phase).toBe("reviewing");

    // 4. Planner bounces builder back with feedback (increments exchanges to 2)
    const fbRes = await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-3",
      toolCallId: "tc-3",
      toolName: PLAN_SEND_BUILDER_TOOL_NAME,
      args: { message: "Missing test for quoted commas in CSV export." },
    });
    expect(fbRes.ok).toBe(true);
    expect(h.manager.listSummaries()[0]).toMatchObject({ phase: "building", exchanges: 2 });
    const fbWakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-builder-1", fbWakeId);

    // 5. Builder finishes fix → planner approves
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    const rev2WakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", rev2WakeId);

    const completeRes = await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-4",
      toolCallId: "tc-4",
      toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
      args: { status: "approved", summary: "All requirements and CSV tests verified." },
    });
    expect(completeRes.ok).toBe(true);
    expect(h.manager.listSummaries()[0]).toMatchObject({
      phase: "approved",
      verdictSummary: "All requirements and CSV tests verified.",
    });
    expect(h.manager.hasInFlightWork("tab-builder-1")).toBe(false);
    expect(h.manager.hasInFlightWork("tab-planner")).toBe(false);
    expect(h.manager.preventsModeTransition("tab-planner")).toBe(false);
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.tabId).toBe("tab-builder-1");
  });

  it("enforces exchange cap on builder ask and on planner review bounce-back", async () => {
    const h = makeHarness({ maxExchanges: 1 });
    await h.manager.start("tab-planner", BASE_START_REQ);

    // Use the single exchange via ask_planner
    const ask1 = await h.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "c1",
      toolCallId: "tc-1",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Q1?" },
    });
    expect(ask1.ok).toBe(true);
    const wake1 = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", wake1);
    await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "c2",
      toolCallId: "tc-2",
      toolName: PLAN_SEND_BUILDER_TOOL_NAME,
      args: { message: "Answer 1" },
    });
    expect(h.manager.listSummaries()[0]).toMatchObject({ exchanges: 1, maxExchanges: 1, phase: "building" });

    // Builder finishes → planner tries to send feedback past cap → refused
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    const wakeRev = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", wakeRev);
    const blockedFb = await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "c3",
      toolCallId: "tc-3",
      toolName: PLAN_SEND_BUILDER_TOOL_NAME,
      args: { message: "One more tweak" },
    });
    expect(blockedFb.ok).toBe(false);

    // Separate link hitting cap on ask_planner transitions directly to needs-human
    const h2 = makeHarness({ maxExchanges: 1 });
    await h2.manager.start("tab-planner", BASE_START_REQ);
    await h2.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "c1",
      toolCallId: "tc-1",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Q1?" },
    });
    const w = String(h2.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h2.manager.onWakeDelivered("tab-planner", w);
    await h2.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "c2",
      toolCallId: "tc-2",
      toolName: PLAN_SEND_BUILDER_TOOL_NAME,
      args: { message: "A1" },
    });
    const ask2 = await h2.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "c3",
      toolCallId: "tc-3",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Q2?" },
    });
    expect(ask2.ok).toBe(true);
    expect(h2.manager.listSummaries()[0]?.phase).toBe("needs-human");
    expect(h2.notifications).toHaveLength(1);
  });

  it("transitions to needs-human if planner finishes reviewing without calling send_builder or review_complete", async () => {
    const h = makeHarness();
    await h.manager.start("tab-planner", BASE_START_REQ);
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    const wakeId = String(h.sentRpc.at(-1)?.cmd.id).replace("omp-ui-plan-review-wake-", "");
    h.manager.onWakeDelivered("tab-planner", wakeId);
    expect(h.manager.listSummaries()[0]?.phase).toBe("reviewing");

    h.manager.onTurnEnded("tab-planner", { type: "agent_end", isTerminal: true });
    await flushAsync();
    expect(h.manager.listSummaries()[0]).toMatchObject({
      phase: "needs-human",
      reason: "Planner finished without approving or sending feedback",
    });
    expect(h.notifications).toHaveLength(1);
  });

  it("does not pause on the initial builder seed prompt, pauses on subsequent human prompts, and supports manual triggerReview", async () => {
    const h = makeHarness();
    await h.manager.start("tab-planner", BASE_START_REQ);
    // Initial plan seed prompt sent by the renderer via rpcSend must NOT pause the loop
    h.manager.onHumanBuilderPrompt("tab-builder-1");
    expect(h.manager.listSummaries()[0]?.phase).toBe("building");

    // Subsequent manual user message to builder DOES pause the loop
    h.manager.onHumanBuilderPrompt("tab-builder-1");
    expect(h.manager.listSummaries()[0]).toMatchObject({
      phase: "paused",
      reason: "Paused after manual message to builder",
    });

    // Builder ending while paused does NOT wake planner automatically
    const sentBefore = h.sentRpc.length;
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    expect(h.sentRpc.length).toBe(sentBefore);

    // User clicks Send for review on the builder's tether → wakes planner
    await h.manager.triggerReview("tab-builder-1");
    expect(h.manager.listSummaries()[0]?.phase).toBe("awaiting-planner");
    expect(h.sentRpc.at(-1)?.tabId).toBe("tab-planner");
  });

  it("relaunches planner into worktree cwd when launchedCwd mismatches minted worktree before delivering wake", async () => {
    const h = makeHarness({ plannerLaunchedCwd: "/proj" });
    await h.manager.start("tab-planner", {
      ...BASE_START_REQ,
      worktreeMint: { branch: "feat/linked", base: "main" },
    });
    expect(h.sessions.get("tab-builder-1")?.worktree?.path).toBe("/worktrees/feat/linked");
    expect(h.sessions.get("tab-planner")?.worktree?.path).toBe("/worktrees/feat/linked");
    expect(h.releasedCheckoutClaims).toContain("tab-planner");
    await h.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "c1",
      toolCallId: "tc-1",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Need clarification" },
    });
    expect(h.relaunched).toHaveLength(1);
    expect(h.relaunched[0]?.tabId).toBe("tab-planner");
    expect(h.relaunched[0]?.planMode).toBe(true);
    expect(h.relaunched[0]?.cmds).toHaveLength(1);
    expect(h.sentRpc).toHaveLength(0);
  });

  it("redelivers pending wakes cleanly after crash/restart without duplicating once delivered", async () => {
    const h = makeHarness();
    const started = await h.manager.start("tab-planner", BASE_START_REQ);
    await h.manager.handleToolCall("tab-builder-1", "sess-builder-1", {
      id: "c1",
      toolCallId: "tc-1",
      toolName: PLAN_ASK_PLANNER_TOOL_NAME,
      args: { question: "Restart survival check" },
    });
    const persistedPath = path.join(planReviewsRootDir(h.registryFile), `${started.linkId}.json`);
    expect(fs.existsSync(persistedPath)).toBe(true);

    // Simulate process restart with planner dormant
    h.liveTabs.delete("tab-planner");
    const rebooted = new PlanReviewManager(h.deps);
    rebooted.loadFromDisk();
    await flushAsync();
    expect(h.resumed).toHaveLength(1);
    expect(h.resumed[0]?.tabId).toBe("tab-planner");
    expect(h.resumed[0]?.planMode).toBe(true);

    // Acknowledge wake delivery → pendingWake cleared on disk, subsequent reload does not re-resume
    const wakeId = String(h.resumed[0]?.cmds[0]?.id).replace("omp-ui-plan-review-wake-", "");
    rebooted.onWakeDelivered("tab-planner", wakeId);
    expect(rebooted.listSummaries()[0]?.phase).toBe("reviewing");

    const rebooted2 = new PlanReviewManager(h.deps);
    rebooted2.loadFromDisk();
    await flushAsync();
    expect(h.resumed).toHaveLength(1);
  });

  it("serializes concurrent start() calls for the same planner so two builders cannot be spawned", async () => {
    const h = makeHarness();
    const p1 = h.manager.start("tab-planner", BASE_START_REQ);
    const p2 = h.manager.start("tab-planner", BASE_START_REQ);
    await expect(p2).rejects.toThrow(/already in progress/);
    const res = await p1;
    expect(res.builderTabId).toBe("tab-builder-1");
    expect(h.deps.spawnBuilder).toHaveBeenCalledTimes(1);
  });

  it("transitions active link to needs-human on unexpected process exit and ignores intentional stops", async () => {
    const h = makeHarness();
    await h.manager.start("tab-planner", BASE_START_REQ);

    // Intentional stop (e.g. relaunch) of planner during building does NOT trip needs-human
    h.manager.onExit("tab-planner", { exitCode: 0, intentional: true });
    await flushAsync();
    expect(h.manager.listSummaries()[0]?.phase).toBe("building");

    // Unexpected crash of builder during building transitions to needs-human and notifies user
    h.manager.onExit("tab-builder-1", { exitCode: 137, intentional: false });
    await flushAsync();
    expect(h.manager.listSummaries()[0]).toMatchObject({
      phase: "needs-human",
      reason: "Builder process exited unexpectedly (exit code 137)",
    });
    expect(h.notifications).toHaveLength(1);
  });

  it("clears surviving partner planReview membership when disposeForDeletedTab runs on a partial delete", async () => {
    const h = makeHarness();
    await h.manager.start("tab-planner", BASE_START_REQ);
    h.sessions.delete("tab-builder-1");
    h.manager.disposeForDeletedTab("tab-builder-1");
    expect(h.sessions.get("tab-planner")?.planReview).toBeNull();
    expect(h.manager.listSummaries()).toEqual([]);
  });

  it("keeps both planner and builder alive without parking or settling until closeLinkForTab", async () => {
    vi.useFakeTimers();
    try {
      const h = makeHarness();
      const started = await h.manager.start("tab-planner", BASE_START_REQ);
      const builderId = started.builderTabId;

      // Seed confirmation clears awaitingInitialSeed without scheduling any park or settle
      h.manager.onBuilderSeeded("tab-planner", builderId);
      h.manager.onTurnEnded("tab-planner");
      await vi.advanceTimersByTimeAsync(60_000);
      await flushAsync();

      expect(h.liveTabs.has("tab-planner")).toBe(true);
      expect(h.liveTabs.has(builderId)).toBe(true);
      expect(h.settled).toEqual([]);
      expect(h.manager.preventsSettleHibernation("tab-planner")).toBe(true);
      expect(h.manager.preventsSettleHibernation(builderId)).toBe(true);

      // Builder finishes turn -> planner reviews
      h.manager.onTurnStarted(builderId);
      h.manager.onTurnEnded(builderId);
      await vi.advanceTimersByTimeAsync(60_000);
      await flushAsync();
      expect(h.liveTabs.has("tab-planner")).toBe(true);
      expect(h.liveTabs.has(builderId)).toBe(true);
      expect(h.settled).toEqual([]);

      // Review completes (approved) -> both stay live and protected from idle hibernation until closed
      const approvedRes = await h.manager.handleToolCall("tab-planner", "sess-planner", {
        id: "call-keep-alive-approve",
        toolCallId: "tc-keep-alive-approve",
        toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
        args: { status: "approved", summary: "Looks good" },
      });
      expect(approvedRes.ok).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      await flushAsync();
      expect(h.liveTabs.has("tab-planner")).toBe(true);
      expect(h.liveTabs.has(builderId)).toBe(true);
      expect(h.settled).toEqual([]);
      expect(h.manager.preventsSettleHibernation("tab-planner")).toBe(true);
      expect(h.manager.preventsSettleHibernation(builderId)).toBe(true);

      // Closing the link drops hibernation protection for both tabs
      await h.manager.closeLinkForTab(builderId);
      expect(h.manager.preventsSettleHibernation("tab-planner")).toBe(false);
      expect(h.manager.preventsSettleHibernation(builderId)).toBe(false);

      // Also verify needs-human keeps both tabs protected until closeLinkForTab
      const started2 = await h.manager.start("tab-planner", BASE_START_REQ);
      const builder2 = started2.builderTabId;
      h.manager.onBuilderSeeded("tab-planner", builder2);
      const needsHumanRes = await h.manager.handleToolCall("tab-planner", "sess-planner", {
        id: "call-keep-alive-nh",
        toolCallId: "tc-keep-alive-nh",
        toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
        args: { status: "needs-human", summary: "Need product call" },
      });
      expect(needsHumanRes.ok).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      await flushAsync();
      expect(h.liveTabs.has("tab-planner")).toBe(true);
      expect(h.liveTabs.has(builder2)).toBe(true);
      expect(h.manager.preventsSettleHibernation("tab-planner")).toBe(true);
      expect(h.manager.preventsSettleHibernation(builder2)).toBe(true);

      await h.manager.closeLinkForTab(builder2);
      expect(h.manager.preventsSettleHibernation("tab-planner")).toBe(false);
      expect(h.manager.preventsSettleHibernation(builder2)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses turn-ended notifications only during active phases", async () => {
    const h = makeHarness();
    const started = await h.manager.start("tab-planner", BASE_START_REQ);
    const builderId = started.builderTabId;
    h.manager.onBuilderSeeded("tab-planner", builderId);

    // building
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(true);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(true);

    // awaiting-planner
    h.manager.onTurnStarted(builderId);
    h.manager.onTurnEnded(builderId);
    await flushAsync();
    expect(h.manager.listSummaries()[0]?.phase).toBe("awaiting-planner");
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(true);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(true);

    // reviewing
    const wakeCmd = h.sentRpc.at(-1)?.cmd;
    const wakeId = typeof wakeCmd?.id === "string" ? wakeCmd.id.replace(/^omp-ui-plan-review-wake-/, "") : "";
    h.manager.onWakeDelivered("tab-planner", wakeId);
    expect(h.manager.listSummaries()[0]?.phase).toBe("reviewing");
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(true);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(true);

    // paused (called with builderTabId from the builder's tether)
    await h.manager.pause(builderId);
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(false);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(false);

    // resume via triggerReview (called with builderTabId) -> awaiting-planner -> needs-human
    await h.manager.triggerReview(builderId);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(true);

    await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-nh",
      toolCallId: "tc-nh",
      toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
      args: { status: "needs-human", summary: "Need input" },
    });
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(false);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(false);

    // approved
    await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-app",
      toolCallId: "tc-app",
      toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
      args: { status: "approved", summary: "Done" },
    });
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(false);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(false);

    // closed
    await h.manager.closeLinkForTab(builderId);
    expect(h.manager.suppressesTurnEnded("tab-planner")).toBe(false);
    expect(h.manager.suppressesTurnEnded(builderId)).toBe(false);
  });

  it("detaches nested planner from old builder on re-plan after a terminal verdict without touching the old builder or its worktree", async () => {
    const h = makeHarness();
    const first = await h.manager.start("tab-planner", {
      ...BASE_START_REQ,
      worktreeMint: { branch: "feat/first", base: "main" },
    });
    expect(first.builderTabId).toBe("tab-builder-1");
    expect(h.sessions.get("tab-builder-1")?.worktree?.path).toBe("/worktrees/feat/first");
    expect(h.sessions.get("tab-planner")?.worktree?.path).toBe("/worktrees/feat/first");

    // First link completes with approved verdict
    h.manager.onTurnStarted("tab-builder-1");
    h.manager.onTurnEnded("tab-builder-1", { type: "agent_end", isTerminal: true });
    await flushAsync();
    const wakeId = String(h.relaunched[0]?.cmds[0]?.id ?? h.sentRpc.at(-1)?.cmd.id ?? "").replace(
      /^omp-ui-plan-review-wake-/,
      "",
    );
    h.manager.onWakeDelivered("tab-planner", wakeId);
    const verdict = await h.manager.handleToolCall("tab-planner", "sess-planner", {
      id: "call-approve",
      toolCallId: "tc-approve",
      toolName: PLAN_REVIEW_COMPLETE_TOOL_NAME,
      args: { status: "approved", summary: "Shipped v1" },
    });
    expect(verdict.ok).toBe(true);

    // User re-plans from the nested planner and launches a second linked build with a fresh worktree
    const second = await h.manager.start("tab-planner", {
      ...BASE_START_REQ,
      worktreeMint: { branch: "feat/second", base: "main" },
    });
    expect(second.builderTabId).toBe("tab-builder-2");

    // Old builder stays live and standalone with its own worktree intact (never settled)
    expect(h.liveTabs.has("tab-builder-1")).toBe(true);
    expect(h.settled).toEqual([]);
    expect(h.sessions.get("tab-builder-1")?.planReview).toBeNull();
    expect(h.sessions.get("tab-builder-1")?.worktree?.path).toBe("/worktrees/feat/first");

    // Planner and new builder share the newly minted second worktree
    expect(h.sessions.get("tab-builder-2")?.worktree?.path).toBe("/worktrees/feat/second");
    expect(h.sessions.get("tab-planner")?.worktree?.path).toBe("/worktrees/feat/second");
    expect(h.sessions.get("tab-planner")?.planReview).toEqual({
      linkId: second.linkId,
      role: "planner",
      partnerTabId: "tab-builder-2",
    });
  });
});

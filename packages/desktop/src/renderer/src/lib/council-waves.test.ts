import { describe, expect, it } from "vitest";
import { COUNCIL_AGENT, COUNCIL_LAUNCH_META_VERSION, COUNCIL_LAUNCH_TYPE, COUNCIL_RESERVED_REASON } from "@omp-ui/core/council";
import { ASYNC_JOBS_SNAPSHOT_VERSION, type AsyncJobsSnapshot, type AsyncJob } from "@omp-ui/core/async-jobs";
import {
  buildCouncilWaves,
  EMPTY_COUNCIL_WAVES,
  isCouncilTaskItem,
  resolveCouncilWaveView,
} from "./council-waves";
import {
  historyToItems,
  reduceEvent,
  type CouncilLaunchItem,
  type RenderItem,
  type ToolItem,
} from "./transcript";

function councilTask(
  id: string,
  members: Array<{ name: string; model: string; task?: string }>,
  extra: Partial<ToolItem> & { context?: string } = {},
): ToolItem {
  const { context = "omp-ui council review (/council review). Check carefully.", ...rest } = extra;
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name: "task",
    args: {
      context,
      tasks: members.map((m) => ({
        name: `council-${m.name}`,
        agent: COUNCIL_AGENT,
        model: m.model,
        task: m.task ?? "## Diff target\nlocal changes",
      })),
    },
    status: "done",
    taskAsync: true,
    timestamp: 10_000,
    ...rest,
  };
}

function launchItem(
  launchId: string,
  members: Array<{ name: string; model: string }>,
  opts: {
    mode?: "ask" | "review" | "plan";
    target?: string;
    round?: number | null;
    trial?: { name: string; model: string } | null;
  } = {},
): CouncilLaunchItem {
  return {
    kind: "councilLaunch",
    id: `launch-${launchId}`,
    meta: {
      version: COUNCIL_LAUNCH_META_VERSION,
      launchId,
      mode: opts.mode ?? "review",
      target: opts.target ?? "local changes",
      round: opts.round === undefined ? 1 : opts.round,
      members,
      trial: opts.trial ?? null,
    },
    timestamp: 9_900,
  };
}

function jobsSnapshot(running: AsyncJob[], recent: AsyncJob[]): AsyncJobsSnapshot {
  return {
    version: ASYNC_JOBS_SNAPSHOT_VERSION,
    processKey: "proc-1",
    revision: 1,
    available: true,
    unavailable: null,
    canInspect: true,
    canCancel: true,
    canCancelNested: false,
    rootId: "root-1",
    agents: [],
    running,
    recent,
    result: null,
  };
}

function makeJob(overrides: Partial<AsyncJob>): AsyncJob {
  return {
    id: "council-opus",
    type: "task",
    status: "running",
    label: "council-opus",
    command: null,
    cwd: null,
    startTime: 10_000,
    endTime: null,
    agentId: "spawn-opus",
    ownerId: "root-1",
    pids: [],
    exitCode: null,
    outputTail: "",
    outputTruncated: false,
    stage: null,
    completionPercent: null,
    widget: null,
    intent: null,
    caption: null,
    outputFile: null,
    ...overrides,
  };
}

describe("buildCouncilWaves", () => {
  it("returns shared EMPTY_COUNCIL_WAVES when no council task exists", () => {
    const items: RenderItem[] = [
      { kind: "user", id: "u1", text: "hi" },
      {
        kind: "tool",
        id: "t1",
        toolCallId: "t1",
        name: "task",
        args: { tasks: [{ name: "s1", agent: "scout", task: "explore" }] },
        status: "done",
      },
    ];
    expect(buildCouncilWaves(items)).toBe(EMPTY_COUNCIL_WAVES);
    expect(isCouncilTaskItem(items[1]!)).toBe(false);
  });

  it("ignores mixed batches that combine council and non-council agents", () => {
    const mixed: ToolItem = {
      kind: "tool",
      id: "t-mixed",
      toolCallId: "t-mixed",
      name: "task",
      args: {
        tasks: [
          { name: "council-a", agent: COUNCIL_AGENT, model: "p/a", task: "check" },
          { name: "scout-b", agent: "scout", task: "explore" },
        ],
      },
      status: "done",
    };
    expect(isCouncilTaskItem(mixed)).toBe(false);
    expect(buildCouncilWaves([mixed])).toBe(EMPTY_COUNCIL_WAVES);
  });

  it("pairs CouncilLaunchItem metadata and merges the adjacent trial batch for 1..4 voting members", () => {
    const voting = councilTask(
      "t-vote",
      [
        { name: "opus", model: "anthropic/claude-opus-4-6" },
        { name: "gpt", model: "openai/gpt-5.4:high" },
        { name: "gemini", model: "openrouter/google/gemini-pro" },
      ],
      {
        taskSpawns: [
          { index: 0, id: "sp-1" },
          { index: 1, id: "sp-2" },
          { index: 2, id: "sp-3" },
        ],
      },
    );
    const trial = councilTask(
      "t-trial",
      [{ name: "qwen", model: "litellm/Qwen3" }],
      { taskSpawns: [{ index: 0, id: "sp-trial" }] },
    );
    const items: RenderItem[] = [
      launchItem(
        "L1",
        [
          { name: "opus", model: "anthropic/claude-opus-4-6" },
          { name: "gpt", model: "openai/gpt-5.4:high" },
          { name: "gemini", model: "openrouter/google/gemini-pro" },
        ],
        {
          mode: "review",
          target: "pull request #42",
          round: 2,
          trial: { name: "qwen", model: "litellm/Qwen3" },
        },
      ),
      voting,
      { kind: "marker", id: "m1", label: "agent paused" },
      trial,
    ];

    const index = buildCouncilWaves(items);
    const wave = index.byHostId.get("t-vote")!;
    expect(wave).toBeDefined();
    expect(wave.mode).toBe("review");
    expect(wave.target).toBe("pull request #42");
    expect(wave.round).toBe(2);
    expect(wave.votingSpecs.map((m) => m.name)).toEqual(["opus", "gpt", "gemini"]);
    expect(wave.trialSpec).toMatchObject({ name: "qwen", model: "litellm/Qwen3", isTrial: true });
    expect(wave.trialItem?.id).toBe("t-trial");
    expect(wave.ownedItemIds).toEqual(["t-vote", "t-trial"]);
    expect(index.mergedTrialIds.has("t-trial")).toBe(true);
    expect(index.hostByOwnedId.get("t-trial")).toBe("t-vote");
    expect([...index.councilSpawnIds].sort()).toEqual(["sp-1", "sp-2", "sp-3", "sp-trial"]);
  });

  it("supports legacy transcripts with no CouncilLaunchItem by inferring mode/target and pairing trial by context", () => {
    const ctx = "omp-ui council plan review. Review carefully.";
    const voting = councilTask(
      "t-v",
      [
        { name: "m1", model: "p/1", task: "## Plan under review\nlocal://auth-plan.html" },
        { name: "m2", model: "p/2", task: "## Plan under review\nlocal://auth-plan.html" },
      ],
      { context: ctx },
    );
    const trial = councilTask(
      "t-t",
      [{ name: "qwen", model: "p/q", task: "## Plan under review\nlocal://auth-plan.html" }],
      { context: ctx },
    );
    const index = buildCouncilWaves([voting, trial]);
    const wave = index.byHostId.get("t-v")!;
    expect(wave.mode).toBe("plan");
    expect(wave.target).toBe("local://auth-plan.html");
    expect(wave.round).toBeNull();
    expect(wave.trialSpec?.name).toBe("qwen");
    expect(index.mergedTrialIds.has("t-t")).toBe(true);
  });

  it("keeps 4 promoted voting members in one wave with no trial strip", () => {
    const voting = councilTask("t-4", [
      { name: "a", model: "p/a" },
      { name: "b", model: "p/b" },
      { name: "c", model: "p/c" },
      { name: "d", model: "p/d" },
    ]);
    const index = buildCouncilWaves([voting]);
    const wave = index.byHostId.get("t-4")!;
    expect(wave.votingSpecs).toHaveLength(4);
    expect(wave.trialSpec).toBeNull();
  });

  it("replays CouncilLaunchItem via reduceEvent and historyToItems and dedupes message_start/end", () => {
    const msg = {
      role: "custom",
      customType: COUNCIL_LAUNCH_TYPE,
      display: false,
      content: "launch",
      timestamp: 5_000,
      details: {
        version: COUNCIL_LAUNCH_META_VERSION,
        launchId: "council-1",
        mode: "review",
        target: "local changes",
        round: 1,
        members: [{ name: "opus", model: "anthropic/claude-opus-4-6" }],
        trial: null,
      },
    };
    let live: RenderItem[] = [];
    live = reduceEvent(live, { type: "message_start", message: msg });
    live = reduceEvent(live, { type: "message_end", message: msg });
    expect(live).toHaveLength(1);
    expect(live[0]!.kind).toBe("councilLaunch");

    const replayed = historyToItems([msg]);
    expect(replayed).toHaveLength(1);
    expect(replayed[0]!.kind).toBe("councilLaunch");
  });
});

describe("resolveCouncilWaveView", () => {
  it("enforces non-blocking trial: wave enters synthesizing/settled while trial keeps running", () => {
    const voting = councilTask(
      "t-v",
      [
        { name: "opus", model: "anthropic/claude-opus-4-6" },
        { name: "gpt", model: "openai/gpt-5.4:high" },
      ],
      {
        taskSpawns: [
          { index: 0, id: "sp-opus" },
          { index: 1, id: "sp-gpt" },
        ],
      },
    );
    const trial = councilTask(
      "t-t",
      [{ name: "qwen", model: "litellm/Qwen3" }],
      { taskSpawns: [{ index: 0, id: "sp-qwen" }] },
    );
    const wave = buildCouncilWaves([voting, trial]).byHostId.get("t-v")!;
    const view = resolveCouncilWaveView(wave, {
      subagents: [
        { id: "sp-opus", name: "council-opus", agent: COUNCIL_AGENT, status: "completed" },
        { id: "sp-gpt", name: "council-gpt", agent: COUNCIL_AGENT, status: "completed" },
        { id: "sp-qwen", name: "council-qwen", agent: COUNCIL_AGENT, status: "running" },
      ],
      asyncJobs: jobsSnapshot(
        [makeJob({ id: "council-qwen", agentId: "sp-qwen", status: "running", stage: "Reading transcript.ts" })],
        [
          makeJob({ id: "council-opus", agentId: "sp-opus", status: "completed", startTime: 10_000, endTime: 24_000 }),
          makeJob({ id: "council-gpt", agentId: "sp-gpt", status: "completed", startTime: 10_000, endTime: 30_000 }),
        ],
      ),
      subagentItems: {
        "sp-opus": [
          { kind: "tool", id: "ct1", toolCallId: "ct1", name: "read", args: { path: "src/a.ts" }, status: "done" },
          {
            kind: "assistant",
            id: "ca1",
            text: "no findings.\n\nSCORE: 9/10",
            thinking: "",
            narration: "",
            streaming: false,
          },
        ],
        "sp-gpt": [
          {
            kind: "assistant",
            id: "ca2",
            text: "major FILE:src/b.ts:12 ISSUE: missing guard FIX: add check\n\nSCORE: 7/10",
            thinking: "",
            narration: "",
            streaming: false,
          },
        ],
      },
      turnActive: true,
      now: 35_000,
    });

    expect(view.phase).toBe("synthesizing");
    expect(view.answeredCount).toBe(2);
    expect(view.trialLane?.status).toBe("running");
    expect(view.trialLane?.trail[0]?.text).toBe("Reading transcript.ts");
    expect(view.anyRunning).toBe(true);
    expect(view.votingLanes[0]!.score).toBe("9/10");
    expect(view.votingLanes[0]!.trail.at(-1)?.text).toBe("SCORE: 9/10 · No findings");
    expect(view.votingLanes[1]!.score).toBe("7/10");
    expect(view.votingLanes[1]!.trail.at(-1)?.text).toBe("SCORE: 7/10 · 1 major");
  });

  it("extracts 3-line work-tape trail from subagentItems, falls back to currentToolCommands and asyncJob.stage", () => {
    const voting = councilTask(
      "t-v",
      [
        { name: "m1", model: "p/1" },
        { name: "m2", model: "p/2" },
        { name: "m3", model: "p/3" },
      ],
      {
        taskSpawns: [
          { index: 0, id: "sp-1" },
          { index: 1, id: "sp-2" },
          { index: 2, id: "sp-3" },
        ],
      },
    );
    const wave = buildCouncilWaves([voting]).byHostId.get("t-v")!;
    const view = resolveCouncilWaveView(wave, {
      subagents: [
        { id: "sp-1", name: "council-m1", agent: COUNCIL_AGENT, status: "running" },
        {
          id: "sp-2",
          name: "council-m2",
          agent: COUNCIL_AGENT,
          status: "running",
          currentToolCommands: [
            { command: "git diff HEAD~1", startMs: 10_000, state: "ok" },
            { command: "git log --oneline -5", startMs: 11_000, state: "running" },
          ],
        },
        { id: "sp-3", name: "council-m3", agent: COUNCIL_AGENT, status: "pending" },
      ],
      subagentItems: {
        "sp-1": [
          { kind: "tool", id: "a", toolCallId: "a", name: "read", args: { path: "f1.ts" }, status: "done" },
          { kind: "tool", id: "b", toolCallId: "b", name: "grep", args: { pattern: "foo" }, status: "done" },
          { kind: "tool", id: "c", toolCallId: "c", name: "find", args: { query: "bar" }, status: "done" },
          { kind: "tool", id: "d", toolCallId: "d", name: "read", args: { path: "f4.ts" }, status: "running" },
        ],
      },
      turnActive: true,
      now: 15_000,
    });

    expect(view.phase).toBe("running");
    expect(view.votingLanes[0]!.trail.map((l) => `${l.prefix} ${l.text}`)).toEqual([
      "· grep foo",
      "· find bar",
      "▸ read f4.ts",
    ]);
    expect(view.votingLanes[1]!.trail.map((l) => `${l.prefix} ${l.text}`)).toEqual([
      "· git diff HEAD~1",
      "▸ git log --oneline -5",
    ]);
    expect(view.votingLanes[2]!.trail.map((l) => `${l.prefix} ${l.text}`)).toEqual([
      "▸ Queued…",
    ]);
  });

  it("isolates multi-round same-named members via spawn id and timestamp floor", () => {
    const r1 = councilTask("t-r1", [{ name: "opus", model: "p/opus" }], {
      timestamp: 10_000,
      taskSpawns: [{ index: 0, id: "sp-r1" }],
    });
    const r2 = councilTask("t-r2", [{ name: "opus", model: "p/opus" }], {
      timestamp: 50_000,
      taskSpawns: [{ index: 0, id: "sp-r2" }],
    });
    const items: RenderItem[] = [
      launchItem("r1", [{ name: "opus", model: "p/opus" }], { round: 1 }),
      r1,
      { kind: "assistant", id: "a1", text: "Round 1 summary", thinking: "", narration: "", streaming: false },
      launchItem("r2", [{ name: "opus", model: "p/opus" }], { round: 2 }),
      r2,
    ];
    const index = buildCouncilWaves(items);
    const wave1 = index.byHostId.get("t-r1")!;
    const wave2 = index.byHostId.get("t-r2")!;
    const live = {
      subagents: [
        { id: "sp-r1", name: "council-opus", agent: COUNCIL_AGENT, status: "completed" },
        { id: "sp-r2", name: "council-opus", agent: COUNCIL_AGENT, status: "running" },
      ],
      asyncJobs: jobsSnapshot(
        [makeJob({ id: "council-opus", agentId: "sp-r2", status: "running", startTime: 50_000 })],
        [makeJob({ id: "council-opus", agentId: "sp-r1", status: "completed", startTime: 10_000, endTime: 25_000 })],
      ),
      turnActive: true,
      now: 55_000,
    };

    const view1 = resolveCouncilWaveView(wave1, live);
    const view2 = resolveCouncilWaveView(wave2, live);
    expect(wave1.round).toBe(1);
    expect(wave2.round).toBe(2);
    expect(view1.phase).toBe("settled");
    expect(view1.votingLanes[0]!.status).toBe("done");
    expect(view2.phase).toBe("running");
    expect(view2.votingLanes[0]!.status).toBe("running");

    // Even when Round 1's subagent id was evicted from live.subagents, Round 2's
    // same-named running subagent must never bleed back into Round 1.
    const view1AfterEviction = resolveCouncilWaveView(wave1, {
      ...live,
      subagents: [{ id: "sp-r2", name: "council-opus", agent: COUNCIL_AGENT, status: "running" }],
    });
    expect(view1AfterEviction.phase).toBe("settled");
    expect(view1AfterEviction.votingLanes[0]!.status).toBe("done");
  });

  it("handles partial voting failure with error line and rose counts", () => {
    const voting = councilTask(
      "t-v",
      [
        { name: "opus", model: "p/opus" },
        { name: "gpt", model: "p/gpt" },
        { name: "gemini", model: "p/gemini" },
      ],
      {
        taskSpawns: [
          { index: 0, id: "sp-1", status: "completed", durationMs: 12_000, score: "9/10" },
          { index: 1, id: "sp-2", status: "completed", durationMs: 14_000, score: "8/10" },
          { index: 2, id: "sp-3", status: "failed", durationMs: 4_000, error: "HTTP 429 rate limited" },
        ],
      },
    );
    const wave = buildCouncilWaves([voting]).byHostId.get("t-v")!;
    const view = resolveCouncilWaveView(wave, { turnActive: false, now: 30_000 });

    expect(view.phase).toBe("settled");
    expect(view.answeredCount).toBe(2);
    expect(view.failedCount).toBe(1);
    expect(view.votingLanes[2]!.status).toBe("failed");
    expect(view.votingLanes[2]!.errorLine).toBe("HTTP 429 rate limited");
    expect(view.votingLanes[2]!.trail.at(-1)).toEqual({
      prefix: "!",
      text: "HTTP 429 rate limited",
      tone: "error",
    });
  });

  it("excludes reserved-agent refusals from Council waves without consuming launch metadata", () => {
    const launch = {
      kind: "councilLaunch" as const,
      id: "l-1",
      timestamp: 1000,
      meta: {
        version: COUNCIL_LAUNCH_META_VERSION as typeof COUNCIL_LAUNCH_META_VERSION,
        launchId: "council-1",
        mode: "ask" as const,
        target: "question",
        round: null,
        members: [{ name: "opus", model: "p/opus" }],
        trial: { name: "trial", model: "p/trial" },
      },
    };
    const refusedBetween = {
      ...councilTask("t-refused", [{ name: "PresetState", model: "p/opus" }], { timestamp: 1100 }),
      status: "error" as const,
      resultText: `Blocked by hook: ${COUNCIL_RESERVED_REASON}`,
    };
    const voting = councilTask("t-voting", [{ name: "opus", model: "p/opus" }], { timestamp: 1200 });
    const refusedTrial = {
      ...councilTask("t-trial-refused", [{ name: "trial", model: "p/trial" }], { timestamp: 1300 }),
      status: "error" as const,
      resultText: COUNCIL_RESERVED_REASON,
    };

    const waves = buildCouncilWaves([launch, refusedBetween, voting, refusedTrial]);
    expect(waves.byHostId.has("t-refused")).toBe(false);
    expect(waves.byHostId.has("t-trial-refused")).toBe(false);
    expect(waves.mergedTrialIds.has("t-trial-refused")).toBe(false);
    const wave = waves.byHostId.get("t-voting");
    expect(wave).toBeDefined();
    expect(wave!.target).toBe("question");
    expect(wave!.trialItem).toBeNull();
  });
});

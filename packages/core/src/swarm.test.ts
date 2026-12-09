import * as fs from "node:fs";
import { keywordsIn } from "./magic-keywords";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SWARM_LIMITS,
  SWARM_MODELS_MAX_LIMIT,
  SWARM_TITLE_MAX_CODEPOINTS,
  SWARM_WORKER_TOOL_CALL_EVENT,
  SWARM_WORKER_TOOL_TIMEOUT_MS,
  buildSwarmModelsReport,
  checkSwarmPostCaps,
  checkSwarmSpendCap,
  checkSwarmWakeCaps,
  collectSyncPauseFallbacks,
  deriveSwarmSummary,
  deriveSwarmTitle,
  formatSafeSwarmTitle,
  formatSwarmCoordinatorKickoff,
  formatSwarmMemberBriefPrompt,
  formatSwarmModelsReport,
  formatSwarmRosterSummary,
  formatSwarmWakeDigest,
  formatSwarmReopenPrompt,
  isSessionSwarmMembership,
  isSwarmRemoteCoordinator,
  isSwarmReopenable,
  isSwarmRoleModels,
  isValidSwarmRoleModelSelector,
  mergeSwarmRoleModelOverrides,
  modelSelectorProvider,
  normalizeSwarmRoleModelSelector,
  normalizeSwarmActivityLabel,
  parseSwarmActivityEntry,
  parseSwarmAddMemberArgs,
  parseSwarmRemoteCoordinator,
  parseSwarmToolAction,
  parseProjectSwarmRoleModels,
  parseSwarmMeta,
  parseSwarmMember,
  parseSwarmRoleModels,
  parseSwarmSpawnSpec,
  parseSwarmSteerInput,
  resolveAllSwarmRoleModels,
  resolveSwarmModelChoice,
  resolveSwarmRoleModel,
  resolveSwarmTargets,
  sanitizeSwarmTitle,
  swarmActivityLabel,
  swarmMemberMachineKey,
  swarmStateLabel,
  type SwarmActivityEntry,
  type SwarmCloseReason,
  type SwarmStatus,
  validateNewMemberHandle,
  type SwarmMember,
  type SwarmMeta,
  type SwarmPost,
} from "./swarm";
import { SwarmStore, swarmsRootDir } from "./swarm-store";
import { hostToolsDefinition } from "./host-bridge";
import { BACKEND_CHANNELS } from "./backend-channels";
import {
  FLEET_WAKE_TEXT_MAX,
  SWARM_WAKE_CUSTOM_TYPE,
  parseSwarmWakeCard,
  swarmWakeArmMessage,
  swarmWakeDeliveredCard,
} from "./fleet-wake";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarm-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeMember(overrides: Partial<SwarmMember> = {}): SwarmMember {
  return {
    memberId: "m-1",
    handle: "parser",
    group: null,
    role: "worker",
    tabId: "tab-1",
    sessionId: "sess-1",
    workspace: "worktree",
    worktreeBranch: "swarm/parser",
    worktreePath: "/tmp/wt-parser",
    model: null,
    thinkingLevel: null,
    state: "waiting",
    pauseReason: null,
    resetsAtMs: null,
    briefPostSeq: 2,
    lastReadSeq: 0,
    deliveredSeq: 0,
    lastPostSeq: 0,
    wakeCount: 0,
    lastActivityMs: 1_000,
    retiredAtMs: null,
    ...overrides,
  };
}

function makeMeta(overrides: Partial<SwarmMeta> = {}): SwarmMeta {
  return {
    schemaVersion: 1,
    swarmId: "swarm-1",
    title: "Auth Refactor",
    projectCwd: "/repo",
    coordinatorTabId: "tab-coord",
    status: "active",
    pauseReason: null,
    revision: 1,
    postCount: 1,
    totalWakes: 0,
    totalSpendUsd: 0,
    spendCapUsd: null,
    approvalMode: null,
    lastQuiescencePostSeq: 0,
    members: [
      makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator", tabId: "tab-coord", workspace: "shared", worktreeBranch: null, worktreePath: null }),
      makeMember({ memberId: "m-parser", handle: "parser", group: "fix", tabId: "tab-parser" }),
      makeMember({ memberId: "m-lexer", handle: "lexer", group: "fix", tabId: "tab-lexer" }),
      makeMember({ memberId: "m-verifier", handle: "verifier", role: "verifier", tabId: "tab-ver", workspace: "shared", worktreeBranch: null, worktreePath: null }),
    ],
    deliveredWakeIds: [],
    createdAtMs: 1_000,
    closedAtMs: null,
    ...overrides,
  };
}

describe("swarm pure helpers", () => {
  it("resolves @handle, @group, and @all with self-exclusion and frozen targets", () => {
    const members = [
      makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" }),
      makeMember({ memberId: "m-fix-1", handle: "fix-1", group: "fix", state: "waiting" }),
      makeMember({ memberId: "m-fix-2", handle: "fix-2", group: "fix", state: "paused" }),
      makeMember({ memberId: "m-ver", handle: "verifier", role: "verifier", state: "waiting" }),
      makeMember({ memberId: "m-old", handle: "old", state: "retired", retiredAtMs: 2_000 }),
    ];

    const byHandle = resolveSwarmTargets(["@verifier", "@fix-1"], members, "m-fix-1");
    expect(byHandle.normalizedTargets).toEqual(["verifier", "fix-1"]);
    // Self-excluded (m-fix-1), only verifier resolved
    expect(byHandle.resolvedMemberIds).toEqual(["m-ver"]);
    expect(byHandle.unknownTargets).toEqual([]);

    const byGroup = resolveSwarmTargets(["@group:fix"], members, "m-coord");
    expect(byGroup.normalizedTargets).toEqual(["group:fix"]);
    // Paused member skipped by group broadcast by default
    expect(byGroup.resolvedMemberIds).toEqual(["m-fix-1"]);

    const byAll = resolveSwarmTargets(["@all"], members, "m-coord");
    // Excludes sender, paused, and retired
    expect(byAll.resolvedMemberIds).toEqual(["m-fix-1", "m-ver"]);

    const retiredTarget = resolveSwarmTargets(["@old", "@ghost"], members, "m-coord");
    expect(retiredTarget.resolvedMemberIds).toEqual([]);
    expect(retiredTarget.unknownTargets).toEqual(["old", "ghost"]);
  });

  it("validates handles and refuses reserved names", () => {
    expect(validateNewMemberHandle("@Parser-1")).toEqual({ ok: true, handle: "parser-1" });
    expect(validateNewMemberHandle("coordinator").ok).toBe(false);
    expect(validateNewMemberHandle("all").ok).toBe(false);
    expect(validateNewMemberHandle("system").ok).toBe(false);
    expect(validateNewMemberHandle("user").ok).toBe(false);
    expect(validateNewMemberHandle("1bad").ok).toBe(false);
  });

  it("enforces post, wake, and spend caps", () => {
    const meta = makeMeta({ postCount: SWARM_LIMITS.maxPostsPerSwarm });
    expect(checkSwarmPostCaps(meta, "hello").ok).toBe(false);

    const oversized = "a".repeat(SWARM_LIMITS.maxPostBodyBytes + 1);
    expect(checkSwarmPostCaps(makeMeta(), oversized).ok).toBe(false);

    const memberCapped = makeMember({ wakeCount: SWARM_LIMITS.maxWakesPerMember });
    expect(checkSwarmWakeCaps(makeMeta(), memberCapped)).toMatchObject({ ok: false, swarmWide: false });

    const swarmCapped = makeMeta({ totalWakes: SWARM_LIMITS.maxWakesPerSwarm });
    expect(checkSwarmWakeCaps(swarmCapped, makeMember())).toMatchObject({ ok: false, swarmWide: true });

    const spendCapped = makeMeta({ totalSpendUsd: 5.0, spendCapUsd: 5.0 });
    expect(checkSwarmSpendCap(spendCapped).ok).toBe(false);
  });

  it("parses composer @handle off-board steering and ignores coordinator or retired", () => {
    const meta = makeMeta();
    meta.members.push(makeMember({ memberId: "m-ret", handle: "old", state: "retired", retiredAtMs: 5_000 }));
    expect(parseSwarmSteerInput("@parser focus on edge cases", meta.members)).toMatchObject({
      member: { memberId: "m-parser" },
      message: "focus on edge cases",
    });
    expect(parseSwarmSteerInput("@coordinator hello", meta.members)).toBeNull();
    expect(parseSwarmSteerInput("@old hello", meta.members)).toBeNull();
    expect(parseSwarmSteerInput("@unknown hello", meta.members)).toBeNull();
  });

  it("validates SwarmSpawnSpec strictly", () => {
    const spec = parseSwarmSpawnSpec({
      swarmId: "swarm-1",
      memberId: "m-2",
      role: "worker",
      handle: "parser",
      group: "fix",
      coordinatorTabId: "tab-coord",
      initialBrief: "Fix the parser",
    });
    expect(spec.handle).toBe("parser");
    expect(() => parseSwarmSpawnSpec({ ...spec, role: "coordinator" })).toThrow();
    expect(() => parseSwarmSpawnSpec({ ...spec, extra: 1 })).toThrow();
  });

  it("round-trips swarm wake card and frame parsing", () => {
    const card = {
      wakeId: "swarm.swarm-1.m-ver.14",
      swarmId: "swarm-1",
      swarmTitle: "Auth Refactor",
      memberId: "m-ver",
      handle: "verifier",
      fromSeq: 12,
      toSeq: 14,
      postCount: 2,
      kind: "mention" as const,
    };
    expect(parseSwarmWakeCard(card)).toEqual(card);
    const arm = swarmWakeArmMessage("digest text", card);
    expect(arm).toContain(SWARM_WAKE_CUSTOM_TYPE);
    const frame = {
      type: "message_end",
      message: {
        role: "custom",
        customType: SWARM_WAKE_CUSTOM_TYPE,
        details: card,
      },
    };
    expect(swarmWakeDeliveredCard(frame)).toEqual(card);
  });

  it("forwards closeReason through deriveSwarmSummary", () => {
    for (const reason of ["completed", "stopped", "deleted"] as const) {
      const summary = deriveSwarmSummary(makeMeta({ status: "closed", closedAtMs: 2_000, closeReason: reason }));
      expect(summary.closeReason).toBe(reason);
    }
    const nullReason = deriveSwarmSummary(makeMeta({ status: "closed", closedAtMs: 2_000, closeReason: null }));
    expect(nullReason.closeReason).toBeNull();
  });

  it("omits closeReason from the summary when undefined on meta", () => {
    const summary = deriveSwarmSummary(makeMeta());
    expect(Object.hasOwn(summary, "closeReason")).toBe(false);
  });

  it("round-trips closeReason through parseSwarmMeta and drops invalid values", () => {
    for (const reason of ["completed", "stopped", "deleted", null] as const) {
      const meta = makeMeta({ status: "closed", closedAtMs: 2_000, closeReason: reason });
      const parsed = parseSwarmMeta(JSON.parse(JSON.stringify(meta)));
      expect(parsed).not.toBeNull();
      expect(parsed!.closeReason).toBe(reason);
    }

    // Invalid values drop the property; valid round-trip still parses the meta.
    for (const bogus of ["bogus", 123]) {
      const raw = { ...makeMeta({ status: "closed", closedAtMs: 2_000, closeReason: "completed" }), closeReason: bogus };
      const parsed = parseSwarmMeta(raw);
      expect(parsed).not.toBeNull();
      expect(Object.hasOwn(parsed!, "closeReason")).toBe(false);
    }

    // Absent stays absent.
    const plain = parseSwarmMeta(JSON.parse(JSON.stringify(makeMeta())));
    expect(plain).not.toBeNull();
    expect(Object.hasOwn(plain!, "closeReason")).toBe(false);
  });
});

describe("SwarmStore persistence", () => {
  it("atomically persists meta.json, appends posts.jsonl, and recovers from a truncated trailing line", () => {
    const root = makeTempDir();
    const store = new SwarmStore(swarmsRootDir(path.join(root, "registry.json")));
    const meta = makeMeta();
    store.writeMeta(meta);

    const loaded = store.readMeta("swarm-1");
    expect(loaded).toEqual(meta);
    expect(parseSwarmMeta(loaded)).toEqual(meta);
    expect(deriveSwarmSummary(meta, ["tab-parser"]).pendingApprovalTabIds).toEqual(["tab-parser"]);

    const p1: SwarmPost = {
      seq: 1,
      postId: "p1",
      fromMemberId: "m-coord",
      fromHandle: "coordinator",
      to: ["all"],
      resolvedMemberIds: ["m-parser", "m-lexer", "m-verifier"],
      kind: "brief",
      body: "Initial task",
      createdAtMs: 1_000,
    };
    const p2: SwarmPost = {
      seq: 2,
      postId: "p2",
      fromMemberId: "m-parser",
      fromHandle: "parser",
      to: ["verifier"],
      resolvedMemberIds: ["m-verifier"],
      kind: "message",
      body: "Ready for check",
      createdAtMs: 2_000,
    };
    store.appendPost("swarm-1", p1);
    store.appendPost("swarm-1", p2);

    // Simulate power-loss truncated trailing line
    fs.appendFileSync(store.postsPath("swarm-1"), '{"seq":3,"postId":"p3","fromHandle":"ver', "utf8");

    const posts = store.readPosts("swarm-1");
    expect(posts).toEqual([p1, p2]);

    const page = store.readPostsPage("swarm-1", { sinceSeq: 1, limit: 10 });
    expect(page).toEqual({ posts: [p2], hasMore: false, headSeq: 2 });

    const filtered = store.readPostsPage("swarm-1", { from: "@parser", to: "verifier", limit: 10 });
    expect(filtered.posts).toEqual([p2]);

    // Prune orphans
    expect(store.pruneOrphanedSwarms(new Set(["other-tab"]))).toEqual(["swarm-1"]);
    expect(store.readMeta("swarm-1")).toBeNull();
  });
});

describe("formatSwarmWakeDigest", () => {
  it("clamps oversized single posts and bursts strictly within FLEET_WAKE_TEXT_MAX with read-back guidance", () => {
    const meta = makeMeta();
    const worker = meta.members.find((m) => m.handle === "parser")!;
    const hugePost: SwarmPost = {
      seq: 10,
      postId: "p-huge",
      fromMemberId: "m-coord",
      fromHandle: "coordinator",
      to: ["parser"],
      resolvedMemberIds: [worker.memberId],
      kind: "message",
      body: "x".repeat(SWARM_LIMITS.maxPostBodyBytes),
      createdAtMs: 5_000,
    };
    const singleDigest = formatSwarmWakeDigest(meta, worker, [hugePost]);
    expect(singleDigest.length).toBeLessThanOrEqual(FLEET_WAKE_TEXT_MAX);
    expect(singleDigest).toContain("omp-ui_swarm_read(sinceSeq: 9)");

    const burst = Array.from({ length: 12 }, (_, idx) => ({
      ...hugePost,
      seq: 20 + idx,
      postId: `p-burst-${idx}`,
      body: `Post ${idx}: ${"y".repeat(3_000)}`,
    }));
    const burstDigest = formatSwarmWakeDigest(meta, worker, burst);
    expect(burstDigest.length).toBeLessThanOrEqual(FLEET_WAKE_TEXT_MAX);
    expect(burstDigest).toContain("omp-ui_swarm_read(sinceSeq: 19)");
  });
});

describe("swarm hardening helpers (#1500, #1501, #1503, #1504)", () => {
  it("formats worktree vs shared briefs accurately even without worktreePath and honors baseCwd", () => {
    const meta = makeMeta({ projectCwd: "/repo", baseCwd: "/wt/coord" });
    const wtWithPath = makeMember({
      workspace: "worktree",
      worktreeBranch: "swarm/abc-parser",
      worktreePath: "/wt/parser",
    });
    const wtNoPath = makeMember({
      workspace: "worktree",
      worktreeBranch: "swarm/abc-parser",
      worktreePath: null,
    });
    const verifier = makeMember({
      handle: "verifier",
      role: "verifier",
      workspace: "shared",
      worktreeBranch: null,
      worktreePath: null,
    });

    const promptWithPath = formatSwarmMemberBriefPrompt(meta, wtWithPath, "Fix parser");
    expect(promptWithPath).toContain("isolated git worktree");
    expect(promptWithPath).toContain("`swarm/abc-parser`");
    expect(promptWithPath).toContain("`/wt/parser`");

    const promptNoPath = formatSwarmMemberBriefPrompt(meta, wtNoPath, "Fix parser");
    expect(promptNoPath).toContain("isolated git worktree");
    expect(promptNoPath).toContain("`swarm/abc-parser`");
    expect(promptNoPath).not.toContain("shared project checkout");

    const verifierPrompt = formatSwarmMemberBriefPrompt(meta, verifier, "Verify diffs");
    expect(verifierPrompt).toContain("shared project checkout at `/wt/coord`");
    expect(verifierPrompt).toContain("read-only verification");
  });

  it("persists baseCwd and extra headroom fields in parseSwarmMeta and honors them in cap checks", () => {
    const meta = makeMeta({
      baseCwd: "/wt/coord",
      postCount: SWARM_LIMITS.maxPostsPerSwarm,
      totalWakes: SWARM_LIMITS.maxWakesPerSwarm,
      extraPostHeadroom: 60,
      extraWakeHeadroom: 40,
    });
    const parsed = parseSwarmMeta(meta);
    expect(parsed).toEqual(meta);
    expect(checkSwarmPostCaps(meta, "still allowed").ok).toBe(true);
    expect(checkSwarmWakeCaps(meta, makeMember()).ok).toBe(true);
    expect(formatSwarmRosterSummary(meta)).toContain(
      `posts: ${SWARM_LIMITS.maxPostsPerSwarm}/${SWARM_LIMITS.maxPostsPerSwarm + 60}`,
    );
    expect(formatSwarmRosterSummary(meta)).toContain(
      `wakes: ${SWARM_LIMITS.maxWakesPerSwarm}/${SWARM_LIMITS.maxWakesPerSwarm + 40}`,
    );

    const cappedAgain = { ...meta, postCount: SWARM_LIMITS.maxPostsPerSwarm + 60 };
    expect(checkSwarmPostCaps(cappedAgain, "over headroom").ok).toBe(false);
  });

  it("includes yielding, status waitMs, and worker-ownership guidance in coordinator kickoff", () => {
    const kickoff = formatSwarmCoordinatorKickoff("sw-1", "Title", "Ship feature");
    expect(kickoff).toContain("End your turn after spawning workers");
    expect(kickoff).toContain("waitMs: 30000");
    expect(kickoff).toContain("task");
  });
});

describe("Swarm role model selectors and resolution (#1495)", () => {
  it("normalizes valid selectors including multi-slash ids, colon ids, and :level suffixes while rejecting malformed input", () => {
    expect(normalizeSwarmRoleModelSelector("  anthropic/claude-sonnet-4-5  ")).toBe("anthropic/claude-sonnet-4-5");
    expect(normalizeSwarmRoleModelSelector("openrouter/google/gemini-4-neon:auto")).toBe(
      "openrouter/google/gemini-4-neon:auto",
    );
    expect(normalizeSwarmRoleModelSelector("openrouter/model:exacto")).toBe("openrouter/model:exacto");
    expect(normalizeSwarmRoleModelSelector("openai/gpt-5:high")).toBe("openai/gpt-5:high");
    expect(isValidSwarmRoleModelSelector("anthropic/claude-opus-4:medium")).toBe(true);

    expect(normalizeSwarmRoleModelSelector("")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("   ")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("no-slash")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("/leading-slash")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("trailing-slash/")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("provider/model with space")).toBeNull();
    expect(normalizeSwarmRoleModelSelector("provider/model\nnewline")).toBeNull();
    expect(normalizeSwarmRoleModelSelector(42)).toBeNull();
    expect(isValidSwarmRoleModelSelector("just-a-name")).toBe(false);
  });

  it("parses global and project role maps and collapses all-null project maps to null", () => {
    expect(parseSwarmRoleModels(null)).toEqual({ coordinator: null, worker: null, verifier: null });
    expect(
      parseSwarmRoleModels({
        coordinator: " anthropic/claude-opus-4:high ",
        worker: "invalid",
        verifier: "openai/gpt-5",
      }),
    ).toEqual({
      coordinator: "anthropic/claude-opus-4:high",
      worker: null,
      verifier: "openai/gpt-5",
    });

    expect(parseProjectSwarmRoleModels({ coordinator: null, worker: null, verifier: null })).toBeNull();
    expect(parseProjectSwarmRoleModels({ worker: "invalid" })).toBeNull();
    expect(parseProjectSwarmRoleModels({ worker: "anthropic/claude-sonnet-4" })).toEqual({
      coordinator: null,
      worker: "anthropic/claude-sonnet-4",
      verifier: null,
    });

    expect(
      isSwarmRoleModels({ coordinator: "anthropic/claude-opus-4", worker: null, verifier: "openai/gpt-5:low" }),
    ).toBe(true);
    expect(isSwarmRoleModels({ coordinator: "bad", worker: null, verifier: null })).toBe(false);
    expect(isSwarmRoleModels({ coordinator: " anthropic/claude-opus-4 ", worker: null, verifier: null })).toBe(false);
  });

  it("resolves per-role precedence (project overrides global per role, inheriting unset roles)", () => {
    const globalModels = {
      coordinator: "anthropic/claude-opus-4:high",
      worker: "anthropic/claude-sonnet-4:medium",
      verifier: null,
    };
    const projectModels = {
      coordinator: null,
      worker: "openrouter/google/gemini-4-neon:auto",
      verifier: "openai/gpt-5",
    };

    expect(resolveSwarmRoleModel("coordinator", globalModels, projectModels)).toEqual({
      selector: "anthropic/claude-opus-4:high",
      model: "anthropic/claude-opus-4",
      thinkingLevel: "high",
      source: "global",
    });
    expect(resolveSwarmRoleModel("worker", globalModels, projectModels)).toEqual({
      selector: "openrouter/google/gemini-4-neon:auto",
      model: "openrouter/google/gemini-4-neon",
      thinkingLevel: "auto",
      source: "project",
    });
    expect(resolveSwarmRoleModel("verifier", globalModels, projectModels)).toEqual({
      selector: "openai/gpt-5",
      model: "openai/gpt-5",
      thinkingLevel: null,
      source: "project",
    });
    expect(resolveSwarmRoleModel("verifier", globalModels, null)).toBeNull();

    const all = resolveAllSwarmRoleModels(globalModels, projectModels);
    expect(all.coordinator?.source).toBe("global");
    expect(all.worker?.source).toBe("project");
    expect(all.verifier?.source).toBe("project");
  });

  it("resolves per-role precedence with run > project > global and supports mergeSwarmRoleModelOverrides", () => {
    const globalModels = {
      coordinator: "anthropic/claude-opus-4:high",
      worker: "anthropic/claude-sonnet-4:medium",
      verifier: "openai/gpt-5:low",
    };
    const projectModels = {
      coordinator: null,
      worker: "openrouter/google/gemini-4-neon:auto",
      verifier: null,
    };
    const runModels = {
      coordinator: "openai/gpt-6:high",
      worker: null,
    };

    expect(resolveSwarmRoleModel("coordinator", globalModels, projectModels, runModels)).toEqual({
      selector: "openai/gpt-6:high",
      model: "openai/gpt-6",
      thinkingLevel: "high",
      source: "run",
    });
    expect(resolveSwarmRoleModel("worker", globalModels, projectModels, runModels)).toEqual({
      selector: "openrouter/google/gemini-4-neon:auto",
      model: "openrouter/google/gemini-4-neon",
      thinkingLevel: "auto",
      source: "project",
    });
    expect(resolveSwarmRoleModel("verifier", globalModels, projectModels, runModels)).toEqual({
      selector: "openai/gpt-5:low",
      model: "openai/gpt-5",
      thinkingLevel: "low",
      source: "global",
    });

    const all = resolveAllSwarmRoleModels(globalModels, projectModels, runModels);
    expect(all.coordinator?.source).toBe("run");
    expect(all.worker?.source).toBe("project");
    expect(all.verifier?.source).toBe("global");

    const base = resolveAllSwarmRoleModels(globalModels, projectModels);
    const merged = mergeSwarmRoleModelOverrides(base, {
      worker: "anthropic/claude-opus-5",
      verifier: null,
    });
    expect(merged).toEqual({
      coordinator: base.coordinator,
      worker: {
        selector: "anthropic/claude-opus-5",
        model: "anthropic/claude-opus-5",
        thinkingLevel: null,
        source: "run",
      },
      verifier: base.verifier,
    });
    expect(mergeSwarmRoleModelOverrides(undefined, null)).toEqual({
      coordinator: null,
      worker: null,
      verifier: null,
    });
  });

  it("includes configured role defaults in formatSwarmCoordinatorKickoff only when present", () => {
    const bare = formatSwarmCoordinatorKickoff("sw-1", "Test", "Do work");
    expect(bare).not.toContain("Configured role default models:");

    const withRoles = formatSwarmCoordinatorKickoff("sw-1", "Test", "Do work", {
      coordinator: { selector: "anthropic/claude-opus-4:high", model: "anthropic/claude-opus-4", thinkingLevel: "high", source: "global" },
      worker: { selector: "openai/gpt-5:medium", model: "openai/gpt-5", thinkingLevel: "medium", source: "project" },
      verifier: null,
    });
    expect(withRoles).toContain(
      "Configured role default models: coordinator=anthropic/claude-opus-4:high (global), worker=openai/gpt-5:medium (project).",
    );
  });

  it("formats (run) source in formatSwarmCoordinatorKickoff", () => {
    const withRun = formatSwarmCoordinatorKickoff("sw-1", "Test", "Do work", {
      coordinator: { selector: "openai/gpt-6:high", model: "openai/gpt-6", thinkingLevel: "high", source: "run" },
      worker: { selector: "anthropic/claude-sonnet-4", model: "anthropic/claude-sonnet-4", thinkingLevel: null, source: "run" },
      verifier: null,
    });
    expect(withRun).toContain(
      "Configured role default models: coordinator=openai/gpt-6:high (run), worker=anthropic/claude-sonnet-4 (run).",
    );
  });

  it("resolveSwarmModelChoice prefers exact catalog model IDs with colons (:exacto, :free) before splitting :level", async () => {
    const catalog = {
      discovered: true,
      error: null,
      models: [
        {
          provider: "openrouter",
          id: "model:exacto",
          name: "Exacto",
          thinking: { efforts: ["low", "medium", "high"] },
        },
        {
          provider: "openrouter",
          id: "free-model:free",
          name: "Free",
        },
        {
          provider: "anthropic",
          id: "claude-opus-4",
          name: "Claude Opus 4",
          thinking: { efforts: ["low", "medium", "high", "xhigh"] },
        },
      ],
    };
    const reachable = async () => true;

    await expect(
      resolveSwarmModelChoice({
        selector: "openrouter/model:exacto",
        explicitThinkingLevel: null,
        allowEmbeddedLevel: true,
        catalog,
        favorites: [],
        reachable,
      }),
    ).resolves.toEqual({ ok: true, model: "openrouter/model:exacto", thinkingLevel: null });

    await expect(
      resolveSwarmModelChoice({
        selector: "openrouter/free-model:free",
        explicitThinkingLevel: null,
        allowEmbeddedLevel: true,
        catalog,
        favorites: [],
        reachable,
      }),
    ).resolves.toEqual({ ok: true, model: "openrouter/free-model:free", thinkingLevel: null });

    await expect(
      resolveSwarmModelChoice({
        selector: "openrouter/model:exacto:high",
        explicitThinkingLevel: null,
        allowEmbeddedLevel: true,
        catalog,
        favorites: [],
        reachable,
      }),
    ).resolves.toEqual({ ok: true, model: "openrouter/model:exacto", thinkingLevel: "high" });

    await expect(
      resolveSwarmModelChoice({
        selector: "anthropic/claude-opus-4:medium",
        explicitThinkingLevel: "xhigh",
        allowEmbeddedLevel: true,
        catalog,
        favorites: [],
        reachable,
      }),
    ).resolves.toEqual({ ok: true, model: "anthropic/claude-opus-4", thinkingLevel: "xhigh" });

    const bogus = await resolveSwarmModelChoice({
      selector: "anthropic/claude-opus-4:bogus",
      explicitThinkingLevel: null,
      allowEmbeddedLevel: true,
      catalog,
      favorites: [],
      reachable,
    });
    expect(bogus.ok).toBe(false);
    if (!bogus.ok) expect(bogus.reason).toContain("bogus");

    const disallowed = await resolveSwarmModelChoice({
      selector: "anthropic/claude-opus-4:high",
      explicitThinkingLevel: null,
      allowEmbeddedLevel: false,
      catalog,
      favorites: [],
      reachable,
    });
    expect(disallowed.ok).toBe(false);
    if (!disallowed.ok) expect(disallowed.reason).toContain("thinkingLevel");
  });
});

describe("formatSwarmCoordinatorKickoff kickoffContext and keyword safety", () => {
  it("keeps output unchanged when kickoffContext is omitted or whitespace", () => {
    const bare = formatSwarmCoordinatorKickoff("sw-1", "Clean title", "Do work");
    const blank = formatSwarmCoordinatorKickoff("sw-1", "Clean title", "Do work", undefined, "   \n  ");
    expect(blank).toBe(bare);
    expect(bare).toContain('[omp-ui swarm mode activated — "Clean title" (sw-1)]');
    expect(bare).toContain("```text\nDo work\n```");
    expect(bare).not.toContain("Approved implementation brief:");
  });

  it("appends kickoffContext verbatim after the board #1 block so armed ultrathink stays active", () => {
    const kickoff = formatSwarmCoordinatorKickoff(
      "sw-1",
      "Ship auth",
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).',
      undefined,
      "ultrathink\n\nA plan was approved for this project. Decompose and implement it using this swarm.",
    );
    expect(kickoff).toContain(
      "Approved implementation brief:\nultrathink\n\nA plan was approved for this project. Decompose and implement it using this swarm.",
    );
    expect([...keywordsIn(kickoff)]).toEqual(["ultrathink"]);
  });

  it("fences triple backticks inside task safely via inertBlock and quotes magic keywords in title", () => {
    const kickoff = formatSwarmCoordinatorKickoff(
      "sw-2",
      "Please orchestrate this carefully",
      "Plan summary:\n```ts\nconsole.log('hi')\n```\nultrathink",
    );
    expect(kickoff).toContain(
      "[omp-ui swarm mode activated — `Please orchestrate this carefully` (sw-2)]",
    );
    expect(kickoff).toContain("````text\nPlan summary:\n```ts\nconsole.log('hi')\n```\nultrathink\n````");
    expect([...keywordsIn(kickoff)]).toEqual([]);
  });
});

describe("Swarm activity log helpers and SwarmStore persistence", () => {
  it("swarmActivityLabel prefers intent, falls back to toolName, and ignores non-tool frames", () => {
    expect(
      swarmActivityLabel({
        type: "tool_execution_start",
        toolName: "bash",
        intent: "Running unit tests\nfor parser",
      }),
    ).toBe("Running unit tests for parser");
    expect(
      swarmActivityLabel({
        type: "tool_execution_start",
        toolName: "read",
        intent: "   ",
      }),
    ).toBe("Running read");
    expect(
      swarmActivityLabel({
        type: "tool_execution_start",
        toolName: "edit",
      }),
    ).toBe("Running edit");
    expect(swarmActivityLabel({ type: "tool_execution_start" })).toBeNull();
    expect(swarmActivityLabel({ type: "agent_start" })).toBeNull();
  });

  it("normalizeSwarmActivityLabel collapses newlines/whitespace and truncates to activityLabelMaxChars", () => {
    expect(normalizeSwarmActivityLabel("  line1\n\n\tline2   line3  ")).toBe("line1 line2 line3");
    const long = "a".repeat(SWARM_LIMITS.activityLabelMaxChars + 25);
    const norm = normalizeSwarmActivityLabel(long);
    expect(norm.length).toBeLessThanOrEqual(SWARM_LIMITS.activityLabelMaxChars);
    expect(norm.endsWith("…")).toBe(true);
    expect(swarmStateLabel("booting", null)).toBe("Booting");
    expect(swarmStateLabel("active", null)).toBe("Thinking");
    expect(swarmStateLabel("waiting", null)).toBe("Standing by");
    expect(swarmStateLabel("paused", null)).toBe("Paused");
    expect(swarmStateLabel("paused", "Quota exceeded")).toBe("Quota exceeded");
    expect(swarmStateLabel("retired", null)).toBe("Retired");
  });

  it("parseSwarmActivityEntry validates all fields and rejects malformed entries", () => {
    const valid: SwarmActivityEntry = {
      seq: 1,
      memberId: "m-1",
      atMs: 1234,
      state: "active",
      awaitingHuman: false,
      label: "Thinking",
    };
    expect(parseSwarmActivityEntry(valid)).toEqual(valid);
    expect(parseSwarmActivityEntry({ ...valid, seq: 0 })).toBeNull();
    expect(parseSwarmActivityEntry({ ...valid, memberId: "" })).toBeNull();
    expect(parseSwarmActivityEntry({ ...valid, atMs: Number.NaN })).toBeNull();
    expect(parseSwarmActivityEntry({ ...valid, state: "bogus" })).toBeNull();
    expect(parseSwarmActivityEntry({ ...valid, awaitingHuman: "yes" })).toBeNull();
    expect(parseSwarmActivityEntry({ ...valid, label: 42 })).toBeNull();
    // Does not reject on label length
    const overlong = { ...valid, label: "x".repeat(300) };
    expect(parseSwarmActivityEntry(overlong)).toEqual(overlong);
  });

  it("SwarmStore reads entries in order and recovers cleanly from an unterminated truncated last line", () => {
    const dir = makeTempDir();
    const store = new SwarmStore(swarmsRootDir(path.join(dir, "registry.json")));
    expect(store.readActivity("sw-missing")).toEqual([]);

    const e1: SwarmActivityEntry = {
      seq: 1,
      memberId: "m-1",
      atMs: 1000,
      state: "active",
      awaitingHuman: false,
      label: "Thinking",
    };
    const e2: SwarmActivityEntry = {
      seq: 2,
      memberId: "m-1",
      atMs: 2000,
      state: "waiting",
      awaitingHuman: false,
      label: "Standing by",
    };
    store.appendActivity("sw-1", e1);
    store.appendActivity("sw-1", e2);
    expect(store.readActivity("sw-1")).toEqual([e1, e2]);

    // Simulate abrupt crash leaving a truncated unterminated line
    fs.appendFileSync(store.activityPath("sw-1"), '{"seq":3,"memberId":"m-1"', "utf8");
    expect(store.readActivity("sw-1")).toEqual([e1, e2]);

    // Appending after truncated line inserts leading newline so new entry survives
    const e3: SwarmActivityEntry = {
      seq: 3,
      memberId: "m-1",
      atMs: 3000,
      state: "active",
      awaitingHuman: true,
      label: "Waiting on you",
    };
    store.appendActivity("sw-1", e3);
    expect(store.readActivity("sw-1")).toEqual([e1, e2, e3]);
  });
});

describe("Swarm title sanitization, prompt-safety, and titleLocked (ADR-0103, ADR-0104)", () => {
  it("sanitizes newlines, tabs, control chars, whitespace-only, and 80-codepoint truncation including emoji", () => {
    expect(sanitizeSwarmTitle("   \r\n\t\x00\x1f\x7f  ")).toBeNull();
    expect(sanitizeSwarmTitle("Fix\tparser\r\nbugs\x07now")).toBe("Fix parser bugs now");
    expect(deriveSwarmTitle("\n  \t  \nFix\tbug\x00\nsecond line")).toBe("Fix bug");
    expect(deriveSwarmTitle("   \n\t  ")).toBe("Swarm");

    const exact80 = "🚀".repeat(SWARM_TITLE_MAX_CODEPOINTS);
    expect([...sanitizeSwarmTitle(exact80)!]).toHaveLength(SWARM_TITLE_MAX_CODEPOINTS);
    expect(sanitizeSwarmTitle(exact80)).toBe(exact80);

    const over80 = "🚀".repeat(SWARM_TITLE_MAX_CODEPOINTS + 5);
    const truncated = sanitizeSwarmTitle(over80)!;
    expect([...truncated]).toHaveLength(SWARM_TITLE_MAX_CODEPOINTS);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("keeps magic keywords inert in roster summary, wake digest, member brief, and coordinator kickoff", () => {
    const magicTitle = "ultrathink\nfix\tbug";
    expect(keywordsIn(formatSafeSwarmTitle(magicTitle)).size).toBe(0);

    const meta = makeMeta({ title: magicTitle });
    const worker = makeMember({
      workspace: "worktree",
      worktreeBranch: "swarm/abc-worker",
      worktreePath: "/wt/worker",
    });
    const post: SwarmPost = {
      seq: 2,
      postId: "p-2",
      fromMemberId: "m-coord",
      fromHandle: "coordinator",
      to: ["parser"],
      resolvedMemberIds: ["m-1"],
      kind: "message",
      body: "Please check this.",
      createdAtMs: 1000,
    };

    expect(keywordsIn(formatSwarmRosterSummary(meta)).size).toBe(0);
    expect(keywordsIn(formatSwarmWakeDigest(meta, worker, [post])).size).toBe(0);
    expect(keywordsIn(formatSwarmMemberBriefPrompt(meta, worker, "Fix parser")).size).toBe(0);
    expect(keywordsIn(formatSwarmCoordinatorKickoff("sw-1", magicTitle, "Ship feature")).size).toBe(0);
  });

  it("preserves playbook rules and zero magic keywords on clean coordinator kickoff and member brief", () => {
    const kickoff = formatSwarmCoordinatorKickoff("sw-1", "Clean Title", "Ship feature");
    expect(keywordsIn(kickoff).size).toBe(0);
    expect(kickoff).toContain("add_member, set_model, remove_member, status, models, title, close");
    expect(kickoff).toContain("End your turn after spawning workers");
    expect(kickoff).toContain("waitMs: 30000");
    expect(kickoff).toContain("`task` subagents");
    expect(kickoff).toContain("action: \"models\"");
    expect(kickoff).toContain("[done]");

    const meta = makeMeta({ title: "Clean Title" });
    const wtWorker = makeMember({
      workspace: "worktree",
      worktreeBranch: "swarm/abc-worker",
      worktreePath: "/wt/worker",
    });
    const brief = formatSwarmMemberBriefPrompt(meta, wtWorker, "Do work");
    expect(brief).toContain("omp-ui_swarm_read(sinceSeq: 0)");
    expect(brief).toContain("[done]");
    expect(brief).toContain("wakeup doorbell");
    expect(brief).not.toContain("shared project checkout");
  });

  it("parses titleLocked in parseSwarmMeta with backwards compatibility", () => {
    const withoutLock = makeMeta();
    const parsedWithout = parseSwarmMeta(withoutLock);
    expect(parsedWithout).toEqual(withoutLock);
    expect(parsedWithout?.titleLocked).toBeUndefined();

    const withLock = makeMeta({ titleLocked: true });
    const parsedWith = parseSwarmMeta(withLock);
    expect(parsedWith?.titleLocked).toBe(true);

    const withFalse = parseSwarmMeta({ ...withoutLock, titleLocked: false });
    expect(withFalse?.titleLocked).toBeUndefined();
  });

  it("persists and hydrates roleModels in parseSwarmMeta (omitting all-null and malformed values)", () => {
    const base = makeMeta();
    const withRoles = makeMeta({
      roleModels: {
        coordinator: "openai/gpt-6:high",
        worker: "anthropic/claude-sonnet-4",
        verifier: null,
      },
    });
    const parsed = parseSwarmMeta(JSON.parse(JSON.stringify(withRoles)));
    expect(parsed?.roleModels).toEqual({
      coordinator: "openai/gpt-6:high",
      worker: "anthropic/claude-sonnet-4",
      verifier: null,
    });

    const allNull = parseSwarmMeta({
      ...base,
      roleModels: { coordinator: null, worker: null, verifier: null },
    });
    expect(allNull?.roleModels).toBeUndefined();
    expect("roleModels" in (allNull ?? {})).toBe(false);

    const malformed = parseSwarmMeta({
      ...base,
      roleModels: { coordinator: "not-a-valid-selector", worker: 42 },
    });
    expect(malformed?.roleModels).toBeUndefined();
  });
});

describe("Swarm model discovery and pause fallbacks (ADR-0103, ADR-0104)", () => {
  it("extracts lowercase provider from model selectors", () => {
    expect(modelSelectorProvider("OpenRouter/google/gemini-4-neon")).toBe("openrouter");
    expect(modelSelectorProvider("  anthropic/claude-opus-4  ")).toBe("anthropic");
    expect(modelSelectorProvider("no-slash")).toBeNull();
    expect(modelSelectorProvider("/leading")).toBeNull();
    expect(modelSelectorProvider(null)).toBeNull();
  });

  it("collectSyncPauseFallbacks ranks healthy roster > role defaults > favorites and excludes paused provider/models", () => {
    const paused = makeMember({
      memberId: "m-paused",
      handle: "w1",
      state: "paused",
      model: "anthropic/claude-opus-4",
    });
    const members: SwarmMember[] = [
      makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator", state: "active", model: "openai/gpt-5" }),
      paused,
      makeMember({ memberId: "m-p2", handle: "w2", state: "paused", model: "google/gemini-2.5-pro" }),
      makeMember({ memberId: "m-w3", handle: "w3", state: "waiting", model: "anthropic/claude-sonnet-4" }),
    ];
    const roleModels = {
      worker: { selector: "openrouter/model:exacto:high", model: "openrouter/model:exacto", thinkingLevel: "high", source: "project" as const },
      verifier: { selector: "google/gemini-2.5-pro", model: "google/gemini-2.5-pro", thinkingLevel: null, source: "global" as const },
      coordinator: { selector: "openai/gpt-5", model: "openai/gpt-5", thinkingLevel: null, source: "global" as const },
    };
    const favorites = [
      "anthropic/claude-haiku-4:low",
      "openrouter/qwen/qwen3-coder:free:medium",
      "openai/gpt-5:high",
      "xai/grok-4:high",
      "invalid-selector",
    ];

    const fallbacks = collectSyncPauseFallbacks({
      members,
      roleModels,
      favorites,
      pausedMember: paused,
      limit: 5,
    });
    expect(fallbacks).toEqual([
      "openai/gpt-5",
      "openrouter/model:exacto",
      "openrouter/qwen/qwen3-coder:free",
      "xai/grok-4",
    ]);
  });

  it("buildSwarmModelsReport and formatSwarmModelsReport rank tiers, apply filters, clamp limits, and handle unreachable/unavailable states", () => {
    const catalog = {
      discovered: true,
      error: null,
      models: [
        { provider: "cat", id: "plain-1", name: "Plain One", thinking: { efforts: ["low", "high"] } },
        { provider: "fav", id: "second", name: "Fav Second" },
        { provider: "fav", id: "first:exacto", name: "Fav First Exacto", thinking: { efforts: ["medium"] } },
        { provider: "role", id: "worker-def", name: "Role Worker", thinking: { efforts: ["low", "medium", "high"] } },
        { provider: "roster", id: "coord-model", name: "Coord Model" },
        { provider: "ollama", id: "llama3", name: "Local Llama" },
      ],
    };
    const members: SwarmMember[] = [
      makeMember({ memberId: "m-c", handle: "coordinator", role: "coordinator", state: "active", model: "roster/coord-model" }),
      makeMember({ memberId: "m-p", handle: "w1", state: "paused", model: "cat/plain-1" }),
    ];
    const roleModels = {
      worker: { selector: "role/worker-def:high", model: "role/worker-def", thinkingLevel: "high", source: "project" as const },
    };
    const favorites = ["fav/first:exacto:medium", "fav/second"];
    const reachableProviders = new Map<string, boolean>([["ollama", false]]);

    const report = buildSwarmModelsReport({
      catalog,
      favorites,
      roleModels,
      members,
      reachableProviders,
      limit: 4,
    });

    expect(report.discovered).toBe(true);
    expect(report.unreachableProviders).toEqual(["ollama"]);
    expect(report.totalCatalogMatches).toBe(5);
    expect(report.truncated).toBe(true);
    expect(report.candidates.map((c) => c.selector)).toEqual([
      "roster/coord-model",
      "role/worker-def",
      "fav/first:exacto",
      "fav/second",
    ]);
    expect(report.candidates[0].sources).toEqual(["roster"]);
    expect(report.candidates[0].healthyHandles).toEqual(["coordinator"]);
    expect(report.candidates[1].sources).toEqual(["role-default"]);
    expect(report.candidates[2].sources).toEqual(["favorite"]);

    const text = formatSwarmModelsReport(report);
    expect(text).toContain("- roster/coord-model (roster: @coordinator)");
    expect(text).toContain("- role/worker-def [thinking: low, medium, high] (role-default)");
    expect(text).toContain("- fav/first:exacto [thinking: medium] (favorite)");
    expect(text).toContain("Unreachable providers excluded: ollama");
    expect(text).toContain("Showing 4 of 5 matching models.");
    expect(text).toContain("set_model");

    // Filters: providerFilter, excludeProvider, query, and limit clamping
    const filtered = buildSwarmModelsReport({
      catalog,
      favorites,
      roleModels,
      members,
      excludeProvider: "roster",
      providerFilter: "fav",
      query: "exacto",
      limit: SWARM_MODELS_MAX_LIMIT + 50,
    });
    expect(filtered.candidates.map((c) => c.selector)).toEqual(["fav/first:exacto"]);
    expect(filtered.truncated).toBe(false);

    // Empty matches
    const empty = buildSwarmModelsReport({
      catalog,
      favorites,
      roleModels,
      members,
      query: "does-not-exist",
      reachableProviders,
    });
    expect(empty.candidates).toEqual([]);
    const emptyText = formatSwarmModelsReport(empty);
    expect(emptyText).toContain("No matching models found.");
    expect(emptyText).toContain("ollama");

    // Unavailable catalog
    const unavailable = buildSwarmModelsReport({
      catalog: { discovered: false, error: "probe timed out", models: [] },
      favorites,
      roleModels,
      members,
    });
    expect(unavailable.discovered).toBe(false);
    expect(unavailable.rosterModels.length).toBe(2);
    expect(unavailable.roleDefaults.worker).toBe("role/worker-def:high");
    const unavailableText = formatSwarmModelsReport(unavailable);
    expect(unavailableText).toContain("Model catalog unavailable (probe timed out).");
    expect(unavailableText).toContain("roster/coord-model");
    expect(unavailableText).toContain("worker=role/worker-def:high");

    // Non-finite limits fall back to defaults instead of producing NaN
    expect(
      collectSyncPauseFallbacks({ members, roleModels, favorites, pausedMember: members[1], limit: Number.NaN }).length,
    ).toBeGreaterThan(0);
    expect(
      buildSwarmModelsReport({ catalog, favorites, roleModels, members, limit: Number.NaN }).candidates.length,
    ).toBe(6);
    expect(
      buildSwarmModelsReport({ catalog, favorites, roleModels, members, limit: Number.POSITIVE_INFINITY }).candidates.length,
    ).toBe(6);
  });
});

describe("Swarm graduation contracts", () => {
  it("parses extraWakes and baselineSpendUsd in parseSwarmMember and rejects invalid values", () => {
    const base = {
      memberId: "m-1",
      handle: "worker-1",
      group: null,
      role: "worker",
      tabId: "tab-1",
      sessionId: null,
      workspace: "worktree",
      worktreeBranch: "swarm/w1",
      worktreePath: "/tmp/w1",
      model: null,
      thinkingLevel: null,
      state: "waiting",
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 0,
      deliveredSeq: 0,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: 1000,
      retiredAtMs: null,
    };
    const valid = parseSwarmMember({ ...base, extraWakes: 5, baselineSpendUsd: 0.42 });
    expect(valid?.extraWakes).toBe(5);
    expect(valid?.baselineSpendUsd).toBe(0.42);
    expect(parseSwarmMember({ ...base, baselineSpendUsd: 0 })?.baselineSpendUsd).toBe(0);

    expect(parseSwarmMember({ ...base, extraWakes: 0 })).toBeNull();
    expect(parseSwarmMember({ ...base, extraWakes: -2 })).toBeNull();
    expect(parseSwarmMember({ ...base, extraWakes: 1.5 })).toBeNull();
    expect(parseSwarmMember({ ...base, baselineSpendUsd: -0.01 })).toBeNull();
    expect(parseSwarmMember({ ...base, baselineSpendUsd: Number.NaN })).toBeNull();
    expect(parseSwarmMember({ ...base, baselineSpendUsd: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("honors extraWakes in checkSwarmWakeCaps and formatSwarmRosterSummary, custom maxPostsPerSwarm in checkSwarmPostCaps, and unlandedWorktreeCount in deriveSwarmSummary", () => {
    const worker: SwarmMember = {
      memberId: "m-w1",
      handle: "worker-1",
      group: null,
      role: "worker",
      tabId: "tab-w1",
      sessionId: null,
      workspace: "worktree",
      worktreeBranch: "swarm/w1",
      worktreePath: "/tmp/w1",
      model: null,
      thinkingLevel: null,
      state: "waiting",
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 0,
      deliveredSeq: 0,
      lastPostSeq: 0,
      wakeCount: SWARM_LIMITS.maxWakesPerMember,
      extraWakes: 3,
      lastActivityMs: 1000,
      retiredAtMs: null,
    };
    const meta: SwarmMeta = {
      schemaVersion: 1,
      swarmId: "sw-grad-1",
      title: "Graduation",
      projectCwd: "/abs/proj",
      coordinatorTabId: "tab-coord",
      status: "active",
      pauseReason: null,
      revision: 1,
      postCount: 5,
      totalWakes: 10,
      totalSpendUsd: 0,
      spendCapUsd: null,
      approvalMode: null,
      lastQuiescencePostSeq: 0,
      members: [worker],
      deliveredWakeIds: [],
      createdAtMs: 1000,
      closedAtMs: null,
    };

    // extraWakes grants headroom above maxWakesPerMember
    expect(checkSwarmWakeCaps(meta, worker)).toEqual({ ok: true });
    expect(
      checkSwarmWakeCaps(meta, { ...worker, wakeCount: SWARM_LIMITS.maxWakesPerMember + 3 }),
    ).toMatchObject({ ok: false, swarmWide: false });

    // formatSwarmRosterSummary reflects effective per-member wake cap
    const roster = formatSwarmRosterSummary(meta);
    expect(roster).toContain(
      `wakes=${worker.wakeCount}/${SWARM_LIMITS.maxWakesPerMember + 3}`,
    );

    // checkSwarmPostCaps honors custom limits.maxPostsPerSwarm
    expect(checkSwarmPostCaps(meta, "hello", { maxPostsPerSwarm: 5 })).toMatchObject({
      ok: false,
      swarmWide: true,
    });
    expect(checkSwarmPostCaps(meta, "hello", { maxPostsPerSwarm: 6 })).toEqual({ ok: true });

    // deriveSwarmSummary defaults unlandedWorktreeCount to 0 and forwards explicit values
    expect(deriveSwarmSummary(meta).unlandedWorktreeCount).toBe(0);
    expect(deriveSwarmSummary(meta, [], 2).unlandedWorktreeCount).toBe(2);
  });

  it("recovers with a leading newline in SwarmStore.appendPost after a truncated trailing line", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarm-post-trunc-"));
    try {
      const store = new SwarmStore(dir);
      const swarmId = "sw-trunc";
      fs.mkdirSync(store.swarmDir(swarmId), { recursive: true });
      const p1: SwarmPost = {
        seq: 1,
        postId: "p1",
        fromMemberId: null,
        fromHandle: "system",
        to: ["all"],
        resolvedMemberIds: [],
        kind: "system",
        body: "first",
        createdAtMs: 1000,
      };
      // Simulate a valid line followed by a crash-truncated partial JSON line with no trailing '\n'
      fs.writeFileSync(store.postsPath(swarmId), `${JSON.stringify(p1)}\n{"seq":2,"trun`, "utf8");

      const p2: SwarmPost = {
        seq: 2,
        postId: "p2",
        fromMemberId: null,
        fromHandle: "system",
        to: ["all"],
        resolvedMemberIds: [],
        kind: "message",
        body: "recovered",
        createdAtMs: 2000,
      };
      store.appendPost(swarmId, p2);
      const posts = store.readPosts(swarmId);
      expect(posts.map((p) => p.body)).toEqual(["first", "recovered"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exposes preserveWorktree on swarmCoordinatorTool schema with additionalProperties: false", () => {
    const tools = hostToolsDefinition({
      vault: false,
      fleet: false,
      device: false,
      theme: false,
      issues: false,
      artifacts: false,
      routines: false,
      swarmRole: "coordinator",
    });
    const coord = tools.find((t) => t.name === "omp-ui_swarm");
    expect(coord).toBeDefined();
    const params = coord!.parameters as {
      additionalProperties?: boolean;
      properties?: Record<string, { type?: string }>;
    };
    expect(params.additionalProperties).toBe(false);
    expect(params.properties?.preserveWorktree?.type).toBe("boolean");
  });

  it("validates setSwarmDefaultSpendCapUsd channel arg codec", () => {
    const [codec] = BACKEND_CHANNELS.setSwarmDefaultSpendCapUsd.args;
    expect(codec.decode(null, "cap")).toBeNull();
    expect(codec.decode(0.5, "cap")).toBe(0.5);
    expect(codec.decode(1000, "cap")).toBe(1000);
    expect(() => codec.decode(0, "cap")).toThrow();
    expect(() => codec.decode(-1, "cap")).toThrow();
    expect(() => codec.decode(1001, "cap")).toThrow();
    expect(() => codec.decode(Number.NaN, "cap")).toThrow();
    expect(() => codec.decode(Number.POSITIVE_INFINITY, "cap")).toThrow();
  });
});

describe("swarm reopen helpers", () => {
  it("isSwarmReopenable accepts only closed swarms closed as completed or stopped", () => {
    const statuses: SwarmStatus[] = ["active", "paused", "closed"];
    const reasons: Array<SwarmCloseReason | null | undefined> = [
      "completed",
      "stopped",
      "deleted",
      null,
      undefined,
    ];
    for (const status of statuses) {
      for (const reason of reasons) {
        const expected = status === "closed" && (reason === "completed" || reason === "stopped");
        expect(isSwarmReopenable(status, reason), `${status}/${String(reason)}`).toBe(expected);
      }
    }
    expect(isSwarmReopenable(null, "completed")).toBe(false);
    expect(isSwarmReopenable(undefined, "stopped")).toBe(false);
  });

  it("formatSwarmReopenPrompt frames the follow-up and neutralizes magic keywords and fences", () => {
    const meta = makeMeta({ swarmId: "sw-9", title: "ultrathink the parser" });
    const prompt = formatSwarmReopenPrompt(meta, "Fix the edge case\n```ts\nx()\n```\nultrathink");
    expect(prompt).toContain("[omp-ui swarm reopened — `ultrathink the parser` (sw-9)]");
    expect(prompt).toContain("`add_member`");
    expect(prompt).toContain("User follow-up:\n````text\nFix the edge case\n```ts\nx()\n```\nultrathink\n````");
    expect([...keywordsIn(prompt)]).toEqual([]);
  });
});

describe("Cross-host swarm contracts (Phase 8)", () => {
  it("defaults swarmMemberMachineKey to local and preserves optional remote member fields only when present", () => {
    const localMember = makeMember();
    const parsedLocal = parseSwarmMember(localMember);
    expect(parsedLocal).toEqual(localMember);
    expect(Object.hasOwn(parsedLocal!, "machineKey")).toBe(false);
    expect(Object.hasOwn(parsedLocal!, "machineLabel")).toBe(false);
    expect(Object.hasOwn(parsedLocal!, "projectCwd")).toBe(false);
    expect(swarmMemberMachineKey(parsedLocal!)).toBe("local");

    const remoteMember = makeMember({
      machineKey: "inst-gpu",
      machineLabel: "gpu-box",
      projectCwd: "/srv/repo",
    });
    const parsedRemote = parseSwarmMember(remoteMember);
    expect(parsedRemote).toEqual(remoteMember);
    expect(swarmMemberMachineKey(parsedRemote!)).toBe("inst-gpu");

    const withNullLabel = parseSwarmMember({ ...localMember, machineKey: "inst-2", machineLabel: null });
    expect(withNullLabel?.machineLabel).toBeNull();
    expect(parseSwarmMember({ ...localMember, machineKey: "" })).toBeNull();
    expect(parseSwarmMember({ ...localMember, machineKey: "k".repeat(65) })).toBeNull();
    expect(parseSwarmMember({ ...localMember, machineLabel: 42 })).toBeNull();
    expect(parseSwarmMember({ ...localMember, projectCwd: "" })).toBeNull();
    expect(parseSwarmMember({ ...localMember, projectCwd: 123 })).toBeNull();
  });

  it("validates remoteCoordinator on SwarmSpawnSpec and SessionSwarmMembership", () => {
    const remoteCoordinator = {
      instanceId: "inst-coord",
      swarmId: "swarm-1",
      memberId: "m-2",
    };
    expect(isSwarmRemoteCoordinator(remoteCoordinator)).toBe(true);
    expect(isSwarmRemoteCoordinator({ ...remoteCoordinator, instanceId: "" })).toBe(false);
    expect(isSwarmRemoteCoordinator({ ...remoteCoordinator, swarmId: "bad swarm!" })).toBe(false);
    expect(isSwarmRemoteCoordinator({ ...remoteCoordinator, memberId: "" })).toBe(false);
    expect(parseSwarmRemoteCoordinator(remoteCoordinator)).toEqual(remoteCoordinator);
    expect(() => parseSwarmRemoteCoordinator({ ...remoteCoordinator, extra: 1 })).toThrow();

    const baseSpec = {
      swarmId: "swarm-1",
      memberId: "m-2",
      role: "worker" as const,
      handle: "parser",
      group: null,
      coordinatorTabId: "tab-coord",
      initialBrief: "Fix the parser",
    };
    const plainSpec = parseSwarmSpawnSpec(baseSpec);
    expect(Object.hasOwn(plainSpec, "remoteCoordinator")).toBe(false);
    const remoteSpec = parseSwarmSpawnSpec({ ...baseSpec, remoteCoordinator });
    expect(remoteSpec.remoteCoordinator).toEqual(remoteCoordinator);
    expect(() =>
      parseSwarmSpawnSpec({ ...baseSpec, remoteCoordinator: { ...remoteCoordinator, swarmId: "" } }),
    ).toThrow();

    const baseMembership = {
      swarmId: "swarm-1",
      role: "worker" as const,
      handle: "parser",
      group: null,
      coordinatorTabId: "tab-coord",
    };
    expect(isSessionSwarmMembership(baseMembership)).toBe(true);
    expect(isSessionSwarmMembership({ ...baseMembership, remoteCoordinator: null })).toBe(true);
    expect(isSessionSwarmMembership({ ...baseMembership, remoteCoordinator })).toBe(true);
    expect(isSessionSwarmMembership({ ...baseMembership, remoteCoordinator: { instanceId: "", swarmId: "swarm-1", memberId: "m-2" } })).toBe(false);
  });

  it("parses add_member machine and requires via parseSwarmAddMemberArgs and parseSwarmToolAction", () => {
    const plain = parseSwarmAddMemberArgs({
      handle: "@Parser",
      role: "worker",
      brief: "Rewrite parser",
    });
    expect(plain).toEqual({
      ok: true,
      args: {
        handle: "parser",
        group: null,
        role: "worker",
        brief: "Rewrite parser",
        workspace: "worktree",
        model: null,
        thinkingLevel: null,
      },
    });

    const placed = parseSwarmToolAction({
      action: "add_member",
      handle: "gpu-worker",
      role: "worker",
      brief: "Run CUDA tests",
      machine: "  gpu-box  ",
      requires: [" GPU:NVIDIA ", "cuda", "gpu:nvidia"],
    });
    expect(placed).toEqual({
      ok: true,
      parsed: {
        action: "add_member",
        args: {
          handle: "gpu-worker",
          group: null,
          role: "worker",
          brief: "Run CUDA tests",
          workspace: "worktree",
          model: null,
          thinkingLevel: null,
          machine: "gpu-box",
          requires: ["gpu:nvidia", "cuda"],
        },
      },
    });

    expect(parseSwarmAddMemberArgs({ handle: "w1", role: "worker", brief: "Work", machine: "   " }).ok).toBe(false);
    expect(parseSwarmAddMemberArgs({ handle: "w1", role: "worker", brief: "Work", machine: "bad\x00host" }).ok).toBe(false);
    expect(parseSwarmAddMemberArgs({ handle: "w1", role: "worker", brief: "Work", requires: "gpu" }).ok).toBe(false);
    expect(parseSwarmAddMemberArgs({ handle: "w1", role: "worker", brief: "Work", requires: ["bad\x01tok"] }).ok).toBe(false);
    expect(
      parseSwarmAddMemberArgs({
        handle: "w1",
        role: "worker",
        brief: "Work",
        requires: Array.from({ length: 17 }, (_, i) => `req-${i}`),
      }).ok,
    ).toBe(false);
    expect(SWARM_WORKER_TOOL_CALL_EVENT).toBe("swarm:workerToolCall");
    expect(SWARM_WORKER_TOOL_TIMEOUT_MS).toBe(15_000);
  });
});

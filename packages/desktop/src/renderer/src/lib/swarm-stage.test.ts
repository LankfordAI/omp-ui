import { describe, expect, it } from "vitest";
import type { SwarmActivityEntry, SwarmMember, SwarmPost } from "@omp-ui/core/types";
import {
  elapsedLabel,
  isSwarmMilestone,
  laneSegments,
  latestActivityByMember,
  memberPhase,
  swarmHeadline,
} from "./swarm-stage";

function makeMember(patch: Partial<SwarmMember> = {}): SwarmMember {
  return {
    memberId: "m-1",
    handle: "worker-1",
    group: null,
    role: "worker",
    tabId: "tab-1",
    sessionId: "s-1",
    workspace: "worktree",
    worktreeBranch: "swarm/worker-1",
    worktreePath: "/tmp/wt",
    model: "anthropic/claude-opus-5",
    thinkingLevel: null,
    state: "waiting",
    pauseReason: null,
    resetsAtMs: null,
    briefPostSeq: 1,
    lastReadSeq: 1,
    deliveredSeq: 1,
    lastPostSeq: 0,
    wakeCount: 0,
    lastActivityMs: 1_000,
    retiredAtMs: null,
    ...patch,
  };
}

function makePost(patch: Partial<SwarmPost> = {}): SwarmPost {
  return {
    seq: 1,
    postId: "p-1",
    fromMemberId: "m-worker",
    fromHandle: "worker",
    to: ["other"],
    resolvedMemberIds: ["m-other"],
    kind: "message",
    body: "update",
    createdAtMs: 2_000,
    ...patch,
  };
}

describe("memberPhase", () => {
  it("maps retired, paused, needs-you, working, and standing-by with precedence", () => {
    expect(memberPhase(makeMember({ state: "retired", tabId: "t" }), ["t"])).toBe("retired");
    expect(memberPhase(makeMember({ state: "paused", tabId: "t" }), ["t"])).toBe("paused");
    expect(memberPhase(makeMember({ state: "active", tabId: "t" }), ["t"])).toBe("needs-you");
    expect(memberPhase(makeMember({ state: "waiting", tabId: "t" }), ["t"])).toBe("needs-you");
    expect(memberPhase(makeMember({ state: "booting" }), [])).toBe("working");
    expect(memberPhase(makeMember({ state: "active" }), [])).toBe("working");
    expect(memberPhase(makeMember({ state: "waiting" }), [])).toBe("standing-by");
  });
});

describe("swarmHeadline", () => {
  it("returns exact strings for closed and paused swarms with no suffix", () => {
    const members = [
      makeMember({ memberId: "m-1", tabId: "t-1", state: "active" }),
      makeMember({ memberId: "m-2", tabId: "t-2", state: "paused" }),
    ];
    expect(
      swarmHeadline({
        status: "closed",
        pauseReason: "ignored",
        members,
        pendingApprovalTabIds: ["t-1"],
      }),
    ).toBe("Swarm closed.");
    expect(
      swarmHeadline({
        status: "paused",
        pauseReason: "Spend cap reached.",
        members,
        pendingApprovalTabIds: ["t-1"],
      }),
    ).toBe("Paused. Spend cap reached.");
    expect(
      swarmHeadline({
        status: "paused",
        pauseReason: null,
        members,
        pendingApprovalTabIds: ["t-1"],
      }),
    ).toBe("Paused.");
  });

  it("handles every active branch including working, standing-by, needs-you, and paused counts", () => {
    const retired = makeMember({ memberId: "m-r", tabId: "t-r", state: "retired" });

    // One working, none standing by
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [makeMember({ memberId: "m-1", tabId: "t-1", state: "active" }), retired],
        pendingApprovalTabIds: [],
      }),
    ).toBe("One agent is working.");

    // Three working, two standing by
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "active" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "booting" }),
          makeMember({ memberId: "m-3", tabId: "t-3", state: "active" }),
          makeMember({ memberId: "m-4", tabId: "t-4", state: "waiting" }),
          makeMember({ memberId: "m-5", tabId: "t-5", state: "waiting" }),
        ],
        pendingApprovalTabIds: [],
      }),
    ).toBe("Three agents are working, two standing by.");

    // Everyone standing by
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "waiting" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "waiting" }),
          retired,
        ],
        pendingApprovalTabIds: [],
      }),
    ).toBe("Everyone is standing by.");

    // None working, two standing by, one needs you
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "waiting" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "waiting" }),
          makeMember({ memberId: "m-3", tabId: "t-3", state: "active" }),
        ],
        pendingApprovalTabIds: ["t-3"],
      }),
    ).toBe("No agent is working, two standing by. One needs you.");

    // All members needs-you or paused (w === 0 && s === 0)
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "active" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "active" }),
        ],
        pendingApprovalTabIds: ["t-1", "t-2"],
      }),
    ).toBe("No agent is working. Two need you.");

    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "paused" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "paused" }),
        ],
        pendingApprovalTabIds: [],
      }),
    ).toBe("No agent is working. Two are paused.");

    // Combined needs-you and paused suffixes
    expect(
      swarmHeadline({
        status: "active",
        pauseReason: null,
        members: [
          makeMember({ memberId: "m-1", tabId: "t-1", state: "active" }),
          makeMember({ memberId: "m-2", tabId: "t-2", state: "active" }),
          makeMember({ memberId: "m-3", tabId: "t-3", state: "paused" }),
        ],
        pendingApprovalTabIds: ["t-2"],
      }),
    ).toBe("One agent is working. One needs you. One is paused.");
  });
});

describe("isSwarmMilestone", () => {
  const members = [
    makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" }),
    makeMember({ memberId: "m-worker", handle: "worker", role: "worker" }),
    makeMember({ memberId: "m-other", handle: "other", role: "worker" }),
    makeMember({ memberId: "m-ver", handle: "verifier", role: "verifier" }),
  ];

  it("classifies system, user-steer, @all, verifier-sent, and coordinator-addressed posts as milestones", () => {
    expect(isSwarmMilestone(makePost({ kind: "system" }), members)).toBe(true);
    expect(isSwarmMilestone(makePost({ kind: "user-steer" }), members)).toBe(true);
    expect(isSwarmMilestone(makePost({ to: ["all"] }), members)).toBe(true);
    expect(isSwarmMilestone(makePost({ fromMemberId: "m-ver" }), members)).toBe(true);
    expect(isSwarmMilestone(makePost({ resolvedMemberIds: ["m-coord"] }), members)).toBe(true);
    expect(isSwarmMilestone(makePost(), members)).toBe(false);
  });
});

describe("laneSegments and latestActivityByMember", () => {
  it("computes ordered segments, awaitingHuman override, retired terminator, and endMs clamp", () => {
    const entries: SwarmActivityEntry[] = [
      { seq: 1, memberId: "m-1", atMs: 1_000, state: "booting", awaitingHuman: false, label: "Booting" },
      { seq: 2, memberId: "m-1", atMs: 2_000, state: "active", awaitingHuman: false, label: "Thinking" },
      { seq: 3, memberId: "m-1", atMs: 3_000, state: "active", awaitingHuman: true, label: "Waiting on you" },
      { seq: 4, memberId: "m-1", atMs: 5_000, state: "waiting", awaitingHuman: false, label: "Standing by" },
      { seq: 5, memberId: "m-1", atMs: 7_000, state: "retired", awaitingHuman: false, label: "Retired" },
      { seq: 6, memberId: "m-2", atMs: 4_000, state: "paused", awaitingHuman: false, label: "Usage limit" },
    ];

    expect(laneSegments(entries, "m-1", 10_000)).toEqual([
      { startMs: 1_000, endMs: 2_000, kind: "booting", label: "Booting" },
      { startMs: 2_000, endMs: 3_000, kind: "working", label: "Thinking" },
      { startMs: 3_000, endMs: 5_000, kind: "needs-you", label: "Waiting on you" },
      { startMs: 5_000, endMs: 7_000, kind: "standing-by", label: "Standing by" },
    ]);

    expect(laneSegments(entries, "m-2", 10_000)).toEqual([
      { startMs: 4_000, endMs: 10_000, kind: "paused", label: "Usage limit" },
    ]);

    // Clamps to endMs and drops segments beyond endMs
    expect(laneSegments(entries, "m-1", 4_000)).toEqual([
      { startMs: 1_000, endMs: 2_000, kind: "booting", label: "Booting" },
      { startMs: 2_000, endMs: 3_000, kind: "working", label: "Thinking" },
      { startMs: 3_000, endMs: 4_000, kind: "needs-you", label: "Waiting on you" },
    ]);

    const latest = latestActivityByMember(entries);
    expect(latest.get("m-1")?.seq).toBe(5);
    expect(latest.get("m-2")?.seq).toBe(6);
  });
});

describe("elapsedLabel", () => {
  it("formats mm:ss under an hour and h:mm:ss from one hour", () => {
    expect(elapsedLabel(-5_000)).toBe("00:00");
    expect(elapsedLabel(0)).toBe("00:00");
    expect(elapsedLabel(450_000)).toBe("07:30");
    expect(elapsedLabel(3_725_000)).toBe("1:02:05");
  });
});

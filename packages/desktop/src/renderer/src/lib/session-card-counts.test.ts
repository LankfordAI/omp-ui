// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary, SwarmSummary } from "@omp-ui/core/types";
import { backendState, rpcTabState } from "../test/fixtures";

vi.mock("../backend", () => ({ backend: {}, backendFor: () => ({}) }));

const { sessionCardCounts } = await import("./session-card-counts");

const swarm = (patch: Partial<SwarmSummary>): SwarmSummary =>
  ({ swarmId: "sw-1", status: "active", pendingApprovalTabIds: [], ...patch }) as SwarmSummary;
const member = { swarm: { swarmId: "sw-1" } } as unknown as SessionSummary;
const waitingFor = (patch: Partial<SwarmSummary>): number =>
  sessionCardCounts(undefined, member, backendState({ swarms: [swarm(patch)] })).waiting;

describe("sessionCardCounts", () => {
  it("counts swarm approvals plus a pause, and nothing once the swarm closed", () => {
    expect(waitingFor({})).toBe(0);
    expect(waitingFor({ status: "paused", pendingApprovalTabIds: ["a", "b"] })).toBe(3);
    expect(waitingFor({ status: "closed", pendingApprovalTabIds: ["a"] })).toBe(0);
  });

  it("counts a pending plan as waiting, but not todos, agents or answered side questions", () => {
    const record = {
      proposedPlans: [{ key: "local://p.html", title: "p", status: "pending" }],
    } as unknown as SessionSummary;
    const topic = (id: string, status: "complete" | "error") => ({ id, question: "q", answer: "", status, turns: [], createdAt: 1, updatedAt: 1 });
    const counts = sessionCardCounts(
      rpcTabState({
        todos: [{ phase: "a", tasks: [{ content: "x", status: "completed" }, { content: "y", status: "pending" }] }],
        subagents: [{ id: "a", status: "running" }, { id: "b", status: "completed" }],
        sideQuestions: { available: true, active: null, topics: [topic("1", "complete"), topic("2", "error")], publishedAt: 1 },
      }),
      record,
      null,
    );
    expect(counts).toMatchObject({ todosDone: 1, todosTotal: 2, agentsRunning: 1, sideQuestions: 1, plansPending: 1, waiting: 1 });
  });
});

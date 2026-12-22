import { describe, expect, it } from "vitest";
import { agentPhase, agentRoster, noteSubagentLifecycle, noteSubagentRuns, type SubagentRun } from "./subagent-roster";

const run = (status: string, firstSeenAtMs = 1): SubagentRun => ({ status, firstSeenAtMs });

describe("agentPhase", () => {
  it("counts a cancelled agent as finished and only a real failure as failed", () => {
    expect(["pending", "running", "failed", "error", "cancelled", "aborted", "settled"].map(agentPhase)).toEqual([
      "running", "running", "failed", "failed", "finished", "finished", "finished",
    ]);
  });
});

describe("noteSubagentRuns", () => {
  it("keeps the first sight of an agent across status changes", () => {
    const seen = noteSubagentRuns({}, [{ id: "a", status: "pending" }], 10);
    expect(noteSubagentRuns(seen, [{ id: "a", status: "running" }], 99)).toEqual({ a: run("running", 10) });
  });

  it("returns the same object when a list says nothing new", () => {
    const seen = { a: run("running"), b: run("completed") };
    expect(noteSubagentRuns(seen, [{ id: "a", status: "running" }], 99)).toBe(seen);
  });

  it("settles a running agent that left the list and leaves a known ending alone", () => {
    expect(noteSubagentRuns({ a: run("running"), b: run("failed") }, [], 99)).toEqual({
      a: run("settled"),
      b: run("failed"),
    });
  });

  it("ignores a stale list that still calls an ended agent running", () => {
    const ended = { a: run("failed") };
    expect(noteSubagentRuns(ended, [{ id: "a", status: "running" }], 99)).toBe(ended);
  });

  it("believes a list that brings back an agent it only assumed had ended", () => {
    expect(noteSubagentRuns({ a: run("settled") }, [{ id: "a", status: "running" }], 99)).toEqual({ a: run("running") });
  });
});

describe("noteSubagentLifecycle", () => {
  it("remembers a failure omp reports before any list saw the agent", () => {
    expect(noteSubagentLifecycle({}, "a", "failed", 5)).toEqual({ a: run("failed", 5) });
  });

  it("lets a new start revive an ended agent", () => {
    expect(noteSubagentLifecycle({ a: run("failed") }, "a", "started", 9)).toEqual({ a: run("running") });
  });
});

describe("agentRoster", () => {
  it("lists live agents first, then ones known only from a buffer or a run, each once", () => {
    const roster = agentRoster({
      subagents: [{ id: "Probe1", agent: "task", status: "running" }],
      subagentItems: { Probe1: [], Probe0: [] },
      subagentRuns: { Probe0: run("failed", 3), Probe1: run("running", 4), Gone: run("completed", 5) },
    });
    expect(roster).toEqual([
      { id: "Probe1", name: "Probe1", phase: "running", firstSeenAtMs: 4 },
      { id: "Probe0", name: "Probe0", phase: "failed", firstSeenAtMs: 3 },
      { id: "Gone", name: "Gone", phase: "finished", firstSeenAtMs: 5 },
    ]);
  });
});

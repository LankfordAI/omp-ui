import { describe, expect, it } from "vitest";
import { authorize, type ActionContext } from "./policy";
import type { AgentGrant, AgentSummary } from "./types";

const target = { hostId: "host", agentId: "agent" };
const grant: AgentGrant = { id: "id", agentId: "agent", revision: 1, actor: { kind: "operator", id: "operator" },
  source: "worker", verb: "delegate", resourceId: "project", fields: ["test"], effect: "prompt", expiresAt: 2, revokedAt: null };
const base: ActionContext = { target, owner: { ...target, mode: "act", state: "active", epoch: 1, learning: true } as AgentSummary,
  actor: { kind: "agent", id: "agent" }, hostId: "host", enabled: true, now: 1, epoch: 1, direct: false, discovery: false,
  trustedInteraction: true, withinBudget: true, authorityCurrent: true, audienceAllowed: true, sourceAllowed: true,
  projectAllowed: true, initiatingMode: "act", grants: [grant], resource: { ...grant, grantId: grant.id }, effectDigest: "effect" };
const launch = { kind: "startWorker", grantId: "id", text: "task" } as const;

describe("agent authority", () => {
  it("only a matching claimed effect can bypass a prompt", () => {
    expect(authorize(base, launch)).toEqual({ kind: "approval", digest: "effect" });
    expect(authorize({ ...base, approvedDigest: "changed" }, launch).kind).toBe("approval");
    expect(authorize({ ...base, approvedDigest: "effect" }, launch).kind).toBe("permit");
  });
  it("checks all absolute denials again even after an exact approval", () => {
    const cases: Partial<ActionContext>[] = [{ now: 2 }, { epoch: 2 }, { authorityCurrent: false }, { withinBudget: false },
      { enabled: false }, { projectAllowed: false }, { sourceAllowed: false }, { audienceAllowed: false }, { discovery: true },
      { actor: { kind: "worker", id: "worker" } }, { actor: { kind: "channel", id: "external" } },
      { initiatingMode: "observe" }, { owner: { ...base.owner, mode: "observe" } }, { grants: [{ ...grant, revokedAt: 1 }] },
      { grants: [grant, { ...grant, id: "deny", effect: "deny" }] }, { grants: [] }, { hostId: "another" },
      { resource: { ...base.resource!, fields: ["write"] } }];
    for (const changes of cases) expect(authorize({ ...base, approvedDigest: "effect", ...changes }, launch).kind).toBe("deny");
  });
  it("does not derive learning or administrative authority from retrieved text", () => {
    const context = { ...base, resource: undefined };
    const remember = { kind: "remember", text: "fact" } as const;
    expect(authorize(context, remember).kind).toBe("permit");
    expect(authorize({ ...context, trustedInteraction: false }, remember).kind).toBe("deny");
    expect(authorize({ ...context, owner: { ...context.owner, learning: false } }, remember).kind).toBe("deny");
    expect(authorize(context, { kind: "edit", patch: { mode: "act" } }).kind).toBe("deny");
  });
});

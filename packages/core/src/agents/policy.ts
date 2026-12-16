import type { Actor, AgentGrant, AgentIntent, AgentRef, AgentSummary, GrantInput } from "./types";
import type { ToolIntent, WorkerIntent } from "./tools";

type ModelRequest = ToolIntent | WorkerIntent;
export interface ActionContext {
  owner: AgentSummary;
  target: AgentRef;
  actor: Actor;
  hostId: string;
  enabled: boolean;
  now: number;
  epoch: number;
  direct: boolean;
  discovery: boolean;
  trustedInteraction: boolean;
  /** Each flag is resolved from host state, never an argument supplied by the model. */
  withinBudget: boolean;
  authorityCurrent: boolean;
  audienceAllowed: boolean;
  projectAllowed: boolean;
  sourceAllowed: boolean;
  initiatingMode: "observe" | "act";
  grants: readonly AgentGrant[];
  resource?: Pick<GrantInput, "source" | "verb" | "resourceId" | "recipientId" | "fields"> & { grantId: string };
  approvedDigest?: string;
  effectDigest?: string;
}
export type Permit = { kind: "permit" };
export type NeedsApproval = { kind: "approval"; digest: string };
export type Denial = { kind: "deny"; reason: string };
const deny = (reason: string): Denial => ({ kind: "deny", reason });

/** Evaluate again after each await, including before returning source data.
 * An exact claimed approval bypasses a prompt only, never an authority check. */
export function authorize(ctx: ActionContext, intent: AgentIntent | ModelRequest): Permit | NeedsApproval | Denial {
  const { owner, actor, target, resource, now } = ctx;
  if (!ctx.enabled || owner.hostId !== ctx.hostId || target.hostId !== owner.hostId || target.agentId !== owner.agentId ||
      owner.epoch !== ctx.epoch || !ctx.authorityCurrent) return deny("Owner or authority changed");
  if (actor.kind === "operator") return { kind: "permit" };
  if (owner.state === "archived" || (owner.state !== "active" && !ctx.direct)) return deny("Owner not active");
  if (!ctx.withinBudget || !ctx.projectAllowed || !ctx.audienceAllowed || !ctx.sourceAllowed) return deny("Outside authorized scope");
  const worker = actor.kind === "worker";
  if (actor.kind === "agent" && actor.id !== owner.agentId) return deny("Wrong agent");
  if (worker && !["lookup", "report", "editTrackedText", "runApprovedTest"].includes(intent.kind)) return deny("Worker operation denied");
  if (actor.kind !== "agent" && !worker) return deny("Operator or owned execution required");
  switch (intent.kind) {
    case "remember": case "proposeSkill":
      if (!owner.learning || !ctx.trustedInteraction || ctx.discovery) return deny("Learning disabled or untrusted");
      break;
    case "commitItem": case "schedule": case "openTopic":
      if (!ctx.trustedInteraction || ctx.discovery) return deny("Only suggestions allowed");
      break;
    case "lookup": case "askPeer": case "startWorker":
      if (!resource || resource.grantId !== intent.grantId) return deny("Missing grant");
      if (intent.kind === "lookup" ? resource.verb !== "read" : intent.kind === "askPeer"
        ? resource.source !== "peer" || !["status", "ask", "delegate", "report"].includes(resource.verb)
        : resource.source !== "worker" || resource.verb !== "delegate") return deny("Wrong capability");
      break;
    case "editTrackedText": case "runApprovedTest":
      if (!worker || !resource || resource.source !== "worker" ||
          resource.verb !== (intent.kind === "editTrackedText" ? "write" : "test") ||
          resource.resourceId !== (intent.kind === "editTrackedText" ? intent.fileGrantId : intent.testId)) return deny("Invalid worker grant");
      break;
    case "report": case "draft": case "suggest": break;
    default: return deny("Operator only");
  }
  if (!resource) return { kind: "permit" };
  if (resource.verb !== "read" && (ctx.discovery || (resource.verb !== "status" &&
      (owner.mode !== "act" || ctx.initiatingMode !== "act")))) return deny("Read-only authority");
  const matching = ctx.grants.filter((g) => g.agentId === owner.agentId && g.source === resource.source &&
    g.resourceId === resource.resourceId && g.verb === resource.verb && (!g.recipientId || g.recipientId === resource.recipientId) &&
    g.revokedAt === null && (g.expiresAt === null || now < g.expiresAt));
  if (matching.some((g) => g.effect === "deny" && (!g.fields.length || resource.fields.some((f) => g.fields.includes(f))))) {
    return deny("Explicit denial");
  }
  const grant = matching.find((g) => g.id === resource.grantId);
  if (!grant || grant.effect === "deny" || grant.recipientId !== resource.recipientId ||
      !resource.fields.every((field) => grant.fields.includes(field))) return deny("Grant unavailable");
  if (grant.effect === "prompt") {
    if (!ctx.effectDigest) return deny("Missing effect digest");
    if (ctx.approvedDigest !== ctx.effectDigest) return { kind: "approval", digest: ctx.effectDigest };
  }
  return { kind: "permit" };
}

import { canonical, hash, type AgentStore, type PreparedRoutine } from "@omp-ui/core/agents/store";
import type { Actor, Command } from "@omp-ui/core/agents/types";
import { resolveRoutineTimeoutMinutes } from "@omp-ui/core/routine";
import type { AgentSources } from "./sources";
import type { TransferFence } from "./transfer-fence";

const readTools = ["read", "grep", "glob", "find", "ls"];

// No copying of instructions, approval overlays, notifications, session
// history or credentials. The transferred clock checks an accepted item with
// strictly the intersection of the two policies, or does not run at all.
export function reviewTransfer(store: AgentStore, fence: TransferFence, sources: Pick<AgentSources, "matchesProject"> | undefined,
  agentId: string, itemId: string, routineId: string, now: number, preview?: { actor: Actor; command: Command }): PreparedRoutine {
  const { record, maxUsd } = fence.source(routineId, !preview);
  if (record.scripts.pre.trim() || record.scripts.post.trim()) throw new Error("Cannot transfer Routine hooks");
  if (record.artifact) throw new Error("Cannot transfer artifact bindings");
  const policy = record.toolPolicy;
  if (policy.allow.some(tool => !readTools.includes(tool))) throw new Error("Unsupported Routine tool mapping");
  const db = store.db;
  const owner = db.prepare(`SELECT a.id,a.mode,a.epoch,a.revision,a.modelId,a.timeoutSeconds,a.dailyMicroUsd,a.dailyCalls,
    a.dailyTokens,i.revision AS itemRevision,t.audience,s.id AS scheduleId,s.revision AS scheduleRevision,s.routineDigest
    FROM agents a JOIN items i ON i.agentId=a.id JOIN threads t ON t.id=a.homeId
    LEFT JOIN schedules s ON s.itemId=i.id WHERE a.id=? AND a.hostId=? AND i.id=?`).get(agentId, store.hostId, itemId);
  if (!owner || owner.mode !== "observe" || owner.audience !== "operator" ||
      db.prepare("SELECT 1 FROM bindings WHERE agentId=? AND enabled=1").get(agentId)) {
    throw new Error("Transfer requires private Observe scope without external bindings");
  }
  const grants = db.prepare(`SELECT id,revision,source,resourceId,verb,fields,recipientId,peer FROM grants WHERE agentId=? AND
    revokedAt IS NULL AND effect!='deny' AND (expiresAt IS NULL OR expiresAt>?) ORDER BY id`).all(agentId, now);
  if (grants.some(g => g.source !== "project" || g.verb !== "read" || g.fields !== '["text"]' || g.recipientId || g.peer ||
      !policy.allow.includes("read") || policy.deny.includes("read") ||
      !sources?.matchesProject(String(g.resourceId), record.destination.projectCwd))) {
    throw new Error("Restrict grants to approved read-only files in the Routine Project");
  }
  const minutes = resolveRoutineTimeoutMinutes(record.timeoutMinutes);
  const daily = Number(owner.dailyMicroUsd);
  const unpriced = !daily && Number(owner.dailyCalls) > 0 && Number(owner.dailyTokens) > 0;
  if ((minutes > 0 && Number(owner.timeoutSeconds) > minutes * 60) ||
      (maxUsd > 0 && (daily > Math.floor(maxUsd * 1_000_000) || unpriced))) {
    throw new Error("Agent time and cost allowances must not exceed the Routine limits");
  }
  // Normalize only the fields changed by retaining a source. A replacement on
  // disk, a changed inherited cost cap or a different Project invalidates it.
  const sourceDigest = hash(canonical({ ...record, enabled: false, nextRunAtMs: null, maxUsd }));
  if (!preview) {
    if (owner.routineDigest !== sourceDigest) throw new Error("Routine policy changed; unlink and review again");
    return { routineId };
  }
  const { schedule, timeZone } = record;
  const digest = hash(canonical({ host: store.hostId, actor: preview.actor, owner, itemId, grants,
    expected: preview.command.expectedRevision, sourceDigest, enabled: record.enabled, next: record.nextRunAtMs }));
  const cadence = schedule.kind === "once" ? new Date(schedule.atMs).toISOString() : schedule.expr;
  const allowance = daily ? `$${daily / 1_000_000}/day` : unpriced
    ? `${owner.dailyCalls} calls and ${owner.dailyTokens} tokens/day (unknown cost)` : "blocked (no budget)";
  const reason = [
    `Replace the item clock with ${cadence} (${timeZone}). Both schedules will be paused.`,
    `Retain original and history; use the accepted item, not Routine instructions or tools.`,
    `${record.mode} → private Observe; ${grants.length} Project file grants; no external delivery.`,
    `Model: ${owner.modelId ?? "not set"}. Timeout: ${minutes ? `${minutes} min` : "unlimited"} → ${owner.timeoutSeconds} s.`,
    `Cost: ${maxUsd ? `$${maxUsd}/run` : "uncapped"} → ${allowance}.`,
  ].join(" ");
  return { routineId, review: { digest, reason, sourceDigest }, value: { schedule, timeZone, enabled: false, locked: true } };
}

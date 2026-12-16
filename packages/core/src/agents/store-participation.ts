import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { activity, fence } from "./store-execution";
import { accepted, blocked, canonical, conflict, hash } from "./store-receipt";
import { enqueueRestrictedExecution } from "./store-studio";
import type {
  Actor,
  ContextChoice,
  Participation,
  Receipt,
  ReviewedContext,
  SessionAgentIntent,
} from "./types";

export const MAX_PARTICIPANTS_PER_SESSION = 3;
export const PARTICIPATION_TTL_MS = 8 * 60 * 60 * 1000;
export const PARTICIPATION_MAX_TURNS = 20;
export const PARTICIPATION_MAX_AUTO_REVIEWS = 5;
export const PARTICIPATION_MAX_AUTO_SHARES = 3;
export const PARTICIPATION_MIN_REVIEW_SPACING_MS = 60_000;
export const PARTICIPATION_HEARTBEAT_TTL_MS = 60_000;

/**
 * Get or create the operator-only background thread scoped to (agentId, sessionId).
 * Excluded from Home and topic listings; bound to the current agent epoch.
 */
export function ensureSessionBackgroundThread(
  db: DatabaseSync,
  agentId: string,
  sessionId: string,
  epoch: number,
): string {
  const origin = `session:${sessionId}`;
  const existing = db.prepare(
    `SELECT id,epoch FROM threads WHERE agentId=? AND kind='background' AND audience='operator' AND origin=?`,
  ).get(agentId, origin);
  if (existing) {
    if (Number(existing.epoch) !== epoch) {
      db.prepare("UPDATE threads SET epoch=? WHERE id=?").run(epoch, existing.id!);
    }
    return String(existing.id);
  }
  const id = randomUUID();
  db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,origin,epoch)
    VALUES(?,?,'background','Session consultation','operator',?,?)`).run(id, agentId, origin, epoch);
  return id;
}

export interface VerifiedSessionContextData {
  sessionId: string;
  tabId: string;
  processKey: string;
  scope: ContextChoice;
  digest: string;
  anchor: string;
  contextText: string;
  knowledge: Array<{ id: string; title: string; text: string }>;
}

export function applyConsult(
  db: DatabaseSync,
  actor: Actor,
  agentId: string,
  expectedRevision: number,
  intent: Extract<SessionAgentIntent, { kind: "consult" }>,
  verified: VerifiedSessionContextData,
  now: number,
): Receipt {
  const agent = db.prepare("SELECT id,state,revision,epoch FROM agents WHERE id=?").get(agentId);
  if (!agent) return blocked(agentId, 0, "Agent not found");
  if (agent.state !== "active") return blocked(agentId, Number(agent.revision), "Consult requires an active agent");
  if (Number(agent.revision) !== expectedRevision) return conflict(agentId, Number(agent.revision));
  const epoch = Number(agent.epoch);
  const threadId = ensureSessionBackgroundThread(db, agentId, verified.sessionId, epoch);
  const exchangeId = randomUUID();
  const executionId = enqueueRestrictedExecution(
    db,
    actor,
    agentId,
    epoch,
    threadId,
    intent.question,
    "direct",
    "consult",
    {
      exchangeId,
      sessionId: verified.sessionId,
      tabId: verified.tabId,
      processKey: verified.processKey,
      contextText: verified.contextText,
      contextDigest: verified.digest,
      knowledge: verified.knowledge,
      question: intent.question,
    },
    now,
    { sessionId: verified.sessionId, expiresAt: intent.context.expiresAt },
  );
  db.prepare(`INSERT INTO agent_exchanges(id,agentId,sessionId,participantId,threadId,executionId,anchor,question,reply,contextDigest,state,at,revision)
    VALUES(?,?,?,NULL,?,?,?,?,NULL,?,'pending',?,1)`)
    .run(exchangeId, agentId, verified.sessionId, threadId, executionId, verified.anchor, intent.question, verified.digest, now);
  activity(db, agentId, now, "consult:start");
  return accepted(exchangeId, Number(agent.revision), null);
}

export function applyInvite(
  db: DatabaseSync,
  actor: Actor,
  agentId: string,
  expectedRevision: number,
  intent: Extract<SessionAgentIntent, { kind: "invite" }>,
  verified: VerifiedSessionContextData,
  now: number,
): Receipt {
  const agent = db.prepare("SELECT id,state,revision,epoch FROM agents WHERE id=?").get(agentId);
  if (!agent) return blocked(agentId, 0, "Agent not found");
  if (agent.state !== "active") return blocked(agentId, Number(agent.revision), "Invite requires an active agent");
  if (Number(agent.revision) !== expectedRevision) return conflict(agentId, Number(agent.revision));
  const activeCount = Number(
    db.prepare("SELECT count(*) AS n FROM agent_participants WHERE sessionId=? AND endedAt IS NULL").get(verified.sessionId)?.n ?? 0,
  );
  if (activeCount >= MAX_PARTICIPANTS_PER_SESSION) {
    return blocked(agentId, Number(agent.revision), "At most 3 agents may be invited to one session");
  }
  const already = db.prepare("SELECT id FROM agent_participants WHERE sessionId=? AND agentId=? AND endedAt IS NULL")
    .get(verified.sessionId, agentId);
  if (already) return blocked(String(already.id), Number(agent.revision), "Agent is already invited to this session");
  if (intent.mode === "collaborative") {
    const otherCollab = db.prepare(
      "SELECT id FROM agent_participants WHERE sessionId=? AND mode='collaborative' AND endedAt IS NULL",
    ).get(verified.sessionId);
    if (otherCollab) return blocked(agentId, Number(agent.revision), "Only one collaborative participant is allowed per session");
  }

  const epoch = Number(agent.epoch);
  const participantId = randomUUID();
  const expiresAt = now + PARTICIPATION_TTL_MS;
  db.prepare(`INSERT INTO agent_participants(
      id,agentId,sessionId,tabId,processKey,agentEpoch,scope,contextDigest,mode,followNew,autoShare,
      knowledgeIds,expiresAt,turnsLeft,autoReviewsLeft,autoSharesLeft,lastReviewAt,heartbeatAt,revision,endedAt,reason
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,1,NULL,NULL)`)
    .run(
      participantId,
      agentId,
      verified.sessionId,
      verified.tabId,
      verified.processKey,
      epoch,
      canonical(verified.scope),
      verified.digest,
      intent.mode,
      Number(intent.followNew),
      Number(intent.autoShare && intent.mode === "collaborative"),
      JSON.stringify(intent.context.knowledgeIds),
      expiresAt,
      PARTICIPATION_MAX_TURNS,
      PARTICIPATION_MAX_AUTO_REVIEWS,
      PARTICIPATION_MAX_AUTO_SHARES,
      now,
    );

  if (intent.question) {
    const threadId = ensureSessionBackgroundThread(db, agentId, verified.sessionId, epoch);
    const exchangeId = randomUUID();
    const executionId = enqueueRestrictedExecution(
      db,
      actor,
      agentId,
      epoch,
      threadId,
      intent.question,
      "direct",
      "consult",
      {
        exchangeId,
        participantId,
        sessionId: verified.sessionId,
        tabId: verified.tabId,
        processKey: verified.processKey,
        contextText: verified.contextText,
        contextDigest: verified.digest,
        knowledge: verified.knowledge,
        question: intent.question,
      },
      now,
      { sessionId: verified.sessionId, expiresAt: intent.context.expiresAt },
    );
    db.prepare(`INSERT INTO agent_exchanges(id,agentId,sessionId,participantId,threadId,executionId,anchor,question,reply,contextDigest,state,at,revision)
      VALUES(?,?,?,?,?,?,?,?,NULL,?,'pending',?,1)`)
      .run(exchangeId, agentId, verified.sessionId, participantId, threadId, executionId,
        verified.anchor, intent.question, verified.digest, now);
  }
  activity(db, agentId, now, "participant:invite");
  return accepted(participantId, 1, null);
}

export function applyParticipantAction(
  db: DatabaseSync,
  actor: Actor,
  agentId: string,
  expectedRevision: number,
  intent: Extract<SessionAgentIntent, { kind: "participant" }>,
  verified: VerifiedSessionContextData | null,
  now: number,
): Receipt {
  const row = db.prepare(`SELECT * FROM agent_participants WHERE id=? AND agentId=?`).get(intent.id, agentId);
  if (!row) return blocked(intent.id, 0, "Participant not found");
  if (row.endedAt !== null) return blocked(intent.id, Number(row.revision), "Participant has ended");
  if (Number(row.revision) !== expectedRevision) return conflict(intent.id, Number(row.revision));

  if (intent.action === "remove") {
    return endParticipantRow(db, intent.id, agentId, Number(row.revision), "removed", now);
  }

  // Enforce hard 8h / 20-exchange expiry on heartbeat and ask (revise may explicitly renew with fresh context).
  const isExpired = Number(row.expiresAt) <= now || Number(row.turnsLeft) <= 0;

  if (intent.action === "heartbeat") {
    if (isExpired) {
      endParticipantRow(db, intent.id, agentId, Number(row.revision), "expired", now);
      return blocked(intent.id, Number(row.revision) + 1, "Invitation expired; renew manually");
    }
    // Heartbeat must not resurrect a lease that already timed out (>60s gap).
    if (row.mode !== "requested" && row.heartbeatAt !== null && Number(row.heartbeatAt) + PARTICIPATION_HEARTBEAT_TTL_MS <= now) {
      const nextRev = Number(row.revision) + 1;
      db.prepare("UPDATE agent_participants SET mode='requested',followNew=0,autoShare=0,revision=? WHERE id=? AND agentId=?")
        .run(nextRev, intent.id, agentId);
      cancelPendingParticipantRuns(db, intent.id, agentId, now, true);
      activity(db, agentId, now, "participant:lease-expired");
      return blocked(intent.id, nextRev, "Heartbeat lease expired; reconfirm automatic mode");
    }
    db.prepare("UPDATE agent_participants SET heartbeatAt=? WHERE id=? AND agentId=? AND endedAt IS NULL")
      .run(now, intent.id, agentId);
    return accepted(intent.id, Number(row.revision));
  }

  if (intent.action === "pause") {
    const nextRev = Number(row.revision) + 1;
    db.prepare(`UPDATE agent_participants SET mode='requested',followNew=0,autoShare=0,revision=? WHERE id=? AND agentId=?`)
      .run(nextRev, intent.id, agentId);
    cancelPendingParticipantRuns(db, intent.id, agentId, now, true);
    activity(db, agentId, now, "participant:pause");
    return accepted(intent.id, nextRev);
  }

  if (intent.action === "revise") {
    const prevMode = row.mode as Participation;
    const nextMode: Participation = intent.mode ?? prevMode;
    const nextFollowNew = intent.followNew ?? (row.followNew === 1);
    const nextAutoShare = nextMode === "collaborative" ? (intent.autoShare ?? (row.autoShare === 1)) : false;
    if (nextMode !== "requested" && !nextFollowNew) {
      return blocked(intent.id, Number(row.revision), "Automatic modes require sharing new messages");
    }
    const modeRank: Record<Participation, number> = { requested: 0, proactive: 1, collaborative: 2 };
    const widening =
      isExpired ||
      modeRank[nextMode] > modeRank[prevMode] ||
      (nextFollowNew && row.followNew !== 1) ||
      (nextAutoShare && row.autoShare !== 1);
    if (widening && !verified) {
      return blocked(intent.id, Number(row.revision), "Widening access or renewing requires a fresh reviewed context");
    }
    if (nextMode === "collaborative") {
      const other = db.prepare(
        "SELECT id FROM agent_participants WHERE sessionId=? AND id!=? AND mode='collaborative' AND endedAt IS NULL",
      ).get(row.sessionId!, intent.id);
      if (other) return blocked(intent.id, Number(row.revision), "Only one collaborative participant is allowed per session");
    }
    const nextRev = Number(row.revision) + 1;
    const scopeJson = verified ? canonical(verified.scope) : String(row.scope);
    const ctxDigest = verified ? verified.digest : String(row.contextDigest);
    const knowledgeJson = intent.context ? JSON.stringify(intent.context.knowledgeIds) : String(row.knowledgeIds);
    // Only reset TTL/turns when explicitly renewed with a fresh reviewed context
    const expiresAt = verified ? now + PARTICIPATION_TTL_MS : Number(row.expiresAt);
    const turnsLeft = verified ? PARTICIPATION_MAX_TURNS : Number(row.turnsLeft);
    db.prepare(`UPDATE agent_participants SET scope=?,contextDigest=?,mode=?,followNew=?,autoShare=?,knowledgeIds=?,
      expiresAt=?,turnsLeft=?,heartbeatAt=?,revision=? WHERE id=? AND agentId=?`)
      .run(scopeJson, ctxDigest, nextMode, Number(nextFollowNew), Number(nextAutoShare), knowledgeJson,
        expiresAt, turnsLeft, now, nextRev, intent.id, agentId);
    cancelPendingParticipantRuns(db, intent.id, agentId, now, true);
    activity(db, agentId, now, "participant:revise");
    return accepted(intent.id, nextRev);
  }

  // intent.action === "ask"
  if (isExpired) {
    endParticipantRow(db, intent.id, agentId, Number(row.revision), "expired", now);
    return blocked(intent.id, Number(row.revision) + 1, "Invitation expired; renew manually before asking");
  }
  if (!intent.question || !verified) return blocked(intent.id, Number(row.revision), "Question and verified context required");
  const agent = db.prepare("SELECT state,epoch FROM agents WHERE id=?").get(agentId);
  if (!agent || agent.state !== "active" || Number(agent.epoch) !== Number(row.agentEpoch)) {
    return blocked(intent.id, Number(row.revision), "Agent state or epoch changed");
  }
  const epoch = Number(agent.epoch);
  const threadId = ensureSessionBackgroundThread(db, agentId, verified.sessionId, epoch);
  const exchangeId = randomUUID();
  const executionId = enqueueRestrictedExecution(
    db,
    actor,
    agentId,
    epoch,
    threadId,
    intent.question,
    "direct",
    "consult",
    {
      exchangeId,
      participantId: intent.id,
      participantRevision: Number(row.revision),
      sessionId: verified.sessionId,
      tabId: verified.tabId,
      processKey: verified.processKey,
      contextText: verified.contextText,
      contextDigest: verified.digest,
      knowledge: verified.knowledge,
      question: intent.question,
    },
    now,
    { sessionId: verified.sessionId },
  );
  db.prepare(`INSERT INTO agent_exchanges(id,agentId,sessionId,participantId,threadId,executionId,anchor,question,reply,contextDigest,state,at,revision)
    VALUES(?,?,?,?,?,?,?,?,NULL,?,'pending',?,1)`)
    .run(exchangeId, agentId, verified.sessionId, intent.id, threadId, executionId,
      verified.anchor, intent.question, verified.digest, now);
  // Decrement turnsLeft on manual Ask as well as automatic exchanges
  db.prepare("UPDATE agent_participants SET turnsLeft=max(0,turnsLeft-1) WHERE id=?").run(intent.id);
  activity(db, agentId, now, "participant:ask");
  return accepted(exchangeId, Number(row.revision), null);
}

export function cancelPendingParticipantRuns(
  db: DatabaseSync,
  participantId: string,
  agentId: string,
  now: number,
  autoOnly = false,
): void {
  const rows = db.prepare(`SELECT e.id,ex.id AS exchangeId FROM executions e
    JOIN agent_exchanges ex ON ex.executionId=e.id
    WHERE ex.participantId=? AND ex.agentId=? AND ex.state='pending'${autoOnly ? " AND e.kind='participation'" : ""}`)
    .all(participantId, agentId);
  for (const r of rows) {
    db.prepare(`UPDATE executions SET status=CASE WHEN status='running' THEN 'unknown' ELSE 'cancelled' END,leaseUntil=NULL
      WHERE id=? AND status IN ('prepared','running','pending','recorded')`).run(r.id!);
    db.prepare("UPDATE agent_exchanges SET state='cancelled',revision=revision+1 WHERE id=? AND state='pending'")
      .run(r.exchangeId!);
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(r.id!);
  }
  if (rows.length > 0) activity(db, agentId, now, "participant:cancelled");
}

export function endParticipantRow(
  db: DatabaseSync,
  participantId: string,
  agentId: string,
  expectedRevision: number,
  reason: string,
  now: number,
): Receipt {
  const nextRev = expectedRevision + 1;
  db.prepare(`UPDATE agent_participants SET endedAt=?,reason=?,followNew=0,autoShare=0,revision=? WHERE id=? AND agentId=? AND endedAt IS NULL`)
    .run(now, reason, nextRev, participantId, agentId);
  cancelPendingParticipantRuns(db, participantId, agentId, now, false);
  activity(db, agentId, now, `participant:ended:${reason}`);
  return accepted(participantId, nextRev);
}

export function endAllSessionParticipants(db: DatabaseSync, sessionId: string, reason: string, now: number): number {
  const rows = db.prepare("SELECT id,agentId,revision FROM agent_participants WHERE sessionId=? AND endedAt IS NULL")
    .all(sessionId);
  for (const r of rows) {
    endParticipantRow(db, String(r.id), String(r.agentId), Number(r.revision), reason, now);
  }
  // Also cancel any standalone pending consultations for this session
  const standalone = db.prepare(`SELECT id,executionId,agentId FROM agent_exchanges
    WHERE sessionId=? AND participantId IS NULL AND state='pending'`).all(sessionId);
  for (const ex of standalone) {
    db.prepare(`UPDATE executions SET status=CASE WHEN status='running' THEN 'unknown' ELSE 'cancelled' END,leaseUntil=NULL
      WHERE id=? AND status IN ('prepared','running','pending','recorded')`).run(ex.executionId!);
    db.prepare("UPDATE agent_exchanges SET state='cancelled',revision=revision+1 WHERE id=? AND state='pending'").run(ex.id!);
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(ex.executionId!);
  }
  return rows.length;
}

export function purgeSessionParticipation(db: DatabaseSync, sessionId: string, now: number): void {
  endAllSessionParticipants(db, sessionId, "purged", now);
  // Scrub ONLY session-only consultation/participation executions (from agent_exchanges / agent_execution_scope),
  // NEVER ordinary private Home DMs that merely carry originSessionId (only unlink originSessionId on those).
  const sessionOnlyExecIds = db.prepare(`
    SELECT executionId AS id FROM agent_exchanges WHERE sessionId=?
    UNION SELECT executionId AS id FROM agent_execution_scope WHERE sessionId=?
  `).all(sessionId, sessionId).map((r) => String(r.id));
  for (const eid of sessionOnlyExecIds) {
    db.prepare("UPDATE results SET reply='[purged]',sources='[]' WHERE executionId=?").run(eid);
    db.prepare("UPDATE executions SET input='[purged]',originSessionId=NULL WHERE id=?").run(eid);
  }
  // Unlink originSessionId on ordinary Home messages/executions without replacing their operator text.
  db.prepare("UPDATE executions SET originSessionId=NULL WHERE originSessionId=?").run(sessionId);
  db.prepare("UPDATE messages SET originSessionId=NULL WHERE originSessionId=?").run(sessionId);
  const bgThreads = db.prepare("SELECT id FROM threads WHERE kind='background' AND origin=?").all(`session:${sessionId}`);
  for (const t of bgThreads) {
    db.prepare("DELETE FROM messages WHERE threadId=?").run(t.id!);
  }
  db.prepare("DELETE FROM agent_execution_scope WHERE sessionId=?").run(sessionId);
  db.prepare("DELETE FROM agent_shares WHERE sessionId=?").run(sessionId);
  db.prepare("DELETE FROM agent_exchanges WHERE sessionId=?").run(sessionId);
  db.prepare("DELETE FROM agent_participants WHERE sessionId=?").run(sessionId);
}

export function applyExchangeDismissOrCancel(
  db: DatabaseSync,
  agentId: string,
  exchangeId: string,
  expectedRevision: number,
  action: "dismiss" | "cancel",
  now: number,
): Receipt {
  const row = db.prepare("SELECT id,executionId,state,revision FROM agent_exchanges WHERE id=? AND agentId=?")
    .get(exchangeId, agentId);
  if (!row) return blocked(exchangeId, 0, "Exchange not found");
  if (Number(row.revision) !== expectedRevision) return conflict(exchangeId, Number(row.revision));
  if (action === "cancel") {
    if (row.state !== "pending") return blocked(exchangeId, Number(row.revision), "Exchange is not pending");
    db.prepare(`UPDATE executions SET status=CASE WHEN status='running' THEN 'unknown' ELSE 'cancelled' END,leaseUntil=NULL
      WHERE id=? AND status IN ('prepared','running','pending','recorded')`).run(row.executionId!);
    db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(row.executionId!);
    const nextRev = Number(row.revision) + 1;
    db.prepare("UPDATE agent_exchanges SET state='cancelled',revision=? WHERE id=?").run(nextRev, exchangeId);
    activity(db, agentId, now, "exchange:cancel");
    return accepted(exchangeId, nextRev);
  }
  if (row.state !== "ready") return blocked(exchangeId, Number(row.revision), "Only unshared ready replies can be dismissed");
  const nextRev = Number(row.revision) + 1;
  db.prepare("UPDATE agent_exchanges SET state='dismissed',revision=? WHERE id=?").run(nextRev, exchangeId);
  activity(db, agentId, now, "exchange:dismiss");
  return accepted(exchangeId, nextRev);
}

export function claimShare(
  db: DatabaseSync,
  agentId: string,
  exchangeId: string,
  expectedRevision: number,
  expectedDigest: string,
  wakeId: string,
  now: number,
): { ok: true; sessionId: string; reply: string; revision: number } | { ok: false; receipt: Receipt } {
  const row = db.prepare("SELECT id,sessionId,reply,state,revision FROM agent_exchanges WHERE id=? AND agentId=?")
    .get(exchangeId, agentId);
  if (!row) return { ok: false, receipt: blocked(exchangeId, 0, "Exchange not found") };
  if (Number(row.revision) !== expectedRevision) return { ok: false, receipt: conflict(exchangeId, Number(row.revision)) };
  if (row.state !== "ready" || !row.reply) {
    return { ok: false, receipt: blocked(exchangeId, Number(row.revision), "Exchange is not shareable") };
  }
  const reply = String(row.reply);
  const replyDigest = hash(reply);
  if (expectedDigest !== replyDigest) {
    return { ok: false, receipt: conflict(exchangeId, Number(row.revision), "Reply digest changed") };
  }
  const existingShare = db.prepare("SELECT state FROM agent_shares WHERE exchangeId=?").get(exchangeId);
  if (existingShare && existingShare.state !== "failed") {
    return { ok: false, receipt: blocked(exchangeId, Number(row.revision), `Share already ${String(existingShare.state)}`) };
  }
  // Allow retrying a transiently failed share (never pending, delivered, or unknown).
  db.prepare(`INSERT INTO agent_shares(exchangeId,wakeId,sessionId,replyDigest,state,at) VALUES(?,?,?,?,'pending',?)
    ON CONFLICT(exchangeId) DO UPDATE SET wakeId=excluded.wakeId,replyDigest=excluded.replyDigest,state='pending',at=excluded.at
    WHERE agent_shares.state='failed'`)
    .run(exchangeId, wakeId, String(row.sessionId), replyDigest, now);
  return { ok: true, sessionId: String(row.sessionId), reply, revision: Number(row.revision) };
}

export function settleShare(
  db: DatabaseSync,
  exchangeId: string,
  outcome: "delivered" | "unknown" | "failed",
  now: number,
): void {
  const share = db.prepare("SELECT exchangeId FROM agent_shares WHERE exchangeId=?").get(exchangeId);
  if (!share) return;
  db.prepare("UPDATE agent_shares SET state=?,at=? WHERE exchangeId=?").run(outcome, now, exchangeId);
  if (outcome === "delivered") {
    db.prepare("UPDATE agent_exchanges SET state='shared',revision=revision+1 WHERE id=? AND state='ready'")
      .run(exchangeId);
  } else if (outcome === "unknown") {
    db.prepare("UPDATE agent_exchanges SET state='unknown',revision=revision+1 WHERE id=? AND state='ready'")
      .run(exchangeId);
  }
}

export function enqueueAutoReview(
  db: DatabaseSync,
  participantId: string,
  turnDigest: string,
  anchor: string,
  contextText: string,
  contextDigest: string,
  knowledge: Array<{ id: string; title: string; text: string }>,
  now: number,
): string | null {
  const p = db.prepare("SELECT * FROM agent_participants WHERE id=? AND endedAt IS NULL").get(participantId);
  if (!p) return null;
  if (p.mode === "requested" || p.followNew !== 1) return null;
  const agentId = String(p.agentId);
  const sessionId = String(p.sessionId);
  const agent = db.prepare("SELECT state,epoch,dailyMicroUsd,dailyCalls,dailyTokens FROM agents WHERE id=?").get(agentId);
  if (!agent || agent.state !== "active" || Number(agent.epoch) !== Number(p.agentEpoch)) {
    endParticipantRow(db, participantId, agentId, Number(p.revision), "agent-changed", now);
    return null;
  }
  if (Number(p.expiresAt) <= now || Number(p.turnsLeft) <= 0) {
    endParticipantRow(db, participantId, agentId, Number(p.revision), "expired", now);
    return null;
  }
  if (Number(p.autoReviewsLeft) <= 0 ||
      !(Number(agent.dailyMicroUsd) > 0 || (Number(agent.dailyCalls) > 0 && Number(agent.dailyTokens) > 0))) {
    // Downgrade to On request when capped or budget unavailable
    db.prepare("UPDATE agent_participants SET mode='requested',followNew=0,autoShare=0,revision=revision+1 WHERE id=?")
      .run(participantId);
    activity(db, agentId, now, "participant:downgraded");
    return null;
  }
  if (p.lastReviewAt !== null && Number(p.lastReviewAt) + PARTICIPATION_MIN_REVIEW_SPACING_MS > now) return null;
  // Only one outstanding automatic review per participant
  const pending = db.prepare(`SELECT 1 FROM agent_exchanges WHERE participantId=? AND state='pending'`).get(participantId);
  if (pending) return null;
  // Dedupe by (participantId, human turn digest)
  const slot = db.prepare(`INSERT OR IGNORE INTO agent_review_slots(participantId,turnDigest,at) VALUES(?,?,?)`)
    .run(participantId, turnDigest, now);
  if (!slot.changes) return null;

  const epoch = Number(agent.epoch);
  const threadId = ensureSessionBackgroundThread(db, agentId, sessionId, epoch);
  const exchangeId = randomUUID();
  const prompt = "Review the latest human/assistant exchange. Respond with JSON {\"relevant\":boolean,\"advice\":string}. Only set relevant:true if you have concrete, non-duplicative advice.";
  const executionId = enqueueRestrictedExecution(
    db,
    { kind: "system", id: agentId },
    agentId,
    epoch,
    threadId,
    prompt,
    "participation",
    "participation",
    {
      exchangeId,
      participantId,
      participantRevision: Number(p.revision),
      sessionId,
      tabId: String(p.tabId),
      processKey: String(p.processKey),
      mode: String(p.mode),
      autoShare: p.autoShare === 1 && p.mode === "collaborative" && Number(p.autoSharesLeft) > 0,
      contextText,
      contextDigest,
      knowledge,
    },
    now,
    {
      sessionId,
      // Bound queued automatic review execution strictly to the remaining heartbeat lease / invitation expiry.
      expiresAt: Math.min(
        Number(p.expiresAt),
        (p.heartbeatAt !== null ? Number(p.heartbeatAt) : now) + PARTICIPATION_HEARTBEAT_TTL_MS,
      ),
    },
  );
  db.prepare(`INSERT INTO agent_exchanges(id,agentId,sessionId,participantId,threadId,executionId,anchor,question,reply,contextDigest,state,at,revision)
    VALUES(?,?,?,?,?,?,?,?,NULL,?,'pending',?,1)`)
    .run(exchangeId, agentId, sessionId, participantId, threadId, executionId, anchor, "Automatic review", contextDigest, now);
  // turnsLeft is decremented ONCE per completed human exchange in participation.ts; do NOT double-decrement here.
  db.prepare(`UPDATE agent_participants SET autoReviewsLeft=autoReviewsLeft-1,lastReviewAt=? WHERE id=?`)
    .run(now, participantId);
  activity(db, agentId, now, "participant:review");
  return exchangeId;
}

export function fenceAgentParticipants(db: DatabaseSync, agentId: string, reason: string, now: number): void {
  const rows = db.prepare("SELECT id,revision FROM agent_participants WHERE agentId=? AND endedAt IS NULL").all(agentId);
  for (const r of rows) {
    endParticipantRow(db, String(r.id), agentId, Number(r.revision), reason, now);
  }
  fence(db, agentId, now);
}

export type { ReviewedContext };

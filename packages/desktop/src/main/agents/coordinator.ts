import { randomUUID } from "node:crypto";
import { scheduler } from "node:timers/promises";
import { activity, blocked, fence, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentRef, Execution, Receipt } from "@omp-ui/core/agents/types";
import { beginObservation, finishObservation, prepareChecks, type Snapshot } from "./coordinator-checks";
import { deliver, record, type Result } from "./coordinator-delivery";
import { parsePriceQuote } from "@omp-ui/core/agents/templates";
import { parseInstallInputs } from "@omp-ui/core/agents/store-studio";
import { loadRestrictedScope } from "./restricted-input";
import { ingest, type AgentEvent } from "./coordinator-events";

export type { AgentEvent } from "./coordinator-events";
export interface StopReport { confirmed: number; pending: number }
/** Only throw before dispatch. Other failures might have made it outside. */
export class KnownAgentFailure extends Error {}

function sanitizeDetail(value: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const redacted = cleaned
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi, "[redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{36,}/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{22,}/g, "[redacted]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}/g, "[redacted]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]")
    .replace(/\b\d{7,12}:[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .replace(/\b(?:ompa_(?:mcp|alert)|ompui_(?:shr|gst|mbr|rly))_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, "$1 [redacted]")
    .replace(/:\/\/[^\s/@:]+:[^\s/@]+@/g, "://[redacted]@")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "[redacted]");
  return scanSecrets(redacted) ? "[redacted]" : redacted;
}

/** A bounded, credential-free description of an unexpected run failure. */
function failureDetail(error: unknown): string {
  if (!(error instanceof Error)) return "non-error failure";
  const rawName = typeof error.name === "string" && error.name ? error.name : "Error";
  const rawMessage = typeof error.message === "string" ? error.message : "";
  const name = sanitizeDetail(rawName) || "Error";
  const message = sanitizeDetail(rawMessage);
  if (!message) return name.slice(0, 200);
  return `${name}: ${message}`.slice(0, 200);
}

interface Options {
  store: AgentStore;
  now(): number;
  routinesEnabled(): boolean;
  changed(): void;
  stopsChanged?(): void;
  pollAlerts?(): void;
  onExchangeReady?(executionId: string): void;
  run(execution: Execution, signal: AbortSignal): Promise<Result>;
  read(agentId: string, grantId: string, signal: AbortSignal): Promise<Snapshot>;
  schedule(now: number): void;
  isPrivateSession?(id: string): boolean;
  permits?(itemId: string): boolean;
}
interface Live {
  execution: Execution;
  controller: AbortController;
  dispatch: string | null;
  itemRevision?: number;
  done: Promise<void>;
}

/** One timer and one synchronous writer per owner. A tick never holds the
 * writer across an await. The durable running rows, not a renderer or a
 * timer flag, serialize a thread and limit autonomous concurrency. */
export class AgentCoordinator {
  private readonly store: AgentStore;
  private readonly live = new Map<string, Live>();
  private timer?: NodeJS.Timeout;
  private wakeAt = Infinity;
  private started = false;
  private disposed = false;
  private seq: number;

  constructor(private readonly options: Options) {
    this.store = options.store;
    this.seq = this.store.sequence();
  }

  // The live map owns the acknowledgment window. A stop request aborts the
  // handle, but only settlement removes that execution from the count.
  pendingStops(): number {
    let pending = 0;
    for (const job of this.live.values()) if (job.controller.signal.aborted) pending++;
    return pending;
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.wake();
  }

  wake(): void {
    if (this.disposed) return;
    // Synchronous fencing matters: a grant edit must win against an already
    // queued promise continuation, even before the next timer callback.
    this.abortStale(this.options.now());
    if (this.started) this.arm(0);
  }

  private arm(delay: number): void {
    const at = this.options.now() + delay;
    if (this.timer && this.wakeAt <= at) return;
    clearTimeout(this.timer);
    this.wakeAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.wakeAt = Infinity;
      void this.tick(this.options.now()).catch(() => {
        // Never log a runtime payload, grant or underlying SQLite error.
        console.error("Agent owner tick failed");
        if (!this.disposed && !this.timer) this.arm(60_000);
      });
    }, delay);
  }

  private refresh(): void {
    if (this.disposed) return;
    const seq = this.store.sequence();
    if (seq !== this.seq) {
      this.seq = seq;
      this.options.changed();
    }
    if (!this.started || this.disposed) return;
    const now = this.options.now();
    // Due-but-blocked work waits for its enabling change, not a zero-delay
    // polling loop. Running completions separately wake the next claimant.
    const next = this.store.db.prepare(`SELECT min(at) AS at FROM (
      SELECT min(nextCheck) AS at FROM items WHERE state='active' AND nextCheck>$now
      UNION ALL SELECT min(nextAt) FROM schedules WHERE enabled=1 AND nextAt>$now
      UNION ALL SELECT min(dueAt) FROM executions WHERE status='prepared' AND dueAt>$now
      UNION ALL SELECT min(leaseUntil) FROM executions WHERE status='running' AND leaseUntil>$now
      UNION ALL SELECT min(expiresAt) FROM decisions WHERE verdict IS NULL AND expiresAt>$now
      UNION ALL SELECT min(retryAt) FROM outbox WHERE status='retry' AND retryAt>$now
      UNION ALL SELECT min(c.discoveredAt+a.frequencyMinutes*60000) FROM source_checks c JOIN agents a ON a.id=c.agentId
        WHERE a.state='active' AND a.discovery=1 AND c.discoveredAt+a.frequencyMinutes*60000>$now
    )`).get({ $now: now })?.at;
    // A discovery window can open on a local minute boundary even when the
    // previous scan ran off the minute (e.g. after a grant change or resume).
    const boundary = 60_000 - now % 60_000;
    this.arm(next ? Math.min(boundary, Number(next) - now) : boundary);
  }

  async accept(event: AgentEvent): Promise<Receipt> {
    if (this.disposed) return blocked("", 0, "Owner unavailable");
    const receipt = this.store.transaction(() => ingest(this.store, event, this.options.now()));
    if (receipt.status === "accepted") {
      this.refresh();
      this.wake();
    }
    return receipt;
  }

  private expire(now: number): void {
    const db = this.store.db;
    const expired = db.prepare(`UPDATE decisions SET verdict='expired',revision=revision+1 WHERE verdict IS NULL
      AND (expiresAt<=? OR epoch!=(SELECT epoch FROM agents WHERE id=decisions.agentId)
        OR EXISTS (SELECT 1 FROM items WHERE id=decisions.itemId AND dueAt<=?)) RETURNING agentId,itemId`).all(now, now);
    for (const row of expired) {
      db.prepare(`UPDATE items SET state='blocked',nextCheck=NULL,result='Decision expired',revision=revision+1,updatedAt=?
        WHERE id=? AND state='waiting'`).run(now, row.itemId!);
      activity(db, String(row.agentId), now, "decision:expired", String(row.itemId));
    }
    // Terminalize & purge expired prepared restricted scopes (participation / consult / trial / draftTemplate)
    // so expired pending reviews don't linger forever blocking pending participant slots.
    const expiredScopes = db.prepare(`SELECT sc.executionId,sc.kind,sc.agentId,sc.payload
      FROM agent_execution_scope sc JOIN executions e ON e.id=sc.executionId
      WHERE e.status='prepared' AND sc.expiresAt IS NOT NULL AND sc.expiresAt<=?`).all(now);
    for (const sc of expiredScopes) {
      const execId = String(sc.executionId);
      db.prepare("UPDATE executions SET status='cancelled',leaseUntil=NULL WHERE id=? AND status='prepared'").run(execId);
      if (sc.kind === "consult" || sc.kind === "participation") {
        try {
          const payload = JSON.parse(String(sc.payload)) as { exchangeId?: string };
          if (typeof payload.exchangeId === "string") {
            db.prepare("UPDATE agent_exchanges SET state='cancelled',revision=revision+1 WHERE id=? AND state='pending'")
              .run(payload.exchangeId);
          }
        } catch { /* malformed payload */ }
      } else if (sc.kind === "trial") {
        const execRow = db.prepare("SELECT threadId,epoch FROM executions WHERE id=?").get(execId);
        if (execRow) {
          db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources,originSessionId)
            VALUES(?,?,'system','Trial expired before execution. Refresh review and retry.',?,?,'[]',NULL) ON CONFLICT(id) DO NOTHING`)
            .run(execId, execRow.threadId!, now, execRow.epoch!);
        }
      }
      db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(execId);
      activity(db, String(sc.agentId), now, `scope:expired:${String(sc.kind)}`, execId);
    }
  }

  async reconcile(): Promise<void> {
    if (this.disposed) return;
    if (this.live.size) throw new Error("Reconcile before starting the agent owner");
    const now = this.options.now();
    this.store.transaction(() => {
      this.store.reconcile(now);
      this.expire(now);
      // The check can already be resolved when a send is interrupted. Keep
      // its successful result, but make that uncertainty visible in Queue.
      const db = this.store.db;
      const uncertain = db.prepare(`UPDATE executions SET status='unknown',leaseUntil=NULL
        WHERE status IN ('pending','cancelled') AND id IN (SELECT executionId FROM outbox WHERE status='unknown')
        RETURNING agentId,itemId,epoch`).all();
      for (const row of uncertain) {
        const changed = db.prepare(`UPDATE items SET state='unknown',nextCheck=NULL,revision=revision+1,updatedAt=?,
          result='Delivery unknown. Reconcile before retrying.' WHERE id=? AND state='resolved'
          AND EXISTS (SELECT 1 FROM agents WHERE id=items.agentId AND epoch=?)`).run(now, row.itemId!, row.epoch!);
        if (changed.changes) activity(db, String(row.agentId), now, "delivery:unknown", String(row.itemId));
      }
      // A lost acknowledgment is never proof of non-dispatch. Keep every
      // unsettled bound charged to its original root until reviewed.
      this.store.db.exec(`UPDATE allocations SET status='unknown' WHERE status='reserved' AND executionId IN
        (SELECT id FROM executions WHERE status='unknown')`);
    });
    deliver(this.store, now, this.options.routinesEnabled(), this.options.isPrivateSession, this.options.permits);
    this.refresh();
  }

  async tick(now: number): Promise<void> {
    if (this.disposed) return;
    this.abortStale(now);
    this.store.transaction(() => this.expire(now));
    deliver(this.store, now, this.options.routinesEnabled(), this.options.isPrivateSession, this.options.permits);
    this.options.schedule(now);
    this.store.transaction(() => prepareChecks(this.store.db, now, this.options.routinesEnabled()));
    // An alert window can reopen without any journal change. Reuse the
    // owner minute timer, including its first wake after a cold start.
    if (this.seq === this.store.sequence()) this.options.pollAlerts?.();
    // Drain a batch for manual ticks too. A slow run never prevents another
    // wake from picking up a free lane or expiring an unrelated decision.
    while (!this.disposed) {
      const claimed = this.store.claimDue(now, 32);
      if (!claimed.length) break;
      const tasks = claimed.map(execution => {
        const job: Live = { execution, controller: new AbortController(), dispatch: null, done: Promise.resolve() };
        this.live.set(execution.id, job);
        job.done = this.execute(job, now).finally(() => {
          this.live.delete(execution.id);
          if (this.disposed) return;
          if (job.controller.signal.aborted) this.options.stopsChanged?.();
          deliver(this.store, Math.max(now, this.options.now()), this.options.routinesEnabled(),
            this.options.isPrivateSession, this.options.permits);
          this.refresh();
          if (this.started && this.live.size) this.arm(0);
        });
        return job.done;
      });
      this.refresh();
      await Promise.all(tasks);
      now = Math.max(now, this.options.now());
    }
    this.refresh();
  }

  private current(run: Execution, now: number): boolean {
    if (this.disposed || (run.itemId && this.options.permits?.(run.itemId) === false)) return false;
    return !!this.store.db.prepare(`SELECT 1 FROM executions e JOIN agents a ON a.id=e.agentId
      JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId LEFT JOIN items i ON i.id=e.itemId
      LEFT JOIN schedules s ON s.itemId=i.id WHERE e.id=? AND e.status='running' AND e.leaseUntil>?
        AND e.epoch=a.epoch AND t.epoch=e.epoch AND t.audience='operator' AND a.state!='archived'
        AND (e.itemId IS NULL OR i.state='active') AND (s.id IS NULL OR ?)
        AND (e.scheduleId IS NULL OR (e.scheduleId=s.id AND e.scheduleRevision=s.revision))
        AND (e.kind='direct' OR (a.state='active' AND (a.dailyMicroUsd>0 OR (a.dailyCalls>0 AND a.dailyTokens>0))))`)
      .get(run.id, now, Number(this.options.routinesEnabled()));
  }

  private abortStale(now: number): void {
    for (const job of this.live.values()) {
      if (!job.controller.signal.aborted && !this.current(job.execution, now)) this.abort(job, now);
    }
  }

  private abort(job: Live, now: number): void {
    if (job.controller.signal.aborted) return;
    const { execution: run, dispatch } = job;
    const db = this.store.db;
    this.store.transaction(() => {
      // A read has no external mutation. A fenced in-flight read may safely
      // be discarded even when store.fence conservatively marked it unknown.
      const updated = db.prepare(`UPDATE executions SET status=?,leaseUntil=NULL WHERE id=?
        AND (status='running' OR (status='unknown' AND ?))`).run(dispatch ? "unknown" : "cancelled", run.id, Number(!dispatch));
      if (dispatch) {
        db.prepare(`UPDATE effects SET status=CASE WHEN EXISTS
          (SELECT 1 FROM executions WHERE id=? AND status='blocked') THEN 'blocked' ELSE 'unknown' END,
          leaseUntil=NULL WHERE id=? AND status='running'`).run(run.id, dispatch);
        // store.fence may already have marked the dispatch unknown. Don't
        // strand an unchanged item as active, or overwrite a newer edit.
        if (run.itemId && job.itemRevision !== undefined) {
          const quarantined = db.prepare(`UPDATE items SET state='unknown',nextCheck=NULL,revision=revision+1,updatedAt=?,
            result='Outcome unknown. Reconcile before retrying.' WHERE id=? AND state='active' AND revision=?
            AND EXISTS (SELECT 1 FROM executions WHERE id=? AND status='unknown')`)
            .run(now, run.itemId, job.itemRevision, run.id);
          if (quarantined.changes && !updated.changes) activity(db, run.agentId, now, "execution:unknown", run.itemId);
        }
      }
      if (updated.changes) activity(db, run.agentId, now, dispatch ? "execution:unknown" : "execution:cancelled", run.itemId);
    });
    job.controller.abort();
    if (!this.disposed) this.options.stopsChanged?.();
  }

  private async execute(job: Live, start: number): Promise<void> {
    const { execution: run, controller: { signal } } = job;
    const db = this.store.db;
    const now = () => Math.max(start, this.options.now());
    if (!this.current(run, start)) return this.abort(job, start);
    const observation = this.store.transaction(() => beginObservation(db, run, start));
    if (observation === "skip") return;
    if (observation) {
      let snapshot: Snapshot | null;
      try { snapshot = await this.options.read(run.agentId, observation.grantId, signal); }
      catch { snapshot = null; }
      if (signal.aborted) return;
      if (!this.current(run, now())) return this.abort(job, now());
      const infer = this.store.transaction(() => finishObservation(db, run, observation, snapshot, now()));
      if (!infer) return;
    }

    const dispatch = randomUUID();
    db.prepare(`INSERT INTO effects(id,executionId,digest,status,attempts,leaseUntil)
      SELECT ?,id,?,'running',1,leaseUntil FROM executions WHERE id=?`).run(dispatch, hash(`dispatch:${run.id}`), run.id);
    job.dispatch = dispatch;
    if (run.itemId) job.itemRevision = Number(db.prepare("SELECT revision FROM items WHERE id=?").get(run.itemId)?.revision);
    let result: Result;
    try {
      result = await this.options.run(run, signal);
      if (scanSecrets(result.reply) || /\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(result.reply)) {
        throw new Error("Sensitive agent output");
      }
    } catch (error) {
      if (signal.aborted) return;
      const status = this.fail(run, dispatch, error instanceof KnownAgentFailure, now());
      if (status === "unknown") {
        console.error(`[agents] execution ${run.id} failed: ${failureDetail(error)}`);
      }
      return;
    }
    if (signal.aborted) return;
    if (!this.current(run, now())) return this.abort(job, now());
    this.store.transaction(() => {
      const at = now();
      // For Price Watch (`threshold`) / Fare Watch (`maxFare`), evaluate deterministic parsePriceQuote
      // against verified source texts (actual MCP lookup texts + signed source_events, NEVER model prose)
      // BEFORE record(): quiet non-matches / unknown quotes emit no delivery, while a verified hit delivers
      // once and retires the schedule WITHOUT bumping schedule.revision (so pending delivery remains authorized).
      let finalResult: Result | null = result;
      let stopAfterPriceHit = false;
      let priceStatusNote: string | null = null;
      if (run.itemId) {
        const inst = db.prepare("SELECT templateId,inputs FROM agent_installs WHERE itemId=? AND stage='active' LIMIT 1").get(run.itemId);
        if (inst && (String(inst.templateId) === "price-watch" || String(inst.templateId) === "trip-comparison-fare-watch")) {
          const parsed = parseInstallInputs(String(inst.inputs));
          const targetRaw = String(inst.templateId) === "price-watch" ? parsed.inputs.threshold : parsed.inputs.maxFare;
          const currencyRaw = parsed.inputs.currency;
          if (targetRaw !== undefined && String(targetRaw).trim() !== "" && currencyRaw !== undefined) {
            const target = Number(String(targetRaw).replaceAll(",", ""));
            const evidenceTexts: string[] = [...(result.verifiedTexts ?? [])];
            const grantRes = db.prepare(`SELECT g.resourceId FROM agent_job_access ja JOIN grants g ON g.id=ja.grantId
              WHERE ja.itemId=? AND g.revokedAt IS NULL`).all(run.itemId).map((r) => String(r.resourceId));
            for (const rid of grantRes) {
              const evRow = db.prepare("SELECT text FROM source_events WHERE resourceId=?").get(rid);
              if (evRow) evidenceTexts.push(String(evRow.text));
            }
            let sawValidQuote = false;
            let matchedQuote: { amount: number; currency: string } | null = null;
            for (const txt of evidenceTexts) {
              const quote = parsePriceQuote(txt, String(currencyRaw));
              if (quote !== null) {
                sawValidQuote = true;
                if (Number.isFinite(target) && quote.amount <= target) {
                  matchedQuote = quote;
                  break;
                }
              }
            }
            if (matchedQuote) {
              stopAfterPriceHit = true;
              priceStatusNote = `Price matched ${matchedQuote.amount} ${matchedQuote.currency} (<= ${target})`;
              // Disable schedule without incrementing revision so this matched run's outbox delivery stays authorized
              db.prepare("UPDATE schedules SET enabled=0,nextAt=NULL WHERE itemId=?").run(run.itemId);
              db.prepare("DELETE FROM agent_job_triggers WHERE itemId=?").run(run.itemId);
            } else {
              // Non-match or unknown currency/quote: keep silent (no Home message / alert) and continue watching
              finalResult = null;
              priceStatusNote = sawValidQuote ? "Checked: price above target" : "Checked: price/currency unknown";
            }
          }
        }
      }

      record(db, run, finalResult, at);
      db.prepare(`UPDATE effects SET status='recorded',leaseUntil=NULL,resultRef=(SELECT resultRef FROM executions WHERE id=?)
        WHERE id=?`).run(run.id, dispatch);
      if (run.itemId) {
        db.prepare(`UPDATE items SET result=?,evidence=?,updatedAt=?,nextCheck=NULL,revision=revision+1,
          state=CASE WHEN ?=0 AND (
            EXISTS (SELECT 1 FROM schedules WHERE itemId=items.id AND json_extract(schedule,'$.kind')='cron' AND enabled=1)
            OR EXISTS (SELECT 1 FROM agent_job_triggers WHERE itemId=items.id)
          ) THEN 'active' ELSE 'resolved' END WHERE id=? AND state='active'`)
          .run(priceStatusNote ?? result.reply, JSON.stringify(result.sources), at, Number(stopAfterPriceHit), run.itemId);
      }
    });
    this.options.onExchangeReady?.(run.id);
  }

  private fail(run: Execution, dispatch: string, known: boolean, now: number): "blocked" | "unknown" | null {
    const db = this.store.db;
    return this.store.transaction(() => {
      // A prompt may have suspended the turn and released the RPC before
      // run() threw. Its durable decision, not this exception, owns it now.
      const waiting = db.prepare(`SELECT 1 FROM executions e LEFT JOIN items i ON i.id=e.itemId
        WHERE e.id=? AND (e.status='blocked' OR i.state='waiting')`).get(run.id);
      const status = waiting || known ? "blocked" : "unknown";
      db.prepare("UPDATE effects SET status=?,leaseUntil=NULL WHERE id=? AND status='running'").run(status, dispatch);
      const failed = db.prepare("UPDATE executions SET status=?,leaseUntil=NULL WHERE id=? AND status='running' RETURNING originSessionId")
        .get(status, run.id);
      if (waiting || !failed) return null;
      const reason = known ? "Agent unavailable. Review settings and retry." : "Outcome unknown. Reconcile before retrying.";
      const scope = loadRestrictedScope(db, run.id);
      if (scope && (scope.kind === "consult" || scope.kind === "participation")) {
        const exchangeId = typeof scope.payload.exchangeId === "string" ? scope.payload.exchangeId : null;
        if (exchangeId) {
          db.prepare("UPDATE agent_exchanges SET state=?,revision=revision+1 WHERE id=? AND state='pending'")
            .run(known ? "failed" : "unknown", exchangeId);
        }
        db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(run.id);
      } else if (scope) {
        // Record an explicit system failure message under run.id for failed/unknown trials so UI correlates terminal failure cleanly.
        if (scope.kind === "trial") {
          db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources,originSessionId)
            VALUES(?,?,'system',?,?,?,'[]',NULL) ON CONFLICT(id) DO NOTHING`)
            .run(run.id, run.threadId, reason, now, run.epoch);
        }
        db.prepare("DELETE FROM agent_execution_scope WHERE executionId=?").run(run.id);
      } else if (run.itemId) {
        db.prepare(`UPDATE items SET state=?,result=?,nextCheck=NULL,updatedAt=?,revision=revision+1 WHERE id=? AND state='active'`)
          .run(status, reason, now, run.itemId);
      } else if (run.kind === "direct") {
        const origin = typeof failed.originSessionId === "string" && this.options.isPrivateSession?.(failed.originSessionId) === false
          ? failed.originSessionId : null;
        db.prepare("INSERT INTO messages(id,threadId,role,text,at,epoch,originSessionId) VALUES(?,?,'system',?,?,?,?)")
          .run(run.id, run.threadId, reason, now, run.epoch, origin);
      }
      activity(db, run.agentId, now, `execution:${status}`, run.itemId);
      return status;
    });
  }

  async cancel(ref: AgentRef | null): Promise<StopReport> {
    if (ref && ref.hostId !== this.store.hostId) throw new Error("Wrong agent owner");
    const now = this.options.now();
    const db = this.store.db;
    const targets = [...this.live.values()].filter(job => !ref || job.execution.agentId === ref.agentId);
    // The command writer owns the state/epoch change; this method is also
    // safe after stop/stopAll have already fenced all of the durable rows.
    this.store.transaction(() => {
      if (ref) fence(db, ref.agentId, now);
      else for (const row of db.prepare("SELECT id FROM agents").all()) fence(db, String(row.id), now);
    });
    for (const job of targets) this.abort(job, now);
    // Don't wait indefinitely for a remote/child acknowledgment. Report only
    // handles that actually settled as confirmed, never an AbortSignal alone.
    if (targets.length) await scheduler.yield();
    const pending = targets.filter(job => this.live.has(job.execution.id)).length;
    this.refresh();
    return { confirmed: targets.length - pending, pending };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.timer);
    const tasks: Promise<void>[] = [];
    for (const job of this.live.values()) {
      if (!job.controller.signal.aborted) this.abort(job, this.options.now());
      tasks.push(job.done);
    }
    await Promise.allSettled(tasks);
  }
}

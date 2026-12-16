import { randomUUID } from "node:crypto";
import { activity, canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentGrant, AgentRef, AgentResource, Execution, GrantInput } from "@omp-ui/core/agents/types";
import { AgentPeerTransport, parsePeerEnvelope, peerDigest, type AgentPeerHandler, type PeerEnvelope, type PeerReceipt } from "@omp-ui/server/agent-peer";
import { MAX_INPUT_TOKENS } from "./budget";
import { PeerJournal, type Dispatch } from "./peer-journal";
import { PeerPolicy, requirePeer, safeText, type PeerCredentials } from "./peer-policy";
import { claimWork, inference, perform, reserve, type PeerRuntime } from "./peer-work";

export type { PeerCredentials } from "./peer-policy";

const LEASE = 60_000;
const RENEW = 20_000;
interface Options {
  store: AgentStore;
  hostId: string;
  env: NodeJS.ProcessEnv;
  now(): number;
  changed(): void;
  enabled?(): boolean;
  permits?(itemId: string): boolean;
  peerCredentials?: PeerCredentials;
  runtime?: PeerRuntime;
}

function control(e: PeerEnvelope, verb: "stop" | "validate" | "renew" | "query", expiresAt: number): PeerEnvelope {
  const request = { ...e, verb, source: verb === "validate" ? e.target : e.source, target: verb === "validate" ? e.source : e.target,
    payload: "", expiresAt, idempotencyKey: e.requestDigest };
  return { ...request, requestDigest: peerDigest(request) };
}

function receipt(e: PeerEnvelope, state: PeerReceipt["state"]): PeerReceipt {
  return { dispatchId: e.dispatchId, requestDigest: e.requestDigest, state };
}

/** A dispatch is a one-hop capability. The only reverse request is a live
 * check against the exact originating request, not a grant in reverse. */
export class AgentPeers {
  readonly transport: AgentPeerTransport;
  readonly handle: AgentPeerHandler;
  private readonly journal: PeerJournal;
  private readonly policy: PeerPolicy;
  private readonly inbound = new Map<string, AbortController>();
  private readonly outbound = new Map<string, PromiseWithResolvers<PeerReceipt>>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly sending = new Set<string>();
  private readonly nextStop = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private disposed = false;
  private pairing?: AbortController;

  constructor(private readonly options: Options) {
    const { store, hostId, env, now } = options;
    requirePeer(store.hostId === hostId);
    this.policy = new PeerPolicy(store, env, options.peerCredentials);
    this.journal = new PeerJournal(store, now);
    this.transport = new AgentPeerTransport({ hostId, now, pair: id => this.policy.pair(id),
      authorize: envelope => this.authorize(envelope),
      receive: (sender, envelope) => this.receive(sender, envelope) });
    this.handle = this.transport.handle;
    if (this.pendingStops()) this.arm();
  }

  start(): void {
    const { peerCredentials, enabled, changed } = this.options;
    if (!peerCredentials?.pair || this.pairing || this.disposed || enabled?.() === false) return;
    const { signal } = this.pairing = new AbortController();
    const task = peerCredentials.pair(signal).then(paired => {
      if (paired && !signal.aborted && enabled?.() !== false) changed();
    }).catch(() => { /* A failed pairing cannot disable unrelated agents. */ }).finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }

  list(): AgentResource[] { return this.policy.list(); }
  allows(input: GrantInput): boolean { return !!this.policy.resolve(input); }
  pendingStops(): number {
    return Number(this.options.store.db.prepare("SELECT count(*) AS n FROM peer_dispatches WHERE state='stopping'").get()!.n);
  }

  private authorize(envelope: PeerEnvelope): boolean {
    if (this.disposed) return false;
    const d = this.journal.read(envelope.verb === "validate" ? "in" : "out", envelope.dispatchId);
    if (!d) return false;
    this.match(d, envelope);
    // A cancellation is deliberately still possible after revoking the work.
    return envelope.verb === "stop" ? d.state === "stopping" : this.current(d);
  }

  async requestPeer(ref: AgentRef, envelope: PeerEnvelope): Promise<PeerReceipt> {
    requirePeer(canonical(ref) === canonical(envelope.target) && this.authorize(envelope));
    const answer = await this.transport.requestPeer(ref, envelope);
    requirePeer(!this.disposed && answer.requestDigest === envelope.requestDigest && answer.dispatchId === envelope.dispatchId);
    return answer;
  }

  private match(d: Dispatch, e: PeerEnvelope) {
    const expected = e.verb === "validate" || e.verb === "stop" || e.verb === "query" || e.verb === "renew"
      ? control(d.envelope, e.verb, e.expiresAt) : d.envelope;
    requirePeer(e.requestDigest === expected.requestDigest && parsePeerEnvelope(e));
  }

  private current(d: Dispatch): boolean {
    const { store, now, enabled } = this.options;
    const at = now();
    if (this.disposed || enabled?.() === false || at >= d.leaseUntil || at >= d.deadline || d.state !== "pending") return false;
    try {
      const owner = this.policy.authority(d.direction, d.envelope, at, d.grantId);
      if (owner.epoch !== d.epoch) return false;
      if (d.direction === "out") {
        const e = d.envelope;
        return d.executionId === e.rootId && !!this.origin(e.source.agentId, e.rootId, e.epoch, e.verb, d.grantId, at);
      }
      return !d.executionId || !!store.db.prepare(`SELECT 1 FROM executions e JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId
        WHERE e.id=? AND e.status='running' AND e.leaseUntil>? AND e.epoch=? AND t.epoch=e.epoch
        AND (e.itemId IS NULL OR EXISTS (SELECT 1 FROM items WHERE id=e.itemId AND state='active'))`).get(d.executionId, at, d.epoch);
    } catch { return false; }
  }

  /** Re-read the root and audience on every send, renewal and reverse validation.
   * A scheduled check can read typed status only when the operator explicitly
   * named the grant in the assignment, not a suggestion or model-generated input. */
  private origin(agentId: string, id: string, epoch: number, verb: PeerEnvelope["verb"], grantId: string, at: number) {
    const row = this.options.store.db.prepare(`SELECT e.leaseUntil,e.threadId,e.kind,e.itemId,e.actor,i.quote
      FROM executions e JOIN threads t ON e.threadId=t.id AND t.agentId=e.agentId
      LEFT JOIN items i ON i.id=e.itemId AND i.agentId=e.agentId
      LEFT JOIN schedules s ON s.id=e.scheduleId AND s.itemId=i.id AND s.agentId=e.agentId AND s.revision=e.scheduleRevision
      WHERE e.id=? AND e.agentId=? AND e.epoch=? AND e.epoch=t.epoch AND e.rootId=e.id AND e.parentId IS NULL
        AND e.status='running' AND e.leaseUntil>? AND t.audience='operator'
        AND ((e.kind='direct' AND e.itemId IS NULL AND json_extract(e.actor,'$.kind')='operator') OR
          (e.kind='check' AND ?='status' AND i.state='active' AND i.kind='assignment' AND json_extract(i.actor,'$.kind')='operator'
            AND s.kind='agent' AND (json_extract(e.actor,'$.kind')='operator' OR
              (json_extract(e.actor,'$.kind')='system' AND json_extract(e.actor,'$.id')=s.id
                AND (s.enabled=1 OR json_extract(s.schedule,'$.kind')='once')))))`)
      .get(id, agentId, epoch, at, verb);
    if (row?.kind === "check" && (!String(row.quote).split(/[^\p{L}\p{N}_-]+/u).includes(grantId) ||
        !this.options.permits?.(String(row.itemId)))) return;
    return row;
  }

  async invoke(execution: Execution, grant: AgentGrant, text: string, signal: AbortSignal): Promise<string> {
    const { now, store, runtime, enabled } = this.options;
    signal.throwIfAborted();
    const resource = this.policy.resolve(grant);
    requirePeer(!this.disposed && enabled?.() !== false && resource?.direction === "out" && grant.agentId === execution.agentId &&
      grant.effect === "allow" && (resource.op === "status" || safeText(text)));
    const at = now();
    const payload = resource.op === "status" ? "" : text;
    const key = hash(canonical([execution.id, grant.id, payload]));
    const db = store.db;
    const d = store.transaction(() => {
      const run = this.origin(execution.agentId, execution.id, execution.epoch, resource.op, grant.id, at);
      requirePeer(run && execution.rootId === execution.id && execution.parentId === null && execution.threadId === run.threadId &&
        execution.kind === run.kind && execution.itemId === run.itemId && canonical(execution.actor) === run.actor);
      const existing = db.prepare(`SELECT dispatchId FROM peer_dispatches WHERE direction='out' AND idempotencyKey=?`).get(key);
      if (existing) {
        const prior = this.journal.read("out", String(existing.dispatchId))!;
        this.policy.authority("out", prior.envelope, at, grant.id);
        return prior;
      }
      requirePeer(!db.prepare("SELECT 1 FROM peer_dispatches WHERE direction='out' AND executionId=?").get(execution.id));
      const dispatchId = randomUUID();
      const expiresAt = Math.min(at + LEASE, Number(run.leaseUntil));
      const envelope: PeerEnvelope = { v: 1, source: { hostId: store.hostId, agentId: execution.agentId }, target: resource.peer,
        verb: resource.op, fields: [...grant.fields], payload, epoch: execution.epoch, expiresAt, dispatchId,
        rootId: execution.rootId, reservation: dispatchId, requestDigest: "", idempotencyKey: key };
      const owner = this.policy.authority("out", envelope, at, grant.id);
      if (inference(resource.op)) envelope.reservation = reserve(store, now, runtime, owner.modelId, execution, dispatchId);
      envelope.requestDigest = peerDigest(envelope);
      const row: Dispatch = { direction: "out", envelope, grantId: grant.id, epoch: execution.epoch, executionId: execution.id,
        deadline: Number(run.leaseUntil), leaseUntil: expiresAt, state: "pending" };
      requirePeer(this.current(row) && parsePeerEnvelope(envelope));
      this.journal.claim(row);
      return row;
    });
    const e = d.envelope;
    let result = d.result;
    if (!result) {
      requirePeer(this.current(d));
      const abort = () => this.stop(d);
      signal.addEventListener("abort", abort, { once: true });
      try {
        let waiting = this.outbound.get(e.dispatchId);
        if (!waiting) {
          waiting = Promise.withResolvers<PeerReceipt>();
          this.outbound.set(e.dispatchId, waiting);
          this.arm();
          this.send(d, e);
          this.options.changed();
        }
        result = await waiting.promise;
      } finally { signal.removeEventListener("abort", abort); }
    }
    signal.throwIfAborted();
    requirePeer(!this.disposed && result.state === "done" && result.requestDigest === e.requestDigest && enabled?.() !== false);
    this.policy.authority("out", e, now(), grant.id);
    return JSON.stringify({ dispatchId: e.dispatchId,
      ...(e.verb === "status" ? { status: result.status } : inference(e.verb) ? { reply: result.reply } : { state: result.state }) });
  }

  /** Invoked only by AgentPeerTransport after pin, peer ID and host validation. */
  async receive(sender: string, input: unknown): Promise<PeerReceipt> {
    const e = parsePeerEnvelope(input);
    const { hostId, store, now, enabled } = this.options;
    const at = now();
    requirePeer(!this.disposed && e && e.source.hostId === sender && e.target.hostId === hostId && this.policy.pair(sender) &&
      e.expiresAt > at && e.expiresAt <= at + LEASE);
    if (e.verb === "validate") {
      const d = this.journal.read("out", e.dispatchId);
      requirePeer(d);
      this.match(d, e);
      return receipt(e, this.current(d) ? "accepted" : "blocked");
    }
    const prior = this.journal.read("in", e.dispatchId);
    if (prior) this.match(prior, e);
    if (e.verb === "stop") {
      if (!prior) {
        // Stop can beat the original request on a reconnected socket.
        store.db.prepare("INSERT OR IGNORE INTO peer_stops(remoteHost,dispatchId) VALUES(?,?)").run(sender, e.dispatchId);
        const stopped = receipt(e, "stopped");
        if (e.fields.includes("task") || e.fields.includes("question")) stopped.usage = { input: 0, output: 0 };
        return stopped;
      }
      if (!prior.result) this.stop(prior);
      if (this.inbound.has(e.dispatchId)) return receipt(e, "pending");
      return { ...receipt(e, "stopped"), ...(prior.result?.usage ? { usage: prior.result.usage } : {}) };
    }
    if (store.db.prepare("SELECT 1 FROM peer_stops WHERE remoteHost=? AND dispatchId=?").get(sender, e.dispatchId)) return receipt(e, "stopped");
    if (!prior && (e.verb === "query" || e.verb === "renew")) return receipt(e, "missing");
    const original = prior?.envelope ?? e;
    try {
      requirePeer(enabled?.() !== false);
      const owner = this.policy.authority("in", original, at, prior?.grantId);
      if (prior) {
        requirePeer(owner.epoch === prior.epoch);
        if (prior.result) {
          if (e.verb === "renew") return receipt(e, prior.result.state);
          return { ...prior.result, requestDigest: e.requestDigest };
        }
        requirePeer(this.current(prior));
        if (e.verb === "renew") this.renew(prior, e.expiresAt);
        return receipt(e, "pending");
      }
      requirePeer(e.verb === "status" || safeText(e.payload));
      const deadline = at + owner.timeout;
      const { run, d } = store.transaction(() => {
        const run = inference(e.verb) ? claimWork(store, e, owner.epoch, at, deadline) : null;
        const d: Dispatch = { direction: "in", envelope: e, grantId: owner.grantId, epoch: owner.epoch, executionId: run?.id ?? null,
          deadline, leaseUntil: e.expiresAt, state: "pending" };
        this.journal.claim(d);
        return { run, d };
      });
      const controller = new AbortController();
      this.inbound.set(e.dispatchId, controller);
      this.arm();
      const task = this.process(d, run, owner.modelId, owner.thinkingLevel, controller.signal).finally(() => {
        this.inbound.delete(e.dispatchId);
        this.tasks.delete(task);
        this.options.changed();
      });
      this.tasks.add(task);
      this.options.changed();
      if (run) return receipt(e, "accepted");
      await task;
      return this.journal.read("in", e.dispatchId)!.result!;
    } catch {
      // Refusals before a claim are known-zero spend. Never make that
      // assertion about a request that might already have run.
      return !prior && inference(e.verb) && !this.journal.read("in", e.dispatchId)
        ? { ...receipt(e, "blocked"), usage: { input: 0, output: 0 } } : receipt(e, "blocked");
    }
  }

  private async process(d: Dispatch, run: Execution | null, modelId: string | null, thinkingLevel: string | null, signal: AbortSignal) {
    const { now, store, runtime } = this.options;
    const e = d.envelope;
    const current = () => !signal.aborted && this.current(this.journal.read("in", e.dispatchId)!);
    const revalidate = async () => {
      if (!current()) return false;
      const request = control(e, "validate", Math.min(d.deadline, now() + LEASE));
      const response = await this.requestPeer(e.source, request);
      return response.state === "accepted" && current();
    };
    let usage: PeerReceipt["usage"];
    try {
      let reply: string | undefined;
      if (run) {
        requirePeer(runtime);
        reply = await perform(store, now, runtime, e, run, modelId, signal, current, revalidate, value => { usage = value; }, thinkingLevel);
      }
      requirePeer(await revalidate() && current());
      store.transaction(() => {
        const owner = this.policy.authority("in", e, now(), d.grantId);
        if (e.verb === "status") {
          const status: NonNullable<PeerReceipt["status"]> = {};
          if (e.fields.includes("state")) status.state = owner.state;
          if (e.fields.includes("mode")) status.mode = owner.mode;
          if (e.fields.includes("pending")) status.pending = Number(store.db.prepare(`SELECT count(*) AS n FROM items
            WHERE agentId=? AND state NOT IN ('dismissed','resolved')`).get(e.target.agentId)!.n);
          this.journal.finish(d, { state: "done", status });
        } else if (reply) this.journal.finish(d, { state: "done", reply, usage });
        else {
          requirePeer(e.verb === "report" || e.verb === "decision");
          const summary = e.verb === "decision" ? "Peer decision request" : "Peer report";
          const fingerprint = hash(canonical([e.source, e.verb, e.payload.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()]));
          const id = randomUUID();
          const update = store.db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,urgent,updatedAt,suggestionHash)
            VALUES(?,?,?,'suggestion',?,?,'suggested',0,?,?) ON CONFLICT(agentId,suggestionHash) DO NOTHING`)
            .run(id, e.target.agentId, canonical({ kind: "peer", id: e.source.agentId }), summary, e.payload, now(), fingerprint);
          if (update.changes) activity(store.db, e.target.agentId, now(), "peer:suggested", id);
          this.journal.finish(d, { state: "done" });
        }
      });
    } catch {
      if (run && !usage && !store.db.prepare("SELECT 1 FROM allocations WHERE executionId=?").get(run.id)) {
        usage = { input: 0, output: 0 };
      }
      const uncertain = run && (!usage || usage.input > 0 || usage.output > 0);
      this.journal.finish(d, { state: signal.aborted ? "stopped" : uncertain ? "unknown" : "blocked", usage });
    }
  }

  private renew(d: Dispatch, expiry: number) {
    this.options.store.db.prepare(`UPDATE peer_dispatches SET leaseUntil=max(leaseUntil,?)
      WHERE direction=? AND dispatchId=? AND state='pending'`).run(expiry, d.direction, d.envelope.dispatchId);
  }

  private send(d: Dispatch, request: PeerEnvelope) {
    const id = request.dispatchId;
    const key = `${id}:${request.verb === "stop" ? "stop" : "work"}`;
    if (this.sending.has(key)) return;
    this.sending.add(key);
    const task = this.exchange(d, request).catch(() => {
      if (!this.disposed && this.journal.unavailable(d)) this.options.changed();
    }).finally(() => {
      this.tasks.delete(task);
      this.sending.delete(key);
    });
    this.tasks.add(task);
  }

  private async exchange(d: Dispatch, request: PeerEnvelope) {
    const e = d.envelope;
    const result = await this.requestPeer(e.target, request);
    if (this.disposed) return;
    const latest = this.journal.read("out", e.dispatchId)!;
    if (request.verb === "stop") {
      if (result.state === "stopped" && latest.state === "stopping") {
        this.journal.finish(latest, { state: "stopped", usage: result.usage });
        this.nextStop.delete(e.dispatchId);
        this.options.changed();
      }
      return;
    }
    if (!this.current(latest)) return;
    if (request.verb !== e.verb && result.state === "blocked" && !result.usage) {
      this.stop(latest);
      return;
    }
    if (result.state === "missing") {
      // A lost acknowledgement is not a failed dispatch. Only an explicit
      // negative query permits replay, and only of the same, unexpired ID.
      if (request.verb === "renew") await this.exchange(latest, control(e, "query", request.expiresAt));
      else if (request.verb === "query" && e.expiresAt > this.options.now()) await this.exchange(latest, e);
      else this.stop(latest);
      return;
    }
    if (request.verb === "renew" && (result.state === "accepted" || result.state === "pending" || result.state === "done")) {
      this.renew(latest, request.expiresAt);
      return;
    }
    if (result.state === "accepted" || result.state === "pending") return;
    if (inference(e.verb) && result.state === "done") {
      requirePeer(result.usage && result.usage.input <= MAX_INPUT_TOKENS && result.usage.output <= Number(e.reservation.split(":")[1]));
    }
    if (result.state === "done") {
      if (e.verb === "status") requirePeer(result.status && !result.reply && !result.usage &&
        Object.keys(result.status).every(f => e.fields.includes(f)) && Object.keys(result.status).length === e.fields.length);
      else if (inference(e.verb)) requirePeer(result.reply && safeText(result.reply));
      else requirePeer(!result.status && !result.reply && !result.usage);
    }
    const final = this.journal.finish(latest, result);
    this.outbound.get(e.dispatchId)?.resolve(final);
    this.outbound.delete(e.dispatchId);
    this.options.changed();
  }

  private stop(d: Dispatch) {
    if (this.disposed || d.result) return;
    const id = d.envelope.dispatchId;
    this.journal.stopping(d);
    if (d.direction === "in") this.inbound.get(id)?.abort();
    else {
      this.outbound.get(id)?.resolve(receipt(d.envelope, "stopped"));
      this.outbound.delete(id);
      const at = this.options.now();
      this.nextStop.set(id, at + RENEW);
      this.send(d, control(d.envelope, "stop", at + LEASE));
    }
    this.arm();
    this.options.changed();
  }

  private arm() {
    if (this.timer || this.disposed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const at = this.options.now();
      const rows = this.journal.open();
      for (const d of rows) {
        const e = d.envelope;
        if (d.state === "stopping") {
          if (d.direction === "out" && at >= (this.nextStop.get(e.dispatchId) ?? 0)) this.stop(d);
        } else if (!this.current(d)) this.stop(d);
        else if (d.direction === "out") {
          const renew = d.leaseUntil < d.deadline && at >= d.leaseUntil - LEASE + RENEW;
          this.send(d, control(e, renew ? "renew" : "query", Math.min(d.deadline, at + LEASE)));
        }
      }
      if (rows.length) this.arm();
    }, 1000);
    this.timer.unref();
  }

  async cancel(agentId: string | null): Promise<number> {
    for (const d of this.journal.open()) {
      const local = d.direction === "in" ? d.envelope.target : d.envelope.source;
      if (!agentId || agentId === local.agentId) this.stop(d);
    }
    return this.pendingStops();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.pairing?.abort();
    clearTimeout(this.timer);
    for (const d of this.journal.open()) {
      this.journal.stopping(d);
      this.inbound.get(d.envelope.dispatchId)?.abort();
      this.outbound.get(d.envelope.dispatchId)?.resolve(receipt(d.envelope, "stopped"));
    }
    this.transport.stop();
    await Promise.allSettled(this.tasks);
  }
}

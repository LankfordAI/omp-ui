import { activity, canonical, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentBinding, Receipt } from "@omp-ui/core/agents/types";
import type { AgentIntake } from "@omp-ui/server/agent-intake";
import { ChannelAlerts } from "./channel-alerts";
import { ChannelAuth } from "./channel-auth";
import { ChannelQueue } from "./channel-queue";
import { channelText, channelTurn, type ChannelRuntime } from "./channel-turn";
import type { AgentEvent } from "./coordinator";
import { eventResourceId } from "./sources";
import { TelegramChannel, validTelegramBinding, type DeliveryOutcome } from "./telegram";

interface Options {
  store: AgentStore;
  now(): number;
  env: NodeJS.ProcessEnv;
  enabled(): boolean;
  changed(): void;
  accept(event: AgentEvent): Promise<Receipt>;
  runtime: ChannelRuntime;
}

interface Poller { adapter: TelegramChannel; controller: AbortController; binding: AgentBinding }

export class AgentChannels {
  readonly intake: AgentIntake;
  private readonly auth: ChannelAuth;
  private readonly notifications: ChannelAlerts;
  private readonly queue: ChannelQueue;
  private readonly bots = new Map<string, Poller>();
  private readonly failed = new Map<string, number>();
  private readonly live = new Map<string, { current(): boolean; controller: AbortController }>();
  private readonly tasks = new Set<Promise<void>>();
  private started = false;
  private disposed = false;
  private retry?: NodeJS.Timeout;

  constructor(private readonly options: Options) {
    const { store, now } = options;
    store.db.exec(`CREATE TABLE IF NOT EXISTS channel_offsets(accountId TEXT PRIMARY KEY, nextOffset INTEGER NOT NULL) STRICT`);
    this.auth = new ChannelAuth(store, options.env);
    this.notifications = new ChannelAlerts(store, now);
    this.queue = new ChannelQueue(store, now);
    // The opaque principal is issued to the intake, not supplied by a client.
    // An authenticated request cannot outlive a binding rotation.
    const principals = new WeakMap<object, AgentBinding>();
    this.intake = {
      enabled: () => this.active(),
      eventSecret: id => this.active() && this.auth.binding(id)?.kind === "event" ? this.auth.secret(id) : null,
      acceptEvent: async (id, event) => {
        const b = this.active() && this.auth.binding(id);
        if (!b || b.kind !== "event" || !channelText(event.text) || event.text.includes(this.auth.secret(id)!)) return "blocked";
        const itemId = this.eventTarget(b, event.eventId);
        if (!itemId) return "blocked";
        const { status } = await options.accept({ bindingId: id, bindingRevision: b.revision, eventKey: event.eventId,
          at: event.timestamp, itemId, text: event.text });
        return status === "accepted" || status === "duplicate" ? status : "blocked";
      },
      authenticateMcp: token => {
        const b = this.active() && this.auth.mcp(token);
        if (!b) return null;
        const caller = { clientId: b.id, agentIds: [b.agentId] };
        principals.set(caller, b);
        return caller;
      },
      callTool: async (caller, name, args) => {
        const b = principals.get(caller);
        if (!b || !this.current(b) || args.agentId !== b.agentId ||
          !(name === "agent_ask" ? channelText(args.text) : name === "agent_status" && args.text === undefined)) {
          return { text: "Request unavailable", isError: true };
        }
        const result = store.transaction(() => this.queue.request(b, args.requestId, args.text));
        if (name === "agent_ask" && !result.isError) this.wake();
        return result;
      },
      pairAlerts: code => this.active() ? this.notifications.redeem(code) : null,
      pollAlerts: (token, after) => this.active() ? this.notifications.poll(token, after) : null,
      revokeAlerts: token => this.active() && this.notifications.revoke(token),
    };
  }

  private active() {
    return this.started && !this.disposed && this.options.enabled();
  }

  private current(binding: AgentBinding) {
    return this.active() && this.auth.binding(binding.id)?.revision === binding.revision;
  }

  // The binding precedes its event grant, which precedes the item. Refuse
  // ambiguous grants and pin the first accepted item for the whole revision.
  // A retry may arrive after the original item was resolved.
  private eventTarget(binding: AgentBinding, eventId: string): string | null {
    const { db } = this.options.store;
    const source = canonical(["event", binding.id, binding.revision]);
    const duplicate = db.prepare("SELECT itemId FROM inbox WHERE source=? AND eventKey=?").get(source, eventId);
    if (duplicate) return String(duplicate.itemId);
    const prior = db.prepare("SELECT itemId FROM inbox WHERE source=? LIMIT 1").get(source);
    const resId = eventResourceId(binding);
    const condItems = db.prepare(`SELECT i.id FROM items i JOIN grants g ON g.id=json_extract(i.condition,'$.grantId')
      WHERE i.agentId=? AND i.state='active' AND g.agentId=i.agentId AND g.source='event' AND g.resourceId=? LIMIT 2`)
      .all(binding.agentId, resId);
    const triggerItems = db.prepare(`SELECT i.id FROM agent_job_triggers tr
      JOIN items i ON i.id=tr.itemId AND i.agentId=tr.agentId
      JOIN agent_job_access ja ON ja.itemId=i.id AND ja.agentId=i.agentId
      JOIN grants g ON g.id=ja.grantId AND g.agentId=i.agentId
      WHERE i.agentId=? AND i.state='active' AND tr.resourceId=? AND g.source='event' AND g.resourceId=?
        AND g.verb='read' AND g.effect='allow' AND g.revokedAt IS NULL LIMIT 2`)
      .all(binding.agentId, resId, resId);
    const allIds = [...new Set([...condItems, ...triggerItems].map((r) => String(r.id)))];
    return allIds.length === 1 && (!prior || allIds[0]! === prior.itemId) ? allIds[0]! : null;
  }

  pair(bindingId: string): string {
    if (!this.active()) throw new Error("Alerts unavailable");
    return this.notifications.pair(bindingId);
  }

  alerts(after: number) {
    return this.active() ? this.notifications.read(after) : { seq: after, items: [] };
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    // Reconcile an interrupted send even if only the store's recovery pass
    // has run. Its outcome cannot block the next request in this audience.
    this.options.store.db.exec(`UPDATE executions SET status='unknown' WHERE status='pending' AND id IN
      (SELECT executionId FROM outbox WHERE bindingId IS NOT NULL AND status='unknown')`);
    this.changed();
  }

  failedBindings(bindings: readonly AgentBinding[]): string[] {
    return bindings.filter(b => b.enabled && b.kind === "telegram" && this.failed.get(b.id) === b.revision).map(b => b.id);
  }

  /** A conflict can mean another owner or an existing webhook. Only an
   * explicit operator retry of the same live revision may restart polling. */
  reconnect(agentId: string, bindingId: string, revision: number): boolean {
    const binding = this.auth.binding(bindingId);
    if (!this.active() || !binding || binding.kind !== "telegram" || binding.agentId !== agentId ||
        binding.revision !== revision || this.failed.get(bindingId) !== revision || this.bots.has(bindingId)) return false;
    this.failed.delete(bindingId);
    this.poll(binding);
    return true;
  }

  changed(): void {
    if (!this.started || this.disposed) return;
    this.auth.sync();
    for (const [id, { binding, controller }] of this.bots) {
      if (this.current(binding)) continue;
      this.bots.delete(id);
      controller.abort();
    }
    for (const job of this.live.values()) if (!job.current()) job.controller.abort();
    if (!this.active()) return;
    for (const b of this.auth.bindings()) {
      if (b.kind === "telegram" && !this.bots.has(b.id) && this.failed.get(b.id) !== b.revision && validTelegramBinding(b)) this.poll(b);
    }
    this.wake();
  }

  private poll(binding: AgentBinding) {
    const { store } = this.options;
    const { id, accountId, recipientId } = binding;
    const controller = new AbortController();
    const isActive = () => !controller.signal.aborted && this.current(binding);
    const adapter = new TelegramChannel({ binding, token: this.auth.secret(id)!, isActive,
      loadOffset: () => Number(store.db.prepare("SELECT nextOffset FROM channel_offsets WHERE accountId=?").get(accountId)?.nextOffset ?? 0),
      commit: (update, nextOffset) => {
        if (!isActive()) throw new Error("Binding changed");
        store.transaction(() => {
          if (update && update.accountId === accountId && update.recipientId === recipientId) {
            const result = this.queue.request(binding, String(update.updateId), update.text);
            if (result.isError) activity(store.db, binding.agentId, this.options.now(), "channel:blocked");
          }
          store.db.prepare(`INSERT INTO channel_offsets(accountId,nextOffset) VALUES(?,?)
            ON CONFLICT(accountId) DO UPDATE SET nextOffset=max(nextOffset,excluded.nextOffset)`).run(accountId, nextOffset);
        });
        if (update) this.wake();
      },
      onReady: () => this.wake(),
    });
    this.bots.set(id, { adapter, binding, controller });
    const stopped = () => {
      if (this.bots.get(id)?.adapter !== adapter) return;
      this.bots.delete(id);
      if (!isActive()) return;
      this.failed.set(id, binding.revision);
      this.live.get(id)?.controller.abort();
      activity(store.db, binding.agentId, this.options.now(), "channel:unavailable");
      this.options.changed();
    };
    const task = adapter.start(controller.signal).then(stopped, stopped).finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }

  private wake() {
    if (!this.active()) return;
    for (const b of this.auth.bindings()) {
      if (this.live.has(b.id) || b.kind === "event") continue;
      const bot = this.bots.get(b.id)?.adapter;
      if (b.kind === "telegram" && !bot?.ready) continue;
      const job = this.queue.claim(b);
      if (!job) continue;
      if (job.kind === "busy") {
        this.retry ??= setTimeout(() => { this.retry = undefined; this.wake(); }, 1000);
        continue;
      }
      const controller = new AbortController();
      const current = () => !controller.signal.aborted && this.current(b) && (!bot || bot.ready) &&
        (job.kind === "send" || this.queue.current(b, job.run));
      this.live.set(b.id, { controller, current });
      const execute = async () => {
        if (job.kind === "send") {
          let outcome: DeliveryOutcome = "unknown";
          try {
            outcome = await bot!.deliver({ bindingId: b.id, revision: b.revision, recipientId: b.recipientId, text: job.text });
          } finally { this.queue.sent(b, job.id, job.deliveryId, outcome); }
        } else {
          const timer = setTimeout(() => controller.abort(), job.timeout);
          let reply: string | null = null;
          try {
            reply = await channelTurn(this.options.store, this.options.now, this.options.runtime, job.run,
              job.modelId, controller.signal, current, job.thinkingLevel);
          } finally {
            clearTimeout(timer);
            this.queue.finish(b, job.run, current() ? reply : null);
          }
        }
      };
      const task = execute().catch(() => {
        // No transport errors, raw input or generated content in diagnostics.
        // The journal, not a rejected promise, determines retry eligibility.
      }).finally(() => {
        this.tasks.delete(task);
        this.live.delete(b.id);
        if (!this.active()) return;
        this.options.changed();
        this.wake();
      });
      this.tasks.add(task);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.retry);
    for (const bot of this.bots.values()) bot.controller.abort();
    for (const job of this.live.values()) job.controller.abort();
    await Promise.allSettled(this.tasks);
  }
}

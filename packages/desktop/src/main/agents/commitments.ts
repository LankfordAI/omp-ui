import { randomUUID } from "node:crypto";
import { activity, canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { Actor, Command, Execution, ItemInput, Receipt } from "@omp-ui/core/agents/types";
import type { ToolIntent } from "@omp-ui/core/agents/tools";
import { Decisions, resumeDecision } from "./commitments-decisions";
import { parseCommitment } from "./commitments-parse";
import { checkContent, currentRun } from "./commitments-run";
import { planSchedule, scheduleBlock } from "./commitments-schedule";

export type { DecisionEffect } from "./commitments-decisions";

function acknowledge(item: ItemInput): string {
  const due = item.dueAt === null ? "" : ` for ${new Date(item.dueAt).toISOString()}`;
  return `Recorded${due}: “${item.quote || item.summary}”. Undo in Work queue.`;
}

const ask = "What should I check, for whom, and by when? Include the time zone and, if needed, the account, condition and permitted source. Nothing scheduled.";

// Proposal text contains both the subject and proposed action. Neither a new
// wall clock nor a differently ordered read of the same evidence is news.
function normalize(text: string): string {
  return text.normalize("NFKC").replace(/\b(?:\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?|\d{13})\b/gi, "")
    .trim().replace(/\s+/g, " ").toLowerCase();
}

export class Commitments extends Decisions {
  constructor(store: AgentStore, now: () => number, private readonly routinesEnabled: () => boolean = () => false) {
    super(store, now);
    // The tool receives no caller-supplied revision. Capture the owner's
    // ordering point, including across restart and same-millisecond edits.
    store.db.exec(`CREATE TABLE IF NOT EXISTS schedule_turns(
      executionId TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE, seq INTEGER NOT NULL) STRICT`);
  }

  submit(actor: Actor, cmd: Command): Receipt {
    const { store } = this;
    const { target, intent } = cmd;
    return store.transaction(() => {
      const now = this.now();
      const result = store.apply(actor, cmd, now);
      if (result.status !== "accepted" || !target) return result;
      if (intent.kind === "decide" && intent.verdict === "approve") resumeDecision(store, result.id, now);
      if (intent.kind === "manageItem" && intent.action === "assign") {
        const home = store.db.prepare("SELECT homeId FROM agents WHERE id=?").get(target.agentId)!;
        this.message(String(home.homeId), acknowledge(intent.value), now);
      }
      if (intent.kind !== "send") return result;
      // Only parse the authenticated turn, never a rendered prompt, context
      // chips, origin transcript, model quote, or the text of a retrieved note.
      const request = parseCommitment(intent.text, now);
      if (!request) {
        if (!intent.contextIds?.length && !intent.originSessionId) {
          store.db.prepare("INSERT INTO schedule_turns(executionId,seq) VALUES(?,?)").run(result.id, store.sequence());
        }
        return result;
      }
      const block = request !== "ask" && request.schedule ? scheduleBlock(store, target.agentId, this.routinesEnabled()) : null;
      let reason = block ? `${block}. Nothing scheduled.` : ask;
      let itemId = null;
      if (!block && request !== "ask" && (!request.condition || store.db.prepare(`SELECT 1 FROM grants g WHERE g.id=? AND g.agentId=?
        AND g.verb='read' AND g.effect='allow' AND g.recipientId IS NULL AND g.revokedAt IS NULL
        AND g.source IN ('project','vault','projectMemory','globalMemory','workspace','mcp','event') AND (g.expiresAt IS NULL OR g.expiresAt>?)
        AND NOT EXISTS(SELECT 1 FROM grants d WHERE d.agentId=g.agentId AND d.source=g.source AND d.resourceId=g.resourceId
          AND d.verb='read' AND d.effect='deny' AND d.revokedAt IS NULL AND (d.expiresAt IS NULL OR d.expiresAt>?))`)
        .get(request.condition.grantId, target.agentId, request.dueAt, now))) {
        const { schedule, ...value } = request;
        const assigned = store.apply(actor, { target, requestId: randomUUID(), expectedRevision: 0,
          intent: { kind: "manageItem", action: "assign", value } }, now);
        if (assigned.status !== "accepted" || !assigned.itemId) throw new Error("Could not record commitment");
        itemId = assigned.itemId;
        if (schedule) {
          const clock = store.apply(actor, { target, requestId: randomUUID(), expectedRevision: 0,
            intent: { kind: "manageSchedule", action: "upsert", itemId, value: schedule } }, now);
          if (clock.status !== "accepted") throw new Error("Could not schedule briefing");
        }
        reason = schedule ? `Scheduled: “${value.quote}”. Undo in Work queue.` : acknowledge(value);
      }
      // A deterministic reply completes this send without an additional model
      // turn. Persist the enriched receipt under the original request hash.
      const send = store.db.prepare(`UPDATE executions SET status='delivered' WHERE id=? AND status='prepared'
        RETURNING threadId`).get(result.id)!;
      this.message(String(send.threadId), reason, now, result.id, intent.originSessionId ?? null);
      const receipt = { ...result, itemId, reason };
      store.db.prepare("UPDATE inbox SET receipt=?,itemId=? WHERE source=? AND eventKey=?")
        .run(canonical(receipt), itemId, canonical(actor), cmd.requestId);
      return receipt;
    });
  }

  private message(threadId: string, text: string, now: number, id: string = randomUUID(), originSessionId: string | null = null): void {
    this.store.db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,originSessionId)
      SELECT ?,id,'system',?,?,epoch,? FROM threads WHERE id=?`).run(id, text, now, originSessionId, threadId);
  }

  invoke(run: Execution, intent: ToolIntent, sources: string[]): string {
    return this.store.transaction(() => {
      const { db } = this.store;
      const now = this.now();
      const scope = currentRun(this.store, run, now);
      const { agentId, threadId, epoch } = run;
      if (scope.audience !== "operator" || (run.kind === "worker" && intent.kind !== "report")) {
        throw new Error("Outside private audience");
      }
      checkContent([intent, sources]);
      const trusted = run.kind === "direct" && run.actor.kind === "operator" && run.id === run.rootId && !run.parentId &&
        scope.directMessage && sources.length === 0;
      switch (intent.kind) {
        case "draft": case "remember": case "proposeSkill": {
          const draft = intent.kind === "draft";
          if (!trusted || (!draft && !scope.learning)) throw new Error("Learning disabled or untrusted interaction");
          const kind = draft ? "draft" : intent.kind === "remember" ? "fact" : "skill";
          const existing = db.prepare("SELECT id FROM knowledge WHERE agentId=? AND kind=? AND text=?").get(agentId, kind, intent.text);
          if (existing) return `Already saved: ${existing.id}`;
          const id = randomUUID();
          const title = intent.text.trim().split(/\r?\n/, 1)[0]!.slice(0, 120);
          // Skills here are private text, not installed tools, grants or identity.
          db.prepare(`INSERT INTO knowledge(id,agentId,kind,title,text,revision,enabled,updatedAt) VALUES(?,?,?,?,?,1,?,?)`)
            .run(id, agentId, kind, title, intent.text, Number(!draft), now);
          activity(db, agentId, now, `knowledge:${kind}`);
          return `Saved private ${kind}: ${id}`;
        }
        case "suggest": return this.suggest(run, intent.text, sources, now);
        case "commitItem":
          // A genuine assignment was already recorded at submit. Quoting even
          // a real substring is not permission to turn it into active work.
          return this.suggest(run, intent.quote, sources, now);
        case "schedule": {
          if (!trusted || !scope.active) throw new Error("Operator review required");
          return planSchedule(this.store, run, intent, this.routinesEnabled(), now);
        }
        case "openTopic": {
          if (!trusted || !scope.active) throw new Error("Topic requires direct operator scope");
          const prior = db.prepare("SELECT threadId FROM executions WHERE parentId=? AND kind='topic'").get(run.id);
          if (prior) return `Topic already opened: ${prior.threadId}`;
          const topic = randomUUID();
          const title = intent.text.trim().split(/\r?\n/, 1)[0]!.slice(0, 120);
          db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,origin,epoch) VALUES(?,?,'topic',?,'operator',?,?)`)
            .run(topic, agentId, title, threadId, epoch);
          db.prepare(`INSERT INTO executions(id,agentId,threadId,epoch,rootId,parentId,kind,dueAt,actor,input,status)
            VALUES(?,?,?,?,?,?,'topic',?,?,?,'prepared')`)
            .run(randomUUID(), agentId, topic, epoch, run.rootId, run.id, now, canonical({ kind: "agent", id: agentId }), intent.text);
          this.message(threadId, `Opened topic: ${title} (${topic})`, now);
          activity(db, agentId, now, "topic:opened");
          return `Opened topic: ${topic}`;
        }
        case "report":
          // Only the coordinator delivers the final reply, once, to this origin.
          activity(db, agentId, now, "report:origin", run.itemId);
          return "Include the outcome in your final reply to the original audience.";
        default: throw new Error("Not an internal agent operation");
      }
    });
  }

  private suggest(run: Execution, text: string, sources: string[], now: number): string {
    if (Buffer.byteLength(text) > 4096) throw new Error("Suggestion exceeds summary limit");
    const { db } = this.store;
    const { agentId } = run;
    const evidence = [...new Set(sources.map(normalize).filter(Boolean))].sort();
    const topicHash = hash(normalize(text));
    const evidenceDigest = hash(canonical(evidence));
    // Respect active suppression keys (snoozed 24h / not_interested 7d / dismissed) matching topic or source evidence.
    const suppressed = db.prepare(`SELECT 1 FROM agent_suggestion_keys
      WHERE agentId=? AND (topicHash=? OR digest=?) AND (untilMs IS NULL OR untilMs>?) LIMIT 1`)
      .get(agentId, topicHash, evidenceDigest, now);
    if (suppressed) return "Suppressed by operator preference; no suggestion created.";
    // Enforce per-agent local calendar day cap at suggestion insertion (Helpful: 1/day, Proactive: 3/day) for discovery runs.
    if (run.kind === "discovery") {
      const aRow = db.prepare(`SELECT a.timeZone,coalesce(p.initiative, CASE WHEN a.discovery=1 THEN 'helpful' ELSE 'quiet' END) AS initiative
        FROM agents a LEFT JOIN agent_profiles p ON p.agentId=a.id WHERE a.id=?`).get(agentId);
      const tz = String(aRow?.timeZone || "UTC");
      const cap = aRow?.initiative === "proactive" ? 3 : 1;
      const todayLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
      const recent = db.prepare("SELECT updatedAt FROM items WHERE agentId=? AND kind='suggestion' AND updatedAt>?")
        .all(agentId, now - 48 * 60 * 60 * 1000);
      const createdToday = recent.filter((r) =>
        new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(Number(r.updatedAt)) === todayLocal,
      ).length;
      if (createdToday >= cap) return "Daily suggestion cap reached; no new suggestion created.";
    }
    const fingerprint = hash(canonical([agentId, normalize(text), evidenceDigest]));
    const id = randomUUID();
    const saved = db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,evidence,urgent,updatedAt,suggestionHash)
      VALUES(?,?,?,'suggestion',?,?,'suggested',?,0,?,?) ON CONFLICT(agentId,suggestionHash) DO NOTHING`)
      .run(id, agentId, canonical({ kind: "agent", id: agentId }), text, text, canonical(sources), now, fingerprint);
    if (!saved.changes) return "Already reviewed or pending; no work scheduled.";
    activity(db, agentId, now, "item:suggested", id);
    return `Suggested for operator review: ${id}. No work scheduled.`;
  }
}

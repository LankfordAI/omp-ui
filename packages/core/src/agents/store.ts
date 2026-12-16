import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { isValidTimeZone } from "../scheduled-prompt";
import { scanSecrets } from "../vault-secret-shapes";
import { activity, claim, enqueue, fence, reconcileStore } from "./store-execution";
import { readPage } from "./store-page";
import { accepted, blocked, canonical, conflict, hash, replay } from "./store-receipt";
import { atomic, openStore, VERSION as AGENT_SCHEMA_VERSION } from "./store-schema";
import { decide, manageItem, manageSchedule, resumeSchedules, type AgentRow } from "./store-work";
import { fenceAgentParticipants } from "./store-participation";
import {
  applyDeleteOutput,
  applyLanding,
  applyProfile,
  applyRecordHandoff,
  applyRemoveTemplate,
  applyRestoreSuggestions,
  applySaveOutput,
  applySaveTemplate,
  applySuppressSuggestion,
} from "./store-studio";
import type { Actor, AgentIntent, AgentPage, AgentQuery, AgentScheduleInput, AgentSettings, AgentState, Command, Execution, Receipt } from "./types";

export { AGENT_SCHEMA_VERSION, activity, enqueue, fence, accepted, blocked, canonical, conflict, hash, scanSecrets };
export interface PreparedRoutine {
  routineId: string;
  value?: AgentScheduleInput;
  review?: { digest: string; reason: string; sourceDigest: string };
}

const settings: Record<keyof AgentSettings, true> = {
  name: true, avatar: true, purpose: true, instructions: true, modelId: true, thinkingLevel: true, mode: true, learning: true, discovery: true,
  vacation: true, timeZone: true, frequencyMinutes: true, startHour: true, endHour: true, dailyMicroUsd: true,
  dailyCalls: true, dailyTokens: true, timeoutSeconds: true,
};

/** The home service authenticates the actor and validates command shapes and
 * external references before calling this synchronous, host-bound writer. */
export class AgentStore {
  readonly db: DatabaseSync;
  readonly hostId: string;
  private closed = false;

  constructor(options: { registryDir: string; hostId: string }) {
    this.hostId = options.hostId;
    this.db = openStore(options.registryDir, options.hostId);
  }

  close(): void {
    if (this.closed) return;
    try { this.db.exec("UPDATE owner SET machine=NULL,pid=NULL"); }
    finally { this.db.close(); this.closed = true; }
  }

  transaction<T>(fn: () => T): T {
    return atomic(this.db, fn);
  }

  sequence(): number {
    // Unlike max(seq), this high water mark survives activity retention.
    return Number(this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='activity'").get()?.seq ?? 0);
  }

  snapshot(actor: Actor, query: AgentQuery): AgentPage {
    return readPage(this.db, this.hostId, this.sequence(), actor, query);
  }

  claimDue(nowMs: number, limit: number): Execution[] {
    return this.transaction(() => claim(this.db, nowMs, limit));
  }

  reconcile(nowMs: number): void {
    this.transaction(() => reconcileStore(this.db, nowMs));
  }

  previous(actor: Actor, command: Command): Receipt | null {
    return replay(this.db, actor, command, hash(canonical(command)));
  }

  reject(actor: Actor, command: Command, nowMs: number, reason: string): Receipt {
    return this.record(actor, command, nowMs, hash(canonical(command)), () => blocked(command.requestId, 0, reason));
  }

  apply(actor: Actor, command: Command, nowMs: number, prepared?: PreparedRoutine): Receipt {
    const payload = canonical(command);
    const secret = scanSecrets(payload) || /\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(payload);
    return this.record(actor, command, nowMs, hash(payload), () => secret ? blocked(command.requestId, 0, "Use credential references only")
      : this.execute(actor, command, nowMs, prepared));
  }

  /** Inputs were reviewed outside SQLite. Only synchronous domain writes run here. */
  prepared(actor: Actor, command: Command, nowMs: number, write: () => Receipt): Receipt {
    if (actor.kind !== "operator") throw new Error("Authenticated operator required");
    return this.record(actor, command, nowMs, hash(canonical(command)), write);
  }

  private record(actor: Actor, command: Command, nowMs: number, digest: string, decideReceipt: () => Receipt): Receipt {
    return this.transaction(() => {
      const old = replay(this.db, actor, command, digest);
      if (old) return old;
      const receipt = decideReceipt();
      if (receipt.status === "accepted") {
        const intent = command.intent;
        const event = "action" in intent ? `${intent.kind}:${intent.action}` : intent.kind;
        const id = intent.kind === "create" ? receipt.id : command.target?.agentId ?? null;
        activity(this.db, id, nowMs, event, receipt.itemId);
      }
      this.db.prepare("INSERT INTO inbox(source,eventKey,hash,receipt,at,itemId) VALUES(?,?,?,?,?,?)")
        .run(canonical(actor), command.requestId, digest, JSON.stringify(receipt), nowMs, receipt.itemId);
      return receipt;
    });
  }

  private execute(actor: Actor, command: Command, now: number, prepared?: PreparedRoutine): Receipt {
    const { intent, target, expectedRevision: expected, requestId } = command;
    const db = this.db;
    if (actor.kind !== "operator") return blocked(requestId, 0, "Authenticated operator required");
    if (target && target.hostId !== this.hostId) return blocked(requestId, 0, "Wrong owner");
    if (intent.kind === "previewImport" || intent.kind === "confirmImport" || intent.kind === "promote" ||
        intent.kind === "configureConnection" || intent.kind === "prepareJob" || intent.kind === "job" ||
        intent.kind === "draftTemplate" || intent.kind === "consult" || intent.kind === "invite" ||
        intent.kind === "participant" || intent.kind === "exchange" || intent.kind === "humanTurn") {
      return blocked(requestId, 0, "Authenticated source preparation required");
    }
    if (intent.kind === "landing") {
      if (target) return blocked(requestId, 0, "Workspace command cannot target an agent");
      return applyLanding(db, actor, expected, intent.value, requestId);
    }
    if (intent.kind === "saveTemplate") {
      if (target) return blocked(requestId, 0, "Workspace command cannot target an agent");
      return applySaveTemplate(db, expected, intent, now, requestId);
    }
    if (intent.kind === "removeTemplate") {
      if (target) return blocked(requestId, 0, "Workspace command cannot target an agent");
      return applyRemoveTemplate(db, expected, intent, requestId);
    }
    if (intent.kind === "create" || intent.kind === "stopAll" || intent.kind === "setPrimary") {
      if (target) return blocked(requestId, 0, "Workspace command cannot target an agent");
      if (intent.kind === "setPrimary") {
        const revision = Number(db.prepare("SELECT revision FROM settings WHERE operator=?").get(actor.id)?.revision ?? 0);
        if (expected !== revision) return conflict(requestId, revision);
        const ref = intent.ref;
        if (ref?.hostId === this.hostId && !db.prepare("SELECT 1 FROM agents WHERE id=? AND state!='archived'").get(ref.agentId)) {
          return blocked(requestId, revision, "Primary unavailable");
        }
        db.prepare(`INSERT INTO settings(operator,primaryHostId,primaryAgentId,revision) VALUES(?,?,?,?)
          ON CONFLICT(operator) DO UPDATE SET primaryHostId=excluded.primaryHostId,primaryAgentId=excluded.primaryAgentId,
          revision=excluded.revision`).run(actor.id, ref?.hostId ?? null, ref?.agentId ?? null, revision + 1);
        return accepted(ref?.agentId ?? requestId, revision + 1);
      }
      if (expected !== 0) return conflict(requestId, 0);
      if (intent.kind === "stopAll") {
        for (const agent of db.prepare("SELECT id,state FROM agents").all()) {
          const id = String(agent.id);
          this.invalidate(id, now, agent.state === "archived" ? "archived" : "paused");
          activity(db, id, now, "stop");
        }
        return accepted(requestId, 0);
      }
      if (!isValidTimeZone(intent.timeZone)) return blocked(requestId, 0, "Invalid time zone");
      const id = randomUUID();
      const homeId = randomUUID();
      db.prepare(`INSERT INTO agents(id,hostId,homeId,updatedAt,name,avatar,purpose,modelId,thinkingLevel,timeZone) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(id, this.hostId, homeId, now, intent.name, intent.avatar, intent.purpose, intent.modelId, intent.thinkingLevel ?? null, intent.timeZone);
      db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'home','Home','operator',1)`).run(homeId, id);
      return accepted(id, 1);
    }
    if (!target) return blocked(requestId, 0, "Agent required");
    const id = target.agentId;
    const agent = db.prepare("SELECT id,revision,epoch,state,homeId FROM agents WHERE id=?").get(id) as AgentRow | undefined;
    if (!agent) return blocked(id, 0, "Agent not found");
    const { revision, state, epoch } = agent;
    if (state === "archived" && intent.kind !== "restore") return blocked(id, revision, "Archived");
    // Each independently editable object has its own optimistic lock.
    switch (intent.kind) {
      case "manageItem": return manageItem(db, actor, agent, intent, expected, now);
      case "manageSchedule": return manageSchedule(db, actor, agent, intent, expected, now, prepared);
      case "decide": return decide(db, agent, intent, expected, now);
      case "stopWorker": return blocked(id, revision, "Worker owner required");
      case "reconnectTelegram": return blocked(id, revision, "Channel owner required");
      case "manageBinding": return this.binding(agent, intent, expected, now);
      case "forget": case "editKnowledge": case "revert": return this.knowledge(agent, intent, expected, now);
      case "profile": return applyProfile(db, id, expected, intent, now);
      case "saveOutput": return applySaveOutput(db, id, intent, now, requestId);
      case "deleteOutput": return applyDeleteOutput(db, id, intent.outputId);
      case "suppressSuggestion": return applySuppressSuggestion(db, id, intent, now, requestId);
      case "restoreSuggestions": return applyRestoreSuggestions(db, id, requestId);
      case "recordHandoff": return applyRecordHandoff(db, id, intent, requestId);
      case "revoke": {
        const grant = db.prepare("SELECT revision,revokedAt FROM grants WHERE id=? AND agentId=?").get(intent.grantId, id);
        if (!grant) return blocked(intent.grantId, 0, "Grant not found");
        if (grant.revision !== expected) return conflict(intent.grantId, Number(grant.revision));
        if (grant.revokedAt !== null) return blocked(intent.grantId, expected, "Already revoked");
        db.prepare("UPDATE grants SET revokedAt=?,revision=revision+1 WHERE id=?").run(now, intent.grantId);
        this.invalidate(id, now, state);
        db.prepare(`UPDATE items SET state='blocked',nextCheck=NULL,revision=revision+1,updatedAt=?,result='Grant revoked'
          WHERE agentId=? AND json_extract(condition,'$.grantId')=? AND state IN ('active','paused')`).run(now, id, intent.grantId);
        return accepted(intent.grantId, expected + 1);
      }
    }
    if (expected !== revision) return conflict(id, revision);
    switch (intent.kind) {
      case "grant": {
        const grantId = randomUUID();
        const g = intent.grant;
        if (g.expiresAt !== null && g.expiresAt <= now) return blocked(id, revision, "Grant already expired");
        db.prepare(`INSERT INTO grants(id,agentId,actor,source,resourceId,verb,fields,effect,expiresAt,peer,recipientId)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(grantId, id, canonical(actor), g.source, g.resourceId, g.verb, canonical(g.fields),
            g.effect, g.expiresAt, g.peer ? canonical(g.peer) : null, g.recipientId ?? null);
        this.invalidate(id, now, state);
        return accepted(grantId, 1);
      }
      case "edit": {
        const entries = Object.entries(intent.patch);
        if (!entries.length || entries.some(([key]) => !Object.hasOwn(settings, key)) ||
          (intent.patch.timeZone !== undefined && !isValidTimeZone(intent.patch.timeZone))) return blocked(id, revision, "Invalid settings");
        const updates: Array<[string, SQLInputValue]> = entries.map(([key, value]) => [
          key,
          typeof value === "boolean" ? Number(value) : (value as SQLInputValue),
        ]);
        if (intent.patch.modelId === null && !Object.hasOwn(intent.patch, "thinkingLevel")) {
          updates.push(["thinkingLevel", null]);
        }
        const columns = updates.map(([key]) => `${key}=?`).join(",");
        db.prepare(`UPDATE agents SET ${columns} WHERE id=?`)
          .run(...updates.map(([, value]) => value), id);
        if (updates.some(([key]) => !["name", "avatar", "vacation"].includes(key))) this.invalidate(id, now, state);
        else db.prepare("UPDATE agents SET revision=revision+1,updatedAt=? WHERE id=?").run(now, id);
        break;
      }
      case "pause": case "resume": {
        const pause = intent.kind === "pause";
        if (state !== (pause ? "active" : "paused")) return blocked(id, revision, "Invalid state transition");
        if (pause) {
          fenceAgentParticipants(db, id, "agent-paused", now);
          fence(db, id, now, undefined, true);
        } else resumeSchedules(db, id, now);
        db.prepare("UPDATE agents SET state=?,revision=revision+1,updatedAt=? WHERE id=?").run(pause ? "paused" : "active", now, id);
        break;
      }
      case "archive": case "restore": case "stop": {
        if (intent.kind === "restore" && state !== "archived") return blocked(id, revision, "Not archived");
        this.invalidate(id, now, intent.kind === "archive" ? "archived" : "paused");
        if (intent.kind === "archive") db.prepare(`UPDATE settings SET primaryHostId=NULL,primaryAgentId=NULL,revision=revision+1
          WHERE primaryHostId=? AND primaryAgentId=?`).run(this.hostId, id);
        break;
      }
      case "send": case "startTopic": {
        const threadId = intent.kind === "startTopic" ? randomUUID() : intent.threadId ?? agent.homeId;
        if (intent.kind === "startTopic") {
          db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'topic',?,'operator',?)`)
            .run(threadId, id, intent.title, epoch);
        } else if (!db.prepare(`SELECT 1 FROM threads WHERE id=? AND agentId=? AND audience='operator'
          AND kind IN ('home','topic') AND epoch=?`).get(threadId, id, epoch)) return blocked(id, revision, "Thread unavailable");
        if (!intent.text) return accepted(threadId, revision);
        const messageId = randomUUID();
        const origin = intent.kind === "send" ? intent.originSessionId ?? null : null;
        db.prepare(`INSERT INTO messages(id,threadId,role,text,at,epoch,sources,originSessionId)
          VALUES(?,?,'operator',?,?,?,?,?)`).run(messageId, threadId, intent.text, now, epoch,
            canonical(intent.kind === "send" ? intent.contextIds ?? [] : []), origin);
        const executionId = enqueue(db, actor, id, epoch, threadId, intent.text, now, null, messageId, origin);
        return accepted(intent.kind === "startTopic" ? threadId : executionId, revision);
      }
    }
    return accepted(id, revision + 1);
  }

  private invalidate(id: string, now: number, state: AgentState): void {
    fenceAgentParticipants(this.db, id, state === "archived" ? "agent-archived" : "agent-changed", now);
    fence(this.db, id, now);
    this.db.prepare("UPDATE agents SET epoch=epoch+1,revision=revision+1,updatedAt=?,state=? WHERE id=?").run(now, state, id);
    this.db.prepare("UPDATE threads SET epoch=(SELECT epoch FROM agents WHERE id=?),lineageId=NULL WHERE agentId=?").run(id, id);
  }

  private knowledge(agent: AgentRow, intent: Extract<AgentIntent, { kind: "editKnowledge" | "forget" | "revert" }>,
    expected: number, now: number): Receipt {
    const db = this.db;
    const id = intent.id ?? randomUUID();
    const row = intent.id ? db.prepare("SELECT revision FROM knowledge WHERE id=? AND agentId=?").get(id, agent.id) : null;
    if (intent.id && !row) return blocked(id, 0, "Knowledge not found");
    const revision = Number(row?.revision ?? 0);
    if (revision !== expected) return conflict(id, revision);
    if (intent.kind === "forget") {
      db.prepare("DELETE FROM knowledge WHERE id=?").run(id);
    } else {
      const value = intent.kind === "editKnowledge" ? { kind: intent.knowledgeKind, title: intent.title, text: intent.text, enabled: Number(intent.enabled) }
        : db.prepare("SELECT kind,title,text,enabled FROM versions WHERE id=? AND agentId=? AND revision=?").get(id, agent.id, intent.version);
      if (!value) return blocked(id, revision, "Version unavailable");
      if (row) db.prepare("INSERT INTO versions SELECT * FROM knowledge WHERE id=?").run(id);
      db.prepare(`INSERT INTO knowledge(id,agentId,kind,title,text,revision,enabled,updatedAt) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,text=excluded.text,revision=excluded.revision,
        enabled=excluded.enabled,updatedAt=excluded.updatedAt`).run(id, agent.id, value.kind, value.title, value.text, revision + 1, value.enabled, now);
    }
    this.invalidate(agent.id, now, agent.state);
    return accepted(id, revision + 1);
  }

  private binding(agent: AgentRow, intent: Extract<AgentIntent, { kind: "manageBinding" }>, expected: number, now: number): Receipt {
    const { action, binding } = intent;
    const db = this.db;
    if (binding.agentId !== agent.id) return blocked(binding.id, 0, "Binding owner mismatch");
    const row = db.prepare("SELECT * FROM bindings WHERE agentId=? AND id=?").get(agent.id, binding.id);
    if (!row && action !== "connect") return blocked(binding.id, 0, "Binding not found");
    const revision = Number(row?.revision ?? 0);
    if (revision !== expected || binding.revision !== expected) return conflict(binding.id, revision);
    if (row && (row.revokedAt !== null || row.kind !== binding.kind || row.accountId !== binding.accountId ||
      row.recipientId !== binding.recipientId)) return blocked(binding.id, revision, "Binding revoked or destination changed");
    const id = row ? binding.id : randomUUID();
    const enabled = action === "connect" || (action === "rotate" && row?.enabled === 1);
    if (enabled && db.prepare(`SELECT 1 FROM bindings WHERE enabled=1 AND id!=? AND kind=? AND accountId=?
      AND (recipientId=? OR kind='telegram')`).get(id, binding.kind, binding.accountId, binding.recipientId)) {
      return blocked(id, revision, "Destination already bound");
    }
    db.prepare(`INSERT INTO bindings(id,agentId,kind,accountId,recipientId,enabled,revision,revokedAt) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision,revokedAt=excluded.revokedAt,secretRef=NULL`)
      .run(id, agent.id, binding.kind, binding.accountId, binding.recipientId, Number(enabled), revision + 1, action === "revoke" ? now : null);
    this.invalidate(agent.id, now, agent.state);
    return accepted(id, revision + 1);
  }
}

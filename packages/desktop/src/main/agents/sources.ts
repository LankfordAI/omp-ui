import { canonical, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentGrant, AgentResource } from "@omp-ui/core/agents/types";
import { check, MAX_TEXT, selections, type Selection } from "./sources-config";
import { readFile, readMemory, tracked } from "./sources-local";
import type { AgentConnectionHost } from "./connections";
import { readMcp } from "./sources-mcp";
export { eventResourceId } from "./sources-config";

interface Options {
  projects: () => readonly string[];
  env: NodeJS.ProcessEnv;
  store: AgentStore;
  connections?: AgentConnectionHost;
}

type EventSelection = Extract<Selection, { source: "event" }>;

/** The catalog is an upper bound, not a grant. Never project the host binding
 * into a resource, even in diagnostics. A missing selection is not empty text. */
export class AgentSources {
  constructor(private readonly options: Options) {
    options.store.db.exec(`CREATE TABLE IF NOT EXISTS source_events(
      resourceId TEXT PRIMARY KEY, text TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL) STRICT`);
  }

  private eventOwner(s: EventSelection) {
    return this.options.store.db.prepare(`SELECT agentId FROM bindings WHERE id=? AND kind='event' AND enabled=1
      AND revokedAt IS NULL AND accountId=? AND recipientId=? AND revision=?`)
      .get(s.bindingId, s.accountId, s.recipientId, s.revision)?.agentId;
  }

  list(): AgentResource[] {
    const resources: AgentResource[] = [];
    const seen = new Set<string>();
    for (const [id, s] of selections(this.options.env)) {
      if ("project" in s && !this.options.projects().includes(s.project)) continue;
      if (s.source === "event" && !this.eventOwner(s)) continue;
      resources.push({ id, label: s.label, source: s.source, fields: ["text"] });
      seen.add(id);
    }
    if (this.options.connections) {
      for (const res of this.options.connections.listResources()) {
        if (seen.has(res.id)) continue; // Reject ambiguous duplicate IDs
        resources.push(res);
        seen.add(res.id);
      }
    }
    return resources;
  }

  matchesProject(resourceId: string, projectCwd: string): boolean {
    const s = selections(this.options.env).get(resourceId);
    return s?.source === "project" && s.project === projectCwd && this.options.projects().includes(projectCwd);
  }

  private authority(g: AgentGrant, now: number): number {
    check(g.actor.kind === "operator" && g.verb === "read" && g.revokedAt === null && g.recipientId === undefined &&
      g.peer === undefined && g.fields.length === 1 && g.fields[0] === "text" && (g.effect === "allow" || g.effect === "prompt"));
    const { store } = this.options;
    const row = store.db.prepare(`SELECT a.epoch FROM grants g JOIN agents a ON g.agentId=a.id
      WHERE a.hostId=? AND a.state!='archived' AND g.id=? AND g.agentId=? AND g.revision=? AND g.actor=?
        AND g.source=? AND g.resourceId=? AND g.verb='read' AND g.effect=? AND g.fields='["text"]'
        AND g.peer IS NULL AND g.recipientId IS NULL AND g.revokedAt IS NULL
        AND g.expiresAt IS ? AND (g.expiresAt IS NULL OR g.expiresAt>?)
        AND NOT EXISTS (SELECT 1 FROM grants d WHERE d.agentId=a.id AND d.source=g.source AND d.resourceId=g.resourceId
          AND d.verb='read' AND d.effect='deny' AND d.recipientId IS NULL AND d.revokedAt IS NULL
          AND (d.expiresAt IS NULL OR d.expiresAt>?) AND (json_array_length(d.fields)=0 OR
            EXISTS (SELECT 1 FROM json_each(d.fields) WHERE value='text')))`)
      .get(store.hostId, g.id, g.agentId, g.revision, canonical(g.actor), g.source, g.resourceId, g.effect, g.expiresAt, now, now);
    check(typeof row?.epoch === "number");
    return row.epoch;
  }

  // Decisions.claimDecision has verified the canonical request digest. Consume
  // that exact claim once; subsequent checks require this same running effect.
  private approval(g: AgentGrant, epoch: number, id: string, now: number, consume: boolean): void {
    const { db } = this.options.store;
    const row = db.prepare(`SELECT d.parameters FROM effects f JOIN executions e ON e.id=f.executionId
      JOIN decisions d ON d.id=f.decisionId AND d.agentId=e.agentId AND d.itemId=e.itemId
      JOIN items i ON i.id=e.itemId AND i.agentId=e.agentId JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId
      WHERE f.id=? AND f.status=? AND e.agentId=? AND e.status='running' AND e.epoch=?
        AND (e.kind='check' OR (e.kind='direct' AND json_extract(e.actor,'$.kind')='operator'
          AND t.audience='operator' AND EXISTS (SELECT 1 FROM executions parent
            WHERE parent.id=e.parentId AND parent.agentId=e.agentId AND parent.threadId=e.threadId
              AND parent.kind='direct' AND parent.rootId=e.rootId AND parent.status='blocked'
              AND parent.epoch=e.epoch AND parent.actor=e.actor AND parent.input=e.input)))
        AND e.leaseUntil>? AND d.epoch=e.epoch AND d.actor=e.actor AND d.audience=t.audience AND t.epoch=e.epoch
        AND d.verdict='approve' AND d.expiresAt>? AND d.digest=f.digest AND d.resourceRevision=? AND d.evidence=?
        AND i.state='active' AND i.revision=json_extract(d.parameters,'$.itemRevision')
        AND e.id=json_extract(d.parameters,'$.continuationId') AND e.parentId=json_extract(d.parameters,'$.executionId')`)
      .get(id, consume ? "claimed" : "running", g.agentId, epoch, now, now, g.revision, canonical([g.id]));
    check(typeof row?.parameters === "string");
    const { effect } = JSON.parse(row.parameters);
    check(effect.resourceId === g.resourceId && effect.resourceRevision === g.revision &&
      canonical(effect.intent) === canonical({ kind: "lookup", grantId: g.id }) && canonical(effect.evidence) === canonical([g.id]) &&
      (effect.deadline === undefined || effect.deadline > now));
    if (consume) check(db.prepare("UPDATE effects SET status='running' WHERE id=? AND status='claimed'").run(id).changes === 1);
  }

  private event(resourceId: string) {
    const row = this.options.store.db.prepare(`SELECT text,digest,at FROM source_events WHERE resourceId=?
      AND length(CAST(text AS BLOB))<=? AND instr(text,char(0))=0`).get(resourceId, MAX_TEXT);
    check(typeof row?.text === "string" && typeof row.at === "number" && hash(row.text) === row.digest);
    return { text: row.text, at: row.at };
  }

  /** Only for a host-authorized lookup. Keep raw evidence for exact conditions;
   * the runtime wraps it with {untrusted:true, grantId} before model exposure. */
  async read(grant: AgentGrant, signal: AbortSignal, claimedEffectId?: string): Promise<{ text: string; digest: string; at: number }> {
    try {
      const g = structuredClone(grant);
      const { store, env, projects } = this.options;
      signal.throwIfAborted();
      const config = env.OMP_UI_AGENT_SOURCES;
      const s = selections(env).get(g.resourceId);
      const connRes = !s && this.options.connections
        ? this.options.connections.listResources().find((r) => r.id === g.resourceId && r.source === g.source)
        : undefined;
      check((s && s.source === g.source) || connRes);
      const credential = s?.source === "mcp" ? env[s.tokenEnv] : undefined;
      let epoch: number | undefined;
      const revalidate = () => {
        signal.throwIfAborted();
        if (s) {
          check(config === env.OMP_UI_AGENT_SOURCES && (s.source !== "mcp" || credential === env[s.tokenEnv]));
          if ("project" in s) check(projects().includes(s.project));
          if (s.source === "event") check(this.eventOwner(s) === g.agentId);
        }
        const now = Date.now();
        const current = this.authority(g, now);
        check(epoch === undefined || epoch === current);
        if (g.effect === "prompt") {
          check(claimedEffectId);
          this.approval(g, current, claimedEffectId, now, epoch === undefined);
        } else check(claimedEffectId === undefined);
        epoch = current;
      };
      if (g.effect === "prompt") store.transaction(revalidate);
      else revalidate();
      let result: { text: string; at: number };
      if (connRes) {
        result = await this.options.connections!.readResource(g.resourceId, signal);
      } else {
        switch (s!.source) {
          case "project":
            await tracked(s!.project, s!.path, signal);
            revalidate();
            result = readFile(s!.project, s!.path);
            break;
          case "vault": result = readFile(s!.root, s!.path); break;
          case "globalMemory": case "projectMemory": result = readMemory(s!); break;
          case "event": result = this.event(g.resourceId); break;
          case "mcp": result = await readMcp(s!, credential!, signal, revalidate); break;
        }
      }
      const { text, at } = result;
      check(Number.isSafeInteger(at) && at >= 0 && Buffer.byteLength(text) <= MAX_TEXT &&
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u0008\u000b\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(text) && !scanSecrets(text) &&
        !/\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text));
      revalidate();
      return { text, digest: hash(text), at };
    } catch {
      // Never leak paths, tool errors, credentials, URLs or raw SQL diagnostics.
      throw new Error("Source unavailable");
    }
  }

  /**
   * Execution-bound one-time read consent for a reviewed job trial.
   * Never creates a reusable grant. Rechecks explicit deny rules, agent state,
   * epoch, and host lifetime before and after I/O, and enforces the 32 KiB + secret bounds.
   */
  async readForTrial(
    agentId: string,
    resourceId: string,
    source: AgentResource["source"],
    signal: AbortSignal,
    isEnabled: () => boolean,
  ): Promise<{ text: string; digest: string; at: number }> {
    const { store, env, projects } = this.options;
    signal.throwIfAborted();
    check(isEnabled());
    const config = env.OMP_UI_AGENT_SOURCES;
    const s = selections(env).get(resourceId);
    const connRes = !s && this.options.connections
      ? this.options.connections.listResources().find((r) => r.id === resourceId && r.source === source)
      : undefined;
    check((s && s.source === source) || connRes);
    const credential = s?.source === "mcp" ? env[s.tokenEnv] : undefined;

    let epoch: number | undefined;
    const revalidate = () => {
      signal.throwIfAborted();
      check(isEnabled());
      if (s) {
        check(config === env.OMP_UI_AGENT_SOURCES && (s.source !== "mcp" || credential === env[s.tokenEnv]));
        if ("project" in s) check(projects().includes(s.project));
        if (s.source === "event") check(this.eventOwner(s) === agentId);
      }
      const now = Date.now();
      const agentRow = store.db.prepare("SELECT epoch,state FROM agents WHERE id=? AND hostId=?").get(agentId, store.hostId);
      check(agentRow && agentRow.state !== "archived");
      const curEpoch = Number(agentRow.epoch);
      check(epoch === undefined || epoch === curEpoch);
      const denied = store.db.prepare(`SELECT 1 FROM grants d WHERE d.agentId=? AND d.source=? AND d.resourceId=?
        AND d.verb='read' AND d.effect='deny' AND d.revokedAt IS NULL AND (d.expiresAt IS NULL OR d.expiresAt>?) LIMIT 1`)
        .get(agentId, source, resourceId, now);
      check(!denied);
      epoch = curEpoch;
    };
    revalidate();
    let result: { text: string; at: number };
    if (connRes) {
      result = await this.options.connections!.readResource(resourceId, signal);
    } else {
      switch (s!.source) {
        case "project":
          await tracked(s!.project, s!.path, signal);
          revalidate();
          result = readFile(s!.project, s!.path);
          break;
        case "vault": result = readFile(s!.root, s!.path); break;
        case "globalMemory": case "projectMemory": result = readMemory(s!); break;
        case "event": result = this.event(resourceId); break;
        case "mcp": result = await readMcp(s!, credential!, signal, revalidate); break;
      }
    }
    const { text, at } = result;
    check(Number.isSafeInteger(at) && at >= 0 && Buffer.byteLength(text) <= MAX_TEXT &&
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u0008\u000b\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(text) && !scanSecrets(text) &&
      !/\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text));
    revalidate();
    return { text, digest: hash(text), at };
  }
}

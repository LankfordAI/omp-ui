import { basename } from "node:path";
import { authorize, type ActionContext } from "@omp-ui/core/agents/policy";
import type { AgentStore } from "@omp-ui/core/agents/store";
import type { AgentGrant, AgentSummary, Execution } from "@omp-ui/core/agents/types";
import type { ToolIntent } from "@omp-ui/core/agents/tools";
import { AgentBudget } from "./budget";
import { KnownAgentFailure } from "./coordinator";
import type { ModelCatalog } from "./catalog";
import type { Commitments, DecisionEffect } from "./commitments";
import { probeAgentIsolation } from "./isolation";
import type { startModelBroker } from "./model-broker";
import { isResolvedModelCurrent, runAgentModelTurn } from "./model-turn";
import { nativeTurn } from "./native";
import { deriveProfile, parseInstallInputs, resolveTemplate } from "@omp-ui/core/agents/store-studio";
import { buildRestrictedInput, loadRestrictedScope } from "./restricted-input";
import type { AgentSources } from "./sources";

export interface AgentResult { reply: string; sources: string[]; verifiedTexts?: string[] }
export interface RuntimeOptions {
  store: AgentStore;
  registryDir: string;
  ompPath(): string | null;
  now(): number;
  enabled(): boolean;
  routinesEnabled(): boolean;
  permits(itemId: string): boolean;
  workerApproval?(execution: Execution, grant: AgentGrant, text: string): string;
  delegate?(execution: Execution, grant: AgentGrant, text: string, signal: AbortSignal, claim?: string): Promise<string>;
  sources: AgentSources;
  catalog: ModelCatalog;
  commitments: Commitments;
  probe?: typeof probeAgentIsolation;
  broker?: typeof startModelBroker;
  turn?: typeof nativeTurn;
}

/** A source is never a system instruction. Keep retrieved material out of
 * subsequent lineages unless the host obtains it under a new authorization. */
export function scopedInput(store: AgentStore, agent: AgentSummary, run: Execution, grants: AgentGrant[]): string {
  const db = store.db;
  const input = {
    task: run.input,
    identity: { name: agent.name, purpose: agent.purpose, instructions: agent.instructions },
    knowledge: [] as unknown[], commitments: [] as unknown[], history: [] as unknown[], sources: [] as unknown[],
  };
  let bytes = Buffer.byteLength(JSON.stringify(input), "utf8");
  if (bytes > 32768) throw new Error("Task and standing instructions exceed context limit");
  const append = (list: unknown[], row: unknown) => {
    const added = Buffer.byteLength(JSON.stringify(row), "utf8") + (list.length > 0 ? 1 : 0);
    if (bytes + added > 32768) return;
    list.push(row);
    bytes += added;
  };
  for (const grant of grants) {
    if (grant.effect !== "deny") append(input.sources, { grantId: grant.id, source: grant.source, verb: grant.verb, fields: grant.fields });
  }
  if (run.kind === "direct" && run.actor.kind === "operator") {
    const messages = db.prepare(`SELECT role,text FROM messages WHERE threadId=? AND epoch=? AND sources='[]'
      AND seq < (SELECT m.seq FROM executions e JOIN messages m ON m.id=e.messageId WHERE e.id=? AND m.threadId=?)
      AND role IN ('operator','agent') ORDER BY seq DESC LIMIT 20`).all(run.threadId, run.epoch, run.id, run.threadId);
    for (const row of messages) append(input.history, row);
    input.history.reverse();
  }
  for (const row of db.prepare(`SELECT kind,title,text FROM knowledge WHERE agentId=? AND enabled=1 AND kind!='draft'
    ORDER BY updatedAt DESC LIMIT 50`).all(agent.agentId)) append(input.knowledge, row);
  for (const row of db.prepare(`SELECT id,summary,dueAt FROM items WHERE agentId=? AND state='active'
    ORDER BY dueAt IS NULL,dueAt LIMIT 50`).all(agent.agentId)) append(input.commitments, row);
  return JSON.stringify(input);
}

export class AgentRuntime {
  private readonly budget: AgentBudget;
  constructor(private readonly options: RuntimeOptions) {
    this.budget = new AgentBudget(options.store, options.now);
  }

  private state(agentId: string) {
    const { store } = this.options;
    const page = store.snapshot({ kind: "operator", id: "operator" }, { page: "agent", ref: { hostId: store.hostId, agentId }, limit: 100 });
    // Truncation must not hide a denial. Read the remaining grant pages too.
    while (page.next !== null) {
      const more = store.snapshot({ kind: "operator", id: "operator" }, { page: "agent", ref: { hostId: store.hostId, agentId },
        limit: 100, cursor: page.next });
      page.grants.push(...more.grants);
      page.next = more.next;
    }
    return { owner: page.agents[0]!, grants: page.grants };
  }

  private current(run: Execution, signal: AbortSignal): boolean {
    if (!this.options.enabled() || signal.aborted) return false;
    const scope = loadRestrictedScope(this.options.store.db, run.id);
    if (scope && scope.expiresAt !== null && scope.expiresAt <= this.options.now()) return false;
    const row = this.options.store.db.prepare(`SELECT a.state,t.audience,e.leaseUntil,
      EXISTS(SELECT 1 FROM schedules s WHERE s.itemId=e.itemId) AS scheduled
      FROM executions e JOIN agents a ON a.id=e.agentId JOIN threads t ON t.id=e.threadId AND t.agentId=e.agentId
      WHERE e.id=? AND e.status='running' AND a.id=? AND t.id=? AND e.epoch=? AND t.epoch=e.epoch AND a.epoch=e.epoch`)
      .get(run.id, run.agentId, run.threadId, run.epoch);
    const activeRequired = run.kind !== "direct" || scope?.kind === "consult";
    return !!row && row.audience === "operator" && Number(row.leaseUntil) > this.options.now() &&
      (row.state === "active" || (!activeRequired && row.state === "paused")) &&
      (!row.scheduled || this.options.routinesEnabled()) && (!run.itemId || this.options.permits(run.itemId));
  }

  private permission(agentId: string, intent: ToolIntent, run?: Execution, borrowed = false, approval?: DecisionEffect) {
    const { owner, grants } = this.state(agentId);
    const grant = "grantId" in intent ? grants.find((g) => g.id === intent.grantId) : undefined;
    if (intent.kind === "startWorker" || intent.kind === "askPeer") {
      if (!run || !grant || !this.options.delegate || borrowed) throw new Error("Delegation unavailable");
      if (approval) {
        if (intent.kind !== "startWorker" || grant.effect !== "prompt" || !run.parentId) throw new Error("Not a worker continuation");
      } else {
        const direct = run.actor.kind === "operator" && run.kind === "direct";
        const assigned = run.kind === "check" && run.itemId && (run.actor.kind === "system" || run.actor.kind === "operator") &&
          (intent.kind === "startWorker" || grant.verb === "status");
        if (run.parentId || run.rootId !== run.id || (!direct && !assigned)) throw new Error("Delegation unavailable");
        if (assigned) {
          const item = this.options.store.db.prepare(`SELECT quote FROM items WHERE id=? AND agentId=?
            AND state='active' AND kind='assignment' AND json_extract(actor,'$.kind')='operator'`).get(run.itemId!, agentId);
          if (!item || !String(item.quote).split(/[^\p{L}\p{N}_-]+/u).includes(grant.id)) throw new Error("Grant not assigned");
        }
      }
    }
    const ctx: ActionContext = {
      owner, grants, actor: { kind: "agent", id: agentId }, target: owner, hostId: this.options.store.hostId,
      enabled: this.options.enabled(), now: this.options.now(), epoch: run?.epoch ?? owner.epoch,
      direct: run?.kind === "direct", discovery: run?.kind === "discovery",
      trustedInteraction: run?.actor.kind === "operator" && run.kind === "direct" && !borrowed,
      withinBudget: run !== undefined || owner.dailyMicroUsd > 0 || (owner.dailyCalls > 0 && owner.dailyTokens > 0),
      authorityCurrent: true, audienceAllowed: !grant?.recipientId, projectAllowed: true,
      sourceAllowed: !borrowed || ["lookup", "report", "suggest"].includes(intent.kind), initiatingMode: owner.mode,
      resource: grant && { ...grant, grantId: grant.id },
    };
    let effect: DecisionEffect | undefined;
    if (run && grant?.effect === "prompt") {
      effect = { intent, resourceId: grant.resourceId, resourceRevision: grant.revision, evidence: [grant.id],
        ...(grant.expiresAt !== null ? { deadline: grant.expiresAt } : {}) };
      if (intent.kind === "startWorker") {
        if (!this.options.workerApproval) throw new Error("No worker approval policy");
        effect.limits = this.options.workerApproval(run, grant, intent.text);
      }
      ctx.effectDigest = this.options.commitments.effectDigest(run, effect);
      if (approval) ctx.approvedDigest = this.options.commitments.effectDigest(run, approval);
    }
    const result = authorize(ctx, intent);
    if (result.kind === "approval" && run && effect && !approval) {
      this.options.commitments.createDecision(run, effect);
      throw new KnownAgentFailure("Waiting for operator decision");
    }
    if (result.kind !== "permit") throw new Error("Agent authority unavailable");
    return grant;
  }

  async read(agentId: string, grantId: string, signal: AbortSignal, run?: Execution) {
    signal.throwIfAborted();
    const intent = { kind: "lookup", grantId } as const;
    const grant = this.permission(agentId, intent, run);
    if (!grant) throw new Error("Source not granted");
    const epoch = this.options.store.db.prepare("SELECT epoch FROM agents WHERE id=?").get(agentId)?.epoch;
    const source = await this.options.sources.read(grant, signal);
    signal.throwIfAborted();
    if (epoch !== this.options.store.db.prepare("SELECT epoch FROM agents WHERE id=?").get(agentId)?.epoch ||
        this.permission(agentId, intent, run)?.revision !== grant.revision) throw new Error("Source authority changed");
    return source;
  }

  async run(execution: Execution, signal: AbortSignal): Promise<AgentResult> {
    const { catalog, store, registryDir, commitments } = this.options;
    const { agentId, threadId, epoch } = execution;
    const { owner, grants } = this.state(agentId);
    const model = catalog.available().find((item) => item.id === owner.modelId);
    const binding = catalog.resolve(owner.modelId);
    const ompPath = this.options.ompPath();
    if (!model || !binding || !ompPath || !this.current(execution, signal)) throw new KnownAgentFailure("Agent model unavailable");
    // Reconstruct a claimed one-shot from host state, never from another
    // model turn. Consume before I/O, return only to the original audience.
    const approval = commitments.continuation(execution);
    if (approval) {
      const grant = this.permission(agentId, approval.intent, execution, false, approval);
      if (!grant || (approval.intent.kind !== "lookup" && approval.intent.kind !== "startWorker")) throw new KnownAgentFailure("Unsupported effect");
      const claim = commitments.claimDecision(execution, approval);
      if (!claim || !this.current(execution, signal)) throw new KnownAgentFailure("Approval unavailable");
      try {
        if (approval.intent.kind === "startWorker") {
          const reply = await this.options.delegate!(execution, grant, approval.intent.text, signal, claim.id);
          if (!this.current(execution, signal) || !commitments.claimed(execution, claim.id)) throw new Error("Approval changed");
          this.permission(agentId, approval.intent, execution, false, approval);
          store.db.prepare("UPDATE effects SET status='recorded',resultRef=? WHERE id=? AND status='claimed'").run(execution.id, claim.id);
          return { reply, sources: [grant.id] };
        }
        const source = await this.options.sources.read(grant, signal, claim.id);
        if (!this.current(execution, signal) || !commitments.continuation(execution)) throw new Error("Approval changed");
        this.permission(agentId, approval.intent, execution, false, approval);
        store.db.prepare("UPDATE effects SET status='recorded',resultRef=? WHERE id=?").run(source.digest, claim.id);
        return { reply: source.text, sources: [grant.id] };
      } catch (error) {
        store.db.prepare("UPDATE effects SET status='unknown' WHERE id=? AND status IN ('running','claimed')").run(claim.id);
        throw error;
      }
    }
    const borrowed = new Map<string, string>();
    const verifiedTexts = new Map<string, string>();
    const suggestions: Array<Extract<ToolIntent, { kind: "suggest" }>> = [];
    const child = new AbortController();
    let delegated: Promise<string> | undefined;
    let delegatedId: string | undefined;
    const restricted = loadRestrictedScope(store.db, execution.id);
    const trialSourcesStillValid = (): boolean => {
      if (restricted?.kind !== "trial" || !Array.isArray(restricted.payload.snapshots)) return true;
      const liveIds = new Set(this.options.sources.list().map((r) => r.id));
      for (const snap of restricted.payload.snapshots as Array<{ resourceId?: string }>) {
        if (typeof snap.resourceId !== "string" || !liveIds.has(snap.resourceId)) return false;
        const denied = store.db.prepare(`SELECT 1 FROM grants WHERE agentId=? AND resourceId=? AND verb='read'
          AND effect='deny' AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?) LIMIT 1`)
          .get(agentId, snap.resourceId, this.options.now());
        if (denied) return false;
      }
      return true;
    };
    const participationStillValid = (): boolean => {
      if (!restricted || (restricted.kind !== "participation" && restricted.kind !== "consult")) return true;
      const at = this.options.now();
      // Recheck participant membership, revision, mode, lease, and expiry for both automatic reviews and participant-bound consults/Ask.
      const pid = typeof restricted.payload.participantId === "string" ? restricted.payload.participantId : null;
      if (pid) {
        const p = store.db.prepare("SELECT endedAt,mode,followNew,expiresAt,heartbeatAt,revision FROM agent_participants WHERE id=?").get(pid);
        if (!p || p.endedAt !== null || Number(p.expiresAt) <= at) return false;
        const expectedRev = typeof restricted.payload.participantRevision === "number" ? restricted.payload.participantRevision : null;
        if (expectedRev !== null && Number(p.revision) !== expectedRev) return false;
        if (restricted.kind === "participation") {
          if (p.mode === "requested" || p.followNew !== 1) return false;
          if (p.heartbeatAt !== null && Number(p.heartbeatAt) + 60_000 <= at) return false;
        }
      }
      // Recheck every execution-bound knowledge item is still enabled and unchanged at broker dispatch time.
      if (Array.isArray(restricted.payload.knowledge)) {
        for (const k of restricted.payload.knowledge as Array<{ id?: string; text?: string }>) {
          if (typeof k.id !== "string" || typeof k.text !== "string") continue;
          const row = store.db.prepare("SELECT text,enabled FROM knowledge WHERE id=? AND agentId=?").get(k.id, agentId);
          if (!row || row.enabled !== 1 || String(row.text) !== k.text) return false;
        }
      }
      return true;
    };
    const current = () => this.current(execution, signal) && this.options.ompPath() === ompPath &&
      isResolvedModelCurrent(catalog, owner.modelId, binding) &&
      trialSourcesStillValid() &&
      participationStillValid() &&
      [...borrowed.keys()].every((id) =>
        store.db.prepare(`SELECT 1 FROM grants WHERE id=? AND agentId=? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?)`)
          .get(id, agentId, this.options.now()));
    await (this.options.probe ?? probeAgentIsolation)(ompPath, signal);
    if (!current()) throw new Error("Agent admission changed");
    // Grants created exclusively for installed jobs (createdForJob=1) MUST NOT leak into normal Home/other runs.
    const jobOnlyGrantIds = new Set(
      store.db.prepare("SELECT DISTINCT grantId FROM agent_job_access WHERE agentId=? AND createdForJob=1")
        .all(agentId)
        .map((r) => String(r.grantId)),
    );
    // Installed template jobs ALWAYS restrict to their explicitly reviewed grants & selected skills —
    // even when that set is EMPTY (never fall back to all agent grants or ambient knowledge).
    const activeGrants = grants.filter((g) => g.revokedAt === null && (g.expiresAt === null || g.expiresAt > this.options.now()));
    const installRow = execution.itemId
      ? store.db.prepare("SELECT id,templateId,version,inputs FROM agent_installs WHERE agentId=? AND itemId=? AND stage='active' LIMIT 1")
          .get(agentId, execution.itemId)
      : undefined;
    const isInstalledJob = !!installRow;
    const jobGrantIds = isInstalledJob
      ? new Set(
          store.db.prepare("SELECT grantId FROM agent_job_access WHERE agentId=? AND itemId=?")
            .all(agentId, execution.itemId!)
            .map((r) => String(r.grantId)),
        )
      : null;
    const effectiveGrants = isInstalledJob
      ? activeGrants.filter((g) => jobGrantIds!.has(g.id))
      : activeGrants.filter((g) => !jobOnlyGrantIds.has(g.id));
    // Load ONLY the exact template-selected enabled skills matching reviewed template content (never an unrelated private skill sharing a title)
    const installedSkills: Array<{ kind: string; title: string; text: string }> = [];
    if (isInstalledJob && installRow) {
      const parsedInputs = parseInstallInputs(String(installRow.inputs));
      const resolvedTpl = resolveTemplate(store.db, String(installRow.templateId), Number(installRow.version));
      if (resolvedTpl && parsedInputs.skillIds.length > 0) {
        const wantedSkills = resolvedTpl.template.skills.filter((s) => parsedInputs.skillIds.includes(s.id));
        for (const skill of wantedSkills) {
          const row = store.db.prepare("SELECT kind,title,text FROM knowledge WHERE agentId=? AND kind='skill' AND title=? AND text=? AND enabled=1")
            .get(agentId, skill.title, skill.text);
          if (row) installedSkills.push({ kind: String(row.kind), title: String(row.title), text: String(row.text) });
        }
      }
    }
    const profile = deriveProfile(store.db, agentId, owner.name, owner.discovery);
    const input = restricted
      ? buildRestrictedInput(owner, execution, restricted, profile.style)
      : isInstalledJob
        ? JSON.stringify({
            task: execution.input,
            identity: { name: owner.name, purpose: owner.purpose, style: profile.style },
            sources: effectiveGrants.map((g) => ({ grantId: g.id, source: g.source, verb: g.verb, fields: g.fields })),
            knowledge: installedSkills,
            commitments: [],
            history: [],
          })
        : scopedInput(store, owner, execution, effectiveGrants);
    const maxCalls = restricted?.kind === "participation" ? 1 : restricted ? 2 : 4;
    const { budget } = this.budget.forExecution(execution, model);
    try {
      return await runAgentModelTurn({
        scope: { registryDir, agentId, threadId, epoch },
        ompPath,
        resolved: binding,
        thinkingLevel: owner.thinkingLevel ?? null,
        maxCalls,
        signal,
        authorize: current,
        budget,
        broker: this.options.broker,
        run: async ({ launch, ompBudget }) => {
          store.db.prepare("UPDATE threads SET lineageId=? WHERE id=? AND agentId=? AND epoch=?")
            .run(basename(launch.lineageDir), threadId, agentId, epoch);
          const reply = await (this.options.turn ?? nativeTurn)({
            ompPath,
            launch,
            signal,
            input,
            ompBudget,
            invoke: async (intent) => {
              // Deny ALL tools for restricted trials, template drafts, and session participation runs.
              if (restricted) throw new Error("Tools disabled for restricted execution");
              if (!current() || intent.kind === "editTrackedText" || intent.kind === "runApprovedTest") throw new Error("Outside agent scope");
              if (isInstalledJob && "grantId" in intent && !jobGrantIds!.has(intent.grantId)) {
                throw new Error("Grant outside job scope");
              }
              if (!isInstalledJob && "grantId" in intent && jobOnlyGrantIds.has(intent.grantId)) {
                throw new Error("Job-scoped grant cannot be used outside its job");
              }
              if (intent.kind === "lookup") {
                const result = await this.read(agentId, intent.grantId, signal, execution);
                if (!current()) throw new Error("Grant changed");
                if (borrowed.has(intent.grantId) && borrowed.get(intent.grantId) !== result.digest) throw new Error("Evidence changed");
                borrowed.set(intent.grantId, result.digest);
                verifiedTexts.set(intent.grantId, result.text);
                return JSON.stringify({ untrusted: true, grantId: intent.grantId, ...result });
              }
              const grant = this.permission(agentId, intent, execution, borrowed.size > 0 || !!delegated);
              if (intent.kind === "startWorker" || intent.kind === "askPeer") {
                if (!grant || delegated || !this.options.delegate) throw new Error("Delegation unavailable");
                delegatedId = grant.id;
                delegated = this.options.delegate(execution, grant, intent.text, AbortSignal.any([signal, child.signal]));
                const result = await delegated;
                if (!current()) throw new Error("Delegation expired");
                this.permission(agentId, intent, execution);
                return JSON.stringify({ untrusted: true, grantId: grant.id, result });
              }
              if (intent.kind === "suggest") {
                suggestions.push(intent);
                return "Proposed for review after evidence verification";
              }
              // grantId/digest. A slash, never a colon: `digits:token` reads as a bot credential shape.
              return commitments.invoke(execution, intent, [...borrowed].map(([id, digest]) => `${id}/${digest}`).concat(delegatedId ?? []));
            },
          });
          for (const [id, digest] of borrowed) {
            if ((await this.read(agentId, id, signal, execution)).digest !== digest) throw new Error("Evidence changed");
          }
          if (!current()) throw new Error("Agent authority changed");
          if (suggestions.length) {
            const evidence = [...borrowed].map(([id, digest]) => `${id}/${digest}`).concat(delegatedId ?? []);
            store.transaction(() => {
              for (const suggestion of suggestions) {
                this.permission(agentId, suggestion, execution, evidence.length > 0);
                commitments.invoke(execution, suggestion, evidence);
              }
            });
          }
          return {
            reply,
            sources: [...borrowed.keys()].concat(delegatedId ?? []),
            verifiedTexts: [...verifiedTexts.values()],
          };
        },
      });
    } finally {
      child.abort();
      await delegated?.catch(() => undefined);
    }
  }
}

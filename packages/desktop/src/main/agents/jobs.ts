import { randomUUID } from "node:crypto";
import { nextAgentRun } from "@omp-ui/core/agents/schedule";
import { canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import {
  applyActivateJob,
  applyDiscardOrRemoveJob,
  applyPrepareJob,
  enqueueRestrictedExecution,
  hasSecretPayload,
  parseInstallInputs,
  resolveTemplate,
} from "@omp-ui/core/agents/store-studio";
import { CAPABILITY_SOURCES, renderTemplateTask } from "@omp-ui/core/agents/templates";
import type {
  Actor,
  AgentModel,
  AgentResource,
  Command,
  JobReview,
  Receipt,
} from "@omp-ui/core/agents/types";
import { MAX_INPUT_TOKENS } from "./budget";
import type { ModelCatalog } from "./catalog";
import type { AgentSources } from "./sources";

const REVIEW_TTL_MS = 5 * 60 * 1000;

export interface JobManagerOptions {
  store: AgentStore;
  catalog: ModelCatalog;
  sources: AgentSources;
  routinesEnabled: () => boolean;
  enabled: () => boolean;
  now: () => number;
}

function reservationCost(model: AgentModel | null): { microUsd: number | null; tokens: number; priced: boolean } {
  if (!model) return { microUsd: null, tokens: MAX_INPUT_TOKENS, priced: false };
  const tokens = MAX_INPUT_TOKENS + model.maxTokens;
  if (model.inputMicroUsdPerMillion === null || model.outputMicroUsdPerMillion === null) {
    return { microUsd: null, tokens, priced: false };
  }
  const microUsd = Number(
    (BigInt(model.inputMicroUsdPerMillion) * BigInt(MAX_INPUT_TOKENS) +
      BigInt(model.outputMicroUsdPerMillion) * BigInt(model.maxTokens) +
      999_999n) / 1_000_000n,
  );
  return { microUsd, tokens, priced: true };
}

/**
 * Computes review digests, executes one-time read-only trials (without creating
 * reusable grants), activates jobs atomically, and queues restricted template drafts.
 */
interface CachedReview {
  digest: string;
  expiresAt: number;
  operatorId: string;
  installRevision: number;
  consumed: boolean;
  payload: string;
}

export class AgentJobs {
  /** Keyed by `${agentId}:${installId}:${digest}` with per-review random nonce so a concurrent review() never resets consumed=true on an active digest. */
  private readonly reviewCache = new Map<string, CachedReview>();

  constructor(private readonly options: JobManagerOptions) {}

  review(actor: Actor, agentId: string, installId: string): JobReview {
    const { store, catalog, sources, now } = this.options;
    const db = store.db;
    const at = now();
    const agent = db.prepare(`SELECT id,epoch,revision,modelId,thinkingLevel,timeZone,state,dailyMicroUsd,dailyCalls,dailyTokens
      FROM agents WHERE id=?`).get(agentId);
    if (!agent || agent.state === "archived") throw new Error("Agent unavailable");
    const install = db.prepare(`SELECT id,templateId,version,digest,inputs,stage,revision
      FROM agent_installs WHERE id=? AND agentId=?`).get(installId, agentId);
    if (!install) throw new Error("Job draft not found");
    const resolved = resolveTemplate(db, String(install.templateId), Number(install.version));
    if (!resolved) throw new Error("Template not found");
    const parsed = parseInstallInputs(String(install.inputs));
    const job = (parsed.jobKey ? resolved.template.jobs.find((j) => j.key === parsed.jobKey) : undefined) ?? resolved.template.jobs[0]!;
    const thinkingLevel = typeof agent.thinkingLevel === "string" ? agent.thinkingLevel : null;
    const model = catalog.available().find((m) => m.id === agent.modelId) ?? null;
    const allResources = sources.list();
    const selectedResources: AgentResource[] = [];
    const blockers: string[] = [];

    for (const rid of parsed.resourceIds) {
      const found = allResources.find((r) => r.id === rid);
      if (!found) blockers.push(`Resource ${rid.slice(0, 8)} is unavailable`);
      else {
        // Reject explicitly denied sources
        const denied = db.prepare(`SELECT 1 FROM grants WHERE agentId=? AND source=? AND resourceId=? AND verb='read'
          AND effect='deny' AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?) LIMIT 1`).get(agentId, found.source, found.id, at);
        if (denied) blockers.push(`Access to ${found.label} is explicitly denied`);
        else selectedResources.push(found);
      }
    }
    // Enforce ALL required dotted capability bindings (job.needs) against exact named capability (never broad family mismatch).
    for (const cap of job.needs) {
      const allowedKinds = CAPABILITY_SOURCES[cap];
      if (!allowedKinds) {
        blockers.push(`Unsupported required capability: ${cap}`);
        continue;
      }
      const satisfied = selectedResources.some((r) => {
        if (!allowedKinds.includes(r.source)) return false;
        // When a resource binds a specific named capability (workspace.activity, mcp.mail, etc.), it MUST match cap exactly!
        if (r.capability) return r.capability === cap;
        // Unlabeled workspace/mcp resources cannot satisfy a different specific capability
        if (r.source === "workspace" || r.source === "mcp") return false;
        return true;
      });
      if (!satisfied) {
        blockers.push(`Select an approved ${cap} source before running this job`);
      }
    }
    if (!model) blockers.push("Choose an available model and account before running");

    // Check required template inputs
    try {
      renderTemplateTask(job, parsed.inputs);
    } catch (err) {
      blockers.push(err instanceof Error ? err.message : "Fill required job inputs");
    }

    // Compute schedule next fire and Routines gate check
    let nextAt: number | null = null;
    if (parsed.schedule) {
      if (parsed.schedule.schedule.kind === "cron" && parsed.schedule.enabled && !this.options.routinesEnabled()) {
        blockers.push("Enable Routines to activate recurring schedules");
      }
      if (parsed.schedule.enabled) {
        nextAt = nextAgentRun(parsed.schedule.schedule, parsed.schedule.timeZone, at);
      }
    }

    // Real reservation bounds from AgentBudget constants (never flat demo amounts)
    const res = reservationCost(model);
    const dailyMicroUsd = Number(agent.dailyMicroUsd);
    const dailyCalls = Number(agent.dailyCalls);
    const dailyTokens = Number(agent.dailyTokens);
    if (parsed.schedule?.enabled) {
      if (res.priced && dailyMicroUsd <= 0) {
        blockers.push("Set a positive daily spending allowance in Settings for priced recurring jobs");
      }
      if (!res.priced && (dailyCalls <= 0 || dailyTokens <= 0)) {
        blockers.push("Set positive daily call and token caps in Settings for unpriced recurring jobs");
      }
    }

    // Grant diff
    const grantDiff: JobReview["grantDiff"] = selectedResources.map((r) => {
      const existing = db.prepare(`SELECT id FROM grants WHERE agentId=? AND source=? AND resourceId=? AND verb='read'
        AND effect='allow' AND revokedAt IS NULL AND recipientId IS NULL AND peer IS NULL`).get(agentId, r.source, r.id);
      return {
        action: existing ? "reuse" : "create",
        resourceId: r.id,
        label: r.label,
        source: r.source,
      };
    });

    // Skill diff
    const skillDiff: JobReview["skillDiff"] = parsed.skillIds
      .map((sid) => resolved.template.skills.find((s) => s.id === sid))
      .filter((s): s is NonNullable<typeof s> => !!s)
      .map((skill) => {
        const existing = db.prepare("SELECT text FROM knowledge WHERE agentId=? AND kind='skill' AND title=?")
          .get(agentId, skill.title);
        if (!existing) return { id: skill.id, title: skill.title, action: "add" as const };
        return {
          id: skill.id,
          title: skill.title,
          action: String(existing.text) === skill.text ? ("unchanged" as const) : ("conflict" as const),
        };
      });

    const expiresAt = at + REVIEW_TTL_MS;
    const digestPayload = canonical({
      operator: actor.id,
      hostId: store.hostId,
      agentId,
      epoch: Number(agent.epoch),
      agentRevision: Number(agent.revision),
      installId,
      installRevision: Number(install.revision),
      templateDigest: resolved.digest,
      inputs: parsed.inputs,
      resourceIds: parsed.resourceIds,
      skillIds: parsed.skillIds,
      schedule: parsed.schedule,
      modelId: model?.id ?? null,
      thinkingLevel,
      account: model?.account ?? null,
      inPrice: model?.inputMicroUsdPerMillion ?? null,
      outPrice: model?.outputMicroUsdPerMillion ?? null,
      dailyMicroUsd,
      dailyCalls,
      dailyTokens,
    });
    // Bind grant/resource revisions and capability requirements into the review digest
    const grantRevs = selectedResources.map((r) => {
      const g = db.prepare(`SELECT id,revision,effect FROM grants WHERE agentId=? AND source=? AND resourceId=?
        AND verb='read' AND revokedAt IS NULL ORDER BY id`).all(agentId, r.source, r.id);
      return { resourceId: r.id, source: r.source, grants: g };
    });
    const fullDigestPayload = canonical({
      base: digestPayload,
      grantRevs,
      requiredCaps: job.needs,
    });
    // Include a per-review unique nonce + expiresAt in the digest so each review produces a distinct single-use
    // approval token and a concurrent review() query can NEVER reset `consumed` on an in-flight approval.
    const reviewNonce = randomUUID();
    const digest = hash(canonical({ payload: fullDigestPayload, expiresAt, reviewNonce }));
    this.reviewCache.set(`${agentId}:${installId}:${digest}`, {
      digest,
      expiresAt,
      operatorId: actor.id,
      installRevision: Number(install.revision),
      consumed: false,
      payload: fullDigestPayload,
    });
    // Bound cache size by pruning expired entries
    if (this.reviewCache.size > 256) {
      for (const [k, v] of this.reviewCache) {
        if (v.expiresAt <= at) this.reviewCache.delete(k);
      }
    }

    return {
      installId,
      digest,
      expiresAt,
      account: model?.account ?? null,
      model,
      thinkingLevel,
      sourceLabels: selectedResources.map((r) => r.label),
      schedule: parsed.schedule,
      nextAt,
      limits: {
        dailyMicroUsd,
        dailyCalls,
        dailyTokens,
        reservationMicroUsd: res.microUsd,
        reservationTokens: res.tokens,
        priced: res.priced,
      },
      blockers,
      grantDiff,
      skillDiff,
    };
  }

  async submit(actor: Actor, command: Command): Promise<Receipt> {
    const { store, catalog, sources, now } = this.options;
    const { intent } = command;

    if (intent.kind === "prepareJob") {
      return store.prepared(actor, command, now(), () =>
        applyPrepareJob(store.db, store.hostId, command, intent, now(), (id, lvl) => catalog.validateSelection(id, lvl)),
      );
    }

    if (intent.kind === "draftTemplate") {
      if (hasSecretPayload(intent.goal)) {
        return store.reject(actor, command, now(), "Draft goal contains a secret-like payload");
      }
      const targetId = command.target?.agentId;
      if (!targetId) {
        return store.reject(actor, command, now(), "Select an active agent with an available model to draft a template");
      }
      const agent = store.db.prepare("SELECT id,state,epoch,homeId,modelId,revision FROM agents WHERE id=?").get(targetId);
      if (!agent || agent.state === "archived") return store.reject(actor, command, now(), "Agent unavailable");
      if (!catalog.resolve(agent.modelId ? String(agent.modelId) : null)) {
        return store.reject(actor, command, now(), "Selected model unavailable");
      }
      return store.prepared(actor, command, now(), () => {
        const execId = enqueueRestrictedExecution(
          store.db,
          actor,
          targetId,
          Number(agent.epoch),
          String(agent.homeId),
          intent.goal,
          "direct",
          "draftTemplate",
          { goal: intent.goal },
          now(),
          { expiresAt: now() + REVIEW_TTL_MS },
        );
        return { id: execId, revision: Number(agent.revision), status: "accepted", itemId: null, reason: null };
      });
    }

    if (intent.kind !== "job" || !command.target) {
      return store.reject(actor, command, now(), "Invalid job command");
    }

    const agentId = command.target.agentId;
    if (intent.action === "discard" || intent.action === "remove") {
      const action = intent.action;
      return store.prepared(actor, command, now(), () =>
        applyDiscardOrRemoveJob(store.db, agentId, intent.installId, command.expectedRevision, action, now()),
      );
    }

    // Require a non-expired, unconsumed cached review bound to the exact single-use digest, operator & install revision.
    // Atomically consume it BEFORE any async I/O so a second requestId cannot reuse the same approval.
    const cacheKey = `${agentId}:${intent.installId}:${intent.digest}`;
    const cached = this.reviewCache.get(cacheKey);
    const at = now();
    if (
      !cached ||
      cached.consumed ||
      cached.operatorId !== actor.id ||
      cached.digest !== intent.digest ||
      cached.expiresAt <= at
    ) {
      return { id: intent.installId, revision: command.expectedRevision, status: "conflict", itemId: null, reason: "Job review expired, already used, or missing; refresh review before continuing" };
    }
    // Consume immediately before any further checks or async I/O
    cached.consumed = true;
    const savedExpiry = cached.expiresAt;
    const savedPayload = cached.payload;

    const install = store.db.prepare("SELECT templateId,version,inputs,revision FROM agent_installs WHERE id=? AND agentId=?")
      .get(intent.installId, agentId);
    if (!install) return store.reject(actor, command, at, "Install not found");
    if (Number(install.revision) !== command.expectedRevision || Number(install.revision) !== cached.installRevision) {
      return { id: intent.installId, revision: Number(install.revision), status: "conflict", itemId: null, reason: "Job draft revision changed; review again" };
    }
    // Re-evaluate state payload (excluding nonce) to confirm nothing drifted since the review was issued.
    const freshReview = this.review(actor, agentId, intent.installId);
    const freshEntry = this.reviewCache.get(`${agentId}:${intent.installId}:${freshReview.digest}`);
    this.reviewCache.delete(`${agentId}:${intent.installId}:${freshReview.digest}`);
    if (!freshEntry || freshEntry.payload !== savedPayload) {
      return { id: intent.installId, revision: Number(install.revision), status: "conflict", itemId: null, reason: "Job review changed; review again" };
    }

    const parsed = parseInstallInputs(String(install.inputs));
    const resolved = resolveTemplate(store.db, String(install.templateId), Number(install.version));
    if (!resolved) return store.reject(actor, command, at, "Template not found");
    const job = (parsed.jobKey ? resolved.template.jobs.find((j) => j.key === parsed.jobKey) : undefined) ?? resolved.template.jobs[0]!;
    const allResources = sources.list();
    const chosenResources = parsed.resourceIds
      .map((rid) => allResources.find((r) => r.id === rid))
      .filter((r): r is AgentResource => !!r);
    if (chosenResources.length !== parsed.resourceIds.length) {
      return store.reject(actor, command, at, "Selected source is unavailable");
    }

    if (intent.action === "trial") {
      if (!freshReview.model) return store.reject(actor, command, at, "Choose an available model first");
      // Enforce required capability bindings and explicit denies on trials too (allow schedule/Routines blockers to stay activation-only).
      const trialBlockers = freshReview.blockers.filter((b) => !/Routines|daily spending allowance|daily call/i.test(b));
      if (trialBlockers.length > 0) {
        return store.reject(actor, command, at, trialBlockers[0]!);
      }
      let task: string;
      try { task = renderTemplateTask(job, parsed.inputs); } catch (err) {
        return store.reject(actor, command, at, err instanceof Error ? err.message : "Invalid inputs");
      }
      if (hasSecretPayload(task)) {
        return store.reject(actor, command, at, "Rendered job task contains a secret-like payload");
      }
      // Consume single execution-bound read consent for every selected resource (no reusable grant created).
      // Reject incomplete snapshots if any selected resource cannot be read or was denied.
      const snapshots: Array<{ resourceId: string; label: string; text: string; digest: string; at: number }> = [];
      for (const res of chosenResources) {
        try {
          const snap = await sources.readForTrial(
            agentId,
            res.id,
            res.source,
            AbortSignal.timeout(10_000),
            this.options.enabled,
          );
          snapshots.push({ resourceId: res.id, label: res.label, text: snap.text, digest: snap.digest, at: snap.at });
        } catch {
          if (!this.options.enabled()) {
            return { id: intent.installId, revision: Number(install.revision), status: "blocked", itemId: null, reason: "Agent owner disabled during trial read" };
          }
          return store.reject(actor, command, now(), `Could not read ${res.label} for trial`);
        }
      }
      // Recheck owner liveness, original expiry, review payload, and agent state after async I/O (NEVER write to closed DB).
      if (!this.options.enabled()) {
        return { id: intent.installId, revision: Number(install.revision), status: "blocked", itemId: null, reason: "Agent owner disabled" };
      }
      if (savedExpiry <= now()) {
        return { id: intent.installId, revision: Number(install.revision), status: "conflict", itemId: null, reason: "Job review expired during source read" };
      }
      const postReview = this.review(actor, agentId, intent.installId);
      const postEntry = this.reviewCache.get(`${agentId}:${intent.installId}:${postReview.digest}`);
      this.reviewCache.delete(`${agentId}:${intent.installId}:${postReview.digest}`);
      this.reviewCache.delete(cacheKey);
      if (!postEntry || postEntry.payload !== savedPayload) {
        return { id: intent.installId, revision: Number(install.revision), status: "conflict", itemId: null, reason: "Job review changed during source read" };
      }
      const agent = store.db.prepare("SELECT homeId,epoch,state FROM agents WHERE id=?").get(agentId);
      if (!agent || agent.state === "archived") return store.reject(actor, command, now(), "Agent unavailable");
      return store.prepared(actor, command, now(), () => {
        const execId = enqueueRestrictedExecution(
          store.db,
          actor,
          agentId,
          Number(agent.epoch),
          String(agent.homeId),
          task,
          "direct",
          "trial",
          {
            installId: intent.installId,
            templateId: resolved.template.id,
            snapshots,
            sourceRefs: snapshots.map((s) => `${s.resourceId}/${s.digest}`),
            sampleData: snapshots.length === 0 && parsed.resourceIds.length === 0,
          },
          now(),
          { installId: intent.installId, expiresAt: now() + REVIEW_TTL_MS },
        );
        return { id: execId, revision: Number(install.revision), status: "accepted", itemId: null, reason: null };
      });
    }

    // intent.action === "activate"
    if (freshReview.blockers.length > 0) {
      return store.reject(actor, command, at, freshReview.blockers[0]!);
    }
    this.reviewCache.delete(cacheKey);
    return store.prepared(actor, command, now(), () =>
      applyActivateJob(
        store.db,
        actor,
        agentId,
        intent.installId,
        command.expectedRevision,
        intent.digest,
        intent.digest,
        chosenResources.map((r) => ({ id: r.id, source: r.source, fields: r.fields })),
        freshReview.nextAt,
        now(),
      ),
    );
  }

  clearReviews(): void {
    this.reviewCache.clear();
  }
}

export function generateTempId(): string {
  return randomUUID();
}

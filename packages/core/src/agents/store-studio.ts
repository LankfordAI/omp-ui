import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isValidTimeZone } from "../scheduled-prompt";
import { scanSecrets } from "../vault-secret-shapes";
import { activity, enqueue, fence } from "./store-execution";
import { accepted, blocked, canonical, conflict, hash } from "./store-receipt";
import { BUNDLED_TEMPLATES } from "./template-catalog";
import {
  canonicalTemplateJson,
  defaultMarkForAgent,
  parseAgentTemplate,
  renderTemplateTask,
  type AgentTemplate,
} from "./templates";
import type {
  Actor,
  AgentProfile,
  AgentScheduleInput,
  Command,
  Receipt,
  SourceKind,
  StudioIntent,
} from "./types";

const MAX_PNG_BYTES = 96 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function hasSecretPayload(raw: string): boolean {
  return Boolean(scanSecrets(raw)) || /\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw);
}

/** Validate a decoded 128x128 single-frame PNG (<=96 KiB, valid signature, no APNG acTL chunk). */
export function validateAgentPng(base64: string): { bytes: Buffer; digest: string } {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 33 || bytes.length > MAX_PNG_BYTES) throw new Error("Image must be a PNG up to 96 KiB");
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Invalid PNG signature");
  // Parse IHDR chunk (must be first chunk after 8-byte signature)
  const ihdrLen = bytes.readUInt32BE(8);
  const ihdrType = bytes.subarray(12, 16).toString("ascii");
  if (ihdrLen !== 13 || ihdrType !== "IHDR") throw new Error("Invalid PNG header");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== 128 || height !== 128) throw new Error("Agent image must be 128x128 pixels");
  // Walk chunks to verify framing, reject animated PNG (acTL) and ensure IEND exists.
  let offset = 8;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    if (type === "acTL") throw new Error("Animated PNGs are not allowed");
    const next = offset + 12 + len;
    if (next > bytes.length) throw new Error("Truncated PNG chunk");
    if (type === "IEND") {
      sawIend = true;
      offset = next;
      break;
    }
    offset = next;
  }
  if (!sawIend || offset !== bytes.length) throw new Error("Malformed PNG framing");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { bytes, digest };
}

export function templateDigest(t: AgentTemplate): string {
  return hash(canonicalTemplateJson(t));
}

export function deriveProfile(
  db: DatabaseSync,
  agentId: string,
  name: string,
  discovery: boolean,
): AgentProfile {
  const row = db.prepare(
    `SELECT agentId,mark,accent,imageDigest,style,initiative,setupStage,pinned,quietUntil,revision
     FROM agent_profiles WHERE agentId=?`,
  ).get(agentId);
  if (row) {
    return {
      agentId: String(row.agentId),
      mark: row.mark as AgentProfile["mark"],
      accent: row.accent as AgentProfile["accent"],
      imageDigest: row.imageDigest ? String(row.imageDigest) : null,
      style: row.style as AgentProfile["style"],
      initiative: row.initiative as AgentProfile["initiative"],
      setupStage: row.setupStage as AgentProfile["setupStage"],
      pinned: row.pinned === 1,
      quietUntil: row.quietUntil !== null ? Number(row.quietUntil) : null,
      revision: Number(row.revision),
    };
  }
  const fallback = defaultMarkForAgent(agentId, name);
  return {
    agentId,
    mark: fallback.mark,
    accent: fallback.accent,
    imageDigest: null,
    style: "balanced",
    initiative: discovery ? "helpful" : "quiet",
    setupStage: "complete",
    pinned: false,
    quietUntil: null,
    revision: 0,
  };
}

export function resolveTemplate(db: DatabaseSync, templateId: string, version: number): { template: AgentTemplate; digest: string; origin: "bundled" | "local" | "community" } | null {
  const bundled = BUNDLED_TEMPLATES.find((t) => t.id === templateId && t.version === version);
  if (bundled) return { template: bundled, digest: templateDigest(bundled), origin: "bundled" };
  const row = db.prepare("SELECT manifest,digest,origin FROM agent_templates WHERE id=? AND version=?").get(templateId, version);
  if (!row) return null;
  const parsed = parseAgentTemplate(String(row.manifest));
  return { template: parsed, digest: String(row.digest), origin: row.origin as "local" | "community" };
}

export function applyProfile(
  db: DatabaseSync,
  agentId: string,
  expectedRevision: number,
  intent: Extract<StudioIntent, { kind: "profile" }>,
  now: number,
): Receipt {
  const agent = db.prepare("SELECT id,name,discovery,state FROM agents WHERE id=?").get(agentId);
  if (!agent) return blocked(agentId, 0, "Agent not found");
  if (agent.state === "archived") return blocked(agentId, 0, "Archived");
  const current = deriveProfile(db, agentId, String(agent.name), agent.discovery === 1);
  if (current.revision !== expectedRevision) return conflict(agentId, current.revision);

  let imageDigest = intent.patch.imageDigest !== undefined ? intent.patch.imageDigest : current.imageDigest;
  if (intent.pngBase64 !== undefined) {
    let validated: { bytes: Buffer; digest: string };
    try { validated = validateAgentPng(intent.pngBase64); } catch (err) {
      return blocked(agentId, current.revision, err instanceof Error ? err.message : "Invalid image");
    }
    db.prepare("INSERT OR IGNORE INTO agent_images(digest,png) VALUES(?,?)").run(validated.digest, validated.bytes);
    imageDigest = validated.digest;
  } else if (imageDigest !== null) {
    const exists = db.prepare("SELECT 1 FROM agent_images WHERE digest=?").get(imageDigest);
    if (!exists) return blocked(agentId, current.revision, "Image not found");
  }

  const next: AgentProfile = {
    agentId,
    mark: intent.patch.mark ?? current.mark,
    accent: intent.patch.accent ?? current.accent,
    imageDigest,
    style: intent.patch.style ?? current.style,
    initiative: intent.patch.initiative ?? current.initiative,
    setupStage: intent.patch.setupStage ?? current.setupStage,
    pinned: intent.patch.pinned ?? current.pinned,
    quietUntil: intent.patch.quietUntil !== undefined ? intent.patch.quietUntil : current.quietUntil,
    revision: current.revision + 1,
  };

  db.prepare(`INSERT INTO agent_profiles(agentId,mark,accent,imageDigest,style,initiative,setupStage,pinned,quietUntil,revision)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(agentId) DO UPDATE SET
      mark=excluded.mark,accent=excluded.accent,imageDigest=excluded.imageDigest,
      style=excluded.style,initiative=excluded.initiative,setupStage=excluded.setupStage,
      pinned=excluded.pinned,quietUntil=excluded.quietUntil,revision=excluded.revision`)
    .run(next.agentId, next.mark, next.accent, next.imageDigest, next.style, next.initiative,
      next.setupStage, Number(next.pinned), next.quietUntil, next.revision);

  // Sync initiative → discovery flag on agents without broadening access.
  if (intent.patch.initiative !== undefined) {
    const discovery = next.initiative === "quiet" ? 0 : 1;
    db.prepare("UPDATE agents SET discovery=?,updatedAt=? WHERE id=?").run(discovery, now, agentId);
  }
  return accepted(agentId, next.revision);
}

export function applyLanding(
  db: DatabaseSync,
  actor: Actor,
  expectedRevision: number,
  value: "resume" | "briefing",
  requestId: string,
): Receipt {
  const row = db.prepare("SELECT revision FROM agent_workspace WHERE operator=?").get(actor.id);
  const current = Number(row?.revision ?? 0);
  if (current !== expectedRevision) return conflict(requestId, current);
  const next = current + 1;
  db.prepare(`INSERT INTO agent_workspace(operator,landing,revision) VALUES(?,?,?)
    ON CONFLICT(operator) DO UPDATE SET landing=excluded.landing,revision=excluded.revision`)
    .run(actor.id, value, next);
  return accepted(requestId, next);
}

export function applySaveTemplate(
  db: DatabaseSync,
  expectedRevision: number,
  intent: Extract<StudioIntent, { kind: "saveTemplate" }>,
  now: number,
  requestId: string,
): Receipt {
  if (expectedRevision !== 0) return conflict(requestId, 0);
  let parsed: AgentTemplate;
  try { parsed = parseAgentTemplate(intent.manifest); } catch (err) {
    return blocked(requestId, 0, err instanceof Error ? err.message : "Invalid template");
  }
  const computed = templateDigest(parsed);
  if (computed !== intent.digest) return conflict(requestId, 0, "Template digest mismatch");
  if (BUNDLED_TEMPLATES.some((t) => t.id === parsed.id && t.version === parsed.version)) {
    return blocked(requestId, 0, "Cannot overwrite bundled template version");
  }
  const existing = db.prepare("SELECT digest FROM agent_templates WHERE id=? AND version=?").get(parsed.id, parsed.version);
  if (existing && String(existing.digest) !== computed) {
    return conflict(requestId, 0, "Template version already exists with different content; bump version");
  }
  const origin = intent.origin ?? "local";
  db.prepare(`INSERT OR IGNORE INTO agent_templates(id,version,digest,origin,manifest,createdAt)
    VALUES(?,?,?,?,?,?)`).run(parsed.id, parsed.version, computed, origin, canonicalTemplateJson(parsed), now);
  return accepted(`${parsed.id}@${parsed.version}`, parsed.version);
}

export function applyRemoveTemplate(
  db: DatabaseSync,
  expectedRevision: number,
  intent: Extract<StudioIntent, { kind: "removeTemplate" }>,
  requestId: string,
): Receipt {
  if (expectedRevision !== 0) return conflict(requestId, 0);
  if (BUNDLED_TEMPLATES.some((t) => t.id === intent.templateId && t.version === intent.version)) {
    return blocked(requestId, 0, "Bundled templates cannot be removed");
  }
  const deleted = db.prepare("DELETE FROM agent_templates WHERE id=? AND version=? AND origin!='bundled'")
    .run(intent.templateId, intent.version);
  if (!deleted.changes) return blocked(requestId, 0, "Template not found");
  return accepted(`${intent.templateId}@${intent.version}`, 0);
}

export function applyPrepareJob(
  db: DatabaseSync,
  hostId: string,
  command: Command,
  intent: Extract<StudioIntent, { kind: "prepareJob" }>,
  now: number,
  validateModel: (modelId: string | null, thinkingLevel: string | null) => string | null,
): Receipt {
  const resolved = resolveTemplate(db, intent.templateId, intent.version);
  if (!resolved) return blocked(command.requestId, 0, "Template not found");
  if (resolved.digest !== intent.digest) return conflict(command.requestId, 0, "Template version changed");
  const primaryJob = (intent.jobKey ? resolved.template.jobs.find((j) => j.key === intent.jobKey) : undefined) ?? resolved.template.jobs[0]!;
  if (intent.jobKey && !resolved.template.jobs.some((j) => j.key === intent.jobKey)) {
    return blocked(command.requestId, 0, "Selected job key not found in template");
  }
  // Validate inputs against declared fields (optional fields may be empty at draft stage,
  // but any provided choice/number must be valid and no secret material allowed).
  for (const field of primaryJob.inputs) {
    const raw = intent.inputs[field.key];
    if (raw === undefined || raw === "") continue;
    if (hasSecretPayload(raw)) return blocked(command.requestId, 0, "Use credential references only");
    if (field.kind === "choice" && field.choices && !field.choices.includes(raw)) {
      return blocked(command.requestId, 0, `Invalid choice for ${field.label}`);
    }
    if (field.kind === "number" && !Number.isFinite(Number(raw))) {
      return blocked(command.requestId, 0, `Invalid number for ${field.label}`);
    }
  }

  let agentId: string;
  if (intent.identity) {
    if (command.target !== null || command.expectedRevision !== 0 || intent.installId !== undefined) {
      return blocked(command.requestId, 0, "New specialist requires null target and revision 0");
    }
    if (!isValidTimeZone(intent.identity.timeZone)) return blocked(command.requestId, 0, "Invalid time zone");
    const thinkingLevel = intent.identity.thinkingLevel ?? null;
    const modelError = validateModel(intent.identity.modelId, thinkingLevel);
    if (modelError) {
      return blocked(command.requestId, 0, modelError);
    }
    agentId = randomUUID();
    const homeId = randomUUID();
    db.prepare(`INSERT INTO agents(id,hostId,homeId,updatedAt,name,avatar,purpose,modelId,thinkingLevel,timeZone)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(agentId, hostId, homeId, now, intent.identity.name, "", resolved.template.purpose,
        intent.identity.modelId, thinkingLevel, intent.identity.timeZone);
    db.prepare(`INSERT INTO threads(id,agentId,kind,title,audience,epoch) VALUES(?,?,'home','Home','operator',1)`)
      .run(homeId, agentId);
    db.prepare(`INSERT INTO agent_profiles(agentId,mark,accent,imageDigest,style,initiative,setupStage,pinned,quietUntil,revision)
      VALUES(?,?,?,NULL,?,'helpful','trial',0,NULL,1)`)
      .run(agentId, intent.identity.mark, intent.identity.accent,
        resolved.template.style === "concise" || resolved.template.style === "detailed" ? resolved.template.style : "balanced");
    activity(db, agentId, now, "create");
  } else {
    if (!command.target) return blocked(command.requestId, 0, "Agent required");
    agentId = command.target.agentId;
    const agent = db.prepare("SELECT id,revision,state FROM agents WHERE id=?").get(agentId);
    if (!agent) return blocked(agentId, 0, "Agent not found");
    if (agent.state === "archived") return blocked(agentId, Number(agent.revision), "Archived");
    if (!intent.installId && Number(agent.revision) !== command.expectedRevision) {
      return conflict(agentId, Number(agent.revision));
    }
  }

  const storedPayload = canonical({
    ...(intent.jobKey ? { jobKey: intent.jobKey } : { jobKey: primaryJob.key }),
    inputs: intent.inputs,
    resourceIds: intent.resourceIds,
    skillIds: intent.skillIds,
    schedule: intent.schedule ?? null,
  });

  if (intent.installId) {
    const existing = db.prepare("SELECT id,revision,stage FROM agent_installs WHERE id=? AND agentId=?")
      .get(intent.installId, agentId);
    if (!existing) return blocked(intent.installId, 0, "Install draft not found");
    if (Number(existing.revision) !== command.expectedRevision) {
      return conflict(intent.installId, Number(existing.revision));
    }
    if (existing.stage === "removed" || existing.stage === "discarded") {
      return blocked(intent.installId, Number(existing.revision), "Install already closed");
    }
    const nextRev = Number(existing.revision) + 1;
    db.prepare(`UPDATE agent_installs SET templateId=?,version=?,digest=?,inputs=?,revision=? WHERE id=? AND agentId=?`)
      .run(intent.templateId, intent.version, resolved.digest, storedPayload, nextRev, intent.installId, agentId);
    return accepted(intent.installId, nextRev, null);
  }

  const installId = randomUUID();
  db.prepare(`INSERT INTO agent_installs(id,agentId,templateId,version,digest,ownerLabel,inputs,stage,itemId,revision)
    VALUES(?,?,?,?,?,?,?,'draft',NULL,1)`)
    .run(installId, agentId, intent.templateId, intent.version, resolved.digest, resolved.template.name, storedPayload);
  // Return exact owning agentId in reason for newly created specialists so UI never guesses by name.
  return { id: installId, revision: 1, status: "accepted", itemId: null, reason: agentId };
}

export interface ParsedInstallInputs {
  jobKey?: string;
  inputs: Record<string, string>;
  resourceIds: string[];
  skillIds: string[];
  schedule: AgentScheduleInput | null;
}

export function parseInstallInputs(raw: string): ParsedInstallInputs {
  try {
    const parsed = JSON.parse(raw) as Partial<ParsedInstallInputs>;
    return {
      jobKey: typeof parsed.jobKey === "string" ? parsed.jobKey : undefined,
      inputs: parsed.inputs && typeof parsed.inputs === "object" ? parsed.inputs : {},
      resourceIds: Array.isArray(parsed.resourceIds) ? parsed.resourceIds.filter((s): s is string => typeof s === "string") : [],
      skillIds: Array.isArray(parsed.skillIds) ? parsed.skillIds.filter((s): s is string => typeof s === "string") : [],
      schedule: parsed.schedule ?? null,
    };
  } catch {
    return { inputs: {}, resourceIds: [], skillIds: [], schedule: null };
  }
}

export function applyActivateJob(
  db: DatabaseSync,
  actor: Actor,
  agentId: string,
  installId: string,
  expectedRevision: number,
  expectedDigest: string,
  computedDigest: string,
  resolvedResources: Array<{ id: string; source: SourceKind; fields: string[] }>,
  nextAt: number | null,
  now: number,
): Receipt {
  if (expectedDigest !== computedDigest) return conflict(installId, expectedRevision, "Job review expired or changed");
  const install = db.prepare(`SELECT id,templateId,version,digest,inputs,stage,itemId,revision
    FROM agent_installs WHERE id=? AND agentId=?`).get(installId, agentId);
  if (!install) return blocked(installId, 0, "Install draft not found");
  if (Number(install.revision) !== expectedRevision) return conflict(installId, Number(install.revision));
  if (install.stage === "active" || install.stage === "removed" || install.stage === "discarded") {
    return blocked(installId, Number(install.revision), `Install is already ${String(install.stage)}`);
  }
  const agent = db.prepare("SELECT id,state,epoch,timeZone FROM agents WHERE id=?").get(agentId);
  if (!agent || agent.state === "archived") return blocked(agentId, 0, "Agent unavailable");

  const resolved = resolveTemplate(db, String(install.templateId), Number(install.version));
  if (!resolved || resolved.digest !== String(install.digest)) return conflict(installId, Number(install.revision), "Template changed");
  const parsed = parseInstallInputs(String(install.inputs));
  const job = (parsed.jobKey ? resolved.template.jobs.find((j) => j.key === parsed.jobKey) : undefined) ?? resolved.template.jobs[0]!;
  let task: string;
  try { task = renderTemplateTask(job, parsed.inputs); } catch (err) {
    return blocked(installId, Number(install.revision), err instanceof Error ? err.message : "Invalid job inputs");
  }

  // 1. Activate only selected text skills without silently overwriting conflicting knowledge.
  // Do NOT pre-insert revision 1 into `versions` — `store.knowledge()` copies the prior row into
  // `versions` on the first edit, so pre-inserting would collide on PRIMARY KEY(id, revision).
  for (const skillId of parsed.skillIds) {
    const skill = resolved.template.skills.find((s) => s.id === skillId);
    if (!skill) continue;
    const existing = db.prepare("SELECT id,text FROM knowledge WHERE agentId=? AND kind='skill' AND title=?")
      .get(agentId, skill.title);
    if (existing) continue;
    const kid = randomUUID();
    db.prepare(`INSERT INTO knowledge(id,agentId,kind,title,text,revision,enabled,updatedAt)
      VALUES(?,?,'skill',?,?,1,1,?)`).run(kid, agentId, skill.title, skill.text, now);
  }

  // 2. Create or reuse scoped grants, and record ownership in agent_job_access
  const itemId = randomUUID();
  const grantLinks: Array<{ grantId: string; createdForJob: boolean }> = [];
  for (const res of resolvedResources) {
    const existingGrant = db.prepare(`SELECT id FROM grants WHERE agentId=? AND source=? AND resourceId=? AND verb='read'
      AND effect='allow' AND revokedAt IS NULL AND recipientId IS NULL AND peer IS NULL`)
      .get(agentId, res.source, res.id);
    if (existingGrant) {
      grantLinks.push({ grantId: String(existingGrant.id), createdForJob: false });
    } else {
      const gid = randomUUID();
      db.prepare(`INSERT INTO grants(id,agentId,actor,source,resourceId,verb,fields,effect,expiresAt,peer,recipientId,revision)
        VALUES(?,?,?,?,?,'read',?,'allow',NULL,NULL,NULL,1)`)
        .run(gid, agentId, canonical(actor), res.source, res.id, JSON.stringify(res.fields.length ? res.fields : ["text"]));
      grantLinks.push({ grantId: gid, createdForJob: true });
    }
  }

  // 3. Create item in existing items table
  db.prepare(`INSERT INTO items(id,agentId,actor,kind,summary,quote,state,revision,evidence,condition,dueAt,nextCheck,urgent,result,updatedAt)
    VALUES(?,?,?,'responsibility',?,?,'active',1,'[]',NULL,NULL,?,0,NULL,?)`)
    .run(itemId, agentId, canonical(actor), job.title, task, parsed.schedule ? null : nextAt, now);

  // 4. Link job access
  for (const link of grantLinks) {
    db.prepare(`INSERT INTO agent_job_access(agentId,itemId,grantId,createdForJob) VALUES(?,?,?,?)`)
      .run(agentId, itemId, link.grantId, Number(link.createdForJob));
  }

  // 5. Optional schedule (uses existing schedules table; starts disabled unless explicitly enabled)
  if (parsed.schedule) {
    const schedId = randomUUID();
    db.prepare(`INSERT INTO schedules(id,agentId,itemId,kind,schedule,timeZone,enabled,locked,revision,nextAt,routineId,routineDigest)
      VALUES(?,?,?,'agent',?,?,?, ?,1,?,NULL,NULL)`)
      .run(schedId, agentId, itemId, canonical(parsed.schedule.schedule), parsed.schedule.timeZone,
        Number(parsed.schedule.enabled), Number(parsed.schedule.locked), parsed.schedule.enabled ? nextAt : null);
  }

  // 6. Optional event trigger record — choose the verified event-source resource independent of selection order
  // (never pick an optional vault/project note if selected before the event source).
  if (job.trigger === "event" || job.trigger === "beforeEvent") {
    const triggerRes = resolvedResources.find((r) => r.source === "event");
    if (triggerRes) {
      db.prepare(`INSERT INTO agent_job_triggers(itemId,agentId,kind,resourceId,sourceRevision,lastEventKey,nextAt,revision)
        VALUES(?,?,?,?,1,NULL,?,1)`)
        .run(itemId, agentId, job.trigger, triggerRes.id, nextAt);
    }
  }

  // 7. Update install row
  const nextRev = Number(install.revision) + 1;
  db.prepare("UPDATE agent_installs SET stage='active',itemId=?,revision=? WHERE id=? AND agentId=?")
    .run(itemId, nextRev, installId, agentId);
  activity(db, agentId, now, "job:activate", itemId);
  return accepted(installId, nextRev, itemId);
}

export function applyDiscardOrRemoveJob(
  db: DatabaseSync,
  agentId: string,
  installId: string,
  expectedRevision: number,
  action: "discard" | "remove",
  now: number,
): Receipt {
  const install = db.prepare("SELECT id,stage,itemId,revision FROM agent_installs WHERE id=? AND agentId=?")
    .get(installId, agentId);
  if (!install) return blocked(installId, 0, "Install not found");
  if (Number(install.revision) !== expectedRevision) return conflict(installId, Number(install.revision));
  const itemId = install.itemId ? String(install.itemId) : null;
  if (action === "discard" && install.stage === "active") {
    return blocked(installId, Number(install.revision), "Active job must be removed, not discarded");
  }
  if (action === "remove" && itemId) {
    fence(db, agentId, now, itemId);
    db.prepare("UPDATE schedules SET enabled=0,nextAt=NULL,revision=revision+1 WHERE itemId=? AND agentId=?")
      .run(itemId, agentId);
    db.prepare("UPDATE items SET state='dismissed',nextCheck=NULL,updatedAt=?,revision=revision+1 WHERE id=? AND agentId=?")
      .run(now, itemId, agentId);
    db.prepare("DELETE FROM agent_job_triggers WHERE itemId=? AND agentId=?").run(itemId, agentId);
    // Last-consumer cleanup with ownership transfer: if the job being removed created the grant
    // (createdForJob=1) and another active job still references it, transfer createdForJob=1 to the
    // remaining active consumer before deleting this row so BOTH removal orders revoke on last removal.
    const referencedGrants = db.prepare("SELECT grantId,createdForJob FROM agent_job_access WHERE agentId=? AND itemId=?")
      .all(agentId, itemId);
    for (const ref of referencedGrants) {
      const grantId = String(ref.grantId);
      const createdForAnyJob = Number(ref.createdForJob) === 1 || !!db.prepare(
        "SELECT 1 FROM agent_job_access WHERE agentId=? AND grantId=? AND createdForJob=1 LIMIT 1",
      ).get(agentId, grantId);
      if (!createdForAnyJob) continue;
      const otherActiveConsumer = db.prepare(`SELECT other.itemId FROM agent_job_access other JOIN items i ON i.id=other.itemId
        WHERE other.agentId=? AND other.grantId=? AND other.itemId!=?
          AND i.state NOT IN ('dismissed','resolved') LIMIT 1`).get(agentId, grantId, itemId);
      if (otherActiveConsumer) {
        // Transfer createdForJob=1 ownership to remaining consumer so deleting this row doesn't lose provenance
        db.prepare("UPDATE agent_job_access SET createdForJob=1 WHERE agentId=? AND itemId=? AND grantId=?")
          .run(agentId, String(otherActiveConsumer.itemId), grantId);
      } else {
        db.prepare("UPDATE grants SET revokedAt=?,revision=revision+1 WHERE id=? AND agentId=? AND revokedAt IS NULL")
          .run(now, grantId, agentId);
      }
    }
    db.prepare("DELETE FROM agent_job_access WHERE agentId=? AND itemId=?").run(agentId, itemId);
  }
  const nextRev = Number(install.revision) + 1;
  db.prepare("UPDATE agent_installs SET stage=?,revision=? WHERE id=? AND agentId=?")
    .run(action === "discard" ? "discarded" : "removed", nextRev, installId, agentId);
  return accepted(installId, nextRev, itemId);
}

export function applySaveOutput(
  db: DatabaseSync,
  agentId: string,
  intent: Extract<StudioIntent, { kind: "saveOutput" }>,
  now: number,
  requestId: string,
): Receipt {
  const msg = db.prepare(`SELECT m.id,m.threadId,m.text,m.sources,m.role
    FROM messages m JOIN threads t ON t.id=m.threadId
    WHERE m.id=? AND t.agentId=? AND t.audience='operator'`).get(intent.messageId, agentId);
  if (!msg) return blocked(requestId, 0, "Message not found");
  const body = String(msg.text);
  if (Buffer.byteLength(body, "utf8") > MAX_OUTPUT_BYTES) {
    return blocked(requestId, 0, "Output exceeds 256 KiB limit");
  }
  // Associate ONLY the exact execution that produced this message:
  // 1) outbox.id === message.id (normal delivered agent replies)
  // 2) executions.id === message.id (topic/trial direct messages where message.id = execution.id)
  // 3) executions.messageId === message.id (operator message's own execution)
  const exactExec = db.prepare(`SELECT e.id,e.itemId FROM outbox o JOIN executions e ON e.id=o.executionId
    WHERE o.id=? AND e.agentId=?
    UNION SELECT id,itemId FROM executions WHERE (id=? OR messageId=?) AND agentId=?
    LIMIT 1`).get(intent.messageId, agentId, intent.messageId, intent.messageId, agentId);
  if (!exactExec) return blocked(requestId, 0, "Exact execution provenance not found for this message");
  const outputId = randomUUID();
  const executionId = String(exactExec.id);
  const itemId = exactExec.itemId ? String(exactExec.itemId) : null;
  db.prepare(`INSERT INTO agent_outputs(id,agentId,executionId,threadId,itemId,kind,title,body,sources,at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(executionId,kind) DO UPDATE SET title=excluded.title,body=excluded.body,at=excluded.at`)
    .run(outputId, agentId, executionId, String(msg.threadId), itemId, intent.format, intent.title, body, String(msg.sources), now);
  const saved = db.prepare("SELECT id FROM agent_outputs WHERE executionId=? AND kind=?").get(executionId, intent.format);
  return accepted(String(saved?.id ?? outputId), 1, itemId);
}

export function applyDeleteOutput(
  db: DatabaseSync,
  agentId: string,
  outputId: string,
): Receipt {
  const del = db.prepare("DELETE FROM agent_outputs WHERE id=? AND agentId=?").run(outputId, agentId);
  if (!del.changes) return blocked(outputId, 0, "Output not found");
  return accepted(outputId, 0);
}

export function applySuppressSuggestion(
  db: DatabaseSync,
  agentId: string,
  intent: Extract<StudioIntent, { kind: "suppressSuggestion" }>,
  now: number,
  requestId: string,
): Receipt {
  // Snooze ("Not now") suppresses for 7 days then resurfaces; "Not interested" suppresses until explicitly restored.
  const untilMs = intent.decision === "snoozed" ? now + 7 * 24 * 60 * 60 * 1000 : null;
  db.prepare(`INSERT INTO agent_suggestion_keys(agentId,sourceId,digest,topicHash,decision,untilMs)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(agentId,sourceId,digest,topicHash) DO UPDATE SET decision=excluded.decision,untilMs=excluded.untilMs`)
    .run(agentId, intent.sourceId, intent.digest, intent.topicHash, intent.decision, untilMs);
  return accepted(requestId, 1);
}

export function applyRestoreSuggestions(
  db: DatabaseSync,
  agentId: string,
  requestId: string,
): Receipt {
  db.prepare("DELETE FROM agent_suggestion_keys WHERE agentId=? AND decision='not_interested'").run(agentId);
  return accepted(requestId, 1);
}

export function applyRecordHandoff(
  db: DatabaseSync,
  agentId: string,
  intent: Extract<StudioIntent, { kind: "recordHandoff" }>,
  requestId: string,
): Receipt {
  const item = db.prepare("SELECT id FROM items WHERE id=? AND agentId=?").get(intent.itemId, agentId);
  if (!item) return blocked(requestId, 0, "Item not found");
  db.prepare(`INSERT INTO agent_handoffs(agentId,itemId,hostId,tabId,sessionId,status)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(itemId,hostId,tabId) DO UPDATE SET sessionId=excluded.sessionId,status=excluded.status`)
    .run(agentId, intent.itemId, intent.hostId, intent.tabId, intent.sessionId, intent.status);
  return accepted(intent.tabId, 1, intent.itemId);
}

export function enqueueRestrictedExecution(
  db: DatabaseSync,
  actor: Actor,
  agentId: string,
  epoch: number,
  threadId: string,
  input: string,
  kind: "direct" | "participation",
  scopeKind: "trial" | "consult" | "participation" | "draftTemplate" | "summary",
  scopePayload: Record<string, unknown>,
  now: number,
  options?: { sessionId?: string | null; installId?: string | null; expiresAt?: number | null },
): string {
  const execId = enqueue(db, actor, agentId, epoch, threadId, input, now, null, null, options?.sessionId ?? null);
  if (kind !== "direct") {
    db.prepare("UPDATE executions SET kind=? WHERE id=?").run(kind, execId);
  }
  db.prepare(`INSERT INTO agent_execution_scope(executionId,kind,agentId,sessionId,installId,payload,expiresAt)
    VALUES(?,?,?,?,?,?,?)`)
    .run(execId, scopeKind, agentId, options?.sessionId ?? null, options?.installId ?? null,
      JSON.stringify(scopePayload), options?.expiresAt ?? null);
  return execId;
}

export { escapeCsvCell } from "./templates";

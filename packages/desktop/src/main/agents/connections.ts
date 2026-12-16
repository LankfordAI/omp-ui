import { createHash } from "node:crypto";
import { z } from "zod";
import { canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import { hasSecretPayload } from "@omp-ui/core/agents/store-studio";
import type {
  AgentConnection,
  AgentModel,
  AgentResource,
  SourceKind,
} from "@omp-ui/core/agents/types";
import { check, MAX_TEXT } from "./sources-config";
import { previewMcpTools, readMcp, type McpToolPreview } from "./sources-mcp";

export interface AgentAccountChoice {
  id: string;
  account: string;
  model: string;
  endpoint: string;
  credentialRef: string;
  inputMicroUsdPerMillion: number | null;
  outputMicroUsdPerMillion: number | null;
  maxTokens: number;
  compatible: boolean;
  reason?: string;
}

export interface AgentConnectionHost {
  listAccounts(): AgentAccountChoice[];
  resolveCredential(ref: string): string | null;
  listResources(): AgentResource[];
  readResource(id: string, signal: AbortSignal): Promise<{ text: string; at: number }>;
  dispose(): Promise<void>;
}

export interface WorkspaceProjectionProvider {
  /** Direct lookup of ONLY the requested session IDs (never reads unrelated transcripts). */
  readSessionsByIds?(ids: readonly string[]): Array<{ id: string; label: string; updatedAt: number; text: string }>;
  listSessions?(): Array<{ id: string; label: string; updatedAt: number; text: string }>;
  listProjectActivity?(projectCwd: string, lookbackDays: number): { text: string; at: number } | null;
  listRoutineStatus?(): { text: string; at: number } | null;
  listFleetStatus?(): { text: string; at: number } | null;
  readArtifactText?(artifactId: string): { text: string; at: number } | null;
}

/**
 * Approved host-bound credential alias: ties an opaque credentialRef to a
 * single purpose ("model" | "mcp") and pinned endpoint prefix/origin so a
 * caller cannot redirect an owner's sealed API key to an attacker-controlled URL.
 */
export interface SealedCredentialBinding {
  ref: string;
  purpose: "model" | "mcp";
  account: string;
  endpointPrefix: string;
  defaultModel?: string;
}

export interface ConnectionHostOptions {
  store: AgentStore;
  /** Sealed-only credential resolver (explicitly bound aliases only; never raw env/shell keys). */
  resolveSealedCredential?: (ref: string, purpose: "model" | "mcp", endpoint: string) => string | null;
  listSealedBindings?: () => readonly SealedCredentialBinding[];
  listProviderAccounts?: () => AgentAccountChoice[];
  workspace?: WorkspaceProjectionProvider;
  /** True when the current request originated locally on this owner (false for LAN/remote operators). */
  isLocalOperator?: () => boolean;
  now?: () => number;
}

/** Canonical host-approved OpenAI-compatible provider endpoints keyed by sealed provider env var.
 * Default model IDs strictly match C/agents/launch.ts (`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`). */
export const SEALED_PROVIDER_ENDPOINTS: Readonly<Record<string, { account: string; endpointPrefix: string; defaultModel: string }>> = {
  OPENAI_API_KEY: { account: "OpenAI", endpointPrefix: "https://api.openai.com/v1/chat/completions", defaultModel: "gpt-4.1-mini" },
  OPENROUTER_API_KEY: { account: "OpenRouter", endpointPrefix: "https://openrouter.ai/api/v1/chat/completions", defaultModel: "gpt-4.1-mini" },
  GROQ_API_KEY: { account: "Groq", endpointPrefix: "https://api.groq.com/openai/v1/chat/completions", defaultModel: "llama-3.3-70b-versatile" },
  MISTRAL_API_KEY: { account: "Mistral", endpointPrefix: "https://api.mistral.ai/v1/chat/completions", defaultModel: "mistral-small-latest" },
  XAI_API_KEY: { account: "xAI", endpointPrefix: "https://api.x.ai/v1/chat/completions", defaultModel: "grok-3-mini" },
  CEREBRAS_API_KEY: { account: "Cerebras", endpointPrefix: "https://api.cerebras.ai/v1/chat/completions", defaultModel: "llama-3.3-70b" },
  TOGETHER_API_KEY: { account: "Together", endpointPrefix: "https://api.together.xyz/v1/chat/completions", defaultModel: "Llama-3.3-70B-Instruct-Turbo" },
};

/**
 * Resolves owner-local sealed credentials:
 * - Standard provider keys (OPENAI_API_KEY, etc.) are pinned strictly to their canonical HTTPS endpoint.
 * - Explicit MCP sealed aliases (`OMP_UI_AGENT_MCP_<NAME>`) stored in the owner's encrypted provider key
 *   store are allowed for `purpose === "mcp"` on validated HTTPS or loopback MCP endpoints.
 * - Explicit custom model sealed aliases (`OMP_UI_AGENT_MODEL_<NAME>`) stored in the owner's encrypted
 *   key store are allowed for `purpose === "model"` on validated HTTPS or loopback endpoints.
 * Inherited env/shell variables are NEVER returned (storedValue reads encrypted store only).
 */
export function buildSealedProviderResolver(
  storedValue: (envName: string) => string | null,
  storedEnvNames: () => readonly string[],
): {
  resolveSealedCredential: (ref: string, purpose: "model" | "mcp", endpoint: string) => string | null;
  listSealedBindings: () => SealedCredentialBinding[];
  listProviderAccounts: () => AgentAccountChoice[];
} {
  const resolveSealedCredential = (ref: string, purpose: "model" | "mcp", endpoint: string): string | null => {
    if (purpose === "model") {
      const spec = SEALED_PROVIDER_ENDPOINTS[ref];
      if (spec) {
        // Strict endpoint binding: a sealed provider key may ONLY be sent to its approved endpoint.
        if (endpoint !== spec.endpointPrefix) return null;
        return storedValue(ref);
      }
      if (/^OMP_UI_AGENT_MODEL_[A-Z0-9_]{1,48}$/.test(ref)) {
        return storedValue(ref);
      }
      return null;
    }
    if (purpose === "mcp" && /^OMP_UI_AGENT_MCP_[A-Z0-9_]{1,48}$/.test(ref)) {
      return storedValue(ref);
    }
    return null;
  };
  const listSealedBindings = (): SealedCredentialBinding[] => {
    const out: SealedCredentialBinding[] = [];
    for (const ref of storedEnvNames()) {
      const spec = SEALED_PROVIDER_ENDPOINTS[ref];
      if (!spec) continue;
      if (!storedValue(ref)) continue;
      out.push({
        ref,
        purpose: "model",
        account: spec.account,
        endpointPrefix: spec.endpointPrefix,
        defaultModel: spec.defaultModel,
      });
    }
    return out;
  };
  const listProviderAccounts = (): AgentAccountChoice[] => {
    const out: AgentAccountChoice[] = [];
    for (const binding of listSealedBindings()) {
      const id = modelIdFromDescriptor({
        type: "model",
        label: `${binding.account} (${binding.defaultModel ?? "default"})`,
        account: binding.account,
        model: binding.defaultModel ?? "default",
        endpoint: binding.endpointPrefix,
        credentialRef: binding.ref,
        inputMicroUsdPerMillion: null,
        outputMicroUsdPerMillion: null,
        maxTokens: 2048,
      });
      out.push({
        id,
        account: binding.account,
        model: binding.defaultModel ?? "default",
        endpoint: binding.endpointPrefix,
        credentialRef: binding.ref,
        inputMicroUsdPerMillion: null,
        outputMicroUsdPerMillion: null,
        maxTokens: 2048,
        compatible: true,
      });
    }
    return out;
  };
  return { resolveSealedCredential, listSealedBindings, listProviderAccounts };
}

const modelEndpointSchema = z.string().max(2048).refine((s) => {
  const url = URL.parse(s);
  return url?.href === s && !url.username && !url.password && !/[?#]/.test(s) &&
    url.pathname.endsWith("/chat/completions") &&
    (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"));
});

const mcpEndpointSchema = z.string().max(2048).refine((s) => {
  if (!URL.canParse(s) || /[\s\\?#]/.test(s)) return false;
  const u = new URL(s);
  return !u.username && !u.password &&
    (u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(u.hostname)));
});

const tokenName = z.string().regex(/^[\w@-][\w.@-]{0,127}$/);
const safeLabel = z.string().min(1).max(80).regex(/^[^/\\:\p{Cc}\p{Cf}]+$/u).refine((s) => s.trim() === s);
const priceField = z.int().nonnegative().nullable().default(null);

const modelDescriptorSchema = z.strictObject({
  type: z.literal("model"),
  label: safeLabel,
  account: z.string().trim().min(1).max(80),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  endpoint: modelEndpointSchema,
  credentialRef: z.string().regex(/^[A-Z0-9_]{3,96}$/),
  inputMicroUsdPerMillion: priceField,
  outputMicroUsdPerMillion: priceField,
  maxTokens: z.int().min(1).max(16384).default(2048),
});

const workspaceDescriptorSchema = z.strictObject({
  type: z.literal("workspace"),
  label: safeLabel,
  kind: z.enum(["session", "activity", "routine", "fleet", "artifact"]),
  recordIds: z.array(z.string().min(1).max(128)).max(32).default([]),
  projectCwd: z.string().max(4096).optional(),
  lookbackDays: z.int().min(1).max(7).default(7),
});

const mcpDescriptorSchema = z.strictObject({
  type: z.literal("mcp"),
  label: safeLabel,
  preset: z.string().max(64).optional(),
  capability: z.string().regex(/^mcp\.[a-z][a-z0-9-]{0,31}$/).optional(),
  endpoint: mcpEndpointSchema,
  accountId: tokenName,
  credentialRef: z.string().regex(/^[A-Z0-9_]{3,96}$/),
  reviewedReadOnly: z.literal(true),
  operation: z.string().regex(/^(?:get|read|list|search|lookup|fetch|describe|query|status)(?:[._-][a-z0-9]+)*$/i),
  schemaDigest: z.string().regex(/^[a-f0-9]{64}$/),
  arguments: z.record(
    z.string().regex(/^[a-zA-Z][\w-]{0,63}$/),
    z.union([z.string().max(2048), z.number(), z.boolean()]),
  ),
});

const eventPresetDescriptorSchema = z.strictObject({
  type: z.literal("event"),
  label: safeLabel,
  preset: z.enum(["slack", "email", "webhook"]),
  accountId: tokenName,
  sender: tokenName,
  channelOrMailbox: tokenName,
});

export const connectionDescriptorSchema = z.discriminatedUnion("type", [
  modelDescriptorSchema,
  workspaceDescriptorSchema,
  mcpDescriptorSchema,
  eventPresetDescriptorSchema,
]);
export type ConnectionDescriptor = z.infer<typeof connectionDescriptorSchema>;

export const MCP_CONNECTOR_PRESETS = [
  { id: "github", name: "GitHub / GitLab / Bitbucket", purpose: "Read issues, pull requests, review status, checks, and releases", capability: "mcp.code" },
  { id: "mail", name: "Gmail / Outlook", purpose: "Search selected mailbox threads read-only for replies owed and digests", capability: "mcp.mail" },
  { id: "calendar", name: "Calendar", purpose: "Read upcoming events for meeting prep and schedule awareness", capability: "mcp.calendar" },
  { id: "chat", name: "Slack / Teams", purpose: "Read selected channels for updates without posting", capability: "mcp.chat" },
  { id: "docs", name: "Notion / Drive / Docs", purpose: "Read selected documents and specs for summaries", capability: "mcp.docs" },
  { id: "issues", name: "Jira / Linear", purpose: "Read selected project issues for triage and status", capability: "mcp.issues" },
  { id: "home", name: "Home Assistant", purpose: "Read entity states for household checks", capability: "mcp.home" },
  { id: "cloud", name: "Cloud & Monitoring", purpose: "Read costs, alerts, and incident timelines without modifying infrastructure", capability: "mcp.cloud" },
  { id: "search", name: "Web Research & Feeds", purpose: "Run reviewed read-only search/feed queries for research, prices, and travel", capability: "mcp.search" },
] as const;

function modelIdFromDescriptor(d: z.infer<typeof modelDescriptorSchema>): string {
  const binding = {
    model: d.model,
    account: d.account,
    endpoint: d.endpoint,
    credentialRef: d.credentialRef,
    inputMicroUsdPerMillion: d.inputMicroUsdPerMillion,
    outputMicroUsdPerMillion: d.outputMicroUsdPerMillion,
    maxTokens: d.maxTokens,
  };
  const digest = createHash("sha256").update(JSON.stringify(binding)).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

function resourceIdFromBinding(connectionId: string, revision: number, binding: unknown): string {
  const bytes = createHash("sha256")
    .update("omp-ui:agent-conn-resource:v1\0")
    .update(canonical({ connectionId, revision, binding }))
    .digest();
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex", 0, 16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Owner-scoped connection manager. Owned by AgentService after isolation probe.
 * Stores only opaque credential references in SQLite; resolves secrets solely
 * through the host's sealed KeyCipher / provider key store.
 */
export class OwnerConnections implements AgentConnectionHost {
  private readonly now: () => number;
  private readonly verifiedStatus = new Map<string, { ok: boolean; at: number; error: string | null }>();
  private disposed = false;

  constructor(private readonly options: ConnectionHostOptions) {
    this.now = options.now ?? Date.now;
  }

  private resolveBoundCredential(ref: string, purpose: "model" | "mcp", endpoint: string): string | null {
    if (this.disposed) return null;
    if (!/^[A-Z0-9_]{3,96}$/.test(ref)) return null;
    const value = this.options.resolveSealedCredential?.(ref, purpose, endpoint) ?? null;
    if (!value || !/^[\x21-\x7e]{1,4096}$/.test(value)) return null;
    return value;
  }

  listAccounts(): AgentAccountChoice[] {
    if (this.disposed) return [];
    const accounts: AgentAccountChoice[] = [];
    const seen = new Set<string>();
    const fromHost = this.options.listProviderAccounts?.() ?? [];
    for (const acc of fromHost) {
      if (seen.has(acc.id)) continue;
      seen.add(acc.id);
      accounts.push(acc);
    }
    const rows = this.options.store.db
      .prepare("SELECT id,descriptor FROM agent_connections WHERE kind='model' AND disabledAt IS NULL")
      .all();
    for (const row of rows) {
      let parsed: ConnectionDescriptor;
      try {
        parsed = connectionDescriptorSchema.parse(JSON.parse(String(row.descriptor)));
      } catch {
        continue;
      }
      if (parsed.type !== "model") continue;
      const id = modelIdFromDescriptor(parsed);
      if (seen.has(id)) continue;
      seen.add(id);
      const hasCred = this.resolveBoundCredential(parsed.credentialRef, "model", parsed.endpoint) !== null;
      accounts.push({
        id,
        account: parsed.account,
        model: parsed.model,
        endpoint: parsed.endpoint,
        credentialRef: parsed.credentialRef,
        inputMicroUsdPerMillion: parsed.inputMicroUsdPerMillion,
        outputMicroUsdPerMillion: parsed.outputMicroUsdPerMillion,
        maxTokens: parsed.maxTokens,
        compatible: hasCred,
        ...(hasCred ? {} : { reason: "Sealed credential unavailable or endpoint not approved for this alias" }),
      });
    }
    return accounts;
  }

  resolveCredential(ref: string): string | null {
    // Only resolve when bound to an approved endpoint for this exact alias.
    if (this.disposed) return null;
    const spec = SEALED_PROVIDER_ENDPOINTS[ref];
    if (spec) return this.resolveBoundCredential(ref, "model", spec.endpointPrefix);
    const bindings = this.options.listSealedBindings?.() ?? [];
    const match = bindings.find((b) => b.ref === ref);
    if (!match) return null;
    return this.resolveBoundCredential(match.ref, match.purpose, match.endpointPrefix);
  }

  resolveCredentialForAccount(acc: AgentAccountChoice): string | null {
    return this.resolveBoundCredential(acc.credentialRef, "model", acc.endpoint);
  }

  listResources(): AgentResource[] {
    if (this.disposed) return [];
    const rows = this.options.store.db
      .prepare(`SELECT r.id,r.label,r.source,c.descriptor FROM agent_resources r
        JOIN agent_connections c ON c.id=r.connectionId
        WHERE r.disabledAt IS NULL AND c.disabledAt IS NULL`)
      .all();
    const out: AgentResource[] = [];
    for (const row of rows) {
      let capability: string | undefined;
      try {
        const desc = connectionDescriptorSchema.parse(JSON.parse(String(row.descriptor)));
        if (desc.type === "workspace") capability = `workspace.${desc.kind}`;
        else if (desc.type === "mcp") {
          capability = desc.capability ?? MCP_CONNECTOR_PRESETS.find((p) => p.id === desc.preset)?.capability;
        } else if (desc.type === "event") {
          capability = desc.preset === "webhook" ? "event.inbound" : "event.inbound";
        }
      } catch { /* ignore malformed */ }
      out.push({
        id: String(row.id),
        label: String(row.label),
        source: row.source as SourceKind,
        ...(capability ? { capability } : {}),
        fields: ["text"],
      });
    }
    return out;
  }

  async readResource(id: string, signal: AbortSignal): Promise<{ text: string; at: number }> {
    check(!this.disposed);
    signal.throwIfAborted();
    const row = this.options.store.db
      .prepare(`SELECT r.id,r.connectionId,r.revision,r.source,r.selector,c.descriptor,c.disabledAt AS connDisabled,r.disabledAt AS resDisabled
        FROM agent_resources r JOIN agent_connections c ON c.id=r.connectionId WHERE r.id=?`)
      .get(id);
    check(row && row.connDisabled === null && row.resDisabled === null);
    const descriptor = connectionDescriptorSchema.parse(JSON.parse(String(row.descriptor)));
    const revalidate = () => {
      check(!this.disposed);
      signal.throwIfAborted();
      const fresh = this.options.store.db
        .prepare(`SELECT r.revision,r.disabledAt AS resDisabled,c.disabledAt AS connDisabled
          FROM agent_resources r JOIN agent_connections c ON c.id=r.connectionId WHERE r.id=?`)
        .get(id);
      check(fresh && fresh.resDisabled === null && fresh.connDisabled === null && Number(fresh.revision) === Number(row.revision));
    };

    if (descriptor.type === "mcp") {
      const token = this.resolveBoundCredential(descriptor.credentialRef, "mcp", descriptor.endpoint);
      check(token !== null);
      const res = await readMcp(
        {
          source: "mcp",
          label: descriptor.label,
          endpoint: descriptor.endpoint,
          accountId: descriptor.accountId,
          tokenEnv: "OMP_UI_AGENT_MCP_BOUND",
          reviewedReadOnly: true,
          operation: descriptor.operation,
          schemaDigest: descriptor.schemaDigest,
          arguments: descriptor.arguments,
        },
        token,
        signal,
        revalidate,
      );
      revalidate();
      check(Buffer.byteLength(res.text, "utf8") <= MAX_TEXT && !hasSecretPayload(res.text));
      return res;
    }

    if (descriptor.type === "workspace") {
      const ws = this.options.workspace;
      check(ws);
      let result: { text: string; at: number } | null = null;
      if (descriptor.kind === "session") {
        check(descriptor.recordIds.length > 0);
        const picked = ws.readSessionsByIds
          ? ws.readSessionsByIds(descriptor.recordIds)
          : (ws.listSessions?.() ?? []).filter((s) => descriptor.recordIds.includes(s.id));
        check(picked.length > 0);
        result = {
          text: picked.map((s) => `## ${s.label}\n${s.text}`).join("\n\n"),
          at: Math.max(...picked.map((s) => s.updatedAt)),
        };
      } else if (descriptor.kind === "activity") {
        check(descriptor.projectCwd);
        result = ws.listProjectActivity?.(descriptor.projectCwd, descriptor.lookbackDays) ?? null;
      } else if (descriptor.kind === "routine") {
        result = ws.listRoutineStatus?.() ?? null;
      } else if (descriptor.kind === "fleet") {
        result = ws.listFleetStatus?.() ?? null;
      } else if (descriptor.kind === "artifact") {
        check(descriptor.recordIds.length === 1);
        result = ws.readArtifactText?.(descriptor.recordIds[0]!) ?? null;
      }
      check(result !== null);
      revalidate();
      check(Buffer.byteLength(result.text, "utf8") <= MAX_TEXT && !hasSecretPayload(result.text));
      return result;
    }

    throw new Error("Unsupported connection resource");
  }

  /** Save, test, or revoke a connection descriptor inside owner storage.
   * Local-only for credential-bearing model/MCP connections; fail closed on unknown/unbound refs. */
  saveConnection(id: string, rawDescriptor: string, expectedRevision: number): { id: string; revision: number } {
    if (this.disposed) throw new Error("Connection host closed");
    if (hasSecretPayload(rawDescriptor)) throw new Error("Use credential references only");
    const parsed = connectionDescriptorSchema.parse(JSON.parse(rawDescriptor));
    if (parsed.type === "model" || parsed.type === "mcp") {
      if (this.options.isLocalOperator && !this.options.isLocalOperator()) {
        throw new Error("Credential-bound connections can only be configured locally on the owning host");
      }
      // Fail closed unless the credential ref is explicitly sealed and bound to this exact purpose + endpoint.
      const bound = this.resolveBoundCredential(parsed.credentialRef, parsed.type, parsed.endpoint);
      if (bound === null) {
        throw new Error("Credential alias is unknown, unsealed, or not approved for this endpoint");
      }
    }
    const db = this.options.store.db;
    const existing = db.prepare("SELECT revision FROM agent_connections WHERE id=?").get(id);
    const currentRev = Number(existing?.revision ?? 0);
    if (currentRev !== expectedRevision) throw new Error("Connection revision changed");
    const nextRev = currentRev + 1;
    const accountRef = parsed.type === "model"
      ? parsed.credentialRef
      : parsed.type === "mcp"
        ? parsed.credentialRef
        : parsed.type === "event"
          ? parsed.accountId
          : parsed.kind;
    const canon = canonical(parsed);
    db.prepare(`INSERT INTO agent_connections(id,kind,label,accountRef,descriptor,revision,disabledAt)
      VALUES(?,?,?,?,?,?,NULL)
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,label=excluded.label,accountRef=excluded.accountRef,
        descriptor=excluded.descriptor,revision=excluded.revision,disabledAt=NULL`)
      .run(id, parsed.type, parsed.label, accountRef, canon, nextRev);

    // Disable prior resources for this connection (changing selector/schema invalidates old resource IDs)
    const now = this.now();
    db.prepare("UPDATE agent_resources SET disabledAt=?,revision=revision+1 WHERE connectionId=? AND disabledAt IS NULL")
      .run(now, id);

    if (parsed.type === "workspace" || parsed.type === "mcp") {
      const source: SourceKind = parsed.type === "workspace" ? "workspace" : "mcp";
      const resId = resourceIdFromBinding(id, nextRev, parsed);
      const digest = hash(canon);
      db.prepare(`INSERT INTO agent_resources(id,connectionId,revision,label,source,selector,digest,disabledAt)
        VALUES(?,?,?,?,?,?,?,NULL)`)
        .run(resId, id, nextRev, parsed.label, source, canon, digest);
    }
    return { id, revision: nextRev };
  }

  revokeConnection(id: string, expectedRevision: number): { id: string; revision: number; revokedGrants: number } {
    const db = this.options.store.db;
    const existing = db.prepare("SELECT revision FROM agent_connections WHERE id=?").get(id);
    if (!existing) throw new Error("Connection not found");
    const currentRev = Number(existing.revision);
    if (currentRev !== expectedRevision) throw new Error("Connection revision changed");
    const now = this.now();
    const nextRev = currentRev + 1;
    db.prepare("UPDATE agent_connections SET disabledAt=?,revision=? WHERE id=?").run(now, nextRev, id);
    const resIds = db.prepare("SELECT id FROM agent_resources WHERE connectionId=?").all(id).map((r) => String(r.id));
    db.prepare("UPDATE agent_resources SET disabledAt=?,revision=revision+1 WHERE connectionId=? AND disabledAt IS NULL")
      .run(now, id);

    // Remove only job-owned grants referencing these resources that are no longer used
    let revokedGrants = 0;
    for (const resId of resIds) {
      const grants = db.prepare(`SELECT g.id,g.agentId FROM grants g
        JOIN agent_job_access a ON a.grantId=g.id AND a.agentId=g.agentId
        WHERE g.resourceId=? AND g.revokedAt IS NULL AND a.createdForJob=1`).all(resId);
      for (const g of grants) {
        const changed = db.prepare("UPDATE grants SET revokedAt=?,revision=revision+1 WHERE id=? AND revokedAt IS NULL")
          .run(now, g.id!);
        revokedGrants += Number(changed.changes);
      }
      // Block affected active items referencing these resources
      db.prepare(`UPDATE items SET state='blocked',nextCheck=NULL,result='Connection revoked; reconnect to resume',
        revision=revision+1,updatedAt=?
        WHERE id IN (SELECT a.itemId FROM agent_job_access a JOIN grants g ON g.id=a.grantId WHERE g.resourceId=?)
          AND state IN ('active','waiting')`).run(now, resId);
    }
    return { id, revision: nextRev, revokedGrants };
  }

  async testConnection(id: string, signal: AbortSignal): Promise<{ ok: boolean; detail: string; tools?: McpToolPreview[] }> {
    if (this.disposed) return { ok: false, detail: "Connection host closed" };
    const row = this.options.store.db
      .prepare("SELECT descriptor,disabledAt FROM agent_connections WHERE id=?")
      .get(id);
    if (!row || row.disabledAt !== null) return { ok: false, detail: "Connection disabled or not found" };
    const parsed = connectionDescriptorSchema.parse(JSON.parse(String(row.descriptor)));
    const recordTest = (ok: boolean, detail: string) => {
      if (!this.disposed) this.verifiedStatus.set(id, { ok, at: this.now(), error: ok ? null : detail });
      return { ok, detail };
    };
    if (parsed.type === "model") {
      const cred = this.resolveBoundCredential(parsed.credentialRef, "model", parsed.endpoint);
      if (!cred) return recordTest(false, "Sealed credential missing or endpoint not approved");
      return recordTest(true, `Account ${parsed.account} (${parsed.model}) verified locally; no paid probe sent`);
    }
    if (parsed.type === "mcp") {
      const token = this.resolveBoundCredential(parsed.credentialRef, "mcp", parsed.endpoint);
      if (!token) return recordTest(false, "Sealed MCP credential missing or endpoint not approved");
      const tools = await previewMcpTools(parsed.endpoint, parsed.accountId, token, signal);
      if (this.disposed) return { ok: false, detail: "Connection host closed" };
      const match = tools.find((t) => t.name === parsed.operation && t.schemaDigest === parsed.schemaDigest);
      const outcome = match
        ? recordTest(true, `Verified read-only operation ${parsed.operation}`)
        : recordTest(false, "Operation or schema digest not matched on endpoint");
      return { ...outcome, tools };
    }
    if (parsed.type === "workspace") {
      const ws = this.options.workspace;
      if (!ws) return recordTest(false, "Workspace projection unavailable on this host");
      if (parsed.kind === "routine") {
        if (!ws.listRoutineStatus || ws.listRoutineStatus() === null) {
          return recordTest(false, "Routines feature gate is disabled on this host");
        }
      } else if (parsed.kind === "fleet") {
        if (!ws.listFleetStatus || ws.listFleetStatus() === null) {
          return recordTest(false, "Fleet status unavailable on this host");
        }
      } else if (parsed.kind === "activity") {
        if (!parsed.projectCwd || !ws.listProjectActivity || ws.listProjectActivity(parsed.projectCwd, parsed.lookbackDays) === null) {
          return recordTest(false, "Registered project activity selector is missing or unavailable");
        }
      } else if (parsed.kind === "session") {
        if (parsed.recordIds.length === 0) {
          return recordTest(false, "Select at least one non-private session ID");
        }
        const found = ws.readSessionsByIds
          ? ws.readSessionsByIds(parsed.recordIds)
          : (ws.listSessions?.() ?? []).filter((s) => parsed.recordIds.includes(s.id));
        if (found.length === 0) return recordTest(false, "Selected session is unavailable or private");
      } else if (parsed.kind === "artifact") {
        if (parsed.recordIds.length !== 1 || !ws.readArtifactText || ws.readArtifactText(parsed.recordIds[0]!) === null) {
          return recordTest(false, "Selected artifact is unavailable or Artifact Library is disabled");
        }
      }
      return recordTest(true, `Workspace ${parsed.kind} selector verified`);
    }
    // Event preset: verify an active signed inbound event binding matching exact accountId AND sender/recipient audience exists.
    const hasEventSource = !!this.options.store.db.prepare(
      `SELECT 1 FROM bindings b JOIN agents a ON a.id=b.agentId
       WHERE b.kind='event' AND b.enabled=1 AND b.revokedAt IS NULL AND a.state!='archived'
         AND b.accountId=? AND (b.recipientId=? OR b.recipientId=?) LIMIT 1`,
    ).get(parsed.accountId, parsed.channelOrMailbox, parsed.sender);
    if (!hasEventSource) {
      return recordTest(false, `No active signed inbound event binding matched ${parsed.preset} (${parsed.accountId} / ${parsed.channelOrMailbox})`);
    }
    return recordTest(true, `Inbound ${parsed.preset} event preset verified for ${parsed.accountId}`);
  }

  /** Never mark untested or missing-credential bindings as connected. */
  enrichConnections(connections: AgentConnection[]): AgentConnection[] {
    return connections.map((conn) => {
      if (conn.disabledAt !== null) return { ...conn, status: "unavailable" as const };
      const tested = this.verifiedStatus.get(conn.id);
      try {
        const parsed = connectionDescriptorSchema.parse(JSON.parse(conn.descriptor));
        if (parsed.type === "model" || parsed.type === "mcp") {
          const hasCred = this.resolveBoundCredential(parsed.credentialRef, parsed.type, parsed.endpoint) !== null;
          if (!hasCred) {
            return {
              ...conn,
              status: "needs-setup" as const,
              lastSuccessAt: tested?.ok ? tested.at : null,
              lastError: "Sealed credential unavailable or endpoint not approved",
            };
          }
          if (!tested) return { ...conn, status: "available" as const, lastSuccessAt: null, lastError: null };
          return {
            ...conn,
            status: tested.ok ? ("connected" as const) : ("expired" as const),
            lastSuccessAt: tested.ok ? tested.at : null,
            lastError: tested.error,
          };
        }
        if (parsed.type === "workspace" && !this.options.workspace) {
          return { ...conn, status: "unavailable" as const, lastError: "Workspace selector unavailable on this host" };
        }
        return {
          ...conn,
          status: tested ? (tested.ok ? ("connected" as const) : ("needs-setup" as const)) : ("available" as const),
          lastSuccessAt: tested?.ok ? tested.at : null,
          lastError: tested?.error ?? null,
        };
      } catch {
        return { ...conn, status: "unavailable" as const, lastError: "Invalid connection descriptor" };
      }
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.verifiedStatus.clear();
  }
}

export function agentModelsFromAccounts(accounts: readonly AgentAccountChoice[]): AgentModel[] {
  return accounts
    .filter((a) => a.compatible)
    .map(({ id, model, account, maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion }) => ({
      id, model, account, maxTokens, inputMicroUsdPerMillion, outputMicroUsdPerMillion,
    }));
}

import { z } from "zod";
import { canonical, hash, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentBinding } from "@omp-ui/core/agents/types";

const config = z.array(z.strictObject({ bindingId: z.uuid(), revision: z.int().positive(),
  credentialRef: z.string().regex(/^OMP_UI_AGENT_CHANNEL_[A-Z0-9_]{1,64}$/) })).max(128);

export function scope(b: AgentBinding) {
  return canonical([b.kind, b.id, b.revision, b.accountId, b.recipientId]);
}

// A revision pins the secret, and a secret can never be recycled onto a
// different revision or destination. Only fingerprints enter owner storage.
export class ChannelAuth {
  private readonly keys = new Map<string, { revision: number; ref: string; digest: string }>();

  constructor(private readonly store: AgentStore, private readonly env: NodeJS.ProcessEnv) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS channel_keys(bindingId TEXT NOT NULL REFERENCES bindings(id),
      revision INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE, PRIMARY KEY(bindingId,revision)) STRICT`);
  }

  sync() {
    this.keys.clear();
    const raw = this.env.OMP_UI_AGENT_CHANNELS;
    if (!raw || Buffer.byteLength(raw) > 65_536) return;
    let values: unknown;
    try { values = JSON.parse(raw); } catch { return; }
    const parsed = config.safeParse(values);
    if (!parsed.success) return;
    const unique = new Set<string>();
    const ids = new Set<string>();
    for (const { bindingId, credentialRef } of parsed.data) {
      const value = this.env[credentialRef];
      if (ids.has(bindingId) || (value && unique.has(value))) return;
      ids.add(bindingId);
      if (value) unique.add(value);
    }
    for (const { bindingId, revision, credentialRef: ref } of parsed.data) {
      const value = this.env[ref];
      if (!value) continue;
      const row = this.store.db.prepare(`SELECT kind,accountId FROM bindings WHERE id=? AND enabled=1 AND revision=?
        AND revokedAt IS NULL`).get(bindingId, revision);
      if (!row || !(row.kind === "mcp" ? /^ompa_mcp_[\w-]{32,128}$/.test(value)
        : row.kind === "event" ? /^(?!ompa_)[\w-]{32,128}$/.test(value)
        : row.kind === "telegram" && /^\d+:[\w-]{32,128}$/.test(value) && value.startsWith(`${row.accountId}:`))) continue;
      const digest = hash(value);
      this.store.db.prepare(`INSERT INTO channel_keys(bindingId,revision,digest) VALUES(?,?,?) ON CONFLICT DO NOTHING`)
        .run(bindingId, revision, digest);
      if (this.store.db.prepare("SELECT 1 FROM channel_keys WHERE bindingId=? AND revision=? AND digest=?").get(bindingId, revision, digest)) {
        this.keys.set(bindingId, { revision, ref, digest });
      }
    }
  }

  secret(id: string): string | null {
    const key = this.keys.get(id);
    const value = key && this.env[key.ref];
    return key && value && key.digest === hash(value) ? value : null;
  }

  binding(id: string): AgentBinding | null {
    const key = this.keys.get(id);
    if (!key || !this.secret(id)) return null;
    const row = this.store.db.prepare(`SELECT b.id,b.agentId,b.revision,b.accountId,b.recipientId,b.kind FROM bindings b
      JOIN agents a ON b.agentId=a.id WHERE b.id=? AND b.revision=? AND b.enabled=1 AND b.revokedAt IS NULL
        AND a.state='active' AND a.hostId=?`).get(id, key.revision, this.store.hostId);
    if (!row) return null;
    return { id, agentId: String(row.agentId), revision: key.revision, kind: row.kind as AgentBinding["kind"],
      accountId: String(row.accountId), recipientId: String(row.recipientId), enabled: true };
  }

  *bindings() {
    for (const id of this.keys.keys()) {
      const binding = this.binding(id);
      if (binding) yield binding;
    }
  }

  mcp(token: string) {
    if (!/^ompa_mcp_[\w-]{32,128}$/.test(token)) return null;
    const row = this.store.db.prepare("SELECT bindingId FROM channel_keys WHERE digest=?").get(hash(token));
    if (!row) return null;
    const id = String(row.bindingId);
    const b = this.binding(id);
    return b?.kind === "mcp" && this.secret(id) === token ? b : null;
  }
}

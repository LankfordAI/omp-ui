import { z } from "zod";
import type { FleetPeerStore, PeerCredentialRef } from "@omp-ui/core";
import { canonical, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import type { AgentRef, AgentResource, GrantInput } from "@omp-ui/core/agents/types";
import type { PeerEnvelope, PeerPair } from "@omp-ui/server/agent-peer";

const pairing = z.strictObject({
  approved: z.literal(true), hostId: z.uuid(), peerId: z.string().regex(/^[\w-]{22}$/),
  origin: z.string().max(2048).refine(s => s.startsWith("https://") && URL.parse(s)?.origin === s),
  tlsFingerprint: z.string().regex(/^sha256:[\w-]{43}$/),
  credentialRef: z.uuid(),
  agents: z.array(z.strictObject({ agentId: z.uuid(), label: z.string().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u) })).min(1).max(64),
});

export interface PeerCredentials {
  inbound: Pick<FleetPeerStore, "get">;
  outbound(localId: string, ref: PeerCredentialRef): string | null;
  pair?(signal: AbortSignal): Promise<boolean>;
}

const operations = {
  status: { verb: "status", fields: ["state", "mode", "pending"] },
  question: { verb: "ask", fields: ["question"] },
  decision: { verb: "ask", fields: ["decision"] },
  delegate: { verb: "delegate", fields: ["task"] },
  report: { verb: "report", fields: ["report"] },
} as const;
export type Operation = keyof typeof operations;
export type Direction = "in" | "out";
interface Resource extends AgentResource { peer: AgentRef; verb: GrantInput["verb"]; direction: Direction; op: Operation }

export function requirePeer(ok: unknown): asserts ok {
  if (!ok) throw new Error("Peer authority unavailable");
}
export function safeText(text: string): boolean {
  return !!text.trim() && Buffer.byteLength(text) <= 16_384 && !/[\0\uD800-\uDFFF]/u.test(text) && !scanSecrets(text) &&
    !/ompui_peer_|\b\d{7,12}:[A-Za-z0-9_-]{32,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text);
}

function resourceId(key: unknown): string {
  const h = hash(canonical(["omp-ui:agent-peer:v1", key]));
  return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}

/** Bind a grant to the direct connection, agent, direction and operation. Rotation
 * under a protected reference doesn't change the identity. A new pin does. */
export class PeerPolicy {
  private readonly pairs = new Map<string, PeerPair>();
  private readonly resources = new Map<string, Resource>();
  private readonly config: string | undefined;

  constructor(private readonly store: AgentStore, private readonly env: NodeJS.ProcessEnv, credentials?: PeerCredentials) {
    const raw = this.config = env.OMP_UI_AGENT_PEERS;
    if (!credentials || !raw || Buffer.byteLength(raw) > 128 * 1024) return;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return; }
    const entries = z.array(pairing).max(64).safeParse(parsed);
    if (!entries.success) return;
    const hosts = new Set([store.hostId]);
    const identities = new Set<string>();
    for (const entry of entries.data) {
      if (hosts.has(entry.hostId) || identities.has(entry.peerId) ||
          new Set(entry.agents.map(a => a.agentId)).size !== entry.agents.length) return;
      hosts.add(entry.hostId);
      identities.add(entry.peerId);
    }
    for (const { agents, ...binding } of entries.data) {
      const { hostId, peerId, origin, tlsFingerprint } = binding;
      const credential = () => {
        if (env.OMP_UI_AGENT_PEERS !== raw || credentials.inbound.get(peerId)?.instanceId !== hostId) return null;
        return credentials.outbound(store.hostId, binding);
      };
      this.pairs.set(hostId, { peerId, origin, tlsFingerprint, credential });
      for (const { agentId, label } of agents) {
        for (const direction of ["in", "out"] as const) {
          for (const op of Object.keys(operations) as Operation[]) {
            const { verb, fields } = operations[op];
            const id = resourceId({ binding, agentId, direction, op });
            this.resources.set(id, { id, source: "peer", verb, fields: [...fields], direction, op,
              label: `${direction === "out" ? "To" : "From"} ${label} · ${op}`, peer: { hostId, agentId } });
          }
        }
      }
    }
  }

  pair(hostId: string): PeerPair | null {
    const pair = this.pairs.get(hostId);
    try { return pair?.credential() ? pair : null; } catch { return null; }
  }

  list(): AgentResource[] {
    const result: AgentResource[] = [];
    const paired = new Set([...this.pairs.keys()].filter(id => this.pair(id)));
    for (const { direction: _, op: __, ...resource } of this.resources.values()) {
      if (paired.has(resource.peer.hostId)) result.push({ ...resource, peer: { ...resource.peer }, fields: [...resource.fields] });
    }
    return result;
  }

  resolve(grant: GrantInput): Resource | undefined {
    const resource = this.resources.get(grant.resourceId);
    if (!resource || !this.pair(resource.peer.hostId) || grant.source !== "peer" || grant.recipientId ||
        grant.verb !== resource.verb || grant.effect === "prompt" || (grant.peer && canonical(grant.peer) !== canonical(resource.peer)) ||
        (!grant.fields.length && grant.effect !== "deny") || !grant.fields.every(f => resource.fields.includes(f)) ||
        new Set(grant.fields).size !== grant.fields.length) return;
    return resource;
  }

  authority(direction: Direction, e: PeerEnvelope, now: number, grantId?: string) {
    const local = direction === "in" ? e.target : e.source;
    const peer = direction === "in" ? e.source : e.target;
    requirePeer(this.config === this.env.OMP_UI_AGENT_PEERS && local.hostId === this.store.hostId && this.pair(peer.hostId));
    const resource = [...this.resources.values()].find(r => r.direction === direction && r.op === e.verb &&
      r.peer.hostId === peer.hostId && r.peer.agentId === peer.agentId);
    requirePeer(resource && e.fields.length && e.fields.every(f => resource.fields.includes(f)));
    const owner = this.store.db.prepare("SELECT epoch,mode,state,timeoutSeconds,modelId,thinkingLevel FROM agents WHERE id=?").get(local.agentId);
    requirePeer(owner && owner.state !== "archived" && (owner.state === "active" || (direction === "in" && e.verb === "status")) &&
      (e.verb === "status" || owner.mode === "act") && (direction === "in" || e.epoch === owner.epoch));
    const matches = this.store.db.prepare(`SELECT id,effect,fields,peer,recipientId FROM grants WHERE agentId=? AND source='peer'
      AND resourceId=? AND verb=? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?) AND json_extract(actor,'$.kind')='operator'`)
      .all(local.agentId, resource.id, resource.verb, now);
    let allowed: string | undefined;
    for (const row of matches) {
      const fields: string[] = JSON.parse(String(row.fields));
      if (row.effect === "deny" && (!fields.length || e.fields.some(f => fields.includes(f)))) throw new Error("Peer denied");
      if (row.effect === "allow" && (!grantId || row.id === grantId) && row.recipientId === null &&
          (row.peer === null || row.peer === canonical(peer)) && e.fields.every(f => fields.includes(f))) allowed = String(row.id);
    }
    requirePeer(allowed);
    return { grantId: allowed, epoch: Number(owner.epoch), timeout: Number(owner.timeoutSeconds) * 1000,
      state: owner.state as "active" | "paused", mode: owner.mode as "observe" | "act", modelId: owner.modelId as string | null,
      thinkingLevel: typeof owner.thinkingLevel === "string" ? owner.thinkingLevel : null };
  }
}

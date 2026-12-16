import { createHash } from "node:crypto";
import type { AgentRef } from "@omp-ui/core/agents/types";
import { FLEET_PEER_ID_PATTERN } from "@omp-ui/core/fleet-peers";
import type { RemoteAuthContext } from "./index";
import { InstanceConnectError, isMachineEndpoint, type InstanceClient, type connectInstanceClient } from "./client";
import { connectHost, HostRequestTimeout, HostRetry, hostRequest, identifyHost } from "./host-connection";
import { credentialDigest } from "./token";
import { isCredentialClose, REMOTE_CONNECT_TIMEOUT_MS } from "./transport-core";

/** Deliberately outside the IPC table and REMOTE_PROXY_CHANNELS. */
export const AGENT_PEER_CHANNEL = "agents:peer";
const verbs = ["status", "question", "delegate", "report", "decision", "renew", "stop", "query", "validate"] as const;
const states = ["accepted", "pending", "done", "blocked", "unknown", "stopped", "missing"] as const;
const statusFields = ["state", "mode", "pending"];

export interface PeerEnvelope {
  v: 1;
  source: AgentRef;
  target: AgentRef;
  rootId: string;
  dispatchId: string;
  verb: typeof verbs[number];
  fields: string[];
  payload: string;
  epoch: number;
  expiresAt: number;
  reservation: string;
  requestDigest: string;
  idempotencyKey: string;
}

export interface PeerReceipt {
  dispatchId: string;
  requestDigest: string;
  state: typeof states[number];
  status?: { state?: "active" | "paused" | "archived"; mode?: "act" | "observe"; pending?: number };
  reply?: string;
  usage?: { input: number; output: number };
}

/** Ordered tuple: neither object key order nor a pre-existing digest affects the hash. */
export function peerDigest(e: Omit<PeerEnvelope, "requestDigest">): string {
  return createHash("sha256").update(JSON.stringify([
    e.v, e.source.hostId, e.source.agentId, e.target.hostId, e.target.agentId,
    e.rootId, e.dispatchId, e.verb, e.fields, e.payload, e.epoch, e.expiresAt, e.reservation, e.idempotencyKey,
  ])).digest("hex");
}

function record(value: unknown, required: string[], optional: string[] = []): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value);
}

function ref(value: unknown): value is AgentRef {
  return record(value, ["hostId", "agentId"]) && id(value.hostId) && id(value.agentId);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32_768 && !value.includes("\0") &&
    !/ompui_peer_[a-zA-Z0-9_-]{43}/.test(value) && Buffer.byteLength(value) <= 32_768;
}

/** Validate persisted envelopes too; time and authenticated principal are checked at delivery. */
export function parsePeerEnvelope(value: unknown): PeerEnvelope | null {
  if (!record(value, ["v", "source", "target", "rootId", "dispatchId", "verb", "fields", "payload",
    "epoch", "expiresAt", "reservation", "requestDigest", "idempotencyKey"]) || value.v !== 1 ||
    !ref(value.source) || !ref(value.target) || value.source.hostId === value.target.hostId ||
    !id(value.rootId) || !id(value.dispatchId) || !id(value.reservation) || !id(value.idempotencyKey) ||
    !count(value.epoch) || !count(value.expiresAt) || !text(value.payload) ||
    !verbs.some((verb) => verb === value.verb) || !Array.isArray(value.fields) || !value.fields.length || value.fields.length > 32 ||
    !value.fields.every(id) || new Set(value.fields).size !== value.fields.length) return null;
  const envelope = value as unknown as PeerEnvelope;
  if (envelope.verb === "status" && !envelope.fields.every((field) => statusFields.includes(field))) return null;
  if (["status", "renew", "stop", "query", "validate"].includes(envelope.verb) && envelope.payload !== "") return null;
  return envelope.requestDigest === peerDigest(envelope) ? envelope : null;
}

/** Apply on both sides. In particular, a status grant is never a free-form response channel. */
function receipt(value: unknown, request: PeerEnvelope): PeerReceipt {
  if (!record(value, ["dispatchId", "requestDigest", "state"], ["status", "reply", "usage"]) ||
      value.dispatchId !== request.dispatchId || value.requestDigest !== request.requestDigest ||
      !states.some((state) => state === value.state)) throw unavailable();
  const statusOnly = request.verb === "status" || (request.verb === "query" &&
    request.fields.every((field) => statusFields.includes(field)));
  if (value.status !== undefined) {
    const status = value.status;
    if (!statusOnly || !record(status, [], statusFields) ||
        Object.keys(status).some((field) => !request.fields.includes(field)) ||
        (status.state !== undefined && status.state !== "active" && status.state !== "paused" && status.state !== "archived") ||
        (status.mode !== undefined && status.mode !== "act" && status.mode !== "observe") ||
        (status.pending !== undefined && !count(status.pending))) throw unavailable();
  }
  const metered = request.verb === "question" || request.verb === "delegate" ||
    ((request.verb === "query" || request.verb === "stop") && request.fields.length === 1 &&
      (request.fields[0] === "question" || request.fields[0] === "task"));
  if (value.reply !== undefined && (!metered || request.verb === "stop" || !text(value.reply))) throw unavailable();
  if (value.usage !== undefined && (!metered ||
      !record(value.usage, ["input", "output"]) || !count(value.usage.input) || !count(value.usage.output))) throw unavailable();
  return value as unknown as PeerReceipt;
}

/** Owner-approved direct edge. peerId is the inbound Fleet token's ID, NOT its self-reported instance label. */
export interface PeerPair {
  peerId: string;
  origin: string;
  tlsFingerprint: string;
  credential(): string | null;
}

export type AgentPeerHandler = (auth: RemoteAuthContext, args: unknown[]) => Promise<PeerReceipt>;

interface TransportOptions {
  hostId: string;
  pair(hostId: string): PeerPair | null;
  /** Synchronous, per-envelope sender check against the live dispatch and owner. */
  authorize(envelope: PeerEnvelope): boolean;
  /** The owner must independently authorize this verb, agent, grant, lease and dispatch. */
  receive(authenticatedHostId: string, envelope: PeerEnvelope): Promise<PeerReceipt>;
  now?: () => number;
  connect?: typeof connectInstanceClient;
}

function unavailable(): Error {
  // Never pass remote error text, credential-store errors or connection details to a model.
  return new Error("Agent peer unavailable");
}

interface Link {
  hostId: string;
  key: string;
  controller: AbortController;
  retry: HostRetry;
  opening?: Promise<InstanceClient>;
  client?: InstanceClient;
  revoked: boolean;
}

/** Host-only. Reconnect the authenticated socket, never replay a dispatch. */
export class AgentPeerTransport {
  readonly #links = new Map<string, Link>();
  readonly #now: () => number;
  #stopped = false;

  constructor(private readonly options: TransportOptions) {
    this.#now = options.now ?? Date.now;
  }

  readonly handle: AgentPeerHandler = async (auth, args) => {
    if (auth.kind !== "peer" || args.length !== 1) throw unavailable();
    const envelope = parsePeerEnvelope(args[0]);
    if (!envelope || envelope.source.hostId !== auth.instanceId || envelope.target.hostId !== this.options.hostId ||
        envelope.expiresAt <= this.#now()) throw unavailable();
    const pair = this.#resolve(auth.instanceId);
    if (pair.peerId !== auth.peerId) throw unavailable();
    const answer = await this.options.receive(auth.instanceId, envelope);
    if (pair.key !== this.#resolve(auth.instanceId).key || envelope.expiresAt <= this.#now()) throw unavailable();
    return receipt(answer, envelope);
  };

  async requestPeer(target: AgentRef, input: PeerEnvelope): Promise<PeerReceipt> {
    if (!parsePeerEnvelope(input) || input.source.hostId !== this.options.hostId || target.hostId !== input.target.hostId ||
        target.agentId !== input.target.agentId || input.expiresAt <= this.#now()) throw unavailable();
    // Snapshot the admitted tuple before the asynchronous identity handshake.
    const envelope = structuredClone(input);
    const hostId = target.hostId;
    const { key } = this.#resolve(hostId);
    let link = this.#links.get(hostId);
    if (!link) {
      link = { hostId, key, controller: new AbortController(), retry: new HostRetry(), revoked: false };
      this.#links.set(hostId, link);
    }
    const client = await this.#open(link);
    if (!this.#current(link) || link.client !== client) throw unavailable();
    let answer: unknown;
    try {
      // Even a reused link awaits #open. Check the *specific* pending dispatch
      // after identity/reconnect, with no yield before client.request (also for controls).
      if (this.options.authorize(envelope) !== true) throw unavailable();
      const remaining = envelope.expiresAt - this.#now();
      if (remaining <= 0) throw unavailable();
      answer = await hostRequest(client, AGENT_PEER_CHANNEL, [envelope], Math.min(remaining, REMOTE_CONNECT_TIMEOUT_MS));
    } catch (err) {
      // A single denied request must not interrupt unrelated leases on this socket.
      // onClose handles disconnects (including revocation); only a timeout needs teardown here.
      if (err instanceof HostRequestTimeout && link.client === client) this.#lost(link, false);
      throw unavailable();
    }
    if (!this.#current(link) || link.client !== client || envelope.expiresAt <= this.#now()) throw unavailable();
    return receipt(answer, envelope);
  }

  /** Resolve protected references afresh. A rotated pin, endpoint, approval or token retires the old socket. */
  #resolve(hostId: string) {
    const old = this.#links.get(hostId);
    if (this.#stopped || hostId === this.options.hostId) throw unavailable();
    let pair: PeerPair | null;
    let credential: string | null;
    try {
      pair = this.options.pair(hostId);
      credential = pair?.credential() ?? null;
    } catch {
      if (old) this.#retire(old);
      throw unavailable();
    }
    if (!pair || !FLEET_PEER_ID_PATTERN.test(pair.peerId) || !isMachineEndpoint(pair.origin, credential, pair.tlsFingerprint)) {
      if (old) this.#retire(old);
      throw unavailable();
    }
    const { origin, tlsFingerprint, peerId } = pair;
    const key = JSON.stringify([origin, tlsFingerprint, peerId, credentialDigest(credential)]);
    if (old && old.key !== key) this.#retire(old);
    else if (old?.revoked) throw unavailable();
    return { origin, credential, peerId, tlsFingerprint, key };
  }

  #current(link: Link): boolean {
    return this.#links.get(link.hostId) === link && !link.revoked && this.#resolve(link.hostId).key === link.key;
  }

  async #open(link: Link): Promise<InstanceClient> {
    if (link.opening) return link.opening;
    if (link.client) return link.client;
    if (link.retry.scheduled || link.revoked) throw unavailable();
    try {
      link.opening = this.#dial(link);
      return await link.opening;
    } finally {
      link.opening = undefined;
    }
  }

  async #dial(link: Link): Promise<InstanceClient> {
    try {
      const { origin, credential, tlsFingerprint, key } = this.#resolve(link.hostId);
      if (link.key !== key) throw unavailable();
      const client = await connectHost({ origin, credential, tlsFingerprint, machine: true,
        signal: link.controller.signal, connect: this.options.connect });
      if (link.controller.signal.aborted) {
        client.close();
        throw unavailable();
      }
      link.client = client;
      client.onClose((code) => {
        if (link.client === client) this.#lost(link, isCredentialClose(code));
      });
      const identity = await identifyHost(client);
      if (link.client !== client || !this.#current(link)) throw unavailable();
      if (identity.instanceId !== link.hostId) {
        this.#lost(link, true);
        throw unavailable();
      }
      link.retry.reset();
      return client;
    } catch (err) {
      if (!link.retry.scheduled && !link.revoked && !link.controller.signal.aborted) {
        this.#lost(link, err instanceof InstanceConnectError && err.failure.kind !== "unreachable");
      }
      throw unavailable();
    }
  }

  #lost(link: Link, revoked: boolean): void {
    const client = link.client;
    link.client = undefined;
    client?.close();
    link.revoked = revoked;
    if (!revoked) link.retry.schedule(() => { void this.#open(link).catch(() => {}); });
  }

  #retire(link: Link): void {
    this.#links.delete(link.hostId);
    link.retry.cancel();
    const client = link.client;
    link.client = undefined;
    link.controller.abort();
    client?.close();
  }

  stop(): void {
    this.#stopped = true;
    for (const link of this.#links.values()) this.#retire(link);
  }
}

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FleetPeerStore } from "@omp-ui/core";
import { supportsIsolatedAgentStorage } from "@omp-ui/core/agents/launch";
import { advanceSchedules } from "@omp-ui/core/agents/schedule";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { AgentIntent, AgentRef, Execution, GrantInput } from "@omp-ui/core/agents/types";
import { peerDigest, type PeerEnvelope } from "@omp-ui/server/agent-peer";
import { ModelCatalog } from "./catalog";
import { AgentPeers } from "./peer";
import type { PeerRuntime } from "./peer-work";

const operator = { kind: "operator", id: "operator" } as const;
const isolated = supportsIsolatedAgentStorage();
const now = () => Date.now();
const owners: Owner[] = [];
class Owner {
  readonly registryDir = mkdtempSync(join(tmpdir(), "peer-test-"));
  readonly hostId = randomUUID();
  readonly store = new AgentStore({ registryDir: this.registryDir, hostId: this.hostId });
  readonly env: NodeJS.ProcessEnv = {
    OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "synthetic", account: "fixture", endpoint: "https://example.invalid/chat/completions",
      credentialRef: "OMP_UI_AGENT_KEY_LOCAL" }]), OMP_UI_AGENT_KEY_LOCAL: "private-provider-token",
  };
  readonly catalog = new ModelCatalog(this.env);
  readonly ref: AgentRef;
  readonly inbound = new FleetPeerStore(join(this.registryDir, "fleet-peers.json"));
  peerId = "";
  permits = true;
  readonly wire: PeerEnvelope[] = [];
  readonly turn = vi.fn<NonNullable<PeerRuntime["turn"]>>(async () => "Only this task");
  readonly runtime: PeerRuntime = {
    registryDir: this.registryDir, catalog: this.catalog, ompPath: () => "/fixture/omp", turn: this.turn,
    probe: async () => ({ key: "fixture", version: "synthetic", transport: "rpc-host-tools" }),
    broker: async options => {
      if (!options.authorize() || !(await options.revalidate?.())) throw new Error("Authorization lost");
      const callId = randomUUID();
      const usage = { callId, input: 45, output: 15 };
      const reservation = options.budget!.reserve({ ...options, worker: true }, callId, options.maxTokens);
      reservation.settle(usage);
      options.onUsage?.(usage);
      return { binding: { model: options.model, baseUrl: "http://127.0.0.1:1999/v1", capability: "0".repeat(64), maxTokens: options.maxTokens },
        denial: undefined, close: async () => {} };
    },
  };
  peers!: AgentPeers;
  offline = false;
  loseAck = false;
  constructor(mode: "observe" | "act" = "act") {
    owners.push(this);
    const agentId = this.store.apply(operator, { target: null, expectedRevision: 0, requestId: randomUUID(), intent: {
      kind: "create", modelId: this.catalog.available()[0].id, avatar: "", name: "Fixture", purpose: "private-purpose", timeZone: "UTC",
    } }, now()).id;
    this.ref = { agentId, hostId: this.hostId };
    this.submit({ kind: "edit", patch: { mode, dailyCalls: 2, dailyTokens: 300_000 } });
  }

  connect(other: Owner) {
    const incoming = this.inbound.getByInstanceId(other.hostId) ??
      this.inbound.createPeer({ instanceId: other.hostId, label: "Remote" }).peer;
    other.peerId = incoming.peerId;
    const config = [{ approved: true, hostId: other.hostId, peerId: incoming.peerId, origin: "https://remote.invalid",
      tlsFingerprint: `sha256:${"p".repeat(43)}`, credentialRef: other.hostId,
      agents: [{ agentId: other.ref.agentId, label: "Remote" }] }];
    this.env.OMP_UI_AGENT_PEERS = JSON.stringify(config);
    this.peers = new AgentPeers({ store: this.store, env: this.env, hostId: this.hostId, changed: vi.fn(), now, runtime: this.runtime,
      permits: () => this.permits, peerCredentials: { inbound: this.inbound, outbound: () => `ompui_peer_${"p".repeat(43)}` } });
    // Replace only the socket. Exercise the authenticated machine handler on
    // both ends, including the reverse online check and wire receipt filters.
    vi.spyOn(this.peers.transport, "requestPeer").mockImplementation(async (_target, e) => {
      this.wire.push(e);
      if (this.offline) throw new Error("Disconnected");
      const answer = await other.peers.handle(this.auth(), [e]);
      if (this.loseAck) { this.loseAck = false; throw new Error("Lost acknowledgment"); }
      return answer;
    });
  }

  auth() {
    return { kind: "peer" as const, peerId: this.peerId, instanceId: this.hostId, label: "fixture", credentialDigest: "d".repeat(64) };
  }

  submit(intent: AgentIntent, revision?: number) {
    const expectedRevision = revision ?? Number(this.store.db.prepare("SELECT revision FROM agents WHERE id=?").get(this.ref.agentId)!.revision);
    const result = this.store.apply(operator, { target: this.ref, expectedRevision, requestId: randomUUID(), intent }, now());
    expect(result.status).toBe("accepted");
    return result.id;
  }

  grant(direction: "To" | "From", operation: string, fields?: string[], effect: GrantInput["effect"] = "allow") {
    const resource = this.peers.list().find(r => r.label === `${direction} Remote · ${operation}`)!;
    const id = this.submit({ kind: "grant", grant: { source: "peer", resourceId: resource.id, verb: resource.verb!,
      peer: resource.peer, fields: fields ?? resource.fields, effect, expiresAt: null } });
    return this.store.snapshot(operator, { page: "agent", ref: this.ref }).grants.find(g => g.id === id)!;
  }

  briefing(quote: string): Execution {
    const itemId = this.submit({ kind: "manageItem", action: "assign", value: {
      summary: "Morning briefing", quote, dueAt: null, condition: null, urgent: false,
    } }, 0);
    this.submit({ kind: "manageSchedule", action: "upsert", itemId, value: {
      enabled: true, timeZone: "UTC", schedule: { kind: "cron", expr: "@hourly" }, locked: true,
    } }, 0);
    vi.setSystemTime(Number(this.store.db.prepare("SELECT nextAt FROM schedules WHERE itemId=?").get(itemId)!.nextAt));
    this.store.transaction(() => advanceSchedules(this.store.db, now(), true, () => true));
    return this.store.claimDue(now(), 1)[0]!;
  }

  direct(): Execution {
    this.submit({ kind: "send", text: "private-home-message" });
    return this.store.claimDue(now(), 1)[0];
  }
}

beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }); });
afterEach(async () => {
  await Promise.all(owners.map(owner => owner.peers?.dispose()));
  for (const owner of owners.splice(0)) {
    owner.store.close();
    rmSync(owner.registryDir, { recursive: true, force: true });
  }
  vi.useRealTimers();
});

function paired(mode: "act" | "observe" = "act") {
  const a = new Owner(mode);
  const b = new Owner();
  a.connect(b);
  b.connect(a);
  return { a, b };
}

it("authenticates a directly paired machine and never carries text through a status grant", async () => {
  const { a, b } = paired("observe");
  const grant = a.grant("To", "status", ["state"]);
  b.grant("From", "status");
  const result = JSON.parse(await a.peers.invoke(a.direct(), grant, "private-input", new AbortController().signal));
  expect(result.status).toEqual({ state: "active" });
  expect(result.reply).toBeUndefined();
  expect(JSON.stringify([a.wire, b.wire, a.peers.list(), result])).not.toMatch(/private-|ompui_peer_|https:|credentialRef/);
  const request = a.wire[0];
  await expect(b.peers.handle({ kind: "shared", credentialDigest: "d" }, [request])).rejects.toThrow();
  await expect(b.peers.handle({ ...a.auth(), peerId: b.peerId }, [request])).rejects.toThrow();
  const tampered = { ...request, fields: ["mode"] };
  await expect(b.peers.handle(a.auth(), [{ ...tampered, requestDigest: peerDigest(tampered) }])).rejects.toThrow();
  a.inbound.revoke(b.peerId);
  expect(a.peers.list()).toEqual([]);
});

it("admits an explicitly assigned scheduled status check in Observe without transmitting briefing text", async () => {
  const { a, b } = paired("observe");
  const grant = a.grant("To", "status", ["pending"]);
  b.grant("From", "status");
  const run = a.briefing(`Report status (${grant.id}).`);
  expect(run).toMatchObject({ kind: "check", actor: { kind: "system" } });
  const result = await a.peers.invoke(run, grant, "private briefing", new AbortController().signal);
  expect(JSON.parse(result).status).toEqual({ pending: 0 });
  expect(a.wire).toMatchObject([{ verb: "status", fields: ["pending"], payload: "" }]);
  expect(b.turn).not.toHaveBeenCalled();
});

it.each(["substring", "suggestion", "peer", "recursive", "discovery", "schedule", "gate", "delegate"])(
  "refuses %s authority on an automatic check", async variant => {
    const { a, b } = paired();
    const op = variant === "delegate" ? "delegate" : "status";
    const grant = a.grant("To", op);
    b.grant("From", op);
    const run = a.briefing(variant === "substring" ? `x-${grant.id}` : grant.id);
    const { db } = a.store;
    if (variant === "suggestion") db.exec("UPDATE items SET kind='responsibility'");
    if (variant === "peer") db.prepare("UPDATE items SET actor=?").run(JSON.stringify({ kind: "peer", id: b.ref.agentId }));
    if (variant === "recursive") db.exec("UPDATE executions SET parentId=id");
    if (variant === "discovery") db.exec("UPDATE executions SET kind='discovery'");
    if (variant === "schedule") db.exec("UPDATE schedules SET revision=revision+1");
    if (variant === "gate") a.permits = false;
    await expect(a.peers.invoke(run, grant, "task", new AbortController().signal)).rejects.toThrow("Peer authority unavailable");
    expect(a.wire).toEqual([]);
  });

it("rejects legacy raw Fleet credential references even when a matching environment key exists", async () => {
  const { a, b } = paired();
  await a.peers.dispose();
  const config = JSON.parse(a.env.OMP_UI_AGENT_PEERS!);
  config[0].credentialRef = "OMP_UI_AGENT_PEER_TEST";
  a.env.OMP_UI_AGENT_PEER_TEST = `ompui_peer_${"p".repeat(43)}`;
  a.env.OMP_UI_AGENT_PEERS = JSON.stringify(config);
  a.peers = new AgentPeers({ store: a.store, hostId: a.hostId, now, env: a.env, changed: vi.fn(),
    peerCredentials: { inbound: a.inbound, outbound: () => null } });
  expect(a.inbound.get(b.peerId)?.instanceId).toBe(b.hostId);
  expect(a.peers.list()).toEqual([]);
});

it("keeps an unreachable request on its named host and only repeats it after a negative query", async () => {
  const { a, b } = paired();
  const grant = a.grant("To", "status", ["pending"]);
  b.grant("From", "status", ["pending"]);
  a.offline = true;
  const result = a.peers.invoke(a.direct(), grant, "", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(500);
  expect(a.store.db.prepare("SELECT state,unavailable,remoteHost FROM peer_dispatches").get())
    .toMatchObject({ state: "pending", unavailable: 1, remoteHost: b.hostId });
  a.offline = false;
  await vi.advanceTimersByTimeAsync(500);
  expect(JSON.parse(await result).status).toEqual({ pending: 0 });
  expect(a.wire.map(e => e.verb)).toEqual(["status", "query", "status"]);
  expect(a.wire[2]).toEqual(a.wire[0]);
});

it.each(["missing", "reverse", "denied", "wrong-field"])("refuses %s receiver authority", async variant => {
  const { a, b } = paired();
  const grant = a.grant("To", "status", ["pending"]);
  if (variant === "reverse") b.grant("To", "status");
  if (variant === "wrong-field") b.grant("From", "status", ["state"]);
  if (variant === "denied") {
    b.grant("From", "status");
    b.grant("From", "status", ["pending"], "deny");
  }
  await expect(a.peers.invoke(a.direct(), grant, "", new AbortController().signal)).rejects.toThrow();
  expect(b.store.db.prepare("SELECT * FROM peer_dispatches").all()).toEqual([]);
});

it("cannot borrow Act through an Observe source, a discovery lane or a peer-originated task", async () => {
  const { a, b } = paired("observe");
  const grant = a.grant("To", "delegate");
  b.grant("From", "delegate");
  const run = a.direct();
  const invoke = () => a.peers.invoke(run, grant, "work", new AbortController().signal);
  await expect(invoke()).rejects.toThrow();
  a.store.db.prepare("UPDATE agents SET mode='act'").run();
  a.store.db.prepare("UPDATE executions SET kind='discovery'").run();
  await expect(invoke()).rejects.toThrow();
  a.store.db.prepare("UPDATE executions SET kind='direct',actor=?").run(JSON.stringify({ kind: "peer", id: b.ref.agentId }));
  await expect(invoke()).rejects.toThrow();
  expect(a.wire).toEqual([]);
});

it.each(["report", "decision"])("claims a %s once, reconciles the original ID and creates only a suggestion", async op => {
  const { a, b } = paired();
  const grant = a.grant("To", op);
  b.grant("From", op);
  const run = a.direct();
  a.loseAck = true;
  const invoke = () => a.peers.invoke(run, grant, "Review the report", new AbortController().signal);
  const pending = invoke();
  await vi.advanceTimersByTimeAsync(1000);
  const result = await pending;
  expect(await invoke()).toEqual(result);
  expect(a.wire.map(e => e.verb)).toEqual([op, "query"]);
  expect(a.wire[1].dispatchId).toBe(a.wire[0].dispatchId);
  await b.peers.dispose();
  b.connect(a);
  expect((await b.peers.handle(a.auth(), [a.wire[0]])).state).toBe("done");
  expect(b.store.snapshot(operator, { page: "queue" }).items).toMatchObject([
    { state: "suggested", kind: "suggestion", quote: "Review the report", nextCheck: null },
  ]);
  expect(b.store.db.prepare("SELECT * FROM decisions").all()).toEqual([]);
});

it.runIf(isolated)("runs task-only work with one reservation at each owner, no delegated tools, and a request-bound reply", async () => {
  const { a, b } = paired();
  const grant = a.grant("To", "delegate");
  b.grant("From", "delegate");
  b.turn.mockImplementationOnce(async turn => {
    expect(turn.input).toContain("summarize this");
    expect(turn.input).not.toMatch(/private-|ompui_peer_/);
    expect(turn.launch.worker?.sources).toEqual([]);
    await expect(turn.invoke({ kind: "askPeer", grantId: grant.id, text: "forward" })).rejects.toThrow();
    return "Summary";
  });
  const result = a.peers.invoke(a.direct(), grant, "summarize this", new AbortController().signal);
  expect(a.store.db.prepare("SELECT status FROM allocations").get()?.status).toBe("reserved");
  await vi.advanceTimersByTimeAsync(1000);
  expect(JSON.parse(await result)).toMatchObject({ reply: "Summary", dispatchId: a.wire[0].dispatchId });
  for (const owner of [a, b]) {
    expect(owner.store.db.prepare("SELECT status,chargedTokens,rootId FROM allocations").all()).toMatchObject([
      { status: "settled", chargedTokens: 60, rootId: a.wire[0].rootId },
    ]);
  }
  expect(b.store.snapshot(operator, { page: "thread", ref: b.ref }).messages).toEqual([]);
  expect(b.turn).toHaveBeenCalledTimes(1);
});

it("does not spend a direct-chat exemption on a remote model", async () => {
  const { a, b } = paired();
  const grant = a.grant("To", "question");
  b.grant("From", "question");
  a.submit({ kind: "edit", patch: { dailyCalls: 0, dailyTokens: 0 } });
  await expect(a.peers.invoke(a.direct(), grant, "ask", new AbortController().signal)).rejects.toThrow();
  expect(a.wire).toEqual([]);
  expect(a.store.db.prepare("SELECT * FROM allocations").all()).toEqual([]);
});

it("revalidates source authority online after target preparation, before inference", async () => {
  const { a, b } = paired();
  const grant = a.grant("To", "delegate");
  b.grant("From", "delegate");
  b.runtime.probe = async () => {
    a.submit({ kind: "revoke", grantId: grant.id }, grant.revision);
    return { key: "fixture", version: "synthetic", transport: "rpc-host-tools" };
  };
  const failed = expect(a.peers.invoke(a.direct(), grant, "task", new AbortController().signal)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(b.turn).not.toHaveBeenCalled();
  expect(b.store.db.prepare("SELECT * FROM allocations").all()).toEqual([]);
});

it.runIf(isolated)("renews at 20 seconds, aborts after a missed lease and keeps a disconnected stop pending through restart", async () => {
  const { a, b } = paired();
  const grant = a.grant("To", "question");
  b.grant("From", "question");
  const cancelled = vi.fn();
  b.turn.mockImplementationOnce(async ({ signal }) => {
    const { promise, reject } = Promise.withResolvers<string>();
    signal.addEventListener("abort", () => { cancelled(); reject(new Error("Stopped")); });
    return promise;
  });
  const failed = expect(a.peers.invoke(a.direct(), grant, "what changed?", new AbortController().signal)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(a.wire.at(-1)?.verb).toBe("renew");
  a.offline = true;
  expect(await a.peers.cancel(null)).toBe(1);
  await failed;
  await vi.advanceTimersByTimeAsync(41_000);
  expect(cancelled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(a.peers.pendingStops()).toBe(1);
  await a.peers.dispose();
  a.connect(b);
  a.offline = false;
  await vi.advanceTimersByTimeAsync(1000);
  expect(a.peers.pendingStops()).toBe(0);
  expect(b.turn).toHaveBeenCalledTimes(1);
});

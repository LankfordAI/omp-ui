import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CH, FleetPairingInviteManager, FleetPeerStore, RemoteInstanceStore, type ChannelTable } from "@omp-ui/core";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { AgentIntent } from "@omp-ui/core/agents/types";
import { connectInstanceClient, generateSelfSignedCert, startRemoteServer, type RemoteServerHandle } from "@omp-ui/server";
import type { PeerEnvelope } from "@omp-ui/server/agent-peer";
import { AgentPeers, type PeerCredentials } from "../../../desktop/src/main/agents/peer";
import { RemoteInstanceManager } from "../../../desktop/src/main/remote-instance-manager";
import { toCoreCipher } from "../production-sessions";
import { LiteKeyCipher } from "./lite-key-cipher";
import { litePeerCredentials } from "./peer";

// Real certificates, one-use Fleet invites, encrypted stores, WS joins, owner
// databases and dispatch/validation. Only the human-facing channel table is empty.
const operator = { kind: "operator", id: "operator" } as const;
const hosts: Host[] = [];
const managers: RemoteInstanceManager[] = [];
const cipher = () => toCoreCipher(new LiteKeyCipher(randomBytes(32), "isolated"));

class Host {
  readonly dir = fs.mkdtempSync(join(tmpdir(), "agent-peer-"));
  readonly hostId = randomUUID();
  readonly store = new AgentStore({ registryDir: this.dir, hostId: this.hostId });
  readonly incoming = new FleetPeerStore(join(this.dir, "fleet-peers.json"));
  readonly invites = new FleetPairingInviteManager();
  readonly key = cipher();
  readonly wire: PeerEnvelope[] = [];
  readonly ref = { hostId: this.hostId, agentId: this.store.apply(operator, {
    requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", name: "Owner", avatar: "", purpose: "Briefing", modelId: null, timeZone: "UTC" },
  }, Date.now()).id };
  onIdentify?: () => void;
  server!: RemoteServerHandle;
  peers!: AgentPeers;

  async listen() {
    hosts.push(this);
    const { certPem, keyPem } = generateSelfSignedCert();
    this.server = await startRemoteServer({
      bind: "localhost", port: 0, webRoot: join(this.dir, "absent"), token: randomUUID(), tls: { cert: certPem, key: keyPem },
      fleetPeers: {
        verifyPeerToken: token => this.incoming.match(token),
        redeemInvite: req => {
          const invite = this.invites.redeem(req.pairingCode);
          if (!invite.ok) return { status: invite.status, error: invite.reason };
          const { peer, token } = this.incoming.createPeer(req);
          return { status: 200, body: { memberInstanceId: this.hostId, peerId: peer.peerId, peerToken: token,
            agentOnly: peer.agentOnly, effectiveRung: peer.rung, ceiling: peer.rung } };
        },
      },
      agentPeer: (auth, args) => {
        this.wire.push(args[0] as PeerEnvelope);
        return this.peers.handle(auth, args);
      },
      host: {
        handlers: () => ({ request: {
          [CH.getInstanceIdentity]: () => { this.onIdentify?.(); return { instanceId: this.hostId, version: "1" }; },
          [CH.getState]: () => ({ projects: [] }),
        }, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
    });
  }

  get origin() { return `https://127.0.0.1:${this.server.port}`; }
  invite() { return `${this.origin}/?pair=${this.invites.create().code}&fp=${encodeURIComponent(this.server.tlsFingerprint!)}`; }
  binding(credentialRef: string) {
    return { hostId: this.hostId, origin: this.origin, tlsFingerprint: this.server.tlsFingerprint!, credentialRef };
  }

  approve(other: Host, credentialRef: string, peerCredentials: PeerCredentials) {
    const peerId = this.incoming.getByInstanceId(other.hostId)!.peerId;
    const config = [{ approved: true, ...other.binding(credentialRef), peerId, agents: [{ agentId: other.ref.agentId, label: "Remote" }] }];
    this.peers = new AgentPeers({ store: this.store, hostId: this.hostId, peerCredentials, now: Date.now,
      env: { OMP_UI_AGENT_PEERS: JSON.stringify(config) }, changed: () => {} });
    this.peers.start();
  }

  submit(intent: AgentIntent, revision?: number) {
    const expectedRevision = revision ?? Number(this.store.db.prepare("SELECT revision FROM agents").get()!.revision);
    const answer = this.store.apply(operator, { requestId: randomUUID(), target: this.ref, expectedRevision, intent }, Date.now());
    expect(answer.status).toBe("accepted");
    return answer.id;
  }

  grant(direction: "To" | "From") {
    const resource = this.peers.list().find(r => r.label === `${direction} Remote · status`)!;
    const id = this.submit({ kind: "grant", grant: { source: "peer", resourceId: resource.id, peer: resource.peer,
      verb: "status", fields: ["state"], effect: "allow", expiresAt: null } });
    return this.store.snapshot(operator, { page: "agent", ref: this.ref }).grants.find(g => g.id === id)!;
  }
}

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.stop();
  await Promise.all(hosts.map(h => h.peers?.dispose()));
  await Promise.all(hosts.map(h => h.server?.close()));
  for (const h of hosts.splice(0)) {
    h.store.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

async function paired() {
  const desktop = new Host();
  const lite = new Host();
  await desktop.listen();
  await lite.listen();
  const file = join(desktop.dir, "remote-instances.json");
  const store = new RemoteInstanceStore(file, desktop.key);
  const manager = new RemoteInstanceManager({ store, localInstanceId: () => desktop.hostId, localVersion: "1",
    send: () => {}, sendToRenderers: () => {}, broadcast: async () => {} });
  managers.push(manager);
  await manager.add({ url: lite.invite(), nickname: "Lite", secret: { kind: "pair", value: "" } });
  const [joined] = manager.summaries();
  expect(joined.status).toBe("joined");
  const path = join(lite.dir, `agent-peer-${desktop.hostId}.invite`);
  fs.writeFileSync(path, desktop.invite(), { mode: 0o600 });
  const initial = litePeerCredentials(lite.dir, lite.hostId, lite.incoming, lite.key);
  expect(await initial.pair(new AbortController().signal)).toBe(true);
  expect(fs.existsSync(path)).toBe(false);
  // Re-open the sealed Lite file through the admitted owner lifecycle.
  const outbound = litePeerCredentials(lite.dir, lite.hostId, lite.incoming, lite.key);
  lite.approve(desktop, desktop.hostId, outbound);
  desktop.approve(lite, joined.id, { inbound: desktop.incoming, outbound: manager.peerCredentials });
  return { desktop, lite, manager, outbound, id: joined.id, file };
}

it("resolves the approved joins in both directions; a Lite machine credential cannot open general Fleet sockets", async () => {
  const { desktop, lite, manager, outbound, id, file } = await paired();
  const approvedId = lite.incoming.getByInstanceId(desktop.hostId)!.peerId;
  const grant = lite.grant("To");
  const from = desktop.grant("From");
  lite.submit({ kind: "send", text: "Private question" });
  const result = await lite.peers.invoke(lite.store.claimDue(Date.now(), 1)[0], grant, "Private", new AbortController().signal);
  expect(JSON.parse(result).status).toEqual({ state: "active" });
  expect(desktop.wire).toMatchObject([{ verb: "status", payload: "" }]);
  expect(lite.wire).toMatchObject([{ verb: "validate", payload: "" }]);
  const machine = outbound.outbound(lite.hostId, desktop.binding(desktop.hostId))!;
  expect(desktop.incoming.match(machine)).toMatchObject({ agentOnly: true, instanceId: lite.hostId });
  await expect(connectInstanceClient(desktop.origin, machine, { tlsFingerprint: desktop.server.tlsFingerprint })).rejects.toThrow();
  const sealed = fs.readFileSync(join(lite.dir, "agent-peer-credentials.json"), "utf8");
  expect(`${sealed}${fs.readFileSync(file, "utf8")}${JSON.stringify([manager.summaries(), desktop.wire, lite.wire, result])}`)
    .not.toMatch(/Private|ompui_peer_|\?pair=/);
  const ref = lite.binding(id);
  const reopened = new RemoteInstanceStore(file, desktop.key);
  expect(reopened.pairedCredential(desktop.hostId, ref, false)).toBeTruthy();
  expect(new RemoteInstanceStore(file, cipher()).pairedCredential(desktop.hostId, ref, false)).toBeNull();
  const tampered = JSON.parse(fs.readFileSync(file, "utf8"));
  tampered.instances[0].url = desktop.origin;
  const swapped = join(desktop.dir, "swapped.json");
  fs.writeFileSync(swapped, JSON.stringify(tampered), { mode: 0o600 });
  const altered = new RemoteInstanceStore(swapped, desktop.key);
  expect(altered.pairedCredential(desktop.hostId, { ...ref, origin: desktop.origin }, false)).toBeNull();
  expect(altered.credential(id)).toBeNull();
  expect(manager.peerCredentials(desktop.hostId, { ...ref, hostId: randomUUID() })).toBeNull();
  expect(manager.peerCredentials(desktop.hostId, { ...ref, origin: desktop.origin })).toBeNull();
  expect(manager.peerCredentials(desktop.hostId, { ...ref, tlsFingerprint: desktop.server.tlsFingerprint! })).toBeNull();
  // Even an identical token re-entered via the manual login field is not a pairing.
  await manager.update(id, { secret: { kind: "token", value: reopened.credential(id)! } });
  expect(desktop.peers.list()).toEqual([]);
  await manager.update(id, { url: lite.invite() });
  expect(desktop.peers.list().some(r => r.id === from.resourceId)).toBe(true);
  await manager.remove(id);
  expect(desktop.peers.list()).toEqual([]);
  // Another unapproved pairing with the same host ID cannot replace an approved peer ID.
  lite.incoming.revoke(approvedId);
  expect(lite.peers.list()).toEqual([]);
});

it("does not transmit work revoked during the pinned machine identity request", async () => {
  const { desktop, lite } = await paired();
  const grant = desktop.grant("To");
  lite.grant("From");
  desktop.submit({ kind: "send", text: "Check status" });
  let revoked = false;
  lite.onIdentify = () => {
    lite.onIdentify = undefined;
    desktop.submit({ kind: "revoke", grantId: grant.id }, grant.revision);
    revoked = true;
  };
  const run = desktop.store.claimDue(Date.now(), 1)[0];
  await expect(desktop.peers.invoke(run, grant, "", new AbortController().signal)).rejects.toThrow();
  expect(revoked).toBe(true);
  expect(lite.wire.filter(e => e.verb !== "stop")).toEqual([]);
  expect(lite.store.db.prepare("SELECT * FROM peer_dispatches").all()).toEqual([]);
});

it("refuses unsafe invite files, a changed pin, a missing cipher, or an already cancelled pairing", async () => {
  const owner = new Host();
  const lite = new Host();
  await owner.listen();
  hosts.push(lite);
  const path = join(lite.dir, `agent-peer-${owner.hostId}.invite`);
  const url = owner.invite();
  fs.writeFileSync(path, url, { mode: 0o600 });
  const credentials = litePeerCredentials(lite.dir, lite.hostId, lite.incoming, lite.key);
  const signal = new AbortController().signal;
  expect(await credentials.pair(AbortSignal.abort())).toBe(false);
  const locked = litePeerCredentials(lite.dir, lite.hostId, lite.incoming, { ...lite.key, available: false });
  expect(await locked.pair(signal)).toBe(false);
  if (process.platform !== "win32") {
    fs.chmodSync(path, 0o644);
    expect(await credentials.pair(signal)).toBe(false);
    fs.chmodSync(path, 0o600);
  }
  fs.writeFileSync(path, `${url}&t=untrusted`);
  expect(await credentials.pair(signal)).toBe(false);
  fs.writeFileSync(path, url.replace(encodeURIComponent(owner.server.tlsFingerprint!), `sha256:${"x".repeat(43)}`));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await credentials.pair(signal)).toBe(false);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("?pair=");
  expect(owner.incoming.list()).toEqual([]);
  fs.writeFileSync(path, url);
  expect(await credentials.pair(signal)).toBe(true);
  expect(owner.incoming.list()).toMatchObject([{ agentOnly: true }]);
});

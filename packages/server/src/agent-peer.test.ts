import { afterEach, describe, expect, it, vi } from "vitest";
import { CH, REMOTE_PROXY_CHANNELS, type ChannelTable } from "@omp-ui/core";
import {
  AGENT_PEER_CHANNEL, AgentPeerTransport, parsePeerEnvelope, peerDigest,
  type PeerEnvelope, type PeerPair, type PeerReceipt,
} from "./agent-peer";
import { connectInstanceClient, type InstanceClient } from "./client";
import { startRemoteServer, type RemoteAuthContext } from "./index";
import { REMOTE_CLOSE_REVOKED } from "./protocol";
import { generateSelfSignedCert } from "./tls";

const token = `ompui_peer_${"a".repeat(43)}`;
const source = { hostId: "A", agentId: "one" };
const target = { hostId: "B", agentId: "two" };
const pair: PeerPair = {
  origin: "https://example.invalid", peerId: "b".repeat(22),
  credential: () => token, tlsFingerprint: `sha256:${"c".repeat(43)}`,
};
const auth: Extract<RemoteAuthContext, { kind: "peer" }> = {
  kind: "peer", peerId: pair.peerId, instanceId: source.hostId, label: "A", credentialDigest: "opaque",
};

function request(overrides: Partial<PeerEnvelope> = {}): PeerEnvelope {
  const body = {
    v: 1 as const, dispatchId: "dispatch", rootId: "root", source, target,
    verb: "question" as const, fields: ["question"], payload: "When?", epoch: 1,
    expiresAt: Date.now() + 60_000, reservation: "call:1", idempotencyKey: "key", ...overrides,
  };
  return { ...body, requestDigest: peerDigest(body) };
}

function answer({ requestDigest, dispatchId }: PeerEnvelope): PeerReceipt {
  return { requestDigest, dispatchId, state: "done", reply: "Tuesday", usage: { input: 3, output: 2 } };
}

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.useRealTimers();
});

function transport(options: Partial<ConstructorParameters<typeof AgentPeerTransport>[0]> = {}) {
  const peer = new AgentPeerTransport({ hostId: "B", pair: () => pair, authorize: () => true, receive: async (_, e) => answer(e), ...options });
  cleanup.push(() => peer.stop());
  return peer;
}

describe("agent machine protocol", () => {
  it("binds the verified token ID and both endpoint identities before calling the owner's grant check", async () => {
    const receive = vi.fn(async (_id: string, e: PeerEnvelope) => answer(e));
    const peer = transport({ receive });
    const e = request();
    const intruders: RemoteAuthContext[] = [
      { kind: "shared", credentialDigest: "opaque" },
      { ...auth, instanceId: "C" }, { ...auth, peerId: "d".repeat(22) },
    ];
    for (const who of intruders) await expect(peer.handle(who, [e])).rejects.toThrow();
    for (const args of [[e, { sender: "A" }], [request({ expiresAt: Date.now() })],
      [request({ target: { ...target, hostId: "C" } })], [request({ source: target })]]) {
      await expect(peer.handle(auth, args)).rejects.toThrow();
    }
    await expect(transport({ pair: () => null, receive }).handle(auth, [e])).rejects.toThrow();
    expect(receive).not.toHaveBeenCalled();
    await expect(peer.handle(auth, [e])).resolves.toEqual(answer(e));
    expect(receive).toHaveBeenCalledWith("A", e);
  });

  it("rejects unknown capabilities, oversized UTF-8, duplicate fields and any tampering after digest", () => {
    const e = request();
    for (const bad of [
      { ...e, hop: 2 }, { ...e, source: { ...source, token } }, { ...e, payload: "alternate" },
      { ...e, rootId: "other" }, { ...e, target: { ...target, agentId: "three" } }, { ...e, v: 2 },
      request({ payload: "é".repeat(16_385) }), request({ payload: token }), request({ fields: [] }),
      request({ epoch: -1 }), request({ fields: ["state", "state"] }),
      request({ verb: "stop" }), request({ verb: "status", fields: ["private"], payload: "" }),
      request({ verb: "host:manage" as PeerEnvelope["verb"] }),
    ]) expect(parsePeerEnvelope(bad)).toBeNull();
  });

  it("limits status and its reconciled receipt to requested typed fields", async () => {
    for (const verb of ["status", "query"] as const) {
      const e = request({ verb, payload: "", fields: ["pending"] });
      const base = { requestDigest: e.requestDigest, dispatchId: e.dispatchId, state: "done" } as const;
      for (const extra of [{ status: { pending: -1 } }, { status: { pending: "secret" } }, { status: { state: "paused" } },
        { reply: "secret" }, { private: true }, { dispatchId: "other" }, { requestDigest: "wrong" }, { usage: { input: 0, output: 1 } }]) {
        const peer = transport({ receive: async () => ({ ...base, ...extra }) as PeerReceipt });
        await expect(peer.handle(auth, [e])).rejects.toThrow();
      }
      const valid = { ...base, status: { pending: 2 } };
      await expect(transport({ receive: async () => valid }).handle(auth, [e])).resolves.toEqual(valid);
    }
  });

  it("refuses non-pinned, shared and non-direct destinations before any credential leaves", async () => {
    const connect = vi.fn<typeof connectInstanceClient>();
    for (const config of [
      { origin: "http://example.invalid" }, { origin: `${pair.origin}?t=bad` }, { origin: `${pair.origin}/nested` },
      { tlsFingerprint: "" }, { credential: () => null }, { credential: () => "a".repeat(43) },
      { credential: () => { throw new Error(token); } }, { peerId: "" },
    ]) {
      const sender = transport({ hostId: "A", pair: () => ({ ...pair, ...config }), connect });
      await expect(sender.requestPeer(target, request())).rejects.toThrow(/^Agent peer unavailable$/);
    }
    const sender = transport({ hostId: "A", connect });
    await expect(sender.requestPeer({ ...target, agentId: "other" }, request())).rejects.toThrow();
    await expect(sender.requestPeer(target, request({ source: { ...source, hostId: "C" } }))).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  });

  it("uses a direct pinned socket isolated from human requests and refuses identity drift", async () => {
    const receive = vi.fn(async (_id: string, e: PeerEnvelope) => answer(e));
    const owner = transport({ receive });
    let identity = "B";
    const verifyPeerToken = vi.fn((value: string) => value === token ? auth : null);
    const { certPem, keyPem } = generateSelfSignedCert();
    const server = await startRemoteServer({
      bind: "localhost", port: 0, token: "shared", webRoot: "/nonexistent-web-root", tls: { cert: certPem, key: keyPem },
      agentPeer: owner.handle,
      fleetPeers: { verifyPeerToken, redeemInvite: () => ({ status: 403, error: "disabled" }) },
      host: {
        handlers: () => ({ request: {
          [CH.getInstanceIdentity]: () => ({ instanceId: identity, version: "1" }), [CH.getState]: () => "private",
        }, notify: {} }) as unknown as ChannelTable,
        addSink: () => () => {},
      },
    });
    cleanup.push(() => server.close());
    const origin = `https://127.0.0.1:${server.port}`;
    const tlsFingerprint = server.tlsFingerprint!;
    const edge = { ...pair, origin, tlsFingerprint };
    const e = request();
    const wrongPin = transport({ hostId: "A", pair: () => ({ ...pair, origin }) });
    await expect(wrongPin.requestPeer(target, e)).rejects.toThrow();
    expect(verifyPeerToken).not.toHaveBeenCalled();
    expect(REMOTE_PROXY_CHANNELS.has(AGENT_PEER_CHANNEL)).toBe(false);
    for (const credential of [token, "shared"]) {
      const client = await connectInstanceClient(origin, credential, { tlsFingerprint });
      cleanup.push(() => client.close());
      await expect(client.request(AGENT_PEER_CHANNEL, [e])).rejects.toThrow();
    }
    const machine = await connectInstanceClient(origin, token, { machine: true, tlsFingerprint });
    cleanup.push(() => machine.close());
    await expect(machine.request(CH.getState, [])).rejects.toThrow();
    identity = "C";
    await expect(transport({ hostId: "A", pair: () => edge }).requestPeer(target, e)).rejects.toThrow();
    expect(receive).not.toHaveBeenCalled();
    identity = "B";
    const sender = transport({ hostId: "A", pair: () => edge });
    await expect(sender.requestPeer(target, e)).resolves.toEqual(answer(e));
    expect(receive).toHaveBeenCalledExactlyOnceWith("A", e);
    // Revocation tears down an active pinned connection; an in-flight send cannot fall through to a human route.
    verifyPeerToken.mockReturnValue(null);
    server.disconnectPeer(pair.peerId);
    await expect(sender.requestPeer(target, request({ dispatchId: "revoked" }))).rejects.toThrow();
    expect(receive).toHaveBeenCalledTimes(1);
  });

  it("rechecks approval after identity and rejects an answer bound to a different dispatch", async () => {
    let approved = true;
    let withdraw = true;
    const deliveries: string[] = [];
    const connect = async (): Promise<InstanceClient> => ({
      async request<T>(channel: string, args: unknown[]) {
        if (channel === "instance:identity") {
          if (withdraw) approved = false;
          return { instanceId: "B", version: "1" } as T;
        }
        const e = args[0] as PeerEnvelope;
        deliveries.push(e.dispatchId);
        return answer(request({ dispatchId: "another" })) as T;
      },
      onEvent() {}, onClose() {}, close() {}, notify() {},
    });
    const sender = transport({ hostId: "A", connect, pair: () => approved ? pair : null });
    await expect(sender.requestPeer(target, request())).rejects.toThrow();
    expect(deliveries).toEqual([]);
    withdraw = false;
    approved = true;
    await expect(sender.requestPeer(target, request())).rejects.toThrow();
    expect(deliveries).toEqual(["dispatch"]);
  });

  it("checks each dispatch after a shared identity handshake and on the reconnected socket", async () => {
    vi.useFakeTimers();
    let allowed = true;
    let disconnect!: (code: number, reason: string) => void;
    const sent: string[] = [];
    const connect = vi.fn(async (): Promise<InstanceClient> => ({
      async request<T>(channel: string, args: unknown[]) {
        if (channel === "instance:identity") {
          await Promise.resolve();
          allowed = false;
          return { instanceId: "B", version: "1" } as T;
        }
        const e = args[0] as PeerEnvelope;
        sent.push(e.dispatchId);
        return answer(e) as T;
      },
      onClose: close => { disconnect = close; }, onEvent() {}, close() {}, notify() {},
    }));
    const sender = transport({ hostId: "A", connect, authorize: e => e.dispatchId === "live" || allowed });
    const wait = sender.requestPeer(target, request());
    const live = request({ dispatchId: "live" });
    await Promise.all([expect(wait).rejects.toThrow(), expect(sender.requestPeer(target, live)).resolves.toEqual(answer(live))]);
    disconnect(1006, "lost");
    allowed = true;
    vi.advanceTimersByTime(1000);
    const query = request({ verb: "query", payload: "" });
    await expect(sender.requestPeer(target, query)).rejects.toThrow();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(sent).toEqual(["live"]);
  });

  it("shares a single dial, reconnects without replay, and requires rotation after revocation", async () => {
    vi.useFakeTimers();
    const sends: string[] = [];
    const connections: Array<(code: number, reason: string) => void> = [];
    let credential = token;
    const connect = vi.fn(async (): Promise<InstanceClient> => ({
      async request<T>(channel: string, args: unknown[]) {
        if (channel === "instance:identity") return { instanceId: "B", version: "1" } as T;
        const e = args[0] as PeerEnvelope;
        sends.push(e.dispatchId);
        return answer(e) as T;
      },
      onClose: (close) => { connections.push(close); },
      onEvent() {}, close() {}, notify() {},
    }));
    const sender = transport({ hostId: "A", connect, pair: () => ({ ...pair, credential: () => credential }) });
    const send = (dispatchId: string) => sender.requestPeer(target, request({ dispatchId }));
    await Promise.all([send("first"), send("second")]);
    expect(connect).toHaveBeenCalledTimes(1);
    connections[0](1006, "lost");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(sends.sort()).toEqual(["first", "second"]);
    connections[1](REMOTE_CLOSE_REVOKED, "revoked");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(send("denied")).rejects.toThrow();
    expect(connect).toHaveBeenCalledTimes(2);
    credential = `ompui_peer_${"x".repeat(43)}`;
    await send("new");
    connections[2](1006, "lost");
    sender.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(send("late")).rejects.toThrow();
    expect(connect).toHaveBeenCalledTimes(3);
    expect(sends).toEqual(["first", "second", "new"]);
  });
});

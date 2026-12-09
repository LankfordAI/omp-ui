/* global process, console */
/* Join proof (issue #1010 gate 2, CI-safe part): two real host-lite members boot
   over the real transport (fake session bundles, no Electron, no omp spawn) and
   each answers the other's owner-side handshake. The live desktop-owner proof
   is separate: dev:headless per docs/development.md — never launch the visible
   app for a check, and target instances by port, never process name (#858).

   Run after integration: node --import tsx packages/host-lite/proofs/join-two-instances.mjs */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { connectInstanceClient } from "@omp-ui/server";
import { startLiteFleetMember } from "../src/index.ts";
import { CH } from "@omp-ui/core";
import { RemoteSwarmWorkerRelay } from "../../desktop/src/main/swarm-worker-relay.ts";

function fakeSessions(tag) {
  const sinks = new Set();
  const emit = (channel, args) => {
    for (const sink of sinks) sink(channel, args);
  };
  const swarmWorkerRelay = new RemoteSwarmWorkerRelay(emit);
  const parkedTabs = [];
  const resumedTabs = [];
  return {
    swarmWorkerRelay,
    parkedTabs,
    resumedTabs,
    handlers: {
      [CH.swarmWorkerPark]: (tabId) => {
        parkedTabs.push(tabId);
        return true;
      },
      [CH.swarmWorkerResume]: (tabId, initialCommands) => {
        resumedTabs.push({ tabId, initialCommands });
      },
      [CH.swarmWorkerToolReply]: (reply) => {
        swarmWorkerRelay.deliverReply(reply);
      },
    },
    on: (cb) => {
      sinks.add(cb);
      return () => sinks.delete(cb);
    },
    dispose: async () => {
      swarmWorkerRelay.dispose();
      sinks.clear();
    },
    state: () => ({
      projects: [
        {
          project: { path: `/tmp/proof-${tag}`, displayName: `proof-${tag}` },
          sessions: [],
        },
      ],
      chats: [],
      spawnGate: { model: null, advisorModel: null },
      remoteInstances: [],
      fleetPending: [],
      fleetTerminals: [],
      modelFavorites: [],
    }),
  };
}

async function freePort() {
  const server = net.createServer();
  const { promise: listening, resolve: listen } = Promise.withResolvers();
  server.listen(0, "127.0.0.1", listen);
  await listening;
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const { promise: closed, resolve: onClose } = Promise.withResolvers();
  server.close(() => onClose());
  await closed;
  return port;
}

const roots = [];
function tmpRoot(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `omp-lite-proof-${name}-`));
  fs.chmodSync(dir, 0o700);
  roots.push(dir);
  return dir;
}

/** Boot one member on a loopback port of its own. */
async function member(name) {
  const dir = tmpRoot(name);
  const { Registry } = await import("@omp-ui/core");
  const registry = Registry.load(path.join(dir, "registry.json"));
  registry.setSettings({ remoteEnabled: true, remoteBind: "localhost", remotePort: await freePort() });
  const sessions = fakeSessions(name);
  const instance = await startLiteFleetMember({
    dataDir: dir,
    version: "0.0.0-proof",
    sessions,
    log: () => {},
  });
  return { ...instance, sessions };
}

let exitCode = 0;
try {
  const a = await member("a");
  const b = await member("b");
  // Mutual owner-side handshake: each side is dialed with its own credential
  // (that is what RemoteInstanceManager does to a joined member).
  const ids = [];
  for (const host of [a, b]) {
    const scheme = host.remote.state.tlsFingerprint ? "https" : "http";
    const client = await connectInstanceClient(
      `${scheme}://127.0.0.1:${host.remote.state.port}`,
      host.registry.getSetting("remoteToken"),
      { tlsFingerprint: host.remote.state.tlsFingerprint },
    );
    try {
      const identity = await client.request("instance:identity", []);
      assert.equal(typeof identity.instanceId, "string");
      assert.ok(identity.instanceId.length > 0);
      assert.equal(identity.version, "0.0.0-proof");
      ids.push(identity.instanceId);
      const state = await client.request("state:get", []);
      assert.ok(Array.isArray(state.projects), "projects must be ProjectGroup[]");
      assert.ok(Array.isArray(state.modelFavorites));
    } finally {
      client.close();
    }
  }
  // Self-detection guard (ADR-0028): two members never share an id, or the
  // owner would classify its own member as `self` and refuse the join.
  assert.notEqual(ids[0], ids[1]);
  // Wrong credential refused: member auth is real transport auth, not ceremony.
  const aScheme = a.remote.state.tlsFingerprint ? "https" : "http";
  await assert.rejects(
    connectInstanceClient(`${aScheme}://127.0.0.1:${a.remote.state.port}`, "wrong-token", {
      tlsFingerprint: a.remote.state.tlsFingerprint,
    }),
  );
  // Cross-host remote swarm worker relay round-trip over the real TLS WS transport:
  // member `b` emits `swarm:workerToolCall` via RemoteSwarmWorkerRelay; coordinator
  // receives the event, validates payload, replies over `swarm:workerToolReply`,
  // and asserts the member's relay resolves with the exact coordinator reply.
  const bScheme = b.remote.state.tlsFingerprint ? "https" : "http";
  const coordClient = await connectInstanceClient(
    `${bScheme}://127.0.0.1:${b.remote.state.port}`,
    b.registry.getSetting("remoteToken"),
    { tlsFingerprint: b.remote.state.tlsFingerprint },
  );
  try {
    const receivedCalls = [];
    coordClient.onEvent((channel, args) => {
      if (channel !== CH.onSwarmWorkerToolCall) return;
      const payload = args[0];
      receivedCalls.push(payload);
      assert.equal(payload.swarmId, "swarm-proof-1");
      assert.equal(payload.memberId, "worker-remote-1");
      assert.equal(payload.tool, "omp-ui_swarm_post");
      assert.deepEqual(payload.args, {
        postId: "post-proof-1",
        kind: "finding",
        body: "hello from remote worker",
      });
      void coordClient.request(CH.swarmWorkerToolReply, [
        {
          callId: payload.callId,
          result: { ok: true, text: "posted #1 (post-proof-1)" },
        },
      ]);
    });

    const relayResult = await b.sessions.swarmWorkerRelay.call({
      swarmId: "swarm-proof-1",
      memberId: "worker-remote-1",
      sessionId: "sess-proof-1",
      tool: "omp-ui_swarm_post",
      args: {
        postId: "post-proof-1",
        kind: "finding",
        body: "hello from remote worker",
      },
    });
    assert.equal(receivedCalls.length, 1);
    assert.deepEqual(relayResult, { ok: true, text: "posted #1 (post-proof-1)" });

    // Park & resume round-trip over the real WS transport.
    const parked = await coordClient.request(CH.swarmWorkerPark, ["tab-remote-1"]);
    assert.equal(parked, true);
    assert.deepEqual(b.sessions.parkedTabs, ["tab-remote-1"]);

    const wakeFrames = [{ type: "prompt", message: "wake up" }];
    await coordClient.request(CH.swarmWorkerResume, ["tab-remote-1", wakeFrames]);
    assert.deepEqual(b.sessions.resumedTabs, [{ tabId: "tab-remote-1", initialCommands: wakeFrames }]);
  } finally {
    coordClient.close();
  }
  console.log(
    "join proof OK: mutual handshake, state shape, distinct ids, token rejection, cross-host swarm worker relay + park/resume",
  );
} catch (err) {
  console.error("join proof FAILED:", err);
  exitCode = 1;
} finally {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
  process.exit(exitCode);
}

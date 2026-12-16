import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { CH, ProviderKeys, Registry, dispatchRequest } from "@omp-ui/core";
import type { Command, Receipt } from "@omp-ui/core/agents/types";
import { connectInstanceClient, withRemoteAuth } from "@omp-ui/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSessionBundle } from "../bundle-artifact";
import { LITE_EXIT, runLiteCli } from "../cli";
import { acquireDataDirLockAsync, DataDirLockedError } from "../data-dir-lock";
import { requestLocalAgents, requestLocalControl } from "../local-control";
import { applyAgentsEnvOverride, startLiteFleetMember, type LiteInstance } from "../serve";
import type { LiteSessionBundle, LiteSessionBundleDependencies } from "./entry";

// Exercise the production bundle boundary (including the separate core copy)
// without using a real model, user's data dir, native binary or LAN listener.
let artifact: { createSessionBundle(input: Record<string, unknown>): LiteSessionBundle };
let dataDir: string;
let registryFile: string;
let live: LiteInstance | undefined;
const create: Command = {
  requestId: randomUUID(), target: null, expectedRevision: 0,
  intent: { kind: "create", name: "Atlas", avatar: "A", purpose: "Private test outcome", modelId: null, timeZone: "UTC" },
};
const verified = { key: "test", version: "test", transport: "rpc-host-tools" } as const;
const shared = { kind: "shared", credentialDigest: "test" } as const;
const peer = { kind: "peer", peerId: "peer", instanceId: randomUUID(), label: "Peer", credentialDigest: "test" } as const;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lite-agents-"));
  registryFile = path.join(dataDir, "registry.json");
});

afterEach(async () => {
  await live?.stop();
  live = undefined;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runLiteCli(["agents", ...args], {
    io: { stdout: line => output.push(line), stderr: line => errors.push(line), env },
    resolveDataDir: () => dataDir,
    serve: async () => { throw new Error("Agent control must never boot a daemon"); },
    connect: connectInstanceClient,
  });
  return { code, out: output.join("\n"), err: errors.join("\n") };
}

it("validates a tri-state override without silently accepting a typo or erasing an existing setting", () => {
  const registry = Registry.load(registryFile);
  for (const [value, expected] of [[" 1 ", true], ["0", false], ["TRUE", true], [" False ", false]] as const) {
    expect(applyAgentsEnvOverride(registry, { OMP_UI_LITE_AGENTS: value })).toBe(expected);
    expect(registry.getSetting("persistentAgentsEnabled")).toBe(expected);
  }
  registry.setSetting("persistentAgentsEnabled", true);
  expect(applyAgentsEnvOverride(registry, {})).toBeNull();
  expect(applyAgentsEnvOverride(registry, { OMP_UI_LITE_AGENTS: "  " })).toBeNull();
  expect(() => applyAgentsEnvOverride(registry, { OMP_UI_LITE_AGENTS: "yes" })).toThrow(/OMP_UI_LITE_AGENTS/);
  expect(registry.getSetting("persistentAgentsEnabled")).toBe(true);
});

it("keeps offline status read-only and refuses conflicting, malformed, and unlocked offline edits", async () => {
  expect(await cli([])).toMatchObject({ code: 0, out: expect.stringMatching(/disabled.*offline/) });
  expect(await cli(["enable", "--force"])).toMatchObject({ code: LITE_EXIT.USAGE });
  expect(await cli(["enable"], { OMP_UI_LITE_AGENTS: "0" })).toMatchObject({ code: 1, err: expect.stringMatching(/override/) });
  expect(fs.readdirSync(dataDir)).toEqual([]);
  expect(await cli(["disable"])).toMatchObject({ code: 0 });
  expect(fs.existsSync(registryFile)).toBe(false);
  expect(await cli(["enable"])).toMatchObject({ code: 0, out: expect.stringMatching(/enabled.*offline/) });
  const lock = await acquireDataDirLockAsync(dataDir);
  try {
    for (const action of ["disable", "stop-all"]) {
      expect(await cli([action])).toMatchObject({ code: 1, err: expect.stringMatching(/locked|owns/) });
    }
  } finally {
    if (lock.releaseAsync) await lock.releaseAsync();
    else lock.release();
  }
  const registry = Registry.load(registryFile);
  expect(registry.getSetting("persistentAgentsEnabled")).toBe(true);
  expect(registry.getSetting("remoteEnabled")).toBe(true);
  expect(fs.existsSync(path.join(dataDir, "agents"))).toBe(false);
});

async function boot(env: NodeJS.ProcessEnv = {}, agentProbe: LiteSessionBundleDependencies["agentProbe"] = async () => verified) {
  let sessions!: LiteSessionBundle;
  const instance = await startLiteFleetMember({
    dataDir, env, listen: false, log: () => {},
    buildSessions: async ({ registry, instanceId, agentsOverride }) => {
      const providerKeys = new ProviderKeys(path.join(dataDir, "provider-keys.json"), {
        available: false, backend: "none", encrypt: () => Buffer.alloc(0), decrypt: () => "",
      }, {});
      sessions = artifact.createSessionBundle({
        registry, registryFile, instanceId, agentsOverride, env, agentProbe, providerKeys,
        getOmpPath: () => "/test/omp",
        getSessionsRoot: () => path.join(dataDir, "sessions"),
        getArchiveRoot: () => path.join(dataDir, "archive"),
        getWorktreesRoot: () => path.join(dataDir, "worktrees"),
        getChatsRoot: () => path.join(dataDir, "chats"),
        pullRequestsEnabled: false,
        devicePane: {
          encodeJpeg: () => { throw new Error("No device pane"); },
          agentDeviceBin: async () => null,
          stateDir: () => path.join(dataDir, "agent-device"),
        },
      });
      return sessions;
    },
  });
  live = instance;
  const table = instance.backend.handlers();
  const request = (channel: string, value: unknown) => withRemoteAuth(shared, () => dispatchRequest(table, channel, [value]));
  return { instance, sessions, table, request };
}

describe("bundled agent owner", () => {
  let buildDir: string;
  beforeAll(async () => {
    // Each suite owns its output; bundle.test.ts cleans its own .build in parallel.
    buildDir = fs.mkdtempSync(path.join(import.meta.dirname, ".agents-"));
    const file = path.join(buildDir, "session-bundle.mjs");
    const script = path.resolve(import.meta.dirname, "../../scripts/bundle-session.mjs");
    await promisify(execFile)(process.execPath, [script, "--outfile", file]);
    artifact = await loadSessionBundle(file);
  }, 120_000);
  afterAll(() => fs.rmSync(buildDir, { recursive: true, force: true }));

  it("starts dark, allows only local enablement and reauthorizes queries and commands on every call", async () => {
    const probe = vi.fn(async () => verified);
    const { instance, sessions, table, request } = await boot({}, probe);
    expect(await instance.backend.state()).not.toHaveProperty("agentsProtocol");
    await expect(request(CH.commandAgent, create)).rejects.toThrow(/disabled/i);
    await expect(request(CH.setPersistentAgentsEnabled, true)).rejects.toThrow(/unknown channel/i);
    await expect(requestLocalControl({ dataDir, method: "POST", path: "/agents/enable", body: { actor: "operator" } }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(probe).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dataDir, "agents"))).toBe(false);

    const events: unknown[][] = [];
    const states: unknown[] = [];
    const disconnect = instance.backend.addSink((channel, args) => {
      if (channel === CH.onAgentsChanged) events.push(args);
      if (channel === CH.onStateChanged) states.push(args[0]);
    });
    expect(await cli(["enable"])).toMatchObject({ code: 0, out: expect.stringContaining("verified") });
    expect(states.at(-1)).toMatchObject({ persistentAgentsEnabled: true, agentsProtocol: 1,
      agentFeatures: { hostId: instance.instanceId, isolation: "verified" } });
    for (const [channel, input] of [[CH.getAgents, { page: "roster" }], [CH.commandAgent, create]] as const) {
      await expect(dispatchRequest(table, channel, [input])).rejects.toThrow(/operator/i);
      await expect(withRemoteAuth(peer, () => dispatchRequest(table, channel, [input]))).rejects.toThrow(/operator/i);
      await expect(request(channel, { ...input, actor: shared })).rejects.toThrow(/invalid/i);
    }
    expect(await request(CH.commandAgent, create)).toMatchObject({ status: "accepted" });
    expect(events).toEqual([[instance.instanceId, expect.any(Number)]]);
    expect(JSON.stringify(await instance.backend.state())).not.toContain("Private test outcome");
    disconnect();
    expect(await request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [{ name: "Atlas", state: "active" }] });
    expect(await cli(["stop-all"])).toMatchObject({ code: 0, out: expect.stringContaining("stop-all: accepted") });
    expect(await request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [{ state: "paused" }] });
    const disable = sessions.agentsControl.disable();
    await expect(request(CH.commandAgent, create)).rejects.toThrow();
    expect(await disable).toMatchObject({ enabled: false, ready: false });
    expect(await instance.backend.state()).not.toHaveProperty("agentsProtocol");
    expect(await cli(["enable"])).toMatchObject({ code: 0 });
    expect(await request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [{ name: "Atlas", state: "paused" }] });
  });

  it("denies promotions from Private, ambiguous and missing session identities", async () => {
    const privateId = randomUUID();
    const ambiguousId = randomUUID();
    const sessions = [privateId, ambiguousId, ambiguousId].map(sessionId => ({
      tabId: randomUUID(), sessionId, private: sessionId === privateId, projectCwd: dataDir,
      lineageDir: randomUUID(), mode: "rpc-ui", launchedAt: new Date(0).toISOString(), cachedTitle: null, cachedModified: null,
    }));
    fs.writeFileSync(registryFile, JSON.stringify({ schemaVersion: 1, sessions }));
    const owner = await boot({ OMP_UI_LITE_AGENTS: "true" });
    await owner.sessions.agents.boot();
    expect(owner.instance.registry.sessions.map(record => record.sessionId)).toEqual([privateId, ambiguousId, ambiguousId]);
    for (const sessionId of [privateId, ambiguousId, randomUUID()]) {
      expect(await owner.request(CH.commandAgent, {
        requestId: randomUUID(), expectedRevision: 0, target: null,
        intent: { kind: "promote", sessionId, name: "Atlas", messageIds: [randomUUID()], knowledgeIds: [], suggestions: [] },
      })).toMatchObject({ status: "blocked", reason: expect.stringMatching(/private|missing/i) });
    }
    expect(await owner.request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [] });
  });

  it("cancels an in-flight enable and never re-admits a late probe result", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const result = Promise.withResolvers<typeof verified>();
    const { sessions, instance, request } = await boot({}, (_, signal) => {
      started.resolve(signal);
      return result.promise;
    });
    const enabling = sessions.agentsControl.enable();
    const signal = await started.promise;
    const disabling = sessions.agentsControl.disable();
    try {
      expect(signal.aborted).toBe(true);
      expect(instance.registry.getSetting("persistentAgentsEnabled")).toBe(false);
    } finally {
      result.resolve(verified);
      await Promise.all([enabling, disabling]);
    }
    expect(await requestLocalAgents(dataDir, "status")).toMatchObject({ enabled: false, ready: false });
    expect(await instance.backend.state()).not.toHaveProperty("agentsProtocol");
    await expect(request(CH.commandAgent, create)).rejects.toThrow(/disabled/i);
  });

  it.each([false, true])("honors the daemon's %s override regardless of caller env", async (enabled) => {
    const { sessions, instance } = await boot({ OMP_UI_LITE_AGENTS: String(enabled) });
    await sessions.agents.boot();
    const caller = { OMP_UI_LITE_AGENTS: String(!enabled) };
    expect(await cli(["status"], caller)).toMatchObject({ code: 0, out: expect.stringContaining(`OMP_UI_LITE_AGENTS=${enabled}`) });
    expect(await cli([enabled ? "disable" : "enable"], caller)).toMatchObject({ code: 1, err: expect.stringMatching(/override/) });
    expect(await cli([enabled ? "enable" : "disable"], caller)).toMatchObject({ code: 0 });
    expect(instance.registry.getSetting("persistentAgentsEnabled")).toBe(enabled);
    expect((await instance.backend.state()).agentFeatures?.override).toBe(enabled);
    if (!enabled) expect(fs.existsSync(path.join(dataDir, "agents"))).toBe(false);
  });

  it("withholds readiness during the probe, allows safe operations after probe failure, then drains the writer", async () => {
    const started = Promise.withResolvers<void>();
    const probe = Promise.withResolvers<never>();
    const { sessions, instance, request } = await boot({ OMP_UI_LITE_AGENTS: "1" }, () => {
      started.resolve();
      return probe.promise;
    });
    await started.promise;
    try {
      const early = await instance.backend.state();
      expect(early).not.toHaveProperty("agentsProtocol");
      expect(early.agentFeatures?.isolation).toBe("checking");
      await expect(request(CH.getAgents, { page: "roster" })).rejects.toThrow(/ready/i);
    } finally {
      probe.reject(new Error("native probe failed"));
    }
    await sessions.agents.boot();
    expect(await instance.backend.state()).toMatchObject({ agentsProtocol: 1,
      agentFeatures: { isolation: "blocked", reason: expect.any(String) } });
    const receipt = await request(CH.commandAgent, create) as Receipt;
    expect(receipt.status).toBe("accepted");
    expect(await request(CH.commandAgent, {
      requestId: randomUUID(), expectedRevision: receipt.revision, target: { hostId: instance.instanceId, agentId: receipt.id },
      intent: { kind: "send", text: "Run this" },
    })).toMatchObject({ status: "blocked" });
    expect(await requestLocalAgents(dataDir, "stop-all")).toMatchObject({ enabled: true, isolation: "blocked" });
    await instance.stop();
    const next = await boot();
    await next.sessions.agents.boot();
    expect(await next.request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [{ name: "Atlas", state: "paused" }] });
  });

  it("aborts a pending probe before teardown and keeps the lock until the failed probe drains", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const drained = Promise.withResolvers<never>();
    const { instance, request } = await boot({ OMP_UI_LITE_AGENTS: "true" }, (_, signal) => {
      started.resolve(signal);
      return drained.promise;
    });
    const signal = await started.promise;
    const stopping = instance.stop();
    try {
      expect(signal.aborted).toBe(true);
      expect(instance.stop()).toBe(stopping);
      await expect(acquireDataDirLockAsync(dataDir)).rejects.toBeInstanceOf(DataDirLockedError);
    } finally {
      drained.reject(new Error("cancelled"));
      await stopping;
    }
    await expect(request(CH.getAgents, { page: "roster" })).rejects.toThrow();
    const next = await boot();
    await next.sessions.agents.boot();
    expect((await next.instance.backend.state()).agentsProtocol).toBe(1);
  });

  it("reports storage failure without claiming readiness, probing, or replacing the file", async () => {
    const db = path.join(dataDir, "agents", "state.sqlite");
    fs.mkdirSync(path.dirname(db), { mode: 0o700 });
    fs.writeFileSync(db, "unreadable-store", { mode: 0o600 });
    const probe = vi.fn(async () => verified);
    const { sessions, instance, request } = await boot({ OMP_UI_LITE_AGENTS: "true" }, probe);
    await sessions.agents.boot();
    const state = await instance.backend.state();
    expect(state).not.toHaveProperty("agentsProtocol");
    expect(state.agentFeatures).toMatchObject({ isolation: "blocked", reason: expect.stringMatching(/database/i) });
    await expect(request(CH.getAgents, { page: "roster" })).rejects.toThrow(/database/i);
    expect(probe).not.toHaveBeenCalled();
    expect(fs.readFileSync(db, "utf8")).toBe("unreadable-store");
  });

  it.each(["stop-all", "disable", "boot override"])("pauses initialized work on offline %s before restart", async (action) => {
    const first = await boot({ OMP_UI_LITE_AGENTS: "1" });
    await first.sessions.agents.boot();
    expect(await first.request(CH.commandAgent, create)).toMatchObject({ status: "accepted" });
    await first.instance.stop();
    if (action === "boot override") {
      const off = await boot({ OMP_UI_LITE_AGENTS: "false" });
      expect(await off.instance.backend.state()).not.toHaveProperty("agentsProtocol");
      await off.instance.stop();
    } else {
      expect(await cli([action])).toMatchObject({ code: 0 });
    }
    expect(Registry.load(registryFile).getSetting("persistentAgentsEnabled")).toBe(action === "stop-all");
    expect((await cli(["enable"])).code).toBe(0);
    const next = await boot();
    await next.sessions.agents.boot();
    expect(await next.request(CH.getAgents, { page: "roster" })).toMatchObject({ agents: [{ name: "Atlas", state: "paused" }] });
  });
});

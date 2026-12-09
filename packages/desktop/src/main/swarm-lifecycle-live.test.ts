import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  Registry,
  resolveOmpBinary,
  CH,
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
  SwarmStore,
  swarmsRootDir,
} from "@omp-ui/core";
import { SessionManager } from "./session-manager";
import { SwarmManager } from "./swarm-manager";

/**
 * Milestone 6.2 live real-OMP lifecycle integration tests for /swarm:
 * - L1: Multi-worker round-trip (worktree + shared, real omp-ui:swarm-wake, board persistence, close)
 * - L2: Worktree landing & preserveWorktree escape hatch
 * - L3: Delta spend cap & resumeFromUi
 * - L4: Warm-park vs. concurrent wake
 * - L5: Cold restart recovery & resumeFromUi mention replay
 * - L6: Reopen a closed swarm on user follow-up (real mid-session host-tool re-registration)
 * - L7: Reopen a closed swarm whose coordinator process is dormant (real cold boot, host-tool ack before delivery)
 */

const ompPath = resolveOmpBinary();

const MODELS_YML = `providers:
  swarmprobe:
    baseUrl: http://127.0.0.1:9/v1
    api: openai-completions
    apiKey: none
    models:
      - id: inert
        name: inert
        contextWindow: 131072
        maxTokens: 128
        reasoning: false
`;

const CONFIG_YML = `startup:
  checkUpdate: false
retry:
  enabled: false
`;

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(30);
  }
}

interface ControlledProvider {
  baseUrl: string;
  requestCount: () => number;
  /** Next completion request answers with this tool call instead of plain text (FIFO). */
  enqueueToolCall(name: string, args: Record<string, unknown>): void;
  close(): Promise<void>;
}

async function startControlledProvider(): Promise<ControlledProvider> {
  let count = 0;
  const scriptedToolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const toolCallChunk = (index: number, name: string, args: Record<string, unknown>) =>
    `data: ${JSON.stringify({
      id: `swarmlife-${index}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              { index: 0, id: `call-${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n` +
    `data: ${JSON.stringify({
      id: `swarmlife-${index}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })}\n\ndata: [DONE]\n\n`;
  const chunk = (index: number, delta: { role?: string; content?: string }, finishReason: "stop" | null) =>
    `data: ${JSON.stringify({
      id: `swarmlife-${index}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "inert",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(finishReason === "stop" ? { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } : {}),
    })}\n\n`;

  const server = createServer((req, res: ServerResponse) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const idx = count++;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const scripted = scriptedToolCalls.shift();
      if (scripted !== undefined) {
        res.end(toolCallChunk(idx, scripted.name, scripted.args));
        return;
      }
      res.write(chunk(idx, { role: "assistant", content: "ok" }, null));
      res.end(chunk(idx, {}, "stop") + "data: [DONE]\n\n");
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no loopback provider port");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requestCount: () => count,
    enqueueToolCall: (name, args) => {
      scriptedToolCalls.push({ name, args });
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function initGitRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@omp-ui.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Swarm Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Swarm Live Test\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
}

interface LiveHarness {
  base: string;
  project: string;
  registryFile: string;
  registry: Registry;
  sessions: SessionManager;
  swarms: SwarmManager;
  readyTabs: Set<string>;
  provider: ControlledProvider;
  createSwarmManager: (opts?: { getSessionSpendCost?: (tabId: string) => number | null }) => SwarmManager;
  cleanup: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => {});
  }
});

async function createLiveHarness(opts?: {
  getSessionSpendCost?: (tabId: string) => number | null;
}): Promise<LiveHarness> {
  const provider = await startControlledProvider();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-swarmlife-"));
  const home = path.join(base, "home");
  const project = path.join(base, "repo");
  const sessionsRoot = path.join(base, "sessions");
  const archiveRoot = path.join(base, "archive");
  const chatsRoot = path.join(base, "chats");
  const registryFile = path.join(base, "registry.json");

  fs.mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
  fs.mkdirSync(sessionsRoot, { recursive: true });
  fs.mkdirSync(archiveRoot, { recursive: true });
  fs.mkdirSync(chatsRoot, { recursive: true });
  fs.writeFileSync(
    path.join(home, ".omp", "agent", "models.yml"),
    MODELS_YML.replace("http://127.0.0.1:9/v1", provider.baseUrl),
  );
  fs.writeFileSync(path.join(home, ".omp", "agent", "config.yml"), CONFIG_YML);
  initGitRepo(project);

  const prevHome = process.env.HOME;
  const prevXdgConfig = process.env.XDG_CONFIG_HOME;
  const prevXdgData = process.env.XDG_DATA_HOME;
  const prevXdgCache = process.env.XDG_CACHE_HOME;
  const prevXdgState = process.env.XDG_STATE_HOME;
  const prevPiDir = process.env.PI_CODING_AGENT_DIR;
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, ".config");
  process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
  process.env.XDG_CACHE_HOME = path.join(home, ".cache");
  process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
  delete process.env.PI_CODING_AGENT_DIR;

  const registry = Registry.load(registryFile);
  registry.setSetting("swarmEnabled", true);
  registry.addProject(project);
  registry.setProjectDefaultModel(project, "swarmprobe/inert");
  const readyTabs = new Set<string>();

  let currentSwarms!: SwarmManager;

  const sessions = new SessionManager({
    registry,
    registryFile,
    getOmpPath: () => ompPath,
    getSessionsRoot: () => sessionsRoot,
    getArchiveRoot: () => archiveRoot,
    getChatsRoot: () => chatsRoot,
    devicePane: { encodeJpeg: () => Buffer.alloc(0), agentDeviceBin: () => "", stateDir: () => path.join(base, "device") },
    getWorktreesRoot: () => path.join(base, "worktrees"),
    send: (channel, ...args) => {
      if (channel === CH.onRpcFrame) {
        const [tabId, frame] = args as [string, { type?: string }];
        if (frame?.type === "ready" || frame?.type === "response") readyTabs.add(tabId);
      }
    },
    broadcast: async () => {},
    providerKeys: { rolloutValue: () => null, hasModelProvider: () => true } as never,
    swarm: () => currentSwarms,
  });

  const createSwarmManager = (mgrOpts?: { getSessionSpendCost?: (tabId: string) => number | null }): SwarmManager => {
    const mgr = new SwarmManager({
      registryFile,
      isEnabled: () => registry.getSetting("swarmEnabled"),
      getDefaultSpendCapUsd: () => registry.getSetting("swarmDefaultSpendCapUsd"),
      getSessions: () => registry.sessions,
      getSession: (tabId) => registry.sessions.find((s) => s.tabId === tabId),
      updateSession: (tabId, patch) => registry.updateSession(tabId, patch),
      isLive: (tabId) => sessions.isLive(tabId),
      isTurnRunning: (tabId) => sessions.isTurnRunning(tabId),
      isTurnAwaitingAsyncWork: (tabId) => sessions.isTurnAwaitingAsyncWork(tabId),
      awaitingHumanAnswer: (tabId) => sessions.pendingAnswer(tabId),
      isViewed: () => false,
      getSessionSpendCost: mgrOpts?.getSessionSpendCost,
      activeModeConflict: (tabId) => sessions.activeModeConflictForSwarm(tabId),
      setCoordinatorHostTools: (tabId, role) => sessions.setSwarmHostRole(tabId, role),
      sendRpc: (tabId, cmd) => sessions.rpcSend(tabId, cmd),
      spawnWorker: (spawnOpts) => sessions.spawnSwarmWorker(spawnOpts),
      resumeWorker: (tabId, cmds) => sessions.resumeForSwarm(tabId, cmds),
      parkWorker: (tabId) => sessions.parkForSwarm(tabId),
      settleMember: (tabId) => sessions.settleSession(tabId, { reclaimWorktree: false, allowActiveSwarm: true }),
      abortMember: (tabId) => sessions.abortTab(tabId),
      cancelPendingHumanGates: (tabId) => sessions.cancelPendingHumanGates(tabId),
      setSessionModel: (tabId, model, thinkingLevel) =>
        sessions.setSwarmSessionModel(tabId, model, thinkingLevel),
      resolveModelChoice: async (model, thinkingLevel) => ({ ok: true, model, thinkingLevel }),
      checkCheckoutDirty: async () => false,
      getHeadRef: async (cwd) => {
        const baseRef = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
        const baseBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd,
          encoding: "utf8",
        }).trim();
        return { baseRef, baseBranch };
      },
      landedFinishWorktree: (tabId, landedOn) => sessions.landedFinishSwarmWorktree(tabId, landedOn),
      broadcast: () => {},
      emitEvent: () => {},
      limits: { wakeDebounceMs: 30, warmParkGraceMs: 60_000, quiescenceMs: 60_000 },
    });
    currentSwarms = mgr;
    return mgr;
  };

  const swarms = createSwarmManager(opts);

  const cleanup = async () => {
    currentSwarms.dispose();
    sessions.killAll();
    await provider.close();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdgConfig;
    if (prevXdgData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdgData;
    if (prevXdgCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = prevXdgCache;
    if (prevXdgState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdgState;
    if (prevPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevPiDir;
    fs.rmSync(base, { recursive: true, force: true });
  };
  cleanups.push(cleanup);

  return { base, project, registryFile, registry, sessions, swarms, provider, readyTabs, createSwarmManager, cleanup };
}

async function spawnCoordinator(h: LiveHarness): Promise<string> {
  const { tabId } = await h.sessions.spawn({
    origin: "new",
    mode: "rpc-ui",
    worktree: null,
    projectCwd: h.project,
    planMode: false,
    advisor: false,
    cols: 120,
    rows: 36,
  });
  await waitFor(() => (h.readyTabs.has(tabId) ? true : undefined), 15_000, "coordinator ready");
  return tabId;
}

describe.runIf(ompPath !== null)("swarm lifecycle live integration (M6.2)", { timeout: 60_000 }, () => {
  it("L1: multi-worker round-trip with worktree, shared verifier, real swarm-wake, and close", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    const summary = await h.swarms.start(coordTabId, "Implement and verify feature");

    // Coordinator spawns @worker (worktree) and @verifier (shared)
    const addW = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l1-add-w",
      toolCallId: "t-l1-w",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker",
        role: "worker",
        workspace: "worktree",
        model: "swarmprobe/inert",
        brief: "Commit hello.txt in your worktree",
      },
    });
    expect(addW.ok).toBe(true);

    const addV = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l1-add-v",
      toolCallId: "t-l1-v",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "verifier",
        role: "verifier",
        workspace: "shared",
        model: "swarmprobe/inert",
        brief: "Verify worker output",
      },
    });
    expect(addV.ok).toBe(true);

    const detail = h.swarms.getDetailByTab(coordTabId)!;
    const worker = detail.meta.members.find((m) => m.handle === "worker")!;
    const verifier = detail.meta.members.find((m) => m.handle === "verifier")!;
    expect(worker.worktreePath).toBeTruthy();
    expect(verifier.workspace).toBe("shared");

    // Wait for both workers to finish their initial brief turn and settle to waiting
    await waitFor(
      () => {
        const d = h.swarms.getDetailByTab(coordTabId)!;
        const w = d.meta.members.find((m) => m.handle === "worker")!;
        const v = d.meta.members.find((m) => m.handle === "verifier")!;
        return w.state === "waiting" && v.state === "waiting" ? true : undefined;
      },
      25_000,
      "worker and verifier initial brief turns to complete",
    );

    // @worker commits a file in its worktree and posts @verifier
    fs.writeFileSync(path.join(worker.worktreePath!, "hello.txt"), "hello swarm\n");
    execFileSync("git", ["add", "hello.txt"], { cwd: worker.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "worker commit"], { cwd: worker.worktreePath!, stdio: "ignore" });

    const postToV = await h.swarms.handleHostToolCall(worker.tabId, null, {
      id: "l1-post-v",
      toolCallId: "t-l1-pv",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["verifier"], body: "Committed hello.txt, ready for verification." },
    });
    expect(postToV.ok).toBe(true);

    // @verifier wakes via real omp-ui:swarm-wake and confirms delivery
    await waitFor(
      () => {
        const v = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "verifier")!;
        return v.deliveredSeq >= 4 ? v : undefined;
      },
      20_000,
      "verifier real swarm-wake delivery",
    );

    // @verifier reads board and posts @coordinator
    const readRes = await h.swarms.handleHostToolCall(verifier.tabId, null, {
      id: "l1-read-v",
      toolCallId: "t-l1-rv",
      toolName: SWARM_READ_TOOL_NAME,
      args: { sinceSeq: 0 },
    });
    expect(readRes.ok).toBe(true);
    expect(readRes.ok && readRes.text).toContain("Committed hello.txt");

    const postToC = await h.swarms.handleHostToolCall(verifier.tabId, null, {
      id: "l1-post-c",
      toolCallId: "t-l1-pc",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["coordinator"], body: "Verified hello.txt." },
    });
    expect(postToC.ok).toBe(true);

    // Coordinator closes swarm
    const closeRes = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l1-close",
      toolCallId: "t-l1-cl",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "All verified." },
    });
    expect(closeRes.ok).toBe(true);

    // Verify board persistence, read cursors, and settled worker processes
    const store = new SwarmStore(swarmsRootDir(h.registryFile));
    const persistedPosts = store.readPosts(summary.swarmId);
    expect(persistedPosts.length).toBeGreaterThanOrEqual(5);
    expect(h.sessions.isLive(worker.tabId)).toBe(false);
    expect(h.sessions.isLive(verifier.tabId)).toBe(false);
  });

  it("L2: worktree landing refusal, preserveWorktree escape hatch, and merged cleanup", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    await h.swarms.start(coordTabId, "Worktree landing test");

    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l2-add-1",
      toolCallId: "t-l2-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-unlanded",
        role: "worker",
        workspace: "worktree",
        model: "swarmprobe/inert",
        brief: "Make unlanded commit",
      },
    });
    const w1 = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker-unlanded")!;
    await waitFor(
      () => (h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker-unlanded")!.state === "waiting" ? true : undefined),
      20_000,
      "worker-unlanded idle",
    );

    fs.writeFileSync(path.join(w1.worktreePath!, "unlanded.txt"), "unlanded\n");
    execFileSync("git", ["add", "unlanded.txt"], { cwd: w1.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "unlanded work"], { cwd: w1.worktreePath!, stdio: "ignore" });

    // Refuses unlanded worktree
    const refused = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l2-rem-refuse",
      toolCallId: "t-l2-rr",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "remove_member", handle: "worker-unlanded" },
    });
    expect(refused.ok).toBe(false);

    // Succeeds with preserveWorktree: true and keeps checkout on disk
    const preserved = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l2-rem-keep",
      toolCallId: "t-l2-rk",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "remove_member", handle: "worker-unlanded", preserveWorktree: true },
    });
    expect(preserved.ok).toBe(true);
    expect(fs.existsSync(path.join(w1.worktreePath!, "unlanded.txt"))).toBe(true);

    // Second worker: merge commits into main, then remove_member cleans up worktree
    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l2-add-2",
      toolCallId: "t-l2-2",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker-landed",
        role: "worker",
        workspace: "worktree",
        model: "swarmprobe/inert",
        brief: "Make landed commit",
      },
    });
    const w2 = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker-landed")!;
    await waitFor(
      () => (h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker-landed")!.state === "waiting" ? true : undefined),
      20_000,
      "worker-landed idle",
    );

    fs.writeFileSync(path.join(w2.worktreePath!, "landed.txt"), "landed\n");
    execFileSync("git", ["add", "landed.txt"], { cwd: w2.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "landed work"], { cwd: w2.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["merge", "--no-ff", w2.worktreeBranch!, "-m", "merge landed"], {
      cwd: h.project,
      stdio: "ignore",
    });

    const cleaned = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l2-rem-clean",
      toolCallId: "t-l2-rc",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "remove_member", handle: "worker-landed", landedOn: "main" },
    });
    expect(cleaned.ok).toBe(true);
    expect(fs.existsSync(w2.worktreePath!)).toBe(false);
  });

  it("L3: delta spend cap pauses only on in-swarm delta, and resumeFromUi restores wake delivery", async () => {
    const h = await createLiveHarness({
      getSessionSpendCost: () => 1.5,
    });
    const coordTabId = await spawnCoordinator(h);
    await h.swarms.start(coordTabId, "Delta spend test", { spendCapUsd: 0.5 });

    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l3-add",
      toolCallId: "t-l3-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker",
        role: "worker",
        workspace: "shared",
        model: "swarmprobe/inert",
        brief: "Wait for wake",
      },
    });
    await waitFor(
      () => (h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!.state === "waiting" ? true : undefined),
      20_000,
      "worker idle",
    );

    // Pre-swarm baseline is $1.50: reporting $1.80 is only $0.30 delta (< $0.50 cap)
    h.swarms.onSpendChanged(coordTabId, 1.8);
    expect(h.swarms.getDetailByTab(coordTabId)!.meta.status).toBe("active");
    expect(h.swarms.getDetailByTab(coordTabId)!.meta.totalSpendUsd).toBeCloseTo(0.3, 4);

    // Reporting $2.10 is $0.60 delta (>= $0.50 cap) -> trips pause
    h.swarms.onSpendChanged(coordTabId, 2.1);
    expect(h.swarms.getDetailByTab(coordTabId)!.meta.status).toBe("paused");

    // Raise cap via resumeFromUi and verify subsequent wake delivers
    await h.swarms.resumeFromUi(coordTabId, { spendCapUsd: 2.0 });
    expect(h.swarms.getDetailByTab(coordTabId)!.meta.status).toBe("active");

    const postRes = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l3-post",
      toolCallId: "t-l3-p",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker"], body: "Continue after cap raise." },
    });
    expect(postRes.ok).toBe(true);

    await waitFor(
      () => {
        const w = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!;
        return w.deliveredSeq >= 5 ? w : undefined;
      },
      20_000,
      "worker wake after resumeFromUi",
    );
  });

  it("L4: warm-park vs concurrent wake delivers on replacement process", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    await h.swarms.start(coordTabId, "Warm park race test");

    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l4-add",
      toolCallId: "t-l4-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker",
        role: "worker",
        workspace: "shared",
        model: "swarmprobe/inert",
        brief: "Initial brief",
      },
    });
    const worker = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!;
    await waitFor(
      () => (h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!.state === "waiting" ? true : undefined),
      20_000,
      "worker idle before park",
    );

    // Park and simultaneously post a mention to @worker
    const parkPromise = h.sessions.parkForSwarm(worker.tabId);
    const postRes = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l4-post",
      toolCallId: "t-l4-p",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker"], body: "Wake during warm-park!" },
    });
    expect(postRes.ok).toBe(true);
    await parkPromise;

    await waitFor(
      () => {
        const w = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!;
        return w.deliveredSeq >= 3 ? w : undefined;
      },
      25_000,
      "worker wake delivered after concurrent warm-park",
    );
  });

  it("L5: cold restart loads paused with zero spontaneous spawns, and resumeFromUi replays withheld mention", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    await h.swarms.start(coordTabId, "Cold restart live test");

    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l5-add",
      toolCallId: "t-l5-1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: {
        action: "add_member",
        handle: "worker",
        role: "worker",
        workspace: "shared",
        model: "swarmprobe/inert",
        brief: "Initial brief",
      },
    });
    const worker = h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!;
    await waitFor(
      () => (h.swarms.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!.state === "waiting" ? true : undefined),
      20_000,
      "worker idle before restart",
    );

    // Post mention, then immediately dispose before debounce fires and kill live processes
    await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l5-post",
      toolCallId: "t-l5-p",
      toolName: SWARM_POST_TOOL_NAME,
      args: { to: ["worker"], body: "Undelivered mention before restart" },
    });
    h.swarms.dispose();
    h.sessions.killAll();

    // Fresh SwarmManager hydrating from disk
    const reloaded = h.createSwarmManager();
    reloaded.loadFromDisk();
    const detail = reloaded.getDetailByTab(coordTabId)!;
    expect(detail.meta.status).toBe("paused");
    expect(detail.meta.pauseReason).toContain("App restarted while swarm was active");
    expect(h.sessions.isLive(worker.tabId)).toBe(false);

    // Resume replays withheld mention and wakes worker on a real resumed omp process
    await reloaded.resumeFromUi(coordTabId);
    await waitFor(
      () => {
        const w = reloaded.getDetailByTab(coordTabId)!.meta.members.find((m) => m.handle === "worker")!;
        return w.deliveredSeq >= 3 ? w : undefined;
      },
      25_000,
      "replayed mention delivered to resumed worker",
    );
  });
  it("L6: closed swarm reopens on @coordinator follow-up; real omp re-registers host tools and runs add_member then close", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    const summary = await h.swarms.start(coordTabId, "Reopen live test");
    // The kickoff turn must have hit the provider and finished before scripting the follow-up turns.
    await waitFor(() => (h.provider.requestCount() >= 1 ? true : undefined), 20_000, "kickoff completion request");
    await waitFor(
      () => (h.sessions.isTurnRunning(coordTabId) ? undefined : true),
      20_000,
      "coordinator kickoff turn to finish",
    );

    const closeRes = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l6-close-1",
      toolCallId: "t-l6-c1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "First pass done." },
    });
    expect(closeRes.ok).toBe(true);
    expect(h.swarms.getDetailByTab(coordTabId)!.meta.status).toBe("closed");

    // The reopened coordinator's next two model turns are scripted: add_member, then close.
    h.provider.enqueueToolCall(SWARM_COORDINATOR_TOOL_NAME, {
      action: "add_member",
      handle: "late-worker",
      role: "worker",
      workspace: "shared",
      model: "swarmprobe/inert",
      brief: "Follow-up slice",
    });
    h.provider.enqueueToolCall(SWARM_COORDINATOR_TOOL_NAME, { action: "close", summary: "Follow-up done." });

    await h.swarms.steerFromUi(coordTabId, "coordinator", "Please add one more slice");

    // Real omp invoked omp-ui_swarm(add_member) and then close: only possible if set_host_tools re-registered.
    const reclosed = await waitFor(() => {
      const d = h.swarms.getDetailByTab(coordTabId)!;
      return d.meta.status === "closed" && d.meta.members.some((m) => m.handle === "late-worker") ? d : undefined;
    }, 30_000, "reopened coordinator to add a member and close again");
    expect(reclosed.meta.closeReason).toBe("completed");

    const posts = new SwarmStore(swarmsRootDir(h.registryFile)).readPosts(summary.swarmId);
    const steer = posts.find((p) => p.kind === "user-steer");
    expect(steer?.body).toBe("Please add one more slice");
    const closePosts = posts.filter((p) => p.postId.startsWith("close-"));
    expect(closePosts).toHaveLength(2);
    expect(new Set(closePosts.map((p) => p.postId)).size).toBe(2);
    expect(closePosts.at(-1)!.body).toBe("Follow-up done.");
  });
  it("L7: dormant coordinator reopens through a real cold boot; prompt is delivered only after host tools are acknowledged", async () => {
    const h = await createLiveHarness();
    const coordTabId = await spawnCoordinator(h);
    const summary = await h.swarms.start(coordTabId, "Dormant reopen live test");
    await waitFor(() => (h.provider.requestCount() >= 1 ? true : undefined), 20_000, "kickoff completion request");
    await waitFor(
      () => (h.sessions.isTurnRunning(coordTabId) ? undefined : true),
      20_000,
      "coordinator kickoff turn to finish",
    );
    const closeRes = await h.swarms.handleHostToolCall(coordTabId, null, {
      id: "l7-close-1",
      toolCallId: "t-l7-c1",
      toolName: SWARM_COORDINATOR_TOOL_NAME,
      args: { action: "close", summary: "First pass done." },
    });
    expect(closeRes.ok).toBe(true);

    // Coordinator process goes dormant (app restart / hibernation); the closed swarm stays on disk.
    h.sessions.killAll();
    expect(h.sessions.isLive(coordTabId)).toBe(false);
    const reloaded = h.createSwarmManager();
    reloaded.loadFromDisk();
    expect(reloaded.getDetailByTab(coordTabId)!.meta.status).toBe("closed");

    h.provider.enqueueToolCall(SWARM_COORDINATOR_TOOL_NAME, {
      action: "add_member",
      handle: "late-worker",
      role: "worker",
      workspace: "shared",
      model: "swarmprobe/inert",
      brief: "Follow-up slice",
    });
    h.provider.enqueueToolCall(SWARM_COORDINATOR_TOOL_NAME, { action: "close", summary: "Follow-up done." });

    await reloaded.steerFromUi(coordTabId, "coordinator", "Continue after restart");
    expect(h.sessions.isLive(coordTabId)).toBe(true);

    const reclosed = await waitFor(() => {
      const d = reloaded.getDetailByTab(coordTabId)!;
      return d.meta.status === "closed" && d.meta.members.some((m) => m.handle === "late-worker") ? d : undefined;
    }, 30_000, "cold-booted coordinator to add a member and close again");
    expect(reclosed.meta.closeReason).toBe("completed");
    const posts = new SwarmStore(swarmsRootDir(h.registryFile)).readPosts(summary.swarmId);
    expect(posts.find((p) => p.kind === "user-steer")?.body).toBe("Continue after restart");
    expect(posts.filter((p) => p.postId.startsWith("close-"))).toHaveLength(2);
  });
});

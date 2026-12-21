import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  Registry,
  git,
  type FleetRequester,
  type FleetGitBundlePullChunkOutcome,
  type FleetGitBundlePullStartOutcome,
  type FleetGitBundlePushFinishOutcome,
  type FleetGitBundlePushStartOutcome,
  type FleetGitHasCommitOutcome,
  type FleetProjectManageOutcome,
  type SessionHandoffFinishOutcome,
  type SessionHandoffInfoOutcome,
  type SessionHandoffPreflightOutcome,
} from "@omp-ui/core";
import { SessionHandoff, type SessionHandoffDeps } from "./session-handoff";
import type { FleetHostManager } from "./fleet-host-manager";
import type { FleetServer } from "./fleet-server";
import type { RemoteInstanceManager } from "./remote-instance-manager";
import type { SessionManager } from "./session-manager";
import type { TransferState } from "./transfer-state";
import { ownedSessionRecord, seedRegistry } from "./test/fixtures";

const REQUESTER: FleetRequester = {
  instanceId: "local-instance",
  label: "This computer",
  kind: "user",
  sourceTabId: null,
};

const SESSION_ID = "session-1";
const LINEAGE = "omp-ui--app--11111111-2222-3333-4444-555555555555";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function initRepo(dir: string, branch = "main"): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", branch]);
  await git(dir, ["config", "user.name", "Test User"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
}

async function commitFile(repo: string, rel: string, content: string, message: string): Promise<string> {
  fs.writeFileSync(path.join(repo, rel), content);
  await git(repo, ["add", rel]);
  await git(repo, ["commit", "-q", "-m", message]);
  return (await git(repo, ["rev-parse", "HEAD"])).trim();
}

function projectSeed(repoPath: string, name: string) {
  return {
    path: repoPath,
    name,
    addedAt: "2026-08-01T00:00:00.000Z",
    lastModel: null,
    lastThinkingLevel: null,
    lastAdvisor: null,
    lastAdvisorModel: null,
    defaultModel: null,
    defaultAdvisorModel: null,
    browserClock: false,
    councilRoster: null,
    knowledgeHome: null,
    repositoryKey: "github/acme/app",
    icon: null,
  };
}

interface Setup {
  base: string;
  sourceRepo: string;
  targetRepo: string;
  remoteTargetPath: string;
  sessionsRoot: string;
  sessionFile: string;
  registry: Registry;
  handoff: SessionHandoff;
  deps: SessionHandoffDeps;
  requester: FleetRequester;
  baseSha: string;
  branchSha: string;
  live: { value: boolean };
  turnRunning: { value: boolean };
  pendingAnswer: { value: boolean };
  planGate: { pending: boolean };
  stalled: { value: boolean };
  settle: ReturnType<typeof vi.fn>;
  pullStart: ReturnType<typeof vi.fn>;
  pullChunk: ReturnType<typeof vi.fn>;
  pullAbort: ReturnType<typeof vi.fn>;
  remoteRequest: ReturnType<typeof vi.fn>;
  markMoved: ReturnType<typeof vi.fn>;
  broadcast: ReturnType<typeof vi.fn>;
  emitProgress: ReturnType<typeof vi.fn>;
  refreshRemote: ReturnType<typeof vi.fn>;
  packStart: ReturnType<typeof vi.fn>;
  readChunk: ReturnType<typeof vi.fn>;
  abortPack: ReturnType<typeof vi.fn>;
  registeredProjectPath: ReturnType<typeof vi.fn>;
  registeredProjectOrWorktreePath: ReturnType<typeof vi.fn>;
  gate: ReturnType<typeof vi.fn>;
  ompVersion: ReturnType<typeof vi.fn>;
}

async function setup(options: { live?: boolean } = {}): Promise<Setup> {
  const base = tempDir("omp-ui-handoff-main-");
  const sourceRepo = path.join(base, "source");
  const targetRepo = path.join(base, "target");
  const remoteTargetPath = "/remote/app";
  const sessionsRoot = path.join(base, "sessions");
  const lineageDir = path.join(sessionsRoot, LINEAGE);
  const sessionFile = path.join(lineageDir, `2026-01-01T00-00-00-000Z_${SESSION_ID}.jsonl`);
  fs.mkdirSync(lineageDir, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: sourceRepo, timestamp: "2026-01-01T00:00:00.000Z" })}\n`,
  );

  await initRepo(sourceRepo);
  const baseSha = await commitFile(sourceRepo, "app.txt", "base\n", "base");
  await git(sourceRepo, ["checkout", "-q", "-b", "feature"]);
  const branchSha = await commitFile(sourceRepo, "app.txt", "feature\n", "feature");
  await git(sourceRepo, ["remote", "add", "origin", "https://github.com/acme/app.git"]);

  await initRepo(targetRepo);
  await commitFile(targetRepo, "app.txt", "base\n", "base");

  const registryFile = path.join(base, "registry.json");
  seedRegistry(registryFile, {
    projects: [projectSeed(sourceRepo, "source-app"), projectSeed(targetRepo, "target-app")],
    sessions: [
      ownedSessionRecord({
        tabId: "source-tab",
        sessionId: SESSION_ID,
        lineageDir: LINEAGE,
        projectCwd: sourceRepo,
        worktree: { path: sourceRepo, branch: "feature", base: "main" },
        cachedTitle: "Source row",
        cachedModified: "2026-08-01T00:00:00.000Z",
        model: "model-a",
        thinkingLevel: "high",
        advisor: true,
        snoozed: true,
        snoozedUntilMs: 123,
        reminderAtMs: 456,
        heldPrompt: {
          id: "held-1",
          preview: "held prompt",
          imageCount: 0,
          documentCount: 0,
          createdAtMs: 1_000,
          sendAtMs: null,
          sentAtMs: null,
          attempts: 0,
          error: null,
        },
        settledAtMs: 1_000,
      }),
    ],
  });
  const registry = Registry.load(registryFile);

  const live = { value: options.live ?? false };
  const turnRunning = { value: false };
  const pendingAnswer = { value: false };
  const planGate = { pending: false };
  const stalled = { value: false };
  const settle = vi.fn(async () => true);
  const pullStart = vi.fn();
  const pullChunk = vi.fn();
  const pullAbort = vi.fn(async () => undefined);
  const remoteRequest = vi.fn(async (_id: string, channel: string) => {
    throw new Error(`unknown channel ${channel}`);
  });
  const markMoved = vi.fn(async () => ({ ok: true as const, message: null }));
  const broadcast = vi.fn(async () => undefined);
  const emitProgress = vi.fn();
  const refreshRemote = vi.fn(async () => undefined);
  const packStart = vi.fn(async () => ({
    ok: true as const,
    packId: "pack-1",
    sizeBytes: 3,
    missingBlobs: 0,
    message: null,
  }));
  const readChunk = vi.fn(async (_packId: string, index: number) => (index === 0 ? "YWJj" : ""));
  const abortPack = vi.fn(async () => undefined);
  const registeredProjectPath = vi.fn((projectPath: string) => {
    if (projectPath === targetRepo || projectPath === sourceRepo) return projectPath;
    throw new Error("that project is not registered here");
  });
  const registeredProjectOrWorktreePath = vi.fn((projectPath: string) => projectPath);
  const gate = vi.fn(() => ({ ok: true as const }));
  const ompVersion = vi.fn(async () => "19.0.0");

  const deps: SessionHandoffDeps = {
    registry,
    sessions: {
      isLive: (tabId: string) => live.value && tabId === "source-tab",
      isTurnRunning: (tabId: string) => turnRunning.value && tabId === "source-tab",
      pendingAnswer: (tabId: string) => pendingAnswer.value && tabId === "source-tab",
      planGate: (tabId: string) =>
        planGate.pending && tabId === "source-tab" ? ({ pending: "plan-1" } as never) : null,
      isStreamStalled: (tabId: string) => stalled.value && tabId === "source-tab",
      settleSession: settle,
    } as unknown as SessionManager,
    fleetServer: {
      check: gate,
      gitBundlePullStart: pullStart,
      gitBundlePullChunk: pullChunk,
      gitBundlePullAbort: pullAbort,
    } as unknown as FleetServer,
    remoteInstances: {
      summaries: () => [
        { id: "box-a", nickname: "box-a", status: "joined" },
        { id: "box-b", nickname: "box-b", status: "joined" },
        { id: "box-off", nickname: "box-off", status: "unreachable" },
      ],
      request: remoteRequest,
    } as unknown as RemoteInstanceManager,
    fleetHosts: { requester: () => REQUESTER } as unknown as FleetHostManager,
    transfers: {
      readChunk,
      abortPack,
      startIngest: vi.fn(async () => "ingest-1"),
      push: vi.fn(async () => undefined),
      abortIngest: vi.fn(async () => undefined),
      finishIngest: vi.fn(async () => sessionFile),
    } as unknown as TransferState,
    sessionsRoot,
    worktreesRoot: path.join(base, "worktrees"),
    ompPath: () => "/bin/omp",
    ompVersion,
    registeredProjectPath,
    registeredProjectOrWorktreePath,
    markSessionMoved: markMoved,
    packStartLocal: packStart,
    broadcast,
    emitProgress,
    refreshRemote,
  };

  return {
    base,
    sourceRepo,
    targetRepo,
    remoteTargetPath,
    sessionsRoot,
    sessionFile,
    registry,
    deps,
    handoff: new SessionHandoff(deps),
    requester: REQUESTER,
    baseSha,
    branchSha,
    live,
    turnRunning,
    pendingAnswer,
    planGate,
    stalled,
    settle,
    pullStart,
    pullChunk,
    pullAbort,
    remoteRequest,
    markMoved,
    broadcast,
    emitProgress,
    refreshRemote,
    packStart,
    readChunk,
    abortPack,
    registeredProjectPath,
    registeredProjectOrWorktreePath,
    gate,
    ompVersion,
  };
}

function targetRequest(s: Setup, opts: {
  hasBase?: boolean;
  preflight?: SessionHandoffPreflightOutcome;
  pushFinishRefuseSession?: boolean;
  finish?: SessionHandoffFinishOutcome;
  finishError?: Error;
  state?: unknown;
} = {}): { calls: Array<{ channel: string; args: unknown[] }>; cleanupCalls: string[][]; finishReqs: unknown[]; ingestPushed: string[][] } {
  const calls: Array<{ channel: string; args: unknown[] }> = [];
  const cleanupCalls: string[][] = [];
  const finishReqs: unknown[] = [];
  const ingestPushed: string[][] = [];
  const pushTransfers = new Map<string, string>();
  let nextPush = 1;

  s.remoteRequest.mockImplementation(async (_id: string, channel: string, args: unknown[]) => {
    calls.push({ channel, args });
    switch (channel) {
      case CH.fleetProjectManage:
        return { status: "accepted", path: s.remoteTargetPath, headCommit: null } satisfies FleetProjectManageOutcome;
      case CH.handoffPreflight:
        return opts.preflight ?? { status: "ok", worktreePath: "/remote/app-wt" } satisfies SessionHandoffPreflightOutcome;
      case CH.fleetGitHasCommit:
        return { status: "ok", has: opts.hasBase ?? false } satisfies FleetGitHasCommitOutcome;
      case CH.fleetGitBundlePushStart: {
        const req = args[0] as { syncId: string };
        const transferId = `push-${nextPush++}`;
        pushTransfers.set(transferId, req.syncId);
        return { status: "accepted", transferId } satisfies FleetGitBundlePushStartOutcome;
      }
      case CH.fleetGitBundlePushChunk:
        return { status: "accepted" as const };
      case CH.fleetGitBundlePushFinish: {
        const req = args[0] as { transferId: string };
        const syncId = pushTransfers.get(req.transferId)!;
        if (opts.pushFinishRefuseSession === true && syncId.startsWith("handoff-")) {
          return { status: "refused", reason: "bad session bundle" } satisfies FleetGitBundlePushFinishOutcome;
        }
        return {
          status: "accepted",
          ref: `refs/omp-ui/sync/${syncId}`,
          sha: syncId.startsWith("handoff-base-") ? s.baseSha : s.branchSha,
          projectCwd: s.remoteTargetPath,
          hasSubmodules: false,
        } satisfies FleetGitBundlePushFinishOutcome;
      }
      case CH.ingestStart:
        return "ingest-1";
      case CH.ingestPush: {
        const req = args as [string, string];
        ingestPushed.push(req);
        return undefined;
      }
      case CH.handoffFinish: {
        finishReqs.push(args[0]);
        if (opts.finishError !== undefined) throw opts.finishError;
        return opts.finish ?? {
          status: "ok",
          tabId: "remote-target-tab",
          worktree: null,
          warnings: ["target warning"],
        } satisfies SessionHandoffFinishOutcome;
      }
      case CH.getState:
        return opts.state ?? { projects: [] };
      case CH.handoffGitCleanup: {
        // Boundary: fake remote request args carry the parsed cleanup request.
        const cleanupReq = args[0] as { syncIds: string[] };
        cleanupCalls.push(cleanupReq.syncIds);
        return undefined;
      }
      default:
        throw new Error(`unexpected target channel ${channel}`);
    }
  });
  return { calls, cleanupCalls, finishReqs, ingestPushed };
}

describe("SessionHandoff host handlers (issue #1858)", () => {
  it("maps a version-skew remote preview error and refuses non-joined targets", async () => {
    const s = await setup();
    s.remoteRequest.mockRejectedValueOnce(new Error("unknown channel session:handoff-info"));
    const preview = await s.handoff.previewSource({ sourceTabId: "remote-source", sourceInstanceId: "box-a" });
    expect(preview).toEqual({
      status: "refused",
      reason: "box-a runs an older omp-ui without session handoff — update it there",
    });
    expect(s.remoteRequest).toHaveBeenCalledWith("box-a", CH.handoffInfo, [
      { requester: REQUESTER, tabId: "remote-source" },
    ]);

    const sameHost = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: null,
      targetProjectCwd: null,
      cloneOnTarget: false,
    });
    expect(sameHost).toEqual({ status: "refused", reason: "choose a different host for the target" });

    const notJoined = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-off",
      targetProjectCwd: null,
      cloneOnTarget: false,
    });
    expect(notJoined).toEqual({ status: "refused", reason: "box-off is not joined" });
  });

  it("previews eligibility, carry fields, clone URL, and refuses every ineligible source case", async () => {
    const s = await setup();
    const info = await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" });
    expect(info.status).toBe("ok");
    if (info.status !== "ok") return;
    expect(info.carry).toMatchObject({
      mode: "rpc-ui",
      agentMode: "build",
      model: "model-a",
      thinkingLevel: "high",
      advisor: true,
      cachedTitle: "Source row",
    });
    expect(info.worktree).toEqual({ branch: "feature", base: "main", branchSha: s.branchSha });
    expect(info.cloneUrl).toBe("https://github.com/acme/app");
    expect(info.cloneRemote).toBe("https");
    expect(info.live).toBe(false);
    expect(info.title).toBe("Source row");

    s.registry.updateSession("source-tab", { movedTo: { instanceId: "box-a", tabId: "t", label: "box-a", movedAtMs: 1 } });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "this session was moved to box-a — open it there",
    });
    s.registry.updateSession("source-tab", { movedTo: null, chat: true });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "chats are host-local and cannot be moved",
    });
    s.registry.updateSession("source-tab", { chat: false, sessionId: null });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "no transcript to carry yet",
    });
    s.registry.updateSession("source-tab", { sessionId: SESSION_ID });

    const originalOmpPath = s.deps.ompPath;
    s.deps.ompPath = () => null;
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "source omp binary not resolved",
    });
    s.deps.ompPath = originalOmpPath;

    s.ompVersion.mockResolvedValueOnce("18.9.9");
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "source omp is below 18.10.0",
    });

    fs.rmSync(s.sessionFile);
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "session file not found",
    });
    fs.writeFileSync(s.sessionFile, `${JSON.stringify({ type: "session", id: SESSION_ID })}\n`);

    s.live.value = true;
    s.turnRunning.value = true;
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session is mid-turn; wait until it is idle",
    });
    s.turnRunning.value = false;
    s.pendingAnswer.value = true;
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session is awaiting your answer; wait until it is idle",
    });
    s.pendingAnswer.value = false;
    s.planGate.pending = true;
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session has a pending plan gate; wait until it is idle",
    });
    s.planGate.pending = false;
    s.stalled.value = true;
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session stream is stalled; wait until it is idle",
    });
    s.stalled.value = false;
    s.registry.updateSession("source-tab", { mode: "pty" });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "live terminal sessions cannot be moved; settle them first",
    });
    s.live.value = false;
    s.registry.updateSession("source-tab", { mode: "rpc-ui" });

    s.registry.updateSession("source-tab", { worktree: { path: path.join(s.base, "gone"), branch: "feature", base: "main" } });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "source worktree checkout is gone",
    });
    s.registry.updateSession("source-tab", {
      worktree: { path: s.sourceRepo, branch: "-bad", base: "main" },
    });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: 'source branch "-bad" is invalid',
    });
    s.registry.updateSession("source-tab", {
      worktree: { path: s.sourceRepo, branch: "missing-branch", base: "main" },
    });
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: 'source branch "missing-branch" has no commit',
    });
    s.registry.updateSession("source-tab", {
      worktree: { path: s.sourceRepo, branch: "feature", base: "main" },
    });

    s.gate.mockReturnValueOnce({ ok: false, reason: "no dispatch grant" } as never);
    expect(await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "no dispatch grant",
    });
  });

  it("stops only live ready sources with reclaimWorktree false and reports settle failures", async () => {
    const s = await setup();
    expect(await s.handoff.stopSource({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "ok",
      stopped: false,
    });
    expect(s.settle).not.toHaveBeenCalled();

    s.live.value = true;
    s.turnRunning.value = true;
    expect(await s.handoff.stopSource({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session is mid-turn; wait until it is idle",
    });
    expect(s.settle).not.toHaveBeenCalled();

    s.turnRunning.value = false;
    s.settle.mockResolvedValueOnce(false);
    expect(await s.handoff.stopSource({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "the session did not stop",
    });
    expect(s.settle).toHaveBeenCalledWith("source-tab", { reclaimWorktree: false });

    s.settle.mockResolvedValueOnce(true);
    expect(await s.handoff.stopSource({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "ok",
      stopped: true,
    });

    s.registry.updateSession("source-tab", { movedTo: { instanceId: null, tabId: "x", label: "This computer", movedAtMs: 1 } });
    expect(await s.handoff.stopSource({ requester: REQUESTER, tabId: "source-tab" })).toEqual({
      status: "refused",
      reason: "this session was moved to This computer — open it there",
    });
  });

  it("opens session and base git bundles with branch SHA validation", async () => {
    const s = await setup();
    s.pullStart.mockResolvedValueOnce({
      status: "accepted",
      transferId: "pull-session",
      totalBytes: 100,
      headSha: s.branchSha,
      branchSha: s.branchSha,
      baseSha: s.baseSha,
      branch: "feature",
      dirtyCount: 2,
      hasSubmodules: false,
    } satisfies FleetGitBundlePullStartOutcome);

    const session = await s.handoff.openSourceGit({
      requester: REQUESTER,
      tabId: "source-tab",
      part: "session",
    });
    expect(session).toEqual({
      status: "accepted",
      transferId: "pull-session",
      totalBytes: 100,
      headSha: s.branchSha,
      branchSha: s.branchSha,
      baseSha: s.baseSha,
      branch: "feature",
      dirtyCount: 2,
      hasSubmodules: false,
      base: "main",
    });
    expect(s.pullStart).toHaveBeenCalledWith({
      requester: REQUESTER,
      worktreePath: s.sourceRepo,
      baseRef: "main",
      branch: "feature",
      includeDirty: true,
    });

    s.pullStart.mockResolvedValueOnce({
      status: "accepted",
      transferId: "old-source",
      totalBytes: 100,
      headSha: s.branchSha,
      branch: "feature",
      dirtyCount: 0,
      hasSubmodules: false,
    });
    expect(await s.handoff.openSourceGit({ requester: REQUESTER, tabId: "source-tab", part: "session" })).toEqual({
      status: "refused",
      reason: "source host runs an older omp-ui without session handoff — update it there",
    });

    expect(await s.handoff.openSourceGit({ requester: REQUESTER, tabId: "source-tab", part: "base" })).toEqual({
      status: "refused",
      reason: "base commit SHA is required",
    });
    expect(await s.handoff.openSourceGit({ requester: REQUESTER, tabId: "source-tab", part: "base", sha: "bad" })).toEqual({
      status: "refused",
      reason: "base commit SHA is required",
    });

    s.pullStart.mockResolvedValueOnce({
      status: "accepted",
      transferId: "pull-base",
      totalBytes: 50,
      headSha: s.baseSha,
      branch: s.baseSha,
      dirtyCount: 0,
      hasSubmodules: false,
    });
    expect(
      await s.handoff.openSourceGit({
        requester: REQUESTER,
        tabId: "source-tab",
        part: "base",
        sha: s.baseSha.toUpperCase(),
      }),
    ).toEqual({
      status: "accepted",
      transferId: "pull-base",
      totalBytes: 50,
      headSha: s.baseSha,
      branchSha: s.baseSha,
      baseSha: null,
      branch: s.baseSha,
      dirtyCount: 0,
      hasSubmodules: false,
      base: null,
    });
    expect(s.pullStart).toHaveBeenLastCalledWith({
      requester: REQUESTER,
      worktreePath: s.sourceRepo,
      baseRef: null,
      branch: s.baseSha,
      includeDirty: false,
    });

    s.pullStart.mockResolvedValueOnce({
      status: "accepted",
      transferId: "pull-base-wrong",
      totalBytes: 50,
      headSha: "c".repeat(40),
      branch: s.baseSha,
      dirtyCount: 0,
      hasSubmodules: false,
    });
    expect(
      await s.handoff.openSourceGit({
        requester: REQUESTER,
        tabId: "source-tab",
        part: "base",
        sha: s.baseSha,
      }),
    ).toEqual({ status: "refused", reason: "base bundle did not resolve to the requested commit" });
  });

  it("preflights a registered target checkout and cleans target sync refs", async () => {
    const s = await setup();
    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: null,
        branchSha: null,
      }),
    ).toEqual({ status: "ok", worktreePath: null });

    const plain = path.join(s.base, "plain-checkout");
    fs.mkdirSync(plain);
    s.registeredProjectPath.mockImplementation((projectPath: string) => {
      if (projectPath === plain || projectPath === s.targetRepo || projectPath === s.sourceRepo) {
        return projectPath;
      }
      throw new Error("that project is not registered here");
    });
    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: plain,
        branch: null,
        branchSha: null,
      }),
    ).toEqual({ status: "ok", worktreePath: null });
    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: plain,
        branch: "feature",
        branchSha: s.branchSha,
      }),
    ).toEqual({ status: "refused", reason: `${plain} is not a git checkout` });

    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: "feature",
        branchSha: s.branchSha,
      }),
    ).toEqual({
      status: "ok",
      worktreePath: expect.stringContaining("feature"),
    });

    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: "main",
        branchSha: s.baseSha,
      }),
    ).toEqual({
      status: "refused",
      reason: expect.stringContaining('target branch "main" is checked out in'),
    });

    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: "feature",
        branchSha: "bad",
      }),
    ).toEqual({ status: "refused", reason: 'branch SHA is required for target branch "feature"' });

    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: path.join(s.base, "unregistered"),
        branch: null,
        branchSha: null,
      }),
    ).toEqual({ status: "refused", reason: "that project is not registered here" });

    const originalTargetOmpPath = s.deps.ompPath;
    s.deps.ompPath = () => null;
    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: null,
        branchSha: null,
      }),
    ).toEqual({ status: "refused", reason: "target omp binary not resolved" });
    s.deps.ompPath = originalTargetOmpPath;

    s.ompVersion.mockResolvedValueOnce("18.2.0");
    expect(
      await s.handoff.preflightTarget({
        requester: REQUESTER,
        projectCwd: s.targetRepo,
        branch: null,
        branchSha: null,
      }),
    ).toEqual({ status: "refused", reason: "target omp is below 18.10.0" });

    const syncId = "handoff-cleanup-1";
    const targetBaseSha = (await git(s.targetRepo, ["rev-parse", "HEAD"])).trim();
    await git(s.targetRepo, ["update-ref", `refs/omp-ui/sync/${syncId}`, targetBaseSha]);
    await s.handoff.cleanupTargetGit({
      requester: REQUESTER,
      projectCwd: s.targetRepo,
      syncIds: [syncId],
    });
    await expect(
      git(s.targetRepo, ["rev-parse", "--verify", "--quiet", `refs/omp-ui/sync/${syncId}`]),
    ).rejects.toThrow();
  });

  it("marks a source moved, clears scheduling state, preserves settledAtMs, and handles warnings", async () => {
    const s = await setup();
    const target = { instanceId: "box-a", tabId: "target-tab", label: "box-a", movedAtMs: 1_700_000_000_000 };
    const markedAt = Date.now();
    expect(await s.handoff.markSourceMoved({ requester: REQUESTER, tabId: "source-tab", target })).toEqual({
      status: "ok",
      warning: null,
    });
    const record = s.registry.sessions.find((r) => r.tabId === "source-tab")!;
    expect(record.movedTo).toEqual(target);
    expect(record.snoozed).toBe(false);
    expect(record.snoozedUntilMs).toBeNull();
    expect(record.reminderAtMs).toBeNull();
    expect(record.heldPrompt).toBeNull();
    expect(record.settledAtMs).not.toBeNull();
    expect(record.settledAtMs!).toBeGreaterThanOrEqual(markedAt);
    expect(s.markMoved).toHaveBeenCalledWith("source-tab", "box-a");
    expect(s.broadcast).toHaveBeenCalledTimes(1);

    expect(await s.handoff.markSourceMoved({ requester: REQUESTER, tabId: "source-tab", target })).toEqual({
      status: "ok",
      warning: null,
    });
    expect(s.markMoved).toHaveBeenCalledTimes(1);
    expect(s.broadcast).toHaveBeenCalledTimes(1);

    s.markMoved.mockResolvedValueOnce({ ok: false, message: "omp session moved failed" });
    const otherTarget = { instanceId: "box-b", tabId: "other-tab", label: "box-b", movedAtMs: 2_000 };
    expect(await s.handoff.markSourceMoved({ requester: REQUESTER, tabId: "source-tab", target: otherTarget })).toEqual({
      status: "ok",
      warning: "omp session moved failed",
    });
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toEqual(otherTarget);

    s.gate.mockReturnValueOnce({ ok: false, reason: "no dispatch grant" } as never);
    expect(await s.handoff.markSourceMoved({ requester: REQUESTER, tabId: "source-tab", target })).toEqual({
      status: "refused",
      reason: "no dispatch grant",
    });
  });
});

describe("SessionHandoff orchestrator (issue #1858)", () => {
  it("clones, preflights, stops, carries base+session git bundles and transcript, finishes, and marks the source moved", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, { hasBase: false });
    s.pullStart.mockImplementation(async (req: { branch: string; baseRef: string | null; includeDirty?: boolean }) => {
      if (req.branch === "feature" && req.baseRef === "main" && req.includeDirty === true) {
        return {
          status: "accepted",
          transferId: "pull-session",
          totalBytes: 3,
          headSha: s.branchSha,
          branchSha: s.branchSha,
          baseSha: s.baseSha,
          branch: "feature",
          dirtyCount: 0,
          hasSubmodules: false,
        } satisfies FleetGitBundlePullStartOutcome;
      }
      if (req.branch === s.baseSha && req.baseRef === null && req.includeDirty === false) {
        return {
          status: "accepted",
          transferId: "pull-base",
          totalBytes: 3,
          headSha: s.baseSha,
          branchSha: s.baseSha,
          baseSha: null,
          branch: s.baseSha,
          dirtyCount: 0,
          hasSubmodules: false,
        } satisfies FleetGitBundlePullStartOutcome;
      }
      throw new Error("unexpected pullStart");
    });
    s.pullChunk.mockResolvedValue({
      status: "chunk",
      seq: 0,
      data: "YWJj",
      done: true,
    } satisfies FleetGitBundlePullChunkOutcome);
    s.packStart.mockResolvedValue({
      ok: true as const,
      packId: "pack-1",
      sizeBytes: 3,
      missingBlobs: 2,
      message: null,
    });

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "ok",
      targetTabId: "remote-target-tab",
      targetInstanceId: "box-a",
      targetLabel: "box-a",
      worktree: null,
      stoppedSource: true,
      warnings: [
        "2 referenced image(s) are already gone from this machine — they will not appear in the moved copy.",
        "target warning",
      ],
    });

    expect(s.settle).toHaveBeenCalledWith("source-tab", { reclaimWorktree: false });
    expect(s.packStart).toHaveBeenCalledWith("source-tab");
    expect(s.readChunk).toHaveBeenCalledWith("pack-1", 0);
    expect(s.abortPack).toHaveBeenCalledWith("pack-1");
    expect(target.ingestPushed).toEqual([["ingest-1", "YWJj"]]);
    expect(target.calls.map((c) => c.channel)).toEqual([
      CH.fleetProjectManage,
      CH.handoffPreflight,
      CH.fleetGitHasCommit,
      CH.fleetGitBundlePushStart,
      CH.fleetGitBundlePushChunk,
      CH.fleetGitBundlePushFinish,
      CH.fleetGitBundlePushStart,
      CH.fleetGitBundlePushChunk,
      CH.fleetGitBundlePushFinish,
      CH.ingestStart,
      CH.ingestPush,
      CH.handoffFinish,
    ]);
    const finishReq = target.finishReqs[0] as {
      git: {
        syncId: string;
        baseSyncId: string;
        baseSha: string | null;
        branchSha: string;
        headSha: string;
        base: string;
      };
      carry: { model: string };
      movedFrom: { instanceId: string | null; tabId: string; label: string };
    };
    expect(finishReq.git).toMatchObject({
      branchSha: s.branchSha,
      headSha: s.branchSha,
      base: "main",
      dirtyCount: 0,
    });
    expect(finishReq.git.baseSyncId).toMatch(/^handoff-base-/);
    expect(finishReq.git.baseSha).toBe(s.baseSha);
    expect(finishReq.carry.model).toBe("model-a");
    expect(finishReq.movedFrom).toMatchObject({ instanceId: null, tabId: "source-tab", label: "This computer" });

    expect(
      s.emitProgress.mock.calls.map((call) => {
        // Boundary: fake emitProgress receives the SessionHandoffProgress shape.
        const progress = call[0] as { phase: string };
        return progress.phase;
      }),
    ).toEqual([
      "stopping",
      "git",
      "packing",
      "transferring",
      "finishing",
    ]);
    const source = s.registry.sessions.find((r) => r.tabId === "source-tab")!;
    expect(source.movedTo).toMatchObject({
      instanceId: "box-a",
      tabId: "remote-target-tab",
      label: "box-a",
    });
    expect(s.refreshRemote).toHaveBeenCalledWith("box-a");
  });

  it("refuses a concurrent handoff for the same source tab before a second host call", async () => {
    const s = await setup();
    const deferred = Promise.withResolvers<SessionHandoffInfoOutcome>();
    s.remoteRequest.mockImplementationOnce(() => deferred.promise);
    const req = {
      sourceTabId: "source-tab",
      sourceInstanceId: "box-a",
      targetInstanceId: null,
      targetProjectCwd: "/local/app",
      cloneOnTarget: false,
    };
    const first = s.handoff.continueOnHost(req);
    const second = await s.handoff.continueOnHost(req);
    expect(second).toEqual({
      status: "refused",
      reason: "this session is already moving to another host — wait for that move to finish",
    });
    expect(s.remoteRequest).toHaveBeenCalledTimes(1);
    expect(s.remoteRequest).toHaveBeenCalledWith("box-a", CH.handoffInfo, [
      { requester: REQUESTER, tabId: "source-tab" },
    ]);
    deferred.resolve({ status: "refused", reason: "source unavailable" });
    expect(await first).toEqual({ status: "refused", reason: "source unavailable" });
  });

  it("retries marking the source moved after a transient remote failure", async () => {
    const s = await setup();
    s.registry.updateSession("source-tab", { worktree: null });
    const info = await s.handoff.sourceInfo({ requester: REQUESTER, tabId: "source-tab" });
    expect(info.status).toBe("ok");
    if (info.status !== "ok") return;

    const target = targetRequest(s, { hasBase: true });
    // Boundary: getMockImplementation erases the mock's callable signature.
    const targetImpl = s.remoteRequest.getMockImplementation() as
      | ((id: string, channel: string, args: unknown[]) => Promise<unknown>)
      | undefined;
    if (targetImpl === undefined) throw new Error("target mock missing");
    let markAttempts = 0;
    s.remoteRequest.mockImplementation(async (id: string, channel: string, args: unknown[]) => {
      if (id !== "box-a") return await targetImpl(id, channel, args);
      switch (channel) {
        case CH.handoffInfo:
          return info;
        case CH.handoffStop:
          return { status: "ok", stopped: false };
        case CH.packStart:
          return { ok: true as const, packId: "pack-1", sizeBytes: 3, missingBlobs: 0, message: null };
        case CH.packChunk:
          return args[1] === 0 ? "YWJj" : "";
        case CH.packAbort:
          return undefined;
        case CH.handoffMarkMoved:
          markAttempts += 1;
          if (markAttempts === 1) throw new Error("source socket closed");
          return { status: "ok", warning: null };
        default:
          throw new Error(`unexpected source channel ${channel}`);
      }
    });

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: "box-a",
      targetInstanceId: "box-b",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toMatchObject({
      status: "ok",
      targetTabId: "remote-target-tab",
      targetInstanceId: "box-b",
      targetLabel: "box-b",
      stoppedSource: false,
    });
    if (outcome.status !== "ok") return;
    expect(outcome.warnings).toEqual(["target warning"]);
    expect(markAttempts).toBe(2);
    expect(target.finishReqs).toHaveLength(1);
  });

  it("refuses a target preflight failure before stopping or packing the source", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, {
      preflight: { status: "refused", reason: 'target branch "feature" already has commits the source lacks' },
    });
    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "refused",
      reason: 'target branch "feature" already has commits the source lacks',
    });
    expect(s.settle).not.toHaveBeenCalled();
    expect(s.packStart).not.toHaveBeenCalled();
    expect(s.markMoved).not.toHaveBeenCalled();
    expect(target.calls.map((c) => c.channel)).toEqual([CH.fleetProjectManage, CH.handoffPreflight]);
  });

  it("accepts an already-settled source between preview and stop and leaves the target dormant", async () => {
    const s = await setup({ live: true });
    s.registry.updateSession("source-tab", { worktree: null });
    let liveChecks = 0;
    const sessions = s.deps.sessions;
    sessions.isLive = (tabId: string) => {
      if (tabId !== "source-tab") return false;
      liveChecks += 1;
      return liveChecks <= 2;
    };
    const target = targetRequest(s, { hasBase: true });

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "ok",
      targetTabId: "remote-target-tab",
      targetInstanceId: "box-a",
      targetLabel: "box-a",
      worktree: null,
      stoppedSource: false,
      warnings: ["target warning"],
    });
    expect(s.settle).not.toHaveBeenCalled();
    expect(s.packStart).toHaveBeenCalledWith("source-tab");
    expect(target.finishReqs).toHaveLength(1);
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toMatchObject({
      instanceId: "box-a",
      tabId: "remote-target-tab",
    });
  });

  it("refuses a missing target checkout or clone URL before any host action", async () => {
    const s = await setup();
    expect(
      await s.handoff.continueOnHost({
        sourceTabId: "source-tab",
        sourceInstanceId: null,
        targetInstanceId: "box-a",
        targetProjectCwd: null,
        cloneOnTarget: false,
      }),
    ).toEqual({ status: "refused", reason: "no target project checkout was chosen" });

    await git(s.sourceRepo, ["remote", "remove", "origin"]);
    expect(
      await s.handoff.continueOnHost({
        sourceTabId: "source-tab",
        sourceInstanceId: null,
        targetInstanceId: "box-a",
        targetProjectCwd: null,
        cloneOnTarget: true,
      }),
    ).toEqual({ status: "refused", reason: "no clone URL is available for this repository" });
  });

  it("cleans target sync refs and aborts source pulls when the git transfer fails after stopping", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, { pushFinishRefuseSession: true });
    s.pullStart.mockImplementation(async (req: { branch: string; baseRef: string | null; includeDirty?: boolean }) => {
      if (req.branch === "feature") {
        return {
          status: "accepted",
          transferId: "pull-session",
          totalBytes: 3,
          headSha: s.branchSha,
          branchSha: s.branchSha,
          baseSha: s.baseSha,
          branch: "feature",
          dirtyCount: 0,
          hasSubmodules: false,
        } satisfies FleetGitBundlePullStartOutcome;
      }
      return {
        status: "accepted",
        transferId: "pull-base",
        totalBytes: 3,
        headSha: s.baseSha,
        branchSha: s.baseSha,
        baseSha: null,
        branch: s.baseSha,
        dirtyCount: 0,
        hasSubmodules: false,
      } satisfies FleetGitBundlePullStartOutcome;
    });
    s.pullChunk.mockResolvedValue({
      status: "chunk",
      seq: 0,
      data: "YWJj",
      done: true,
    } satisfies FleetGitBundlePullChunkOutcome);

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "refused",
      reason: "bad session bundle — source stopped; resume it from the sidebar",
    });
    expect(s.settle).toHaveBeenCalledWith("source-tab", { reclaimWorktree: false });
    expect(s.packStart).not.toHaveBeenCalled();
    expect(s.markMoved).not.toHaveBeenCalled();
    expect(target.finishReqs).toEqual([]);
    expect(s.pullAbort).toHaveBeenCalledWith({
      requester: REQUESTER,
      transferId: "pull-session",
    });
    expect(s.pullAbort).toHaveBeenCalledWith({
      requester: REQUESTER,
      transferId: "pull-base",
    });
    expect(target.cleanupCalls).toHaveLength(1);
    expect(target.cleanupCalls[0]).toHaveLength(2);
    expect(target.cleanupCalls[0]![0]).toMatch(/^handoff-/);
    expect(target.cleanupCalls[0]![1]).toMatch(/^handoff-base-/);
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toBeNull();
  });

  it("recovers a completed target row when the finish response is lost", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, {
      hasBase: true,
      finishError: new Error("socket closed after target finish"),
      state: {
        projects: [
          {
            project: { path: s.remoteTargetPath },
            sessions: [
              {
                tabId: "remote-target-tab",
                worktree: null,
                movedFrom: { instanceId: null, tabId: "source-tab", label: "This computer", movedAtMs: 1 },
              },
            ],
          },
        ],
      },
    });
    s.pullStart.mockResolvedValue({
      status: "accepted",
      transferId: "pull-session",
      totalBytes: 3,
      headSha: s.branchSha,
      branchSha: s.branchSha,
      baseSha: s.baseSha,
      branch: "feature",
      dirtyCount: 0,
      hasSubmodules: false,
    } satisfies FleetGitBundlePullStartOutcome);
    s.pullChunk.mockResolvedValue({
      status: "chunk",
      seq: 0,
      data: "YWJj",
      done: true,
    } satisfies FleetGitBundlePullChunkOutcome);

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toMatchObject({
      status: "ok",
      targetTabId: "remote-target-tab",
      targetInstanceId: "box-a",
      targetLabel: "box-a",
      worktree: null,
      stoppedSource: true,
    });
    if (outcome.status !== "ok") return;
    expect(outcome.warnings).toContain(
      "The target host did not return a finish response; recovered the moved session from its row.",
    );
    expect(target.calls.map((c) => c.channel)).toContain(CH.getState);
    expect(target.cleanupCalls).toHaveLength(1);
    expect(s.markMoved).toHaveBeenCalledWith("source-tab", "box-a");
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toMatchObject({
      instanceId: "box-a",
      tabId: "remote-target-tab",
      label: "box-a",
    });
    expect(s.refreshRemote).toHaveBeenCalledWith("box-a");
  });

  it("surfaces an unconfirmed finish instead of steering back to resume the source", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, {
      hasBase: true,
      finishError: new Error("socket closed after target finish"),
      state: { projects: [] },
    });
    s.pullStart.mockResolvedValue({
      status: "accepted",
      transferId: "pull-session",
      totalBytes: 3,
      headSha: s.branchSha,
      branchSha: s.branchSha,
      baseSha: s.baseSha,
      branch: "feature",
      dirtyCount: 0,
      hasSubmodules: false,
    } satisfies FleetGitBundlePullStartOutcome);
    s.pullChunk.mockResolvedValue({
      status: "chunk",
      seq: 0,
      data: "YWJj",
      done: true,
    } satisfies FleetGitBundlePullChunkOutcome);

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "refused",
      reason:
        "socket closed after target finish — source stopped; could not confirm the move on box-a; check the target before resuming the source",
    });
    expect(target.calls.map((c) => c.channel)).toContain(CH.getState);
    expect(s.markMoved).not.toHaveBeenCalled();
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toBeNull();
  });

  it("cleans target sync refs and leaves the source unmarked when target finish refuses", async () => {
    const s = await setup({ live: true });
    const target = targetRequest(s, {
      hasBase: true,
      finish: { status: "refused", reason: "materialize failed" },
    });
    s.pullStart.mockResolvedValue({
      status: "accepted",
      transferId: "pull-session",
      totalBytes: 3,
      headSha: s.branchSha,
      branchSha: s.branchSha,
      baseSha: s.baseSha,
      branch: "feature",
      dirtyCount: 0,
      hasSubmodules: false,
    } satisfies FleetGitBundlePullStartOutcome);
    s.pullChunk.mockResolvedValue({
      status: "chunk",
      seq: 0,
      data: "YWJj",
      done: true,
    } satisfies FleetGitBundlePullChunkOutcome);

    const outcome = await s.handoff.continueOnHost({
      sourceTabId: "source-tab",
      sourceInstanceId: null,
      targetInstanceId: "box-a",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(outcome).toEqual({
      status: "refused",
      reason: "materialize failed — source stopped; resume it from the sidebar",
    });
    expect(target.finishReqs).toHaveLength(1);
    expect(target.cleanupCalls).toHaveLength(1);
    expect(target.cleanupCalls[0]).toHaveLength(1);
    expect(target.cleanupCalls[0]![0]).toMatch(/^handoff-/);
    expect(s.markMoved).not.toHaveBeenCalled();
    expect(s.registry.sessions.find((r) => r.tabId === "source-tab")!.movedTo).toBeNull();
  });
});

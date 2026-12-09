import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  FLEET_GIT_BUNDLE_MAX_BYTES,
  FLEET_GIT_SYNC_REF_PREFIX,
  Registry,
  addWorktree,
  git,
  type AppUpdateState,
  type FleetGitBundlePullAbortRequest,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePullStartRequest,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePushStartRequest,
  type FleetGitHasCommitRequest,
  type FleetHostProject,
  type FleetHostReport,
  type NewRpcSpawnRequest,
  type OwnedSessionRecord,
  type RemoteInstanceSummary,
  type SessionSummary,
} from "@omp-ui/core";

vi.mock("electron", () => ({
  shell: {
    openExternal: async () => {},
    openPath: async () => "",
    showItemInFolder: () => {},
  },
}));

import { FleetHostManager } from "./fleet-host-manager";
import { FleetServer } from "./fleet-server";
import { SessionScheduler } from "./session-scheduler";

const NOW = 1_000_000;
const REPO_KEY = "github.com/acme/sync-app";

const tempDirs: string[] = [];
const liveServers: FleetServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function initGitRepo(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-b", "main"]);
  await git(dir, ["config", "user.name", "Test User"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<string> {
  const fullPath = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

async function cloneGitRepo(src: string, dest: string): Promise<void> {
  await git(path.dirname(dest), ["clone", src, dest]);
  await git(dest, ["config", "user.name", "Test User"]);
  await git(dest, ["config", "user.email", "test@example.com"]);
}

function makeProject(projectPath: string, headCommit: string | null, patch: Partial<FleetHostProject> = {}): FleetHostProject {
  return {
    path: projectPath,
    name: path.basename(projectPath),
    repositoryKey: REPO_KEY,
    headCommit,
    providerReady: true,
    advisor: false,
    advisorModel: null,
    isGitRepo: true,
    ...patch,
  };
}

function makeHostReport(
  instanceId: string,
  projects: FleetHostProject[],
  patch: Partial<FleetHostReport> = {},
): FleetHostReport {
  return {
    instanceId,
    label: instanceId,
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.1,
    totalMemoryBytes: 100,
    availableMemoryBytes: 80,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: NOW,
    projects,
    user: "austin",
    projectRoots: [],
    os: { name: "Fedora Linux 44", version: "44" },
    packageManagers: [],
    ompVersion: null,
    ompPath: null,
    ompPinned: false,
    ompBelowMinimum: false,
    packageFormat: null,
    appLatestVersion: null,
    appUpdateStaged: false,
    modelFavorites: [],
    ...patch,
  };
}

function idleAppState(): AppUpdateState {
  return {
    status: "idle",
    currentVersion: "1.0.0",
    latestVersion: null,
    releaseUrl: null,
    releaseName: null,
    format: "appimage",
    progress: null,
    downloadedPath: null,
    installOnQuit: false,
    error: null,
  };
}

function createMemberServer(root: string, registry: Registry): FleetServer {
  const srv = new FleetServer({
    registry,
    logDir: path.join(root, "logs"),
    broadcast: () => {},
    addProject: async (dir) => {
      registry.addProject(dir);
    },
    installProviderKey: () => {},
    ompInstallPath: () => null,
    onOmpApplied: () => {},
    appUpdateState: () => idleAppState(),
    stageAppUpdate: async () => "up-to-date",
    armAppUpdateOnQuit: () => false,
    liveSessions: () => 0,
    pinned: () => false,
    deliverSend: async () => ({ status: "refused", reason: "unused" }),
    deliverFinish: async () => ({ status: "refused", reason: "unused" }),
    deliverStop: async () => ({ status: "refused", reason: "unused" }),
    deliverSettle: async () => ({ status: "refused", reason: "unused" }),
    sendToClients: () => {},
  });
  liveServers.push(srv);
  return srv;
}

function makeRemoteSummary(id: string, nickname: string): RemoteInstanceSummary {
  return {
    id,
    nickname,
    url: `http://${id}:4677`,
    status: "joined",
    error: null,
    version: "1.0.0",
    projects: [],
    modelFavorites: [],
  };
}

afterEach(() => {
  while (liveServers.length > 0) {
    liveServers.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
});

describe("Fleet git-bundle sync integration (FleetServer + SessionScheduler)", () => {
  it("pushes a delta bundle on dispatch and sets refs/omp-ui/sync/<dispatchId> as baseRef without mutating remote branches", async () => {
    const root = makeTempDir("omp-fleet-git-sync-");
    const localRepo = path.join(root, "local-app");
    const remoteRepo = path.join(root, "remote-app");
    await initGitRepo(localRepo);
    const commonSha = await commitFile(localRepo, "file.txt", "initial\n", "initial commit");
    await cloneGitRepo(localRepo, remoteRepo);
    const localNewSha = await commitFile(localRepo, "file.txt", "local change\n", "local-only commit");

    const remoteRegistry = Registry.load(path.join(root, "remote-registry.json"));
    remoteRegistry.addProject(remoteRepo);
    const memberServer = createMemberServer(root, remoteRegistry);

    const spawnedRequests: NewRpcSpawnRequest[] = [];
    const remoteReport = makeHostReport("remote-1", [makeProject(remoteRepo, commonSha)]);
    const localReport = makeHostReport("local-1", [makeProject(localRepo, localNewSha)]);

    const request = vi.fn(async (_id: string, channel: string, args: unknown[]) => {
      switch (channel) {
        case CH.fleetHostReport:
          return remoteReport;
        case CH.fleetGrantRung:
          return memberServer.grantRung(args[0] as Parameters<FleetServer["grantRung"]>[0]);
        case CH.fleetGitHasCommit:
          return memberServer.gitHasCommit(args[0] as FleetGitHasCommitRequest);
        case CH.fleetGitBundlePushStart:
          return memberServer.gitBundlePushStart(args[0] as FleetGitBundlePushStartRequest);
        case CH.fleetGitBundlePushChunk:
          return memberServer.gitBundlePushChunk(args[0] as FleetGitBundlePushChunkRequest);
        case CH.fleetGitBundlePushFinish:
          return memberServer.gitBundlePushFinish(args[0] as FleetGitBundlePushFinishRequest);
        case CH.spawnSession: {
          const spawnReq = args[0] as NewRpcSpawnRequest;
          spawnedRequests.push(spawnReq);
          return { tabId: "remote-tab-1", choice: null };
        }
        default:
          throw new Error(`unexpected channel: ${channel}`);
      }
    });

    const hosts = new FleetHostManager({
      localReport: async () => localReport,
      remotes: () => [makeRemoteSummary("remote-1", "studio")],
      request,
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "local-1", label: "laptop" }),
      probeSsh: async () => true,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("unused");
      },
      now: () => NOW,
    });

    const scheduler = new SessionScheduler({
      hosts,
      spawnLocal: async () => ({ tabId: "local-tab-1" }),
      request,
      knownDispatchIds: () => new Set(),
      fleetSessions: async () => [],
      localSummary: async () => "",
      broadcast: async () => {},
      watchAgentDispatch: () => {},
      nextBroadcast: async () => {},
      sendLocal: async () => ({ status: "refused", reason: "unused" }),
      finishLocal: async () => ({ status: "refused", reason: "unused" }),
      stopLocal: async () => ({ status: "refused", reason: "unused" }),
      settleLocal: async () => ({ status: "refused", reason: "unused" }),
      sessionCapabilityOverrides: () => null,
      now: () => NOW,
      uuid: () => "dispatch-sync-1",
    });

    const result = await scheduler.dispatch(
      {
        targets: { kind: "explicit", picks: [{ machineKey: "remote-1", projectCwd: remoteRepo }] },
        prompt: "Inspect the latest commit",
        title: "Sync test",
        workspace: "worktree",
        planMode: false,
      },
      { kind: "user" },
    );

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]!.status).toBe("started");
    expect(spawnedRequests).toHaveLength(1);

    const expectedSyncRef = `${FLEET_GIT_SYNC_REF_PREFIX}dispatch-sync-1`;
    expect(spawnedRequests[0]!.worktree).not.toBeNull();
    expect(
      spawnedRequests[0]!.worktree !== null && "mint" in spawnedRequests[0]!.worktree
        ? spawnedRequests[0]!.worktree.mint.baseRef
        : null,
    ).toBe(expectedSyncRef);

    // Remote repo's sync ref holds the pushed local commit, while its `main` branch was untouched.
    expect((await git(remoteRepo, ["rev-parse", expectedSyncRef])).trim()).toBe(localNewSha);
    expect((await git(remoteRepo, ["rev-parse", "refs/heads/main"])).trim()).toBe(commonSha);
  });

  it("pulls a remote worktree branch back into localRepo as fleet/<nickname>/<branch>", async () => {
    const root = makeTempDir("omp-fleet-git-pull-");
    const localRepo = path.join(root, "local-app");
    const remoteRepo = path.join(root, "remote-app");
    const remoteWorktree = path.join(root, "remote-wt");
    await initGitRepo(localRepo);
    const commonSha = await commitFile(localRepo, "app.txt", "v1\n", "initial");
    await cloneGitRepo(localRepo, remoteRepo);

    // Create a worktree on remoteRepo and add a new commit + one uncommitted file.
    const remoteBranch = "feature/remote-fix";
    await addWorktree(remoteRepo, remoteWorktree, remoteBranch, commonSha);
    const remoteCommitSha = await commitFile(remoteWorktree, "app.txt", "v2 from studio\n", "remote fix");
    fs.writeFileSync(path.join(remoteWorktree, "untracked.tmp"), "wip\n", "utf8");

    const remoteRegistry = Registry.load(path.join(root, "remote-registry.json"));
    remoteRegistry.addProject(remoteRepo);
    const record: OwnedSessionRecord = {
      tabId: "remote-tab-42",
      sessionId: "sess-1",
      lineageDir: "lin-1",
      projectCwd: remoteRepo,
      worktree: { path: remoteWorktree, branch: remoteBranch, base: commonSha },
      planImplementationSource: null,
      experiment: null,
      launchedAt: new Date(NOW).toISOString(),
      mode: "rpc-ui",
      agentMode: "build",
      compactionMethod: null,
      approvalMode: null,
      serviceTier: null,
      model: null,
      thinkingLevel: null,
      advisor: false,
      advisorModel: null,
      subagentModels: null,
      proposedPlans: [],
      private: false,
      chat: false,
      askSource: null,
      fleet: {
        dispatchId: "disp-42",
        batchId: null,
        dispatchedAt: new Date(NOW).toISOString(),
        requestedBy: { instanceId: "local-1", label: "laptop", kind: "user", sourceTabId: null },
      },
      autoTitled: false,
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
      pinnedAtMs: null,
      settledAtMs: null,
      heldPrompt: null,
      scheduledPrompt: null,
      routine: null,
      swarm: null,
      pullRequests: [],
      autoSettleOnMerge: null,
      capabilityOverrides: null,
      cachedTitle: "Remote fix",
      cachedModified: null,
    };
    remoteRegistry.addSession(record);
    const memberServer = createMemberServer(root, remoteRegistry);

    const remoteReport = makeHostReport("remote-1", [makeProject(remoteRepo, commonSha)]);
    const localReport = makeHostReport("local-1", [makeProject(localRepo, commonSha)]);

    const request = vi.fn(async (_id: string, channel: string, args: unknown[]) => {
      switch (channel) {
        case CH.fleetHostReport:
          return remoteReport;
        case CH.fleetGrantRung:
          return memberServer.grantRung(args[0] as Parameters<FleetServer["grantRung"]>[0]);
        case CH.fleetGitBundlePullStart:
          return memberServer.gitBundlePullStart(args[0] as FleetGitBundlePullStartRequest);
        case CH.fleetGitBundlePullChunk:
          return memberServer.gitBundlePullChunk(args[0] as FleetGitBundlePullChunkRequest);
        case CH.fleetGitBundlePullAbort:
          return memberServer.gitBundlePullAbort(args[0] as FleetGitBundlePullAbortRequest);
        default:
          throw new Error(`unexpected channel: ${channel}`);
      }
    });

    const hosts = new FleetHostManager({
      localReport: async () => localReport,
      remotes: () => [makeRemoteSummary("remote-1", "Mac Studio")],
      request,
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "local-1", label: "laptop" }),
      probeSsh: async () => true,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("unused");
      },
      now: () => NOW,
    });

    const remoteSession = {
      ...remoteRegistry.sessions[0]!,
      title: "Remote fix",
      status: null,
      live: "live" as const,
      pendingPlan: null,
      planSettle: null,
      streamStalled: false,
      forkSourceTabId: null,
      spend: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 },
    } as unknown as SessionSummary;

    const scheduler = new SessionScheduler({
      hosts,
      spawnLocal: async () => ({ tabId: "local-tab-1" }),
      request,
      knownDispatchIds: () => new Set(["disp-42"]),
      fleetSessions: async () => [
        { machineKey: "remote-1", nickname: "Mac Studio", summary: remoteSession },
      ],
      localSummary: async () => "",
      broadcast: async () => {},
      watchAgentDispatch: () => {},
      nextBroadcast: async () => {},
      sendLocal: async () => ({ status: "refused", reason: "unused" }),
      finishLocal: async () => ({ status: "refused", reason: "unused" }),
      stopLocal: async () => ({ status: "refused", reason: "unused" }),
      settleLocal: async () => ({ status: "refused", reason: "unused" }),
      sessionCapabilityOverrides: () => null,
      now: () => NOW,
    });

    const pulled = await scheduler.pullBranch("remote-tab-42");
    expect(pulled.ok).toBe(true);
    if (!pulled.ok) throw new Error(`expected pull ok, got: ${pulled.reason}`);
    expect(pulled.localBranch).toBe("fleet/mac-studio/remote-fix");
    expect(pulled.localCheckout).toBe(localRepo);
    expect(pulled.headSha).toBe(remoteCommitSha);
    expect(pulled.dirtyCount).toBe(1);
    expect(pulled.warning).toContain("1 uncommitted change(s)");

    expect((await git(localRepo, ["rev-parse", "refs/heads/fleet/mac-studio/remote-fix"])).trim()).toBe(
      remoteCommitSha,
    );
    expect(await git(localRepo, ["show", "fleet/mac-studio/remote-fix:app.txt"])).toBe("v2 from studio\n");
  });

  it("refuses git bundles larger than the fleet sync cap cleanly", () => {
    const root = makeTempDir("omp-fleet-git-cap-");
    const remoteRepo = path.join(root, "remote-app");
    fs.mkdirSync(remoteRepo, { recursive: true });

    const remoteRegistry = Registry.load(path.join(root, "remote-registry.json"));
    remoteRegistry.addProject(remoteRepo);
    const memberServer = createMemberServer(root, remoteRegistry);

    const outcome = memberServer.gitBundlePushStart({
      requester: { instanceId: "local-1", label: "laptop", kind: "user", sourceTabId: null },
      projectCwd: remoteRepo,
      syncId: "oversized-1",
      totalBytes: FLEET_GIT_BUNDLE_MAX_BYTES + 1,
    });

    expect(outcome.status).toBe("refused");
    if (outcome.status === "refused") {
      expect(outcome.reason).toContain("64 MiB");
    }
  });
});

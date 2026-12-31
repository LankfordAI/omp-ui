import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import * as Core from "@omp-ui/core";
import type { KeyCipher, PtyHandle } from "@omp-ui/core";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { CH } from "@omp-ui/core";
import { SessionManager, type SessionManagerDependencies } from "./session-manager";
import { MAX_PRE_READY_COMMANDS } from "./live-entry";
import { resetGoalContinuationModesCache } from "./spawn-config";
import { WorktreeOps } from "./worktree-ops";
import * as WarmPool from "./warm-pool";
import type { PaneContents, PaneEvent } from "./browser-pane-contents";
import type { BridgeListener } from "./browser-pane-bridge";
import type { Attention } from "./desktop-notifier";
import type { SwarmManager } from "./swarm-manager";
import type { BreadcrumbEntry } from "./breadcrumbs";
import { parseSpawnGate, type SpawnGate } from "./spawn-gate";
import { HOST_ANSWER_WATCHDOG_MS } from "./host-bridge";
import { ownedSessionRecord, seedRegistry } from "./test/fixtures";

vi.mock("@omp-ui/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    resolveSessionLocation: vi.fn(core.resolveSessionLocation),
    deleteSessionFiles: vi.fn(core.deleteSessionFiles),
    spawnOmp: vi.fn(),
    spawnShell: vi.fn(),
    watchLineageDir: vi.fn(),
    readOmpCompactionMethods: vi.fn(),
    readOmpGoalContinuationModes: vi.fn(),
    findObsidianList: vi.fn(),
    writeMcpStatusExtension: vi.fn(core.writeMcpStatusExtension),
    writeCapabilitiesExtension: vi.fn(core.writeCapabilitiesExtension),
    writeSessionSpendExtension: vi.fn(core.writeSessionSpendExtension),
    resolveCouncilRoster: vi.fn(core.resolveCouncilRoster),
    writeCouncilOverlay: vi.fn(core.writeCouncilOverlay),
    writeCouncilRosterSnapshot: vi.fn(core.writeCouncilRosterSnapshot),
    writeCouncilExtension: vi.fn(core.writeCouncilExtension),
    mintLineageDirName: vi.fn(core.mintLineageDirName),
    RpcClient: vi.fn(),
  };
});

vi.mock("./warm-pool", async (importOriginal) => {
  const warm = await importOriginal<typeof WarmPool>();
  return { ...warm, hashLineageTree: vi.fn(warm.hashLineageTree) };
});

const TAB = "tab-1";
const LINEAGE = "omp-ui--proj--11111111-2222-3333-4444-555555555555";
const resolveSessionLocationMock = vi.mocked(Core.resolveSessionLocation);
const deleteSessionFilesMock = vi.mocked(Core.deleteSessionFiles);
const spawnOmpMock = vi.mocked(Core.spawnOmp);
const spawnShellMock = vi.mocked(Core.spawnShell);
const watchLineageDirMock = vi.mocked(Core.watchLineageDir);
const readOmpCompactionMethodsMock = vi.mocked(Core.readOmpCompactionMethods);
const readOmpGoalContinuationModesMock = vi.mocked(Core.readOmpGoalContinuationModes);
const findObsidianListMock = vi.mocked(Core.findObsidianList);
const writeMcpStatusExtensionMock = vi.mocked(Core.writeMcpStatusExtension);
const writeCapabilitiesExtensionMock = vi.mocked(Core.writeCapabilitiesExtension);
const writeSessionSpendExtensionMock = vi.mocked(Core.writeSessionSpendExtension);
const resolveCouncilRosterMock = vi.mocked(Core.resolveCouncilRoster);
const writeCouncilOverlayMock = vi.mocked(Core.writeCouncilOverlay);
const writeCouncilRosterSnapshotMock = vi.mocked(Core.writeCouncilRosterSnapshot);
const writeCouncilExtensionMock = vi.mocked(Core.writeCouncilExtension);
const hashLineageTreeMock = vi.mocked(WarmPool.hashLineageTree);
const RpcClientMock = vi.mocked(Core.RpcClient);
const mintLineageDirNameMock = vi.mocked(Core.mintLineageDirName);
const execFileP = promisify(execFile);
const spawnCalls: Array<Record<string, unknown>> = [];

interface FakePty {
  dataCb: ((data: Buffer) => void) | null;
  exitCb: ((event: { exitCode: number }) => void) | null;
  detachData: Mock;
  write: Mock;
  resize: Mock;
  kill: Mock;
  signals: string[];
  exit: (code?: number) => void;
}

const fakePtys: FakePty[] = [];
const fakeShells: FakePty[] = [];
const rpcInstances: {
  kill: Mock;
  send: Mock;
  arm: Mock;
  readonly armed: boolean;
  readonly dead: boolean;
  exit: (code: number) => void;
  inputFrame: (frame: unknown) => void;
  frame: (frame: unknown) => void;
  error: (msg: string) => void;
  /** One omp stderr line, as the real client's onStderrLine reports it (#970). */
  stderr: (line: string) => void;
}[] = [];
/**
 * The arm/prompt messages among a spawn's initial commands: host registration commands (#688) carry no message, and tests that assert the arm order filter them out.
 * The consolidated standing guidance arm (#1655) every native session carries is dropped too; its own describes pin it.
 */
function armMessages(initialCommands: unknown): unknown[] {
  const commands = initialCommands as Array<{ message?: unknown }> | undefined;
  const standing = `/${Core.STANDING_GUIDANCE_COMMAND} `;
  return commands !== undefined
    ? commands
        .map((command) => command.message)
        .filter(
          (message) =>
            message !== undefined &&
            !(typeof message === "string" && message.startsWith(standing)),
        )
    : [];
}
function standingGuidanceArms(commands: Array<Record<string, unknown>> | undefined): Array<Record<string, unknown>> {
  return (commands ?? []).filter(
    (command) => typeof command.id === "string" && command.id.startsWith("omp-ui-initial-standing-guidance-"),
  );
}
function parseStandingGuidanceArm(arm: Record<string, unknown>): Core.StandingGuidanceSections {
  const message = String(arm.message);
  const prefix = `/${Core.STANDING_GUIDANCE_COMMAND} set `;
  expect(message.startsWith(prefix)).toBe(true);
  return JSON.parse(message.slice(prefix.length)) as Core.StandingGuidanceSections;
}
const watcherDisposes: Mock[] = [];
/** Browser pane seams (#519): one fake page per creation, one fake bridge listener per mint. */
interface FakeBrowserPane extends PaneContents {
  destroy: Mock;
  loadURL: Mock;
  /** Commits the last loadURL as a navigation, as Electron's did-navigate would. */
  commitNavigation(): void;
}
const fakeBrowserPanes: FakeBrowserPane[] = [];
const fakePaneListeners: (BridgeListener & { close: Mock })[] = [];
let nextPanePort = 45000;

function fakePaneContents(): FakeBrowserPane {
  let destroyed = false;
  let url = "";
  const handlers = new Map<PaneEvent, Set<(...args: unknown[]) => void>>();
  return {
    setContentSize: () => {},
    setZoomFactor: () => {},
    getContentSize: () => ({ width: 1280, height: 800 }),
    mediaSourceId: (requester) => `source-${requester}`,
    loadURL: vi.fn(async (next: string) => {
      url = next;
    }),
    goBack: () => {},
    goForward: () => {},
    reload: () => {},
    stop: () => {},
    canGoBack: () => false,
    canGoForward: () => false,
    getURL: () => url,
    getTitle: () => "",
    isLoading: () => false,
    sendInputEvent: () => {},
    commitComposition: async () => {},
    typeChar: async () => {},
    imeSetComposition: async () => {},
    focus: () => {},
    selectAll: () => {},
    copy: () => {},
    paste: () => {},
    cut: () => {},
    undo: () => {},
    redo: () => {},
    debugger: {
      attach: () => {},
      detach: () => {},
      isAttached: () => true,
      sendCommand: async (method) => {
        if (method === "Target.getTargetInfo") return { targetInfo: { type: "page", targetId: "page" } };
        if (method === "Target.attachToTarget") return { sessionId: "capture" };
        return {};
      },
      on: () => {},
      off: () => {},
    },
    userAgent: "fake-ua",
    on: (event, cb) => {
      let set = handlers.get(event);
      if (set === undefined) {
        set = new Set();
        handlers.set(event, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
      };
    },
    destroy: vi.fn(() => {
      destroyed = true;
    }),
    isDestroyed: () => destroyed,
    commitNavigation: () => {
      for (const cb of handlers.get("did-navigate") ?? []) cb();
    },
  };
}
let nextPtyDiesOn: "default" | "SIGKILL" | "never" = "never";
let nextFakePid = 50_000;
let base = "";
// The seeded/spawned project path: a REAL directory under `base`, because a
// fresh spawn now refuses a projectCwd that does not exist on this machine
// (#928) — the child spawn stays faked, but the guard reads the real disk.
let PROJECT = "";

function fakeHandle(diesOn: "default" | "SIGKILL" | "never"): FakePty {
  const fake: FakePty = {
    dataCb: null,
    exitCb: null,
    detachData: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    signals: [],
    exit: (code = 0) => fake.exitCb?.({ exitCode: code }),
  };
  fake.kill.mockImplementation((signal?: string) => {
    fake.signals.push(signal ?? "default");
    const obeys =
      diesOn === "default" ? signal === undefined : diesOn === "SIGKILL" && signal === "SIGKILL";
    if (obeys) fake.exit();
  });
  return fake;
}

function asPtyHandle(id: string, fake: FakePty): PtyHandle {
  return {
    id,
    pid: nextFakePid++,
    onData: (cb) => {
      fake.dataCb = cb;
      return () => {
        fake.detachData();
        fake.dataCb = null;
      };
    },
    onExit: (cb) => {
      fake.exitCb = cb;
    },
    write: fake.write,
    resize: fake.resize,
    kill: fake.kill,
  };
}

/** A real git repo under the harness base: one committed file, repo-local identity. */
async function gitProject(baseDir: string): Promise<string> {
  const dir = fs.mkdtempSync(path.join(baseDir, "project-"));
  const git = (args: string[]) => execFileP("git", args, { cwd: dir });
  await git(["init", "-q", "-b", "main"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "user.name", "test"]);
  // Windows runners default to core.autocrlf=true, so a worktree checkout of
  // this repo's LF content comes back CRLF and assertions on file text fail
  // there but not here (issue #291; re-encountered in this harness as #403).
  await git(["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(dir, ".seed"), "seed\n");
  await git(["add", "."]);
  await git(["commit", "-q", "-m", "init"]);
  return dir;
}

/** The project's current HEAD SHA. */
async function headSha(projectCwd: string): Promise<string> {
  const { stdout } = await execFileP("git", ["rev-parse", "HEAD"], { cwd: projectCwd });
  return stdout.trim();
}

/**
 * Every manager the harness builds — setup() and its restart(). Each is torn
 * down after its test through the real quit path, so no self-re-arming chain
 * (collab poll, stall sweep, hibernation window) outlives the test that
 * started it and lands in a later test's fake clock (#910).
 */
const harnessManagers: SessionManager[] = [];
function track(manager: SessionManager): SessionManager {
  harnessManagers.push(manager);
  return manager;
}

afterEach(() => {
  for (const manager of harnessManagers.splice(0)) manager.killAll();
});

type SwarmAnswerHooks = Partial<
  Pick<SwarmManager, "onHumanAnswerPending" | "onHumanAnswerCleared">
> &
  Partial<Pick<SwarmManager, "onFrame" | "onExit" | "hostToolRoleForRecord">>;

function setup(opts: { mode?: "pty" | "rpc-ui"; project?: string; projectName?: string; canvas?: SessionManagerDependencies["canvas"]; knowledgeHome?: Core.KnowledgeHome | null; appVersion?: string; mainLog?: (line: string) => void; attention?: Attention; swarm?: SwarmAnswerHooks; planReviews?: SessionManagerDependencies["planReviews"]; agents?: SessionManagerDependencies["agents"]; agentAuthoring?: SessionManagerDependencies["agentAuthoring"]; providerEnv?: Record<string, string>; hasOAuthProvider?: () => boolean; hasConfiguredModelsFileProvider?: () => boolean; spawnGate?: SpawnGate; planVerify?: (html: string, themeId: string, signal: AbortSignal) => Promise<Core.PlanRenderResult>; hostNotify?: (tabId: string, title: string | null, message: string) => string; vaultProject?: (displayName: string, projectCwd: string) => Promise<Core.VaultProjectIdentity>; warm?: boolean; hibernateIdleMinutes?: number; resolveModelHold?: SessionManagerDependencies["resolveModelHold"]; readModelSelectorError?: SessionManagerDependencies["readModelSelectorError"]; readModelCatalog?: SessionManagerDependencies["readModelCatalog"]; sessionScheduler?: SessionManagerDependencies["sessionScheduler"]; fleetHosts?: SessionManagerDependencies["fleetHosts"]; localProjectAdd?: SessionManagerDependencies["localProjectAdd"]; hasRemoteInstances?: SessionManagerDependencies["hasRemoteInstances"]; fleetWake?: SessionManagerDependencies["fleetWake"]; themes?: SessionManagerDependencies["themes"]; artifacts?: SessionManagerDependencies["artifacts"]; onTurnEnded?: SessionManagerDependencies["onTurnEnded"]; platform?: NodeJS.Platform } = {}): {
  manager: SessionManager;
  registry: Core.Registry;
  broadcast: Mock;
  sent: { channel: string; args: unknown[] }[];
  crumbs: BreadcrumbEntry[];
  sessionsRoot: string;
  registryFile: string;
  tempBaseDir: string;
  restart(spawnGate?: SpawnGate): SessionManager;
} {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-manager-"));
  PROJECT = path.join(base, "proj");
  fs.mkdirSync(PROJECT);
  const sessionsRoot = path.join(base, "sessions");
  const archiveRoot = path.join(base, "archive", "sessions");
  const tempBaseDir = path.join(base, "session-tmp");
  fs.mkdirSync(tempBaseDir, { recursive: true });
  fs.mkdirSync(path.join(sessionsRoot, LINEAGE), { recursive: true });
  const registryFile = path.join(base, "registry.json");
  seedRegistry(registryFile, {
    settings: { defaultMode: "pty" },
    projects: [
      {
        path: opts.project ?? PROJECT,
        name: opts.projectName ?? "proj",
        addedAt: "2026-07-29T00:00:00.000Z",
        lastModel: null,
        lastThinkingLevel: null,
        lastAdvisor: null,
        lastAdvisorModel: null,
        defaultModel: null,
        defaultAdvisorModel: null,
        browserClock: false,
        councilRoster: null,
        knowledgeHome: opts.knowledgeHome ?? null,
        repositoryKey: null,
        icon: null,
      },
    ],
    sessions: [
      ownedSessionRecord({
        tabId: TAB,
        sessionId: null,
        lineageDir: LINEAGE,
        projectCwd: opts.project ?? PROJECT,
        mode: opts.mode ?? "pty",
      }),
    ],
  });
  const registry = Core.Registry.load(registryFile);
  // The shipped default is off (issue #923); this harness keeps the idle
  // suite armed by pinning the legacy 30-minute window unless a test opts
  // into another value.
  registry.setSetting("hibernateIdleMinutes", opts.hibernateIdleMinutes ?? 30);
  const cipher: KeyCipher = {
    available: true,
    backend: "test",
    encrypt: (plain) => Buffer.from(plain),
    decrypt: (blob) => blob.toString("utf8"),
  };
  const providerKeys = new Core.ProviderKeys(
    path.join(base, "provider-keys.json"),
    cipher,
    opts.providerEnv ?? { OPENROUTER_API_KEY: "test-key" },
  );
  const sent: { channel: string; args: unknown[] }[] = [];
  const broadcast = vi.fn(async () => {});
  // Lifecycle breadcrumbs (issue #413): the same fields the ring would carry.
  const crumbs: BreadcrumbEntry[] = [];
  const deps: SessionManagerDependencies = {
    registry,
    registryFile,
    providerKeys,
    hasOAuthProvider: opts.hasOAuthProvider,
    hasConfiguredModelsFileProvider: opts.hasConfiguredModelsFileProvider,
    resolveModelHold: opts.resolveModelHold,
    readModelSelectorError: opts.readModelSelectorError,
    readModelCatalog: opts.readModelCatalog,
    sessionScheduler: opts.sessionScheduler,
    fleetHosts: opts.fleetHosts,
    localProjectAdd: opts.localProjectAdd,
    hasRemoteInstances: opts.hasRemoteInstances,
    fleetWake: opts.fleetWake,
    getOmpPath: () => "/test/omp",
    // The collab poll never shells out in tests: every probe reads as a CLI
    // hiccup, which holds the last snapshot (issue #686).
    collabCli: { exec: async () => ({ stdout: "", stderr: "stub", code: 1 }) },
    getSessionsRoot: () => sessionsRoot,
    getArchiveRoot: () => archiveRoot,
    getWorktreesRoot: () => path.join(base, "worktrees"),
    getChatsRoot: () => path.join(base, "chats"),
    getFleetWorkspacesRoot: () => path.join(base, "fleet-workspaces"),
    getTempBaseDir: () => tempBaseDir,
    platform: opts.platform,
    send: (channel, ...args) => sent.push({ channel, args }),
    broadcast,
    attention: opts.attention,
    ...(opts.swarm === undefined
      ? {}
      : {
          swarm: () =>
            new Proxy(opts.swarm as Record<string, unknown>, {
              get: (target, prop) =>
                prop in target ? target[prop as string] : () => {},
            }) as never,
        }),
    planReviews: opts.planReviews,
    canvas: opts.canvas,
    breadcrumb: {
      record: (kind, fields = {}) =>
        crumbs.push({ at: new Date(0).toISOString(), seq: crumbs.length + 1, kind, ...fields }),
      entries: () => crumbs.slice(),
    },
    hostNotify: opts.hostNotify,
    themes: opts.themes,
    artifacts: opts.artifacts,
    agents: opts.agents,
    agentAuthoring: opts.agentAuthoring,
    onTurnEnded: opts.onTurnEnded,
    appVersion: opts.appVersion,
    mainLog: opts.mainLog,
    vaultProject: opts.vaultProject,
    devicePane: {
      encodeJpeg: () => new Uint8Array(),
      agentDeviceBin: () => null,
      stateDir: () => path.join(os.tmpdir(), "omp-ui-test-agent-device"),
    },
    browserPane: {
      createPane: async () => {
        const pane = fakePaneContents();
        fakeBrowserPanes.push(pane);
        return pane;
      },
      createListener: async (listenerDeps) => {
        const port = nextPanePort;
        nextPanePort += 1;
        const listener = {
          port,
          url: `http://127.0.0.1:${port}/${listenerDeps.token}`,
          close: vi.fn(),
          clientCount: () => 0,
        };
        fakePaneListeners.push(listener);
        return listener;
      },
    },
  };
  // `restart` rebuilds the manager against the SAME registry: the gate
  // boundary test needs a gated run followed by an ungated one (issue #372).
  return {
    manager: track(new SessionManager({ ...deps, spawnGate: opts.spawnGate, planVerify: opts.planVerify, forceWarmPool: opts.warm === true })),
    registry,
    broadcast,
    sent,
    crumbs,
    sessionsRoot,
    registryFile,
    tempBaseDir,
    restart: (spawnGate?: SpawnGate): SessionManager =>
      track(spawnGate === undefined ? new SessionManager(deps) : new SessionManager({ ...deps, spawnGate })),
  };
}

function writeLineageSessionFile(
  filePath: string,
  id: string,
  parentSession: string | null,
  title: string,
  mtimeMs: number,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const header: Record<string, unknown> = { type: "session", id, cwd: PROJECT };
  if (parentSession !== null) header.parentSession = parentSession;
  fs.writeFileSync(
    filePath,
    `${JSON.stringify({ type: "title", title })}\n${JSON.stringify(header)}\n`,
  );
  const time = new Date(mtimeMs);
  fs.utimesSync(filePath, time, time);
}

function diskSession(registryFile: string, tabId: string): Core.OwnedSessionRecord | undefined {
  const parsed = JSON.parse(fs.readFileSync(registryFile, "utf8")) as {
    sessions?: Core.OwnedSessionRecord[];
  };
  return parsed.sessions?.find((session) => session.tabId === tabId);
}

function liveSessionRecord(
  manager: SessionManager,
  tabId: string,
): Core.OwnedSessionRecord | undefined {
  // SessionManager exposes its live entry map privately; tests inspect the mutable record directly.
  const view = manager as unknown as {
    live: Map<string, { record: Core.OwnedSessionRecord }>;
  };
  return view.live.get(tabId)?.record;
}

function identityHooks(): {
  artifacts: SessionManagerDependencies["artifacts"];
  planReviews: SessionManagerDependencies["planReviews"];
  observeSource: Mock;
  noteSessionId: Mock;
} {
  const observeSource = vi.fn();
  const noteSessionId = vi.fn();
  const planReviewManager = {
    hostToolRoleForRecord: vi.fn().mockReturnValue("none"),
    stagedInitialCommands: vi.fn().mockReturnValue([]),
    preventsModeTransition: vi.fn().mockReturnValue(false),
    preventsSettleHibernation: vi.fn().mockReturnValue(false),
    suppressesTurnEnded: vi.fn().mockReturnValue(false),
    onTurnStarted: vi.fn(),
    onTurnEnded: vi.fn(),
    onExit: vi.fn(),
    onWakeDelivered: vi.fn(),
    onHumanBuilderPrompt: vi.fn(),
    disposeForDeletedTab: vi.fn(),
    closeLinkForTab: vi.fn(),
    noteSessionId,
  } as never;
  return {
    observeSource,
    noteSessionId,
    artifacts: {
      observeSource,
      hasPreparedRefreshFor: vi.fn().mockReturnValue(false),
      sourceExited: vi.fn(),
      dropDraftsForLineage: vi.fn(),
      admitPrompt: vi.fn(),
      prepareRoutineRefresh: vi.fn(),
    } as unknown as SessionManagerDependencies["artifacts"],
    planReviews:
      vi.fn().mockReturnValue(planReviewManager) as unknown as SessionManagerDependencies["planReviews"],
  };
}

const resume = (manager: SessionManager): Promise<{ tabId: string }> =>
  manager.spawn({
    origin: "resume",
    resumeTabId: TAB,
    cols: 80,
    rows: 24,
  });

beforeEach(() => {
  // A previous test's killed git child can still hold this folder as cwd for
  // a beat; without a retry budget the rmdir races it and dies EBUSY on
  // Windows (issue #503 class). Clear `base` first so a stubborn dir left by
  // a timed-out test cannot cascade EBUSY into every subsequent test (issue #1589).
  const prevBase = base;
  base = "";
  if (prevBase) {
    try {
      fs.rmSync(prevBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw err;
    }
  }
  fakePtys.length = 0;
  fakeShells.length = 0;
  rpcInstances.length = 0;
  fakeBrowserPanes.length = 0;
  fakePaneListeners.length = 0;
  watcherDisposes.length = 0;
  spawnCalls.length = 0;
  nextPtyDiesOn = "never";
  writeMcpStatusExtensionMock.mockClear();
  writeCapabilitiesExtensionMock.mockClear();
  resolveCouncilRosterMock.mockClear();
  writeCouncilOverlayMock.mockClear();
  writeCouncilRosterSnapshotMock.mockClear();
  writeCouncilExtensionMock.mockClear();
  hashLineageTreeMock.mockClear();
  resolveSessionLocationMock.mockClear();
  mintLineageDirNameMock.mockClear();
  spawnOmpMock.mockReset();
  spawnOmpMock.mockImplementation((opts) => {
    const fake = fakeHandle(nextPtyDiesOn);
    fakePtys.push(fake);
    spawnCalls.push({ ...opts });
    return asPtyHandle(opts.id, fake);
  });
  spawnShellMock.mockReset();
  spawnShellMock.mockImplementation((opts) => {
    const fake = fakeHandle("never");
    fakeShells.push(fake);
    spawnCalls.push({ ...opts });
    return asPtyHandle(opts.id, fake);
  });
  watchLineageDirMock.mockReset();
  watchLineageDirMock.mockImplementation(() => {
    const dispose = vi.fn();
    watcherDisposes.push(dispose);
    return dispose;
  });
  readOmpCompactionMethodsMock.mockReset();
  readOmpCompactionMethodsMock.mockResolvedValue({
    supported: ["remote", "soft", "shake"],
    configuredOrder: ["remote", "soft", "shake"],
  });
  readOmpGoalContinuationModesMock.mockReset();
  resetGoalContinuationModesCache();
  readOmpGoalContinuationModesMock.mockResolvedValue(["interactive"]);
  findObsidianListMock.mockReset();
  findObsidianListMock.mockResolvedValue(null);
  RpcClientMock.mockReset();
  RpcClientMock.mockImplementation(function (
    this: unknown,
    opts: Core.RpcClientOpts,
  ) {
    const deathWatchers: ((code: number | null) => void)[] = [];
    const stderrWatchers: ((line: string) => void)[] = [];
    let armedFlag = opts.deferArm !== true;
    let deadFlag = false;
    const resolveInitial = (): void => {
      if (typeof opts.initialCommands === "function") opts.initialCommands = opts.initialCommands();
    };
    const instance = {
      kill: vi.fn(() => {
        // The real proc answers SIGTERM with its exit edge, which also runs
        // the onDeath watchers (killWarmClient's reap detection).
        deadFlag = true;
        for (const cb of deathWatchers.splice(0)) cb(0);
      }),
      send: vi.fn(),
      arm: vi.fn((_sinks: Core.RpcSinks, commands?: object[] | (() => object[])) => {
        armedFlag = true;
        opts.initialCommands = typeof commands === "function" ? commands() : commands;
      }),
      onDeath: (cb: (code: number | null) => void) => {
        deathWatchers.push(cb);
      },
      onStderrLine: (cb: (line: string) => void) => {
        stderrWatchers.push(cb);
      },
      stderr: (line: string) => {
        for (const cb of stderrWatchers) cb(line);
      },
      get armed() {
        return armedFlag;
      },
      get dead() {
        return deadFlag;
      },
      exit: (code: number) => opts.onExit(code),
      // The real client fires onInputFrame for EVERY inbound frame before
      // delivering it, so `frame` drives both seams; `inputFrame` exercises
      // the route-before-delivery seam alone.
      frame: (frame: unknown) => {
        opts.onInputFrame?.(frame as Core.RpcFrame);
        opts.onFrame(frame as Core.RpcFrame);
      },
      inputFrame: (frame: unknown) => opts.onInputFrame?.(frame as Core.RpcFrame),
      // The exit-tail path: the real client reports the death through
      // onError with the stderr tail (issue #774).
      error: (msg: string) => opts.onError(msg),
    };
    // A deferred warm boot answers `ready` once its writes settle; the pool's
    // #build parks on exactly this callback.
    if (opts.deferArm === true) queueMicrotask(() => opts.onBootReady?.());
    else queueMicrotask(resolveInitial);
    rpcInstances.push(instance);
    return instance;
  } as unknown as typeof Core.RpcClient);
});

describe("service tier replay (issue #719)", () => {
  it("replays the ultrafast tier as an initial /fast ultra prompt", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionServiceTier(TAB, "ultrafast");

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

    const commands = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands;
    expect(commands).toContainEqual({
      type: "prompt",
      id: expect.stringMatching(/^omp-ui-initial-tier/),
      message: "/fast ultra",
    });
    expect(commands).not.toContainEqual(expect.objectContaining({ type: "set_fast_mode" }));
  });

  it("replays the priority tier by enabling fast mode", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionServiceTier(TAB, "priority");

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

    const commands = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands;
    expect(commands).toContainEqual(expect.objectContaining({
      type: "set_fast_mode",
      enabled: true,
    }));
    expect(commands).not.toContainEqual(expect.objectContaining({ message: "/fast ultra" }));
  });

  it("does not replay either fast command when the service tier is null", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    expect(registry.sessions.find((record) => record.tabId === TAB)?.serviceTier).toBeNull();

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

    const commands = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands;
    expect(commands).toEqual(expect.any(Array));
    expect(commands).not.toContainEqual(expect.objectContaining({ message: "/fast ultra" }));
    expect(commands).not.toContainEqual(expect.objectContaining({ type: "set_fast_mode" }));
  });

  it("updates a live tab's service tier without relaunching its RPC client", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
    const client = rpcInstances[0]!;
    broadcast.mockClear();

    await manager.setSessionServiceTier(TAB, "ultrafast");

    expect(registry.sessions.find((record) => record.tabId === TAB)?.serviceTier).toBe("ultrafast");
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
    expect(client.kill).not.toHaveBeenCalled();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

// Issue #872: a resume request flagged `restore` relaunches the PTY with
// omp --restore; every other shape stays a plain --resume.
describe("restore-on-relaunch (issue #872)", () => {
  const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c03";
  /** prepareResumeRecord refuses a record whose transcript file is gone. */
  const seedTranscript = (sessionsRoot: string): void => {
    fs.mkdirSync(path.join(sessionsRoot, LINEAGE), { recursive: true });
    fs.writeFileSync(
      path.join(sessionsRoot, LINEAGE, `2026-08-13T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`,
    );
  };

  it("swaps --resume for restoreSessionId on a pty resume with a session id", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "pty" });
    seedTranscript(sessionsRoot);
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24, restore: true });

    expect(spawnCalls.at(-1)).toMatchObject({ id: TAB, restoreSessionId: SESSION_ID });
    expect(spawnCalls.at(-1)?.resumeSessionId).toBeUndefined();
  });

  it("falls back to plain resume when the record has no session id", async () => {
    const { manager } = setup({ mode: "pty" });

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24, restore: true });

    expect(spawnCalls.at(-1)?.restoreSessionId).toBeUndefined();
    expect(spawnCalls.at(-1)?.resumeSessionId).toBeUndefined();
  });

  it("ignores the flag on an rpc-ui resume — the binary rejects --restore with --mode", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    seedTranscript(sessionsRoot);
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24, restore: true });

    const opts = RpcClientMock.mock.calls.at(-1)![0];
    expect(opts.resumeSessionId).toBe(SESSION_ID);
    expect(opts).not.toHaveProperty("restoreSessionId");
  });

  it("keeps the plain resume argv without the flag", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "pty" });
    seedTranscript(sessionsRoot);
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

    expect(spawnCalls.at(-1)).toMatchObject({ resumeSessionId: SESSION_ID });
    expect(spawnCalls.at(-1)?.restoreSessionId).toBeUndefined();
  });
});

// Issue #1236: View raw output reads a spill back from the owning session's
// transcript sibling — never a renderer-named path.
describe("spill reads (issue #1236)", () => {
  const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c03";
  const STEM = `2026-08-13T00-00-00-000Z_${SESSION_ID}`;

  const seed = (sessionsRoot: string, runtimeVersion: string | null): string => {
    fs.mkdirSync(path.join(sessionsRoot, LINEAGE, STEM, "local"), { recursive: true });
    const lines = [`${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`];
    if (runtimeVersion !== null) {
      lines.push(`${JSON.stringify({ type: "model_change", id: "x", runtime: { version: runtimeVersion } })}\n`);
    }
    fs.writeFileSync(path.join(sessionsRoot, LINEAGE, `${STEM}.jsonl`), lines.join(""));
    return path.join(sessionsRoot, LINEAGE, STEM, "local");
  };

  it("reads the spill file beside the session transcript", async () => {
    const { manager, registry, sessionsRoot } = setup();
    const local = seed(sessionsRoot, "19.0.0");
    fs.writeFileSync(path.join(local, "4.log"), "raw bytes\n");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    await expect(manager.readSpill(TAB, 4)).resolves.toEqual({ status: "ok", text: "raw bytes\n", truncated: false });
  });

  it("reports a pre-19 transcript as legacy when no spill dir was ever written", async () => {
    const { manager, registry, sessionsRoot } = setup();
    seed(sessionsRoot, "18.22.2");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    await expect(manager.readSpill(TAB, 4)).resolves.toEqual({ status: "legacy" });
  });

  it("reads spills from a hybrid transcript whose head scan still shows only pre-19 runs", async () => {
    // A v18 session resumed under 19 keeps its old runtime lines in the scan
    // window; once omp 19 has actually written local/, the files are readable.
    const { manager, registry, sessionsRoot } = setup();
    const local = seed(sessionsRoot, "18.22.2");
    fs.writeFileSync(path.join(local, "4.log"), "resumed spill\n");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    await expect(manager.readSpill(TAB, 4)).resolves.toEqual({ status: "ok", text: "resumed spill\n", truncated: false });
  });

  it("reports missing for an absent spill and an unmaterialized session", async () => {
    const { manager, registry, sessionsRoot } = setup();
    seed(sessionsRoot, "19.0.0");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    await expect(manager.readSpill(TAB, 404)).resolves.toEqual({ status: "missing" });
    registry.updateSession(TAB, { sessionId: null });
    await expect(manager.readSpill(TAB, 4)).resolves.toEqual({ status: "missing" });
    await expect(manager.readSpill("nope", 1)).rejects.toThrow(/unknown session tab/);
  });

  it("follows a transcript omp gc relocated into the archive root", async () => {
    const { manager, registry, sessionsRoot } = setup();
    const archiveStem = path.join(sessionsRoot, "..", "archive", LINEAGE, STEM);
    fs.mkdirSync(path.join(archiveStem, "local"), { recursive: true });
    fs.writeFileSync(
      `${archiveStem}.jsonl.gz`,
      zlib.gzipSync(
        `${JSON.stringify({ type: "session", id: SESSION_ID })}\n` +
          `${JSON.stringify({ type: "model_change", id: "x", runtime: { version: "19.0.0" } })}\n`,
      ),
    );
    fs.writeFileSync(path.join(archiveStem, "local", "4.log"), "archived spill\n");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    resolveSessionLocationMock.mockResolvedValueOnce({ where: "archived", filePath: `${archiveStem}.jsonl.gz` });
    await expect(manager.readSpill(TAB, 4)).resolves.toEqual({ status: "ok", text: "archived spill\n", truncated: false });
  });
});

// Issue #1757: local:// Editor files and link candidates resolve only inside
// the owning session's transcript-sibling `local/` directory.
describe("local file reads (issue #1757)", () => {
  const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c04";
  const STEM = `2026-08-13T00-00-00-000Z_${SESSION_ID}`;
  const PNG_LOCAL = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0,
  ]);

  function transcriptText(runtimeVersion: string): string {
    return [
      `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`,
      `${JSON.stringify({ type: "model_change", id: "x", runtime: { version: runtimeVersion } })}\n`,
    ].join("");
  }

  function writeLocalFiles(localDir: string, files: Record<string, string | Buffer>): void {
    fs.mkdirSync(localDir, { recursive: true });
    for (const [rel, data] of Object.entries(files)) {
      const target = path.join(localDir, ...rel.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
  }

  function seedActive(
    sessionsRoot: string,
    runtimeVersion: string,
    files: Record<string, string | Buffer> = {},
  ): string {
    const stemDir = path.join(sessionsRoot, LINEAGE, STEM);
    fs.mkdirSync(stemDir, { recursive: true });
    fs.writeFileSync(path.join(sessionsRoot, LINEAGE, `${STEM}.jsonl`), transcriptText(runtimeVersion));
    const localDir = path.join(stemDir, "local");
    if (Object.keys(files).length > 0) writeLocalFiles(localDir, files);
    return localDir;
  }

  function seedArchived(
    archiveRoot: string,
    runtimeVersion: string,
    files: Record<string, string | Buffer> = {},
  ): string {
    const stemDir = path.join(archiveRoot, LINEAGE, STEM);
    fs.mkdirSync(stemDir, { recursive: true });
    fs.writeFileSync(
      path.join(archiveRoot, LINEAGE, `${STEM}.jsonl.gz`),
      zlib.gzipSync(transcriptText(runtimeVersion)),
    );
    const localDir = path.join(stemDir, "local");
    if (Object.keys(files).length > 0) writeLocalFiles(localDir, files);
    return localDir;
  }

  it("reads active-session local text/media and checks local candidates", async () => {
    const { manager, registry, sessionsRoot } = setup();
    seedActive(sessionsRoot, "19.0.0", {
      "assets/hero.png": PNG_LOCAL,
      "assets/README.md": "# local\n",
      "notes.txt": "local text\n",
    });
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    const png = await manager.readLocalFile(TAB, "assets/hero.png");
    expect(png).toMatchObject({
      ok: true,
      kind: "bytes",
      path: "local://assets/hero.png",
      metadata: { previewKind: "image", mime: "image/png", data: PNG_LOCAL.toString("base64") },
    });

    const md = await manager.readLocalFile(TAB, "assets/README.md");
    expect(md).toMatchObject({
      ok: true,
      kind: "text",
      path: "local://assets/README.md",
      content: "# local\n",
    });

    expect(
      await manager.checkLocalFiles(TAB, [
        "assets/hero.png",
        "missing.png",
        "assets/README.md",
        "assets/hero.png",
      ]),
    ).toEqual(["assets/hero.png", "assets/README.md"]);
  });

  it("rejects unknown tabs and returns not-found for an unmaterialized session", async () => {
    const { manager, registry } = setup();
    await expect(manager.readLocalFile("nope", "hero.png")).rejects.toThrow(/unknown session tab/);
    await expect(manager.checkLocalFiles("nope", ["hero.png"])).rejects.toThrow(/unknown session tab/);
    registry.updateSession(TAB, { sessionId: null });
    await expect(manager.readLocalFile(TAB, "hero.png")).resolves.toEqual({
      ok: false,
      reason: "not-found",
    });
    await expect(manager.checkLocalFiles(TAB, ["hero.png"])).resolves.toEqual([]);
  });

  it("reports legacy for a pre-19 transcript without local files, but keeps resumed local reads", async () => {
    const { manager, registry, sessionsRoot } = setup();
    seedActive(sessionsRoot, "18.22.2");
    registry.updateSession(TAB, { sessionId: SESSION_ID });
    await expect(manager.readLocalFile(TAB, "notes.txt")).resolves.toEqual({
      ok: false,
      reason: "legacy",
    });
    await expect(manager.checkLocalFiles(TAB, ["notes.txt"])).resolves.toEqual([]);

    seedActive(sessionsRoot, "18.22.2", { "notes.txt": "resumed\n" });
    await expect(manager.readLocalFile(TAB, "notes.txt")).resolves.toMatchObject({
      ok: true,
      kind: "text",
      content: "resumed\n",
    });
    await expect(manager.checkLocalFiles(TAB, ["notes.txt"])).resolves.toEqual(["notes.txt"]);
  });

  it("resolves archived transcripts into their archive-lineage local directory", async () => {
    const { manager, registry, tempBaseDir } = setup();
    const archiveRoot = path.join(path.dirname(tempBaseDir), "archive", "sessions");
    seedArchived(archiveRoot, "19.0.0", { "assets/archived.png": PNG_LOCAL });
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await expect(manager.readLocalFile(TAB, "assets/archived.png")).resolves.toMatchObject({
      ok: true,
      kind: "bytes",
      path: "local://assets/archived.png",
      metadata: { previewKind: "image", mime: "image/png" },
    });
    await expect(manager.checkLocalFiles(TAB, ["assets/archived.png", "missing.png"])).resolves.toEqual([
      "assets/archived.png",
    ]);
  });

  it("refuses invalid local names and symlink escapes as outside", async () => {
    const { manager, registry, sessionsRoot } = setup();
    const localDir = seedActive(sessionsRoot, "19.0.0", {
      "assets/hero.png": PNG_LOCAL,
    });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "omp-local-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.png"), PNG_LOCAL);
      fs.symlinkSync(path.join(outside, "secret.png"), path.join(localDir, "escape.png"));
      registry.updateSession(TAB, { sessionId: SESSION_ID });

      await expect(manager.readLocalFile(TAB, "../secret.png")).resolves.toEqual({
        ok: false,
        reason: "outside",
      });
      await expect(manager.readLocalFile(TAB, "/etc/passwd")).resolves.toEqual({
        ok: false,
        reason: "outside",
      });
      await expect(manager.readLocalFile(TAB, "escape.png")).resolves.toEqual({
        ok: false,
        reason: "outside",
      });
      await expect(
        manager.checkLocalFiles(TAB, ["../secret.png", "a\\b.png", "escape.png"]),
      ).resolves.toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("MCP runtime status bridge", () => {
  it.each([
    ["ordinary", false],
    ["resumed", true],
  ] as const)("loads and flushes the bridge for an %s rpc-ui spawn", async (_case, resumed) => {
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn(
      resumed
        ? {
            origin: "resume",
            resumeTabId: TAB,
            cols: 80,
            rows: 24,
            planMode: false,
          }
        : {
            origin: "new",
            projectCwd: PROJECT,
            mode: "rpc-ui",
            advisor: false,
            cols: 80,
            rows: 24,
            worktree: null,
            planMode: false,
          },
    );

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).toContainEqual(expect.stringMatching(/omp-ui-mcp-status\.ts$/));
    // The flush precedes the mode command; the mode command is published on
    // every spawn, Build included (issue #142; regression #256). The vibe arm
    // rides before the mode command so its restore reads a settled mode slot,
    // then the capabilities arm follows,
    // the browser-pane endpoint. The autoresearch arm (issue #559) follows the
    // pane endpoint only while autoresearchEnabled is on (off by default).
    const messages = armMessages(options?.initialCommands);
    expect(messages).toEqual([
      Core.mcpRuntimeStatusMessage(),
      Core.vibeArmMessage(),
      Core.preciseArmMessage(),
      Core.planMessage(false, "html"),
      Core.capabilitiesMessage(),
      Core.sessionSpendArmMessage(),
    ]);
  });

  it("arms the autoresearch bridge only when autoresearchEnabled is on", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("autoresearchEnabled", true);
    await manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    const messages = armMessages(options?.initialCommands);
    // Off above, on here: the arm command is appended last only with the flag
    // set, and the bridge file rides into `extensions` with it.
    expect(messages?.at(-1)).toBe(Core.autoresearchArmMessage());
    expect(options?.extensions).toContainEqual(
      expect.stringMatching(/omp-ui-autoresearch\.ts$/),
    );
  });

  it("skips the autoresearch arm with experimentsEnabled on but autoresearchEnabled off", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("experimentsEnabled", true);
    await manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    const messages = armMessages(options?.initialCommands);
    // The lab flag alone no longer arms the bridge: only autoresearchEnabled
    // does, so the off-case assertions hold even with experimentsEnabled on.
    expect(messages).not.toContain(Core.autoresearchArmMessage());
    expect(options?.extensions).not.toContainEqual(
      expect.stringMatching(/omp-ui-autoresearch\.ts$/),
    );
  });

  it("flushes MCP status before entering initial Plan mode", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24,
    planMode: true, });

    expect(armMessages(RpcClientMock.mock.calls.at(-1)?.[0].initialCommands)).toEqual([
      Core.mcpRuntimeStatusMessage(),
      Core.vibeArmMessage(),
      Core.preciseArmMessage(),
      Core.planMessage(true, "html"),
      Core.capabilitiesMessage(),
      Core.sessionSpendArmMessage(),
    ]);
  });

  it("omits only the flush command when writing the bridge fails", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeMcpStatusExtensionMock.mockImplementationOnce(() => {
      throw new Error("read-only lineage");
    });
    // Independent of the MCP failure: the capabilities bridge writes fine, so
    // its arm command must still be published (issue #374).
    writeCapabilitiesExtensionMock.mockImplementationOnce(() => "/lineage/omp-ui-capabilities.ts");
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24,
    planMode: true, });

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).not.toContainEqual(expect.stringMatching(/omp-ui-mcp-status\.ts$/));
    expect(options?.extensions).toContainEqual(
      expect.stringMatching(/omp-ui-capabilities\.ts$/),
    );
    const messages = armMessages(options?.initialCommands);
    expect(messages).toEqual([
      Core.vibeArmMessage(),
      Core.preciseArmMessage(),
      Core.planMessage(true, "html"),
      Core.capabilitiesMessage(),
      Core.sessionSpendArmMessage(),
    ]);
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(
      "[mcp] could not write the MCP-status extension:",
      expect.any(Error),
    );
    warning.mockRestore();
  });
});

describe("session capabilities bridge (issue #374)", () => {
  /** The minimal roster the parser accepts: one skill, one tool, both available. */
  const snapshotPayload = {
    version: 1,
    processKey: "proc-1",
    sessionId: null,
    revision: 3,
    updatedAt: 1_700_000_000_000,
    ompVersion: "11.2.0",
    skillCommandsEnabled: true,
    skills: {
      status: "available",
      items: [
        {
          name: "grilling",
          description: "stress-test a plan",
          descriptionTruncated: false,
          filePath: "/skills/grilling/SKILL.md",
          source: "user",
          scope: "user",
          hidden: false,
        },
      ],
    },
    tools: {
      status: "available",
      items: [
        {
          name: "read",
          description: "read files",
          descriptionTruncated: false,
          source: "builtin",
          sourcePath: null,
          enabled: true,
          direct: true,
          mounted: false,
          evalBridge: true,
          mcpServerName: null,
          mcpToolName: null,
        },
      ],
    },
    magicKeywords: { status: "unavailable", reason: "missing-api" },
  };
  const capabilitiesFrame = (id: string, statusText: string) => ({
    type: "extension_ui_request",
    id,
    method: "setStatus",
    statusKey: Core.CAPABILITIES_STATUS_KEY,
    statusText,
  });
  const spawnRpcUi = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });
  const forwardedCapabilities = (
    sent: { channel: string; args: unknown[] }[],
  ): number =>
    sent.filter(
      (record) =>
        record.channel === CH.onRpcFrame &&
        (record.args[1] as { statusKey?: unknown } | undefined)?.statusKey ===
          Core.CAPABILITIES_STATUS_KEY,
    ).length;

  it("arms the bridge after mcp-status and mode, and caches the published roster", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await spawnRpcUi(manager);

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).toContainEqual(
      expect.stringMatching(/omp-ui-capabilities\.ts$/),
    );
    const messages = armMessages(options?.initialCommands);
    // The arm command rides after the MCP flush and the mode command.
    expect(messages).toEqual([
      Core.mcpRuntimeStatusMessage(),
      Core.vibeArmMessage(),
      Core.preciseArmMessage(),
      Core.planMessage(false, "html"),
      Core.capabilitiesMessage(),
      Core.sessionSpendArmMessage(),
    ]);

    // Bridged but silent so far: the viewer sees "starting", not an empty roster.
    expect(await manager.getSessionCapabilities(TAB)).toEqual({ status: "starting" });

    const frame = capabilitiesFrame("cap-1", JSON.stringify(snapshotPayload));
    rpcInstances.at(-1)!.frame(frame);
    await expect(manager.getSessionCapabilities(TAB)).resolves.toMatchObject({
      status: "available",
      snapshot: {
        processKey: "proc-1",
        revision: 3,
        skills: { status: "available", items: [{ name: "grilling", scope: "user" }] },
        tools: { status: "available", items: [{ name: "read", source: "builtin" }] },
      },
    });
    // A valid snapshot still fans out to the renderer exactly once.
    expect(sent.filter((record) => record.args[1] === frame)).toHaveLength(1);
  });

  it("drops a malformed snapshot without fanning it out: the tab stays starting", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await spawnRpcUi(manager);
    sent.length = 0;

    const frame = capabilitiesFrame("cap-bad", "not-json");
    rpcInstances.at(-1)!.frame(frame);

    expect(await manager.getSessionCapabilities(TAB)).toEqual({ status: "starting" });
    expect(forwardedCapabilities(sent)).toBe(0);
  });

  it("reports bridge-unavailable when the bridge file could not be written", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeCapabilitiesExtensionMock.mockImplementationOnce(() => {
      throw new Error("read-only lineage");
    });
    const { manager } = setup({ mode: "rpc-ui" });
    await spawnRpcUi(manager);

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).not.toContainEqual(
      expect.stringMatching(/omp-ui-capabilities\.ts$/),
    );
    const messages = armMessages(options?.initialCommands);
    expect(messages).toEqual([
      Core.mcpRuntimeStatusMessage(),
      Core.vibeArmMessage(),
      Core.preciseArmMessage(),
      Core.planMessage(false, "html"),
      Core.sessionSpendArmMessage(),
    ]);
    await expect(manager.getSessionCapabilities(TAB)).resolves.toEqual({
      status: "bridge-unavailable",
    });
    expect(warning).toHaveBeenCalledWith(
      "[capabilities] could not write the capabilities extension:",
      expect.any(Error),
    );
    warning.mockRestore();
  });

  it("omits sessionSpend arm command cleanly when writing the spend bridge fails", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeSessionSpendExtensionMock.mockImplementationOnce(() => {
      throw new Error("read-only lineage");
    });
    const { manager } = setup({ mode: "rpc-ui" });
    await spawnRpcUi(manager);

    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).not.toContainEqual(
      expect.stringMatching(/omp-ui-session-spend\.ts$/),
    );
    const messages = armMessages(options?.initialCommands);
    expect(messages).not.toContain(Core.sessionSpendArmMessage());
    warning.mockRestore();
  });

  it("a killed spawn's snapshot neither fans out nor mutates the successor", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await spawnRpcUi(manager);
    const predecessor = rpcInstances[0]!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));
    await manager.restart(TAB);
    expect(rpcInstances).toHaveLength(2);
    sent.length = 0;

    const frame = capabilitiesFrame("cap-stale", JSON.stringify(snapshotPayload));
    predecessor.frame(frame);

    // The successor never armed a bridge publish: still starting, nothing forwarded.
    expect(await manager.getSessionCapabilities(TAB)).toEqual({ status: "starting" });
    expect(sent.filter((record) => record.args[1] === frame)).toHaveLength(0);

    // The current spawn's own frames still work.
    const fresh = capabilitiesFrame("cap-fresh", JSON.stringify(snapshotPayload));
    rpcInstances.at(-1)!.frame(fresh);
    await expect(manager.getSessionCapabilities(TAB)).resolves.toMatchObject({
      status: "available",
      snapshot: { processKey: "proc-1" },
    });
  });

  it("maps a PTY session to terminal and an unknown tab to missing-session", async () => {
    const { manager } = setup();
    await resume(manager);

    await expect(manager.getSessionCapabilities(TAB)).resolves.toEqual({ status: "terminal" });
    await expect(manager.getSessionCapabilities("tab-gone")).resolves.toEqual({
      status: "missing-session",
    });
  });
});

describe("session tool control (issue #379)", () => {
  /** Main's own wait for a correlated completion; the request carries it as `expiresAt`. */
  const TOOL_TTL = 30_000;
  const MUTATION_ARG = `/${Core.CAPABILITIES_COMMAND} ${Core.CAPABILITIES_TOOL_ARG_PREFIX}`;

  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

  const toolRow = (name: string, enabled: boolean) => ({
    name,
    description: `${name} description`,
    descriptionTruncated: false,
    source: "builtin",
    sourcePath: null,
    enabled,
    direct: true,
    mounted: false,
    evalBridge: true,
    mcpServerName: null,
    mcpToolName: null,
  });
  const roster = (overrides: Record<string, unknown> = {}): string =>
    JSON.stringify({
      version: 1,
      processKey: "proc-1",
      sessionId: null,
      revision: 3,
      updatedAt: 1_700_000_000_000,
      ompVersion: "18.1.10",
      skillCommandsEnabled: true,
      skills: { status: "available", items: [] },
      tools: { status: "available", items: [toolRow("read", true), toolRow("write", true)] },
      magicKeywords: { status: "unavailable", reason: "missing-api" },
      mcpResources: { status: "unavailable", reason: "missing-api" },
      toolControl: "available",
      toolMutation: null,
      ...overrides,
    });
  const mutationRecord = (
    request: Core.CapabilityToolMutationRequest,
    status: Core.ToolMutationStatus,
  ) => ({ id: request.id, name: request.name, enabled: request.enabled, status });

  let capSeq = 0;
  /** Publishes a roster through one live instance, exactly as its bridge would. */
  const publish = (rpc: (typeof rpcInstances)[number], statusText: string): void => {
    capSeq += 1;
    rpc.frame({
      type: "extension_ui_request",
      id: `cap-${capSeq}`,
      method: "setStatus",
      statusKey: Core.CAPABILITIES_STATUS_KEY,
      statusText,
    });
  };
  /** The hidden tool prompts an instance received: rpc id plus decoded request. */
  const mutationPrompts = (
    rpc: (typeof rpcInstances)[number],
  ): Array<{ id: string; request: Core.CapabilityToolMutationRequest }> =>
    rpc.send.mock.calls
      .map((call) => call[0] as { type?: unknown; id?: unknown; message?: unknown })
      .filter(
        (cmd) =>
          cmd.type === "prompt" &&
          typeof cmd.message === "string" &&
          cmd.message.startsWith(MUTATION_ARG),
      )
      .map((cmd) => {
        const request = Core.parseCapabilityToolMutationRequest(
          (cmd.message as string).slice(1 + Core.CAPABILITIES_COMMAND.length),
        );
        expect(request).not.toBeNull();
        return { id: cmd.id as string, request: request as Core.CapabilityToolMutationRequest };
      });

  /** Microtask drain: settle → promise callbacks → queued op work. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  /** Tracks a toggle's outcome without awaiting it, so "not yet" is observable. */
  const watch = (
    pending: Promise<Core.SetSessionToolEnabledResult>,
  ): { current: () => Core.SetSessionToolEnabledResult | undefined } => {
    let value: Core.SetSessionToolEnabledResult | undefined;
    void pending.then((result) => {
      value = result;
    });
    return { current: () => value };
  };

  it("sends one hidden prompt built from the observed snapshot identity", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const startedAt = Date.now();
    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "web search", false);
    await flush();
    const prompts = mutationPrompts(rpc);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.request).toMatchObject({
      processKey: "proc-1",
      sessionId: null,
      name: "web search",
      enabled: false,
    });
    expect(prompts[0]!.request.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(prompts[0]!.request.expiresAt).toBeGreaterThanOrEqual(startedAt + TOOL_TTL);
    expect(prompts[0]!.request.expiresAt).toBeLessThanOrEqual(Date.now() + TOOL_TTL);
    // No auto prompt, no streaming behavior, no config write: one hidden command.
    const sent = rpc.send.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "prompt" });
    expect(sent[0]).not.toHaveProperty("streamingBehavior");
    rpc.exit(0);
    await expect(pending).resolves.toEqual({ status: "stale" });
  });

  it("holds the wait to the deadline and lands unconfirmed when no completion correlates", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());

      const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
      await flush();
      const [prompt] = mutationPrompts(rpc);
      // A prompt the runtime accepted is an echo of its queue, not of the
      // mutation: it must not settle the wait in either direction.
      rpc.frame({ type: "response", id: prompt!.id, success: true });
      await vi.advanceTimersByTimeAsync(TOOL_TTL - 1_000);
      const seen = watch(pending);
      expect(seen.current()).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ status: "unconfirmed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a refused prompt early instead of waiting out the deadline", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());

      const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
      await flush();
      const [prompt] = mutationPrompts(rpc);
      rpc.frame({ type: "response", id: prompt!.id, success: false, error: "unknown command" });
      await expect(pending).resolves.toEqual({ status: "apply-failed" });
      // The early verdict also releases the tab's op instead of a 30 s hold.
      await vi.advanceTimersByTimeAsync(TOOL_TTL + 1_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports applied only from a Tools row that agrees with the request", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "write", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    const seen = watch(pending);
    const applied = (
      revision: number,
      tools: unknown,
    ) => publish(rpc, roster({ revision, tools, toolMutation: mutationRecord(prompt!.request, "applied") }));

    // An `applied` ack the roster contradicts is not success.
    applied(4, { status: "available", items: [toolRow("read", true), toolRow("write", true)] });
    await flush();
    expect(seen.current()).toBeUndefined();
    // Nor is an `applied` ack whose roster could not be read at all.
    applied(5, { status: "unavailable", reason: "read-failed" });
    await flush();
    expect(seen.current()).toBeUndefined();

    applied(6, { status: "available", items: [toolRow("read", true), toolRow("write", false)] });
    await expect(pending).resolves.toEqual({
      status: "applied",
      snapshot: expect.objectContaining({ revision: 6 }),
    });
  });

  it("maps a runtime refusal onto the status it reported", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "write", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    publish(
      rpc,
      roster({
        revision: 4,
        toolControl: "unsupported",
        toolMutation: mutationRecord(prompt!.request, "mode-required"),
      }),
    );
    await expect(pending).resolves.toEqual({ status: "mode-required" });
  });

  it.each([
    ["a running turn", (rpc: (typeof rpcInstances)[number]) => rpc.frame({ type: "agent_start" })],
    [
      "an unanswered dialog",
      (rpc: (typeof rpcInstances)[number]) =>
        rpc.frame({ type: "extension_ui_request", id: "q1", method: "select", title: "Pick" }),
    ],
  ] as const)("refuses busy while %s holds the session, and sends nothing", async (_case, block) => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());
    block(rpc);

    await expect(manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
      { status: "busy" },
    );
    expect(mutationPrompts(rpc)).toHaveLength(0);
  });

  it("refuses busy while a lifecycle op holds the tab", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());
      // The child ignores SIGTERM: the relaunch op stays in flight.
      const restart = manager.restart(TAB);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
        { status: "busy" },
      );
      expect(mutationPrompts(rpc)).toHaveLength(0);

      rpc.exit(0);
      await vi.advanceTimersByTimeAsync(1_000);
      await restart;
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a second concurrent toggle as busy", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const first = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    await expect(manager.setSessionToolEnabled(TAB, "proc-1", null, "write", false)).resolves.toEqual(
      { status: "busy" },
    );
    expect(mutationPrompts(rpc)).toHaveLength(1);

    const [prompt] = mutationPrompts(rpc);
    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await expect(first).resolves.toMatchObject({ status: "applied" });
  });

  it("answers stale for a successor's identity under the same tab", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster({ sessionId: "sess-1" }));

    await expect(
      manager.setSessionToolEnabled(TAB, "proc-old", "sess-1", "read", false),
    ).resolves.toEqual({ status: "stale" });
    await expect(manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual({
      status: "stale",
    });
    expect(mutationPrompts(rpc)).toHaveLength(0);

    // Only the identity the viewer actually saw reaches the runtime.
    const pending = manager.setSessionToolEnabled(TAB, "proc-1", "sess-1", "read", false);
    await flush();
    expect(mutationPrompts(rpc)).toHaveLength(1);
    rpc.exit(0);
    await expect(pending).resolves.toEqual({ status: "stale" });
  });

  it("mirrors the read path's lifecycle verdicts", async () => {
    const terminal = setup();
    await resume(terminal.manager);
    await expect(terminal.manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
      { status: "terminal" },
    );
    await expect(
      terminal.manager.setSessionToolEnabled("tab-gone", "proc-1", null, "read", false),
    ).resolves.toEqual({ status: "missing-session" });

    const dormant = setup({ mode: "rpc-ui" });
    await expect(dormant.manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
      { status: "not-live" },
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeCapabilitiesExtensionMock.mockImplementationOnce(() => {
      throw new Error("read-only lineage");
    });
    const bridged = setup({ mode: "rpc-ui" });
    await resumeRpc(bridged.manager);
    warn.mockRestore();
    await expect(bridged.manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
      { status: "bridge-unavailable" },
    );

    const silent = setup({ mode: "rpc-ui" });
    await resumeRpc(silent.manager);
    await expect(silent.manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false)).resolves.toEqual(
      { status: "starting" },
    );
  });

  it("settles a pending toggle as stale when the process exits", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    rpc.exit(0);

    await expect(pending).resolves.toEqual({ status: "stale" });
  });

  it("lets a dead predecessor's completion settle nothing", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const predecessor = rpcInstances[0]!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));
    publish(predecessor, roster());
    await manager.restart(TAB);
    const successor = rpcInstances.at(-1)!;
    publish(successor, roster({ revision: 4 }));

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [prompt] = mutationPrompts(successor);
    const seen = watch(pending);
    // The killed process publishes a completion that matches on every field.
    publish(
      predecessor,
      roster({
        revision: 99,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await flush();
    expect(seen.current()).toBeUndefined();

    publish(
      successor,
      roster({
        revision: 5,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await expect(pending).resolves.toMatchObject({ status: "applied" });
  });

  it("never cross-settles two sequential toggles", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const first = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [firstPrompt] = mutationPrompts(rpc);
    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(firstPrompt!.request, "applied"),
      }),
    );
    await expect(first).resolves.toMatchObject({ status: "applied" });

    const second = manager.setSessionToolEnabled(TAB, "proc-1", null, "write", false);
    await flush();
    const prompts = mutationPrompts(rpc);
    expect(prompts[1]!.request.id).not.toBe(prompts[0]!.request.id);
    const seen = watch(second);
    // The retained record of the first toggle still rides the roster: it names a
    // different request and must settle nothing.
    publish(rpc, roster({ revision: 5 }));
    publish(
      rpc,
      roster({
        revision: 6,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(firstPrompt!.request, "busy"),
      }),
    );
    await flush();
    expect(seen.current()).toBeUndefined();

    publish(
      rpc,
      roster({
        revision: 7,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", false)] },
        toolMutation: mutationRecord(prompts[1]!.request, "applied"),
      }),
    );
    await expect(second).resolves.toMatchObject({ status: "applied" });
  });

  it("serializes a lifecycle op requested behind a pending toggle", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    const restarted = manager.restart(TAB);
    await flush();
    // The relaunch waits: the process the toggle targets is untouched.
    expect(rpc.kill).not.toHaveBeenCalled();
    expect(rpcInstances).toHaveLength(1);

    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await expect(pending).resolves.toMatchObject({ status: "applied" });
    await restarted;
    expect(rpcInstances).toHaveLength(2);
  });

  it("queues settle behind an in-flight lifecycle mutation", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    const settling = manager.settleSession(TAB);
    await flush();
    expect(rpc.kill).not.toHaveBeenCalled();

    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await pending;
    await settling;
    expect(rpc.kill).toHaveBeenCalledOnce();
  });

  it("queues subagent model persistence behind an in-flight lifecycle mutation", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    manager.setSessionSubagentModels(TAB, { scout: "anthropic/claude-sonnet-4" });
    await flush();
    expect(registry.sessions.find((session) => session.tabId === TAB)?.subagentModels).toBeNull();

    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await pending;
    await flush();
    expect(registry.sessions.find((session) => session.tabId === TAB)?.subagentModels).toEqual({
      scout: "anthropic/claude-sonnet-4",
    });
  });

  it("queues a fork behind an in-flight lifecycle mutation", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
    await flush();
    const [prompt] = mutationPrompts(rpc);
    const fork = manager.forkSession(TAB);
    let settled = false;
    void fork.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await flush();
    expect(settled).toBe(false);

    publish(
      rpc,
      roster({
        revision: 4,
        tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
        toolMutation: mutationRecord(prompt!.request, "applied"),
      }),
    );
    await pending;
    await expect(fork).rejects.toThrow("no transcript to fork yet");
  });

  describe("session capability overrides (issue #1431)", () => {
    const OVERRIDE_ARG = `/${Core.CAPABILITIES_COMMAND} ${Core.CAPABILITIES_OVERRIDE_ARG_PREFIX}`;

    /** The hidden override prompts an instance received: rpc id plus decoded request. */
    const overridePrompts = (
      rpc: (typeof rpcInstances)[number],
    ): Array<{ id: string; request: Core.CapabilityOverrideRequest }> =>
      rpc.send.mock.calls
        .map((call) => call[0] as { type?: unknown; id?: unknown; message?: unknown })
        .filter(
          (cmd) =>
            cmd.type === "prompt" &&
            typeof cmd.message === "string" &&
            cmd.message.startsWith(OVERRIDE_ARG),
        )
        .map((cmd) => {
          const request = Core.parseCapabilityOverrideRequest(
            (cmd.message as string).slice(1 + Core.CAPABILITIES_COMMAND.length),
          );
          expect(request).not.toBeNull();
          return { id: cmd.id as string, request: request as Core.CapabilityOverrideRequest };
        });

    const overrideRecord = (
      request: Core.CapabilityOverrideRequest,
      status: Core.CapabilityOverrideStatus,
    ) => ({ id: request.id, mcpServers: request.mcpServers, status });

    it("persists MCP overrides and settles the live verb from the roster readback", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());

      const pending = manager.setSessionCapabilityOverrides(TAB, {
        mcpServers: { drive: false },
        skills: {},
      });
      await flush();
      const prompts = overridePrompts(rpc);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.request).toMatchObject({ processKey: "proc-1", sessionId: null, mcpServers: { drive: false } });
      expect(registry.sessions.find((s) => s.tabId === TAB)?.capabilityOverrides).toEqual({
        mcpServers: { drive: false },
        skills: {},
      });

      publish(
        rpc,
        roster({
          revision: 4,
          tools: { status: "available", items: [toolRow("read", true), toolRow("write", true)] },
          overrideMutation: overrideRecord(prompts[0]!.request, "applied"),
        }),
      );
      await expect(pending).resolves.toEqual({ skills: "persisted", mcp: "applied" });
    });

    it("refuses the MCP verb mid-turn as busy with the map already persisted", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());
      rpc.frame({ type: "agent_start" });
      await expect(
        manager.setSessionCapabilityOverrides(TAB, { mcpServers: { drive: false }, skills: {} }),
      ).resolves.toMatchObject({ skills: "persisted", mcp: "busy" });
      expect(overridePrompts(rpc)).toHaveLength(0);
      expect(registry.sessions.find((s) => s.tabId === TAB)?.capabilityOverrides).toEqual({
        mcpServers: { drive: false },
        skills: {},
      });
    });

    it("relaunches a live session for a skills change and skips the MCP verb", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());
      rpc.send.mockClear();

      await expect(
        manager.setSessionCapabilityOverrides(TAB, { mcpServers: {}, skills: { deploy: false } }),
      ).resolves.toEqual({ skills: "relaunching", mcp: "not-applied" });
      await flush();
      expect(registry.sessions.find((s) => s.tabId === TAB)?.capabilityOverrides).toEqual({
        mcpServers: {},
        skills: { deploy: false },
      });
      // The relaunch path runs a hidden relaunch op; no override prompt went out.
      expect(overridePrompts(rpc)).toHaveLength(0);
    });

    it("persists silently for a dormant session", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await expect(
        manager.setSessionCapabilityOverrides(TAB, { mcpServers: { drive: false }, skills: { deploy: false } }),
      ).resolves.toEqual({ skills: "dormant", mcp: "skipped-relaunching" });
      expect(registry.sessions.find((s) => s.tabId === TAB)?.capabilityOverrides).toEqual({
        mcpServers: { drive: false },
        skills: { deploy: false },
      });
    });

    it("reports missing-session without persisting", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await expect(
        manager.setSessionCapabilityOverrides("nope", { mcpServers: {}, skills: {} }),
      ).resolves.toMatchObject({ mcp: "missing-session" });
      expect(registry.sessions.find((s) => s.tabId === "nope")).toBeUndefined();
    });

    it("deep-copies overrides on fork so later parent edits never touch the child", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      registry.setSessionCapabilityOverrides(TAB, { mcpServers: { drive: false }, skills: {} });
      const transcript = path.join(
        sessionsRoot,
        LINEAGE,
        "2026-08-13T00-00-00-000Z_appr-src.jsonl",
      );
      fs.writeFileSync(
        transcript,
        `${JSON.stringify({ type: "session", id: "appr-src", cwd: PROJECT })}\n`,
      );

      const { tabId: forkTabId } = await manager.forkSession(TAB);
      expect(registry.sessions.find((s) => s.tabId === forkTabId)).toMatchObject({
        capabilityOverrides: { mcpServers: { drive: false }, skills: {} },
      });
      // A later parent edit must not leak into the minted child.
      registry.setSessionCapabilityOverrides(TAB, { mcpServers: {}, skills: {} });
      expect(registry.sessions.find((s) => s.tabId === forkTabId)?.capabilityOverrides).toEqual({
        mcpServers: { drive: false },
        skills: {},
      });
    });

    it("sanitizeWarmTemplate zeroes capabilityOverrides (plan §1.4)", () => {
      const template = WarmPool.sanitizeWarmTemplate(
        ownedSessionRecord({
          capabilityOverrides: { mcpServers: { drive: false }, skills: { deploy: false } },
        }),
      );
      expect(template.capabilityOverrides).toBeNull();
    });
  });

  describe("model overlay follows the live model (#881)", () => {
    const overlayText = (sessionsRoot: string): string =>
      fs.readFileSync(Core.modelOverlayPath(path.join(sessionsRoot, LINEAGE)), "utf8");

    it("rewrites the overlay in place without a relaunch", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      registry.setSessionModel(TAB, "boot/model", null);
      await resumeRpc(manager);
      expect(overlayText(sessionsRoot)).toBe('modelRoles:\n  default: "boot/model"\n');
      const launches = rpcInstances.length;

      registry.setSessionModel(TAB, "next/model", "high");
      manager.syncModelOverlay(TAB);
      await flush();
      expect(overlayText(sessionsRoot)).toBe('modelRoles:\n  default: "next/model:high"\n');
      expect(rpcInstances.length).toBe(launches);
    });

    it("keeps the spawn gate's pin", async () => {
      const { manager, registry, sessionsRoot } = setup({
        mode: "rpc-ui",
        spawnGate: parseSpawnGate({ OMP_UI_TEST_MODEL: "gate/model:low" }),
      });
      await resumeRpc(manager);

      registry.setSessionModel(TAB, "next/model", "high");
      manager.syncModelOverlay(TAB);
      await flush();
      expect(overlayText(sessionsRoot)).toBe('modelRoles:\n  default: "gate/model:low"\n');
    });

    it("queues behind an in-flight lifecycle mutation", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances.at(-1)!;
      publish(rpc, roster());

      const pending = manager.setSessionToolEnabled(TAB, "proc-1", null, "read", false);
      await flush();
      const [prompt] = mutationPrompts(rpc);
      registry.setSessionModel(TAB, "next/model", null);
      manager.syncModelOverlay(TAB);
      await flush();
      expect(overlayText(sessionsRoot)).toBe("{}\n");

      publish(
        rpc,
        roster({
          revision: 4,
          tools: { status: "available", items: [toolRow("read", false), toolRow("write", true)] },
          toolMutation: mutationRecord(prompt!.request, "applied"),
        }),
      );
      await pending;
      await flush();
      expect(overlayText(sessionsRoot)).toBe('modelRoles:\n  default: "next/model"\n');
    });
  });
});

describe("default compaction method (issue #268)", () => {
  it("captures a fresh native preference and promotes it in the lineage overlay", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("defaultCompactionMethod", "soft");
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, });
    const record = registry.sessions.find((session) => session.tabId === tabId)!;
    expect(record.compactionMethod).toBe("soft");
    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    const overlay = options?.configOverlays?.find(
      (file: string) => path.basename(file) === "omp-ui-compaction.yml",
    );
    expect(overlay).toBe(Core.compactionMethodOverlayPath(path.join(sessionsRoot, record.lineageDir)));
    expect(fs.readFileSync(overlay!, "utf8")).toBe(
      'compaction:\n  methodOrder:\n    - "soft"\n    - "remote"\n    - "shake"\n',
    );
  });

  it("never captures or supplies the overlay for a fresh terminal session", async () => {
    const { manager, registry } = setup();
    registry.setSetting("defaultCompactionMethod", "soft");
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, });
    expect(registry.sessions.find((session) => session.tabId === tabId)?.compactionMethod).toBeNull();
    expect(readOmpCompactionMethodsMock).not.toHaveBeenCalled();
    expect(spawnCalls.at(-1)?.configOverlays).not.toContainEqual(
      expect.stringMatching(/omp-ui-compaction\.yml$/),
    );
  });
});

describe("goal continuation overlay (ADR-0046)", () => {
  const freshRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });

  it("follows the user's interactive continuation into rpc", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const { tabId } = await freshRpc(manager);
    const record = registry.sessions.find((session) => session.tabId === tabId)!;
    expect(readOmpGoalContinuationModesMock).toHaveBeenCalledWith({ ompPath: expect.any(String), projectCwd: PROJECT });
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] } | undefined;
    const overlay = options?.configOverlays?.find((file) => path.basename(file) === "omp-ui-goal.yml");
    expect(overlay).toBe(Core.goalOverlayPath(path.join(sessionsRoot, record.lineageDir)));
    expect(fs.readFileSync(overlay!, "utf8")).toBe('goal:\n  continuationModes:\n    - "interactive"\n    - "rpc"\n');
  });

  it("writes no overlay when the user removed interactive continuation", async () => {
    readOmpGoalContinuationModesMock.mockResolvedValue([]);
    const { manager } = setup({ mode: "rpc-ui" });
    await freshRpc(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] } | undefined;
    expect(options?.configOverlays).not.toContainEqual(expect.stringMatching(/omp-ui-goal\.yml$/));
  });
});

describe("council process state (ADR-0088, issue #1155)", () => {
  const freshRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });
  const lineageOf = (registry: Core.Registry, sessionsRoot: string, tabId: string): string =>
    path.join(sessionsRoot, registry.sessions.find((session) => session.tabId === tabId)!.lineageDir);
  const spawnedOverlays = (): string[] => RpcClientMock.mock.calls.at(-1)?.[0].configOverlays ?? [];
  const document = (...models: string[]): Core.CouncilDocument => ({
    instructions: null,
    members: models.map((model) => ({ name: "", model, instructions: null, enabled: true })),
  });
  const snapshotAt = (dir: string): Core.CouncilRosterSnapshot =>
    JSON.parse(fs.readFileSync(Core.councilRosterSnapshotPath(dir), "utf8")) as Core.CouncilRosterSnapshot;

  it("captures an empty council when neither scope holds a document", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir)).toEqual({ version: 2, instructions: null, members: [], trial: null, configWarnings: [] });
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "empty", configWarnings: [] });
    expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
    expect(fs.existsSync(Core.councilOverlayPath(dir))).toBe(false);
  });

  it("captures the project launch set over the global document and appends its overlay last", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setSetting("councilRoster", document("g/global"));
    registry.setProjectCouncilRoster(PROJECT, {
      instructions: null,
      members: [
        { name: "proj-one", model: "a/b", instructions: "check auth", enabled: true },
        { name: "sleeper", model: "c/d", instructions: null, enabled: false },
        { name: "proj-two", model: "e/f", instructions: null, enabled: true },
        { name: "proj-three", model: "g/h", instructions: null, enabled: true },
        { name: "over-cap", model: "i/j", instructions: null, enabled: true },
      ],
    });
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir)).toMatchObject({
      version: 2,
      instructions: null,
      members: [
        { name: "proj-one", model: "a/b", instructions: "check auth" },
        { name: "proj-two", model: "e/f", instructions: null },
        { name: "proj-three", model: "g/h", instructions: null },
      ],
    });
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 3 });
    expect(spawnedOverlays().at(-1)).toBe(Core.councilOverlayPath(dir));
  });

  it("honors a deliberately empty project override instead of the global members", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setSetting("councilRoster", document("g/global"));
    registry.setProjectCouncilRoster(PROJECT, document());
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir).members).toEqual([]);
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "empty", configWarnings: [] });
    expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
  });

  it("captures a trial member beside the council without counting it as a member", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setProjectCouncilRoster(PROJECT, {
      ...document("a/b"),
      trial: { name: "", model: "t/nova", instructions: null, enabled: true },
    });
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir)).toMatchObject({
      members: [{ name: "b", model: "a/b", instructions: null }],
      trial: { name: "nova", model: "t/nova", instructions: null },
    });
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 1 });
    expect(spawnedOverlays().at(-1)).toBe(Core.councilOverlayPath(dir));
  });

  it("promotes a trial member into a 4th full council member when trialFullMember is true (#1536)", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setProjectCouncilRoster(PROJECT, {
      ...document("a/one", "b/two", "c/three"),
      trial: { name: "", model: "t/nova", instructions: null, enabled: true },
      trialFullMember: true,
    });
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir)).toMatchObject({
      members: [
        { name: "one", model: "a/one", instructions: null },
        { name: "two", model: "b/two", instructions: null },
        { name: "three", model: "c/three", instructions: null },
        { name: "nova", model: "t/nova", instructions: null },
      ],
      trial: null,
    });
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 4 });
    expect(spawnedOverlays().at(-1)).toBe(Core.councilOverlayPath(dir));
  });

  it("launches a promoted trial member on its own when no regular member is configured (#1536)", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setProjectCouncilRoster(PROJECT, {
      instructions: null,
      members: [],
      trial: { name: "", model: "t/nova", instructions: null, enabled: true },
      trialFullMember: true,
    });
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    expect(snapshotAt(dir)).toMatchObject({
      members: [{ name: "nova", model: "t/nova", instructions: null }],
      trial: null,
    });
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 1 });
    expect(spawnedOverlays().at(-1)).toBe(Core.councilOverlayPath(dir));
  });

  it("reports validation warnings for an empty launch set without marking it unavailable", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", true);
    registry.setProjectCouncilRoster(PROJECT, {
      instructions: null,
      members: [{ name: "unset", model: null, instructions: null, enabled: true }],
      trial: { name: "trial", model: "t/nova", instructions: null, enabled: true },
    });
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    const snapshot = snapshotAt(dir);
    expect(snapshot.members).toEqual([]);
    expect(snapshot.trial).toBeNull();
    expect(snapshot.configWarnings.length).toBeGreaterThan(0);
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "empty", configWarnings: snapshot.configWarnings });
    expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
  });

  it.each(["empty", "replacement", "disabled"] as const)(
    "keeps a running council when Settings become %s and captures the change only in its successor",
    async (change) => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      registry.setSetting("councilEnabled", true);
      registry.setSetting("councilRoster", document("a/original"));
      const { tabId } = await freshRpc(manager);
      const dir = lineageOf(registry, sessionsRoot, tabId);
      const original = snapshotAt(dir);
      registry.setSetting("councilRoster", change === "empty" ? document() : document("b/new", "c/second"));
      if (change === "disabled") registry.setSetting("councilEnabled", false);
      expect(snapshotAt(dir)).toEqual(original);

      // Neither current Settings nor the on-disk warm-hash manifest owns the
      // running process's status. Querying it must not resolve or mutate a roster.
      fs.rmSync(Core.councilRosterSnapshotPath(dir));
      const getSetting = vi.spyOn(registry, "getSetting");
      const resolutions = resolveCouncilRosterMock.mock.calls.length;
      await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 1 });
      expect(getSetting).not.toHaveBeenCalled();
      expect(resolveCouncilRosterMock).toHaveBeenCalledTimes(resolutions);
      expect(fs.existsSync(Core.councilRosterSnapshotPath(dir))).toBe(false);
      getSetting.mockRestore();

      const predecessor = rpcInstances.at(-1)!;
      predecessor.kill.mockImplementation(() => predecessor.exit(0));
      await manager.restart(tabId);
      expect(rpcInstances).toHaveLength(2);
      if (change === "disabled") {
        await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "disabled" });
        expect(fs.existsSync(Core.councilRosterSnapshotPath(dir))).toBe(false);
        expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
      } else if (change === "empty") {
        await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "empty", configWarnings: [] });
        expect(snapshotAt(dir).members).toEqual([]);
        expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
      } else {
        await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "available", memberCount: 2 });
        expect(snapshotAt(dir).members.map((member) => member.model)).toEqual(["b/new", "c/second"]);
      }
    },
  );

  it("prepares once before asynchronous spawn work and retains the captured switch and scope documents", async () => {
    const { manager, registry, sessionsRoot } = setup({
      mode: "rpc-ui",
      resolveModelHold: async () => {
        registry.setSetting("councilEnabled", false);
        registry.setSetting("councilRoster", document("g/changed"));
        registry.setProjectCouncilRoster(PROJECT, document());
        return null;
      },
    });
    registry.setSetting("councilEnabled", true);
    registry.setSetting("councilRoster", document("g/global"));
    registry.setProjectCouncilRoster(PROJECT, document("p/project"));
    registry.setSessionModel(TAB, "m/session", null);
    await resume(manager);
    expect(registry.getSetting("councilEnabled")).toBe(false);

    const dir = lineageOf(registry, sessionsRoot, TAB);
    expect(snapshotAt(dir).members.map((member) => member.model)).toEqual(["p/project"]);
    await expect(manager.getSessionCouncilStatus(TAB)).resolves.toEqual({ status: "available", memberCount: 1 });
    expect(resolveCouncilRosterMock).toHaveBeenCalledTimes(1);
    expect(writeCouncilOverlayMock).toHaveBeenCalledTimes(1);
    expect(writeCouncilRosterSnapshotMock).toHaveBeenCalledTimes(1);
    expect(writeCouncilExtensionMock).toHaveBeenCalledTimes(1);
    expect(spawnedOverlays().at(-1)).toBe(Core.councilOverlayPath(dir));
  });

  it.each(["resolve", "overlay", "snapshot", "extension"] as const)(
    "captures a %s preparation failure without blocking unrelated session work or re-reading Settings",
    async (stage) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
        registry.setSetting("councilEnabled", true);
        registry.setSetting("councilRoster", document("a/member"));
        const writer = {
          resolve: resolveCouncilRosterMock,
          overlay: writeCouncilOverlayMock,
          snapshot: writeCouncilRosterSnapshotMock,
          extension: writeCouncilExtensionMock,
        }[stage];
        writer.mockImplementationOnce(() => { throw new Error("read-only lineage"); });
        const { tabId } = await freshRpc(manager);
        const dir = lineageOf(registry, sessionsRoot, tabId);
        const failure = { status: "unavailable", failure: { stage, message: "read-only lineage" } };
        await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual(failure);
        expect(manager.isLive(tabId)).toBe(true);
        expect(RpcClientMock.mock.calls.at(-1)?.[0].extensions).toContainEqual(expect.stringMatching(/omp-ui-capabilities\.ts$/));
        expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
        expect(fs.existsSync(Core.councilRosterSnapshotPath(dir))).toBe(false);

        registry.setSetting("councilEnabled", false);
        registry.setSetting("councilRoster", document());
        await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual(failure);
        expect(rpcInstances).toHaveLength(1);
      } finally {
        warning.mockRestore();
      }
    },
  );

  it.each([false, true])("captures disabled independently of sibling flags being %s", async (siblingsEnabled) => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", false);
    registry.setSetting("councilRoster", document("a/member"));
    registry.setSetting("experimentsEnabled", siblingsEnabled);
    registry.setSetting("autoresearchEnabled", siblingsEnabled);
    const { tabId } = await freshRpc(manager);
    const dir = lineageOf(registry, sessionsRoot, tabId);
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "disabled" });
    expect(fs.existsSync(Core.councilRosterSnapshotPath(dir))).toBe(false);
    expect(fs.existsSync(Core.councilOverlayPath(dir))).toBe(false);
    expect(spawnedOverlays()).not.toContain(Core.councilOverlayPath(dir));
    expect(writeCouncilExtensionMock).not.toHaveBeenCalled();
    registry.setSetting("councilEnabled", true);
    await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({ status: "disabled" });
  });

  it("never adopts a warm child after preparation fails, even if the final directory hash matches", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { manager, registry, crumbs } = setup({ mode: "rpc-ui", warm: true });
      registry.setSetting("councilEnabled", true);
      registry.setSetting("councilRoster", document("a/member"));
      const { tabId: originalTab } = await freshRpc(manager);
      await nextTurn();
      const slot = rpcInstances.at(-1)!;
      const slotOptions = RpcClientMock.mock.calls.at(-1)![0];
      expect(slotOptions.deferArm).toBe(true);
      const matchingHash = WarmPool.hashLineageTree(slotOptions.lineageDir);
      const constructed = RpcClientMock.mock.calls.length;

      writeCouncilRosterSnapshotMock.mockImplementationOnce(() => { throw new Error("snapshot failed"); });
      // A matching content hash is not authority to adopt a process when its
      // council preparation failed. Exercise that independent admission gate.
      hashLineageTreeMock.mockReturnValueOnce(matchingHash);
      const { tabId } = await freshRpc(manager);

      await expect(manager.getSessionCouncilStatus(tabId)).resolves.toEqual({
        status: "unavailable",
        failure: { stage: "snapshot", message: "snapshot failed" },
      });
      await expect(manager.getSessionCouncilStatus(originalTab)).resolves.toEqual({ status: "available", memberCount: 1 });
      expect(slot.arm).not.toHaveBeenCalled();
      expect(slot.kill).toHaveBeenCalledTimes(1);
      expect(RpcClientMock.mock.calls[constructed]?.[0].deferArm).not.toBe(true);
      expect(crumbs.some((crumb) => crumb.tabId === tabId && crumb.kind === "warm-miss")).toBe(true);
      expect(crumbs.some((crumb) => crumb.tabId === tabId && crumb.kind === "warm-adopt")).toBe(false);
    } finally {
      warning.mockRestore();
    }
  });

  it("distinguishes missing, dormant, exited, and PTY sessions without preparing council state", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("councilEnabled", false);
    await expect(manager.getSessionCouncilStatus("missing")).resolves.toEqual({ status: "missing-session" });
    await expect(manager.getSessionCouncilStatus(TAB)).resolves.toEqual({ status: "not-live" });
    expect(writeCouncilExtensionMock).not.toHaveBeenCalled();
    await resume(manager);
    rpcInstances.at(-1)!.exit(0);
    await expect(manager.getSessionCouncilStatus(TAB)).resolves.toEqual({ status: "not-live" });

    const terminal = setup({ mode: "pty" });
    await resume(terminal.manager);
    await expect(terminal.manager.getSessionCouncilStatus(TAB)).resolves.toEqual({ status: "terminal" });
    expect(writeCouncilExtensionMock).not.toHaveBeenCalled();
  });
});

describe("project default model pins (issue #257)", () => {
  const freshSpawn = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, });

  it("spawns a fresh session on the pinned model, ahead of last-used memory", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, "last/model", null);
    registry.setProjectDefaultModel(PROJECT, "pin/model");

    const { tabId } = await freshSpawn(manager);
    const record = registry.sessions.find((s) => s.tabId === tabId);
    expect(record).toBeDefined();
    expect(record).toMatchObject({ model: "pin/model" });

    const options = RpcClientMock.mock.calls.at(-1)?.[0] as
      | { configOverlays?: string[] }
      | undefined;
    const overlay = options?.configOverlays?.find(
      (file) => path.basename(file) === "omp-ui-model.yml",
    );
    expect(overlay).toBeDefined();
    expect(overlay).toBe(
      Core.modelOverlayPath(path.join(sessionsRoot, record!.lineageDir)),
    );
    expect(fs.readFileSync(overlay!, "utf8")).toBe('modelRoles:\n  default: "pin/model"\n');
  });

  it("keeps the last-used model when no pin is set", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, "last/model", null);

    const { tabId } = await freshSpawn(manager);
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({
      model: "last/model",
    });
  });

  it("combines the pinned model with the last-used thinking level", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, "last/model", "high");
    registry.setProjectDefaultModel(PROJECT, "pin/model");

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as
      | { configOverlays?: string[] }
      | undefined;
    const overlay = options?.configOverlays?.find(
      (file) => path.basename(file) === "omp-ui-model.yml",
    );
    expect(fs.readFileSync(overlay!, "utf8")).toBe('modelRoles:\n  default: "pin/model:high"\n');
  });

  it("never consults the pin for a resumed session", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setProjectDefaultModel(PROJECT, "pin/model");

    const { tabId } = await resume(manager);
    expect(tabId).toBe(TAB);
    // The resumed record keeps its own model (null here) — the pin is a
    // fresh-spawn concern only.
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      model: null,
    });
  });
});

describe("default auto thinking (issue #743)", () => {
  const freshSpawn = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
    });

  it("seeds a fresh session with no thinking memory on auto when the setting is on", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("defaultAutoThinking", true);

    const { tabId } = await freshSpawn(manager);
    const record = registry.sessions.find((s) => s.tabId === tabId);
    expect(record).toMatchObject({ thinkingLevel: "auto" });

    // No model is pinned, so the overlay carries the settings key alone —
    // never a `:auto` suffix (the composition itself is pinned in
    // spawn-config.test.ts).
    const overlay = Core.modelOverlayPath(path.join(sessionsRoot, record!.lineageDir));
    expect(fs.readFileSync(overlay, "utf8")).toBe('defaultThinkingLevel: "auto"\n');
  });

  it("starts a fresh session on auto over the remembered level when the setting is on", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("defaultAutoThinking", true);
    registry.setSessionModel(TAB, null, "high");

    const { tabId } = await freshSpawn(manager);
    const record = registry.sessions.find((s) => s.tabId === tabId);
    expect(record).toMatchObject({ thinkingLevel: "auto" });

    // The flag-on seed reaches omp through the settings overlay key, never a
    // `:auto` suffix, even though the project remembers a fixed level
    // (the composition itself is pinned in spawn-config.test.ts).
    const overlay = Core.modelOverlayPath(path.join(sessionsRoot, record!.lineageDir));
    expect(fs.readFileSync(overlay, "utf8")).toBe('defaultThinkingLevel: "auto"\n');
  });

  it("defers to the remembered level with the setting off", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, null, "high");

    const { tabId } = await freshSpawn(manager);
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({
      thinkingLevel: "high",
    });
  });

  it("leaves the level null with the setting off and no memory", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });

    const { tabId } = await freshSpawn(manager);
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({
      thinkingLevel: null,
    });
  });

  // #843: the overlay key loses to the model catalog default in omp's boot
  // resolver, so the effective auto pick must ride an explicit --thinking param —
  // the frames' configured field (pill + persistence) depends on it.
  const gated = (model: string): SpawnGate =>
    parseSpawnGate({ OMP_UI_TEST_MODEL: model });

  it("rides a fresh native spawn's auto on an explicit boot param", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("defaultAutoThinking", true);

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { thinking?: string };
    expect(options?.thinking).toBe("auto");
  });

  it("leaves the boot param off for a concrete effective level", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, null, "high");

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { thinking?: string };
    expect(options?.thinking).toBeUndefined();
  });

  it("lets a gated concrete level own the boot param over the record's auto", async () => {
    // Gate wins over the record, exactly as it wins over it in the overlay
    // composition — a gated concrete level must not boot auto.
    const { manager, registry } = setup({ mode: "rpc-ui", spawnGate: gated("p/m:low") });
    registry.setSetting("defaultAutoThinking", true);

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { thinking?: string };
    expect(options?.thinking).toBeUndefined();
  });

  it("rides an auto gate pin on the boot param with the setting off", async () => {
    const { manager } = setup({ mode: "rpc-ui", spawnGate: gated("p/m:auto") });

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { thinking?: string };
    expect(options?.thinking).toBe("auto");
  });

  it("rides the boot param on a terminal spawn too", async () => {
    const { manager, registry } = setup({ mode: "pty" });
    registry.setSetting("defaultAutoThinking", true);

    await manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
    });
    expect(spawnCalls.at(-1)?.thinking).toBe("auto");

    registry.setSetting("defaultAutoThinking", false);
    await manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
    });
    expect(spawnCalls.at(-1)?.thinking).toBeUndefined();
  });
});

describe("test-run spawn gate (issue #371)", () => {
  const gated = (model: string | null, advisorModel: string | null = null): SpawnGate =>
    parseSpawnGate({
      ...(model === null ? {} : { OMP_UI_TEST_MODEL: model }),
      ...(advisorModel === null ? {} : { OMP_UI_TEST_ADVISOR: advisorModel }),
    });

  const overlayNamed = (files: string[] | undefined, name: string): string | undefined =>
    files?.find((file) => path.basename(file) === name);

  const freshSpawn = (manager: SessionManager, advisor = false): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor,
      cols: 80,
      rows: 24,
    });

  it("pins a fresh native spawn over the project pin and the last-used model", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui", spawnGate: gated("gate/model:low") });
    registry.setSessionModel(TAB, "last/model", "high");
    registry.setProjectDefaultModel(PROJECT, "pin/model");

    const { tabId } = await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as
      | { model?: string; configOverlays?: string[] }
      | undefined;
    expect(options?.model).toBe("gate/model:low");
    const overlay = overlayNamed(options?.configOverlays, "omp-ui-model.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe('modelRoles:\n  default: "gate/model:low"\n');

    // The gate reaches omp only — it never rewrites what the registry remembered.
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({ model: "pin/model" });
  });

  it("pins a resumed spawn, which a project pin never reaches", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui", spawnGate: gated("gate/model:low") });
    registry.setProjectDefaultModel(PROJECT, "pin/model");
    registry.setSessionModel(TAB, "transcript/model", "high");

    const { tabId } = await resume(manager);
    expect(tabId).toBe(TAB);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { model?: string } | undefined;
    expect(options?.model).toBe("gate/model:low");
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      model: "transcript/model",
      thinkingLevel: "high",
    });
  });

  it("pins a terminal spawn's argv as well", async () => {
    const { manager } = setup({ mode: "pty", spawnGate: gated("gate/model:low") });

    await resume(manager);
    expect(spawnCalls.at(-1)?.model).toBe("gate/model:low");
  });

  it("leaves argv and overlays alone when the gate is off", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setProjectDefaultModel(PROJECT, "pin/model");

    await freshSpawn(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as
      | { model?: string; configOverlays?: string[] }
      | undefined;
    expect(options?.model).toBeUndefined();
    const overlay = overlayNamed(options?.configOverlays, "omp-ui-model.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe('modelRoles:\n  default: "pin/model"\n');
  });

  it("pins the advisor model without touching the advisor's posture", async () => {
    const { manager } = setup({ mode: "rpc-ui", spawnGate: gated(null, "gate/advisor:low") });

    await freshSpawn(manager, true);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as
      | { model?: string; configOverlays?: string[] }
      | undefined;
    // An advisor-only gate leaves the main model to the record, unchanged.
    expect(options?.model).toBeUndefined();
    // The gate pins no main model, but the path is still passed (#881).
    const modelOverlay = overlayNamed(options?.configOverlays, "omp-ui-model.yml");
    expect(fs.readFileSync(modelOverlay!, "utf8")).toBe("{}\n");
    const overlay = overlayNamed(options?.configOverlays, "omp-ui-advisor.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe(
      'advisor:\n  enabled: true\nmodelRoles:\n  advisor: "gate/advisor:low"\n',
    );
  });

  it("keeps the saved advisor choice across a gated run and an ungated restart", async () => {
    // The display contract of issue #372 rests on this persistence boundary:
    // the gate reaches omp's overlay only. The record keeps its own advisor
    // tuple, so an ungated launch of the same registry restores the saved
    // selector — and enabled/disabled stays the record's decision.
    const { manager, registry, restart } = setup({
      mode: "rpc-ui",
      spawnGate: gated(null, "gate/advisor:low"),
    });
    registry.setSessionAdvisor(TAB, true, "saved/advisor:medium");

    await resume(manager);
    let options = RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] };
    let overlay = overlayNamed(options.configOverlays, "omp-ui-advisor.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe(
      'advisor:\n  enabled: true\nmodelRoles:\n  advisor: "gate/advisor:low"\n',
    );
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      advisor: true,
      advisorModel: "saved/advisor:medium",
    });

    // Same registry, no gate in this manager's environment: the record's own
    // selector wins again, with the record's level suffix intact.
    await resume(restart());
    options = RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] };
    overlay = overlayNamed(options.configOverlays, "omp-ui-advisor.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe(
      'advisor:\n  enabled: true\nmodelRoles:\n  advisor: "saved/advisor:medium"\n',
    );
  });

  it("an off advisor stays off through a gated resume", async () => {
    // The gate pins the role, never the posture (issue #372's display claims
    // the enabled flag follows the switch, not the override).
    const { manager, registry } = setup({
      mode: "rpc-ui",
      spawnGate: gated(null, "gate/advisor:low"),
    });
    registry.setSessionAdvisor(TAB, false, "saved/advisor");

    await resume(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] };
    const overlay = overlayNamed(options.configOverlays, "omp-ui-advisor.yml");
    expect(fs.readFileSync(overlay!, "utf8")).toBe(
      'advisor:\n  enabled: false\nmodelRoles:\n  advisor: "gate/advisor:low"\n',
    );
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({ advisor: false });
  });
});

describe("resume model recovery (issue #774)", () => {
  const gated = (model: string | null): SpawnGate =>
    parseSpawnGate({ ...(model === null ? {} : { OMP_UI_TEST_MODEL: model }) });

  it("threads the recovery model to the spawn opts and the record", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });

    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
      model: "p/m",
    });

    const options = RpcClientMock.mock.calls.at(-1)?.[0] as {
      model?: string;
      initialCommands?: { type: string; id?: unknown; provider?: string; modelId?: string }[];
    };
    expect(options.model).toBe("p/m");
    // The durable half of the fix: the transcript's model_change comes from
    // the initial set_model command, so the next wake restores the pick.
    expect(options.initialCommands).toContainEqual({
      type: "set_model",
      id: expect.stringMatching(/^omp-ui-initial-model-/),
      provider: "p",
      modelId: "m",
    });
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({ model: "p/m" });
  });

  it("leaves the spawn opts untouched without the override", async () => {
    const { manager } = setup({ mode: "rpc-ui" });

    await resume(manager);

    const options = RpcClientMock.mock.calls.at(-1)?.[0] as { model?: string };
    expect(options.model).toBeUndefined();
  });

  it("lets the dev/test gate win over the recovery pick", async () => {
    const { manager } = setup({ mode: "rpc-ui", spawnGate: gated("gate/model:low") });

    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
      model: "p/m",
    });

    const options = RpcClientMock.mock.calls.at(-1)?.[0] as {
      model?: string;
      initialCommands?: { type: string }[];
    };
    expect(options.model).toBe("gate/model:low");
    // The gate owns the process model: no set_model, or it would restamp the
    // transcript away from what actually runs.
    expect(options.initialCommands?.some((command) => command.type === "set_model")).toBe(false);
  });

  it("stamps the failed model on the error frame and the plain message without it", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    sent.length = 0;

    rpc.error("omp exited with code 1; stderr: Could not restore model x/y");
    expect(sent).toContainEqual({
      channel: CH.onRpcFrame,
      args: [
        TAB,
        {
          type: "omp_ui_error",
          message: "omp exited with code 1; stderr: Could not restore model x/y",
          failedModel: "x/y",
        },
      ],
    });

    sent.length = 0;
    rpc.error("omp exited with code 1; stderr: spawn ENOENT");
    expect(sent).toEqual([
      {
        channel: CH.onRpcFrame,
        args: [TAB, { type: "omp_ui_error", message: "omp exited with code 1; stderr: spawn ENOENT" }],
      },
    ]);
  });

  it("a killed spawn cannot stamp its successor's tab", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const first = rpcInstances[0]!;
    first.kill.mockImplementation(() => first.exit(0));
    await manager.settleSession(TAB);

    await resume(manager);
    const second = rpcInstances.at(-1)!;
    expect(second).not.toBe(first);
    sent.length = 0;

    first.error("omp exited with code 1; stderr: Could not restore model x/y");
    expect(sent).toEqual([]);

    second.error("omp exited with code 1; stderr: Could not restore model x/y");
    expect(sent).toHaveLength(1);
  });
});

describe("session approval mode pinning (issue #681)", () => {
  it("copies the pinned mode to a full-fidelity fork", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSessionApprovalMode(TAB, "write");
    // forkSessionFile reads the source transcript — seed one in the lineage dir.
    const transcript = path.join(
      sessionsRoot,
      LINEAGE,
      "2026-08-13T00-00-00-000Z_appr-src.jsonl",
    );
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({ type: "session", id: "appr-src", cwd: PROJECT })}\n`,
    );

    const { tabId: forkTabId } = await manager.forkSession(TAB);

    expect(registry.sessions.find((s) => s.tabId === forkTabId)).toMatchObject({
      approvalMode: "write",
    });
  });

  it("copies the auto-title marker to a fork (issue #804)", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, { autoTitled: true });
    const transcript = path.join(
      sessionsRoot,
      LINEAGE,
      "2026-08-13T00-00-00-000Z_appr-src.jsonl",
    );
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({ type: "session", id: "appr-src", cwd: PROJECT })}\n`,
    );

    const { tabId: forkTabId } = await manager.forkSession(TAB);

    // The fork inherits the title and its origin.
    expect(registry.sessions.find((s) => s.tabId === forkTabId)).toMatchObject({
      autoTitled: true,
    });
  });
});

describe("plan implementation handoff persistence (issue #238)", () => {
  const handoff = {
    sourceTabId: TAB,
    planTitle: "Ship the handoff",
    planFilePath: "local://plans/ship-the-handoff.md",
  };

  it("creates a fresh rpc-ui record with the exact source snapshot before broadcasting", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    const broadcastSources: Array<Core.PlanImplementationSource | null> = [];
    broadcast.mockImplementation(async () => {
      const child = registry.sessions.find((session) => session.tabId !== TAB);
      if (child) broadcastSources.push(child.planImplementationSource);
    });

    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24,
    planImplementationSource: handoff, });

    const child = registry.sessions.find((session) => session.tabId === tabId)!;
    expect(child.lineageDir).not.toBe(LINEAGE);
    expect(child.planImplementationSource).toEqual(handoff);
    // Fresh rpc-ui spawns broadcast before constructing RpcClient (#1636) and
    // again once live: every broadcast carrying the child sees the snapshot.
    expect(broadcastSources).toEqual([handoff, handoff]);
  });


  it("rejects a missing source before creating a record or lineage directory", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const addSession = vi.spyOn(registry, "addSession");
    const directoriesBefore = fs.readdirSync(sessionsRoot);

    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      planImplementationSource: { ...handoff, sourceTabId: "missing-source" }, }),
    ).rejects.toThrow("unknown plan source tab missing-source");

    expect(addSession).not.toHaveBeenCalled();
    expect(fs.readdirSync(sessionsRoot)).toEqual(directoriesBefore);
    expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-project source before creating a record or lineage directory", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const addSession = vi.spyOn(registry, "addSession");
    const directoriesBefore = fs.readdirSync(sessionsRoot);

    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: "/other-project",
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      planImplementationSource: handoff, }),
    ).rejects.toThrow("must belong to the same project");

    expect(addSession).not.toHaveBeenCalled();
    expect(fs.readdirSync(sessionsRoot)).toEqual(directoriesBefore);
    expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("rejects a terminal-mode source before creating a child record", async () => {
    const { manager, registry } = setup({ mode: "pty" });
    const addSession = vi.spyOn(registry, "addSession");

    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      planImplementationSource: handoff, }),
    ).rejects.toThrow("plan implementation source must use rpc-ui mode");

    expect(addSession).not.toHaveBeenCalled();
    expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("keeps an ordinary fresh spawn unlinked", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });

    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, });

    expect(registry.sessions.find((session) => session.tabId === tabId)!.planImplementationSource)
      .toBeNull();
  });

  it("rejects a handoff for a terminal spawn", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const addSession = vi.spyOn(registry, "addSession");

    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      planImplementationSource: handoff, }),
    ).rejects.toThrow("requires rpc-ui mode");

    expect(addSession).not.toHaveBeenCalled();
    expect(spawnOmpMock).not.toHaveBeenCalled();
  });
});

describe("experiment provenance persistence (issue #559)", () => {
  const experiment: Core.SessionExperiment = {
    goal: "reduce p95 latency",
    metric: "p95_ms",
    unit: "ms",
    direction: "lower",
    launchedBranch: "autoresearch/reduce-p95-latency/ab12cd",
    launchedAt: "2026-09-17T00:00:00.000Z",
  };

  it("persists the launch parameters on the fresh record", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24,
    experiment, });
    expect(registry.sessions.find((session) => session.tabId === tabId)!.experiment).toEqual(experiment);
  });

  it("rejects an experiment for a terminal spawn before creating a record", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const addSession = vi.spyOn(registry, "addSession");
    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      experiment, } as unknown as Core.SpawnRequest),
    ).rejects.toThrow("an experiment requires rpc-ui mode");
    expect(addSession).not.toHaveBeenCalled();
    expect(spawnOmpMock).not.toHaveBeenCalled();
  });
});

describe("fresh-spawn provider gate (issue #368)", () => {
  const freshSpawn = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, });

  it("proceeds on a subscription account when no API key is set", async () => {
    const { manager } = setup({ mode: "rpc-ui", providerEnv: {}, hasOAuthProvider: () => true });
    await expect(freshSpawn(manager)).resolves.toMatchObject({ tabId: expect.any(String) });
  });

  it("rejects when no key is set and no subscription account exists", async () => {
    const { manager } = setup({ mode: "rpc-ui", providerEnv: {}, hasOAuthProvider: () => false });
    await expect(freshSpawn(manager)).rejects.toThrow();
    expect(spawnOmpMock).not.toHaveBeenCalled();
  });

  it("rejects when no key is set and no oauth dep is wired at all", async () => {
    const { manager } = setup({ mode: "rpc-ui", providerEnv: {} });
    await expect(freshSpawn(manager)).rejects.toThrow("No model provider is configured");
  });

  it("proceeds when only a models.yml provider is configured", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui", providerEnv: {}, hasOAuthProvider: () => false, hasConfiguredModelsFileProvider: () => true });
    const addSession = vi.spyOn(registry, "addSession");
    await expect(freshSpawn(manager)).resolves.toMatchObject({ tabId: expect.any(String) });
    expect(addSession).toHaveBeenCalled();
  });
});

describe("fresh-spawn project path gate (issue #928)", () => {
  it("refuses a fresh spawn whose project path does not exist, before minting anything", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    // A unique path guaranteed absent: mint a temp root, then remove it.
    const goneRoot = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-gone-"));
    const gone = path.join(goneRoot, "proj");
    fs.rmSync(goneRoot, { recursive: true, force: true });
    const addSession = vi.spyOn(registry, "addSession");

    await expect(
      manager.spawn({ origin: "new", worktree: null, projectCwd: gone,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24, }),
    ).rejects.toThrow(/does not exist on this machine/);

    // Nothing survives the refusal: no record, no child, no tombstone row.
    expect(addSession).not.toHaveBeenCalled();
    expect(RpcClientMock).not.toHaveBeenCalled();
    expect(registry.sessions.map((record) => record.projectCwd)).toEqual([PROJECT]);
  });
});


describe("SessionManager live ownership", () => {
  it("reports live ownership from process registration through observed exit", async () => {
    const { manager } = setup();

    await resume(manager);

    expect(manager.liveCount).toBe(1);
    expect(manager.isLive(TAB)).toBe(true);
    expect(manager.hasLiveInProject(PROJECT)).toBe(true);
    expect(manager.hasLiveInProject("/other")).toBe(false);

    fakePtys[0]!.exit(7);
    expect(manager.liveCount).toBe(0);
    expect(manager.isLive(TAB)).toBe(false);
    expect(manager.hasLiveInProject(PROJECT)).toBe(false);
  });

  it("deduplicates a resume while its first async preparation is in flight", async () => {
    const { manager } = setup();
    let release = (): void => {};
    let started = (): void => {};
    const preparationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    resolveSessionLocationMock.mockImplementationOnce(async () => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { where: "missing" };
    });

    const first = resume(manager);
    await preparationStarted;
    await expect(resume(manager)).resolves.toEqual({ tabId: TAB });
    expect(spawnOmpMock).not.toHaveBeenCalled();

    release();
    await first;
    expect(spawnOmpMock).toHaveBeenCalledTimes(1);
    expect(manager.liveCount).toBe(1);
  });

  it("reaps the predecessor before starting a successor", async () => {
    const { manager } = setup();
    await resume(manager);
    const predecessor = fakePtys[0]!;

    const restarted = manager.restart(TAB);

    expect(predecessor.detachData).toHaveBeenCalledTimes(1);
    expect(predecessor.signals).toEqual(["default"]);
    expect(spawnOmpMock).toHaveBeenCalledTimes(1);

    predecessor.exit();
    await restarted;

    expect(spawnOmpMock).toHaveBeenCalledTimes(2);
    expect(manager.isLive(TAB)).toBe(true);
  });

  it("does not start a successor when the hard-stop timeout expires", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup();
      await resume(manager);
      const predecessor = fakePtys[0]!;

      const restarted = manager.restart(TAB);
      const rejected = expect(restarted).rejects.toThrow(/did not exit/);
      await vi.advanceTimersByTimeAsync(5_000);
      await rejected;

      expect(predecessor.signals).toEqual(["default", "SIGKILL"]);
      expect(spawnOmpMock).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(true);

      predecessor.exit(23);
      expect(sent).toContainEqual({ channel: CH.onPtyExit, args: [TAB, 23] });
      expect(sent).not.toContainEqual({ channel: CH.onPtyExit, args: [TAB, -1] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a live child to exit before deleting its registry record and files", async () => {
    const { manager, registry, sessionsRoot } = setup();
    await resume(manager);

    const deleting = manager.deleteSession(TAB, false);
    await Promise.resolve();
    expect(registry.sessions.some((record) => record.tabId === TAB)).toBe(true);
    expect(fs.existsSync(path.join(sessionsRoot, LINEAGE))).toBe(true);

    fakePtys[0]!.exit();
    await deleting;

    expect(registry.sessions.some((record) => record.tabId === TAB)).toBe(false);
    expect(fs.existsSync(path.join(sessionsRoot, LINEAGE))).toBe(false);
  });

  it("a delete during an in-flight resume spawn waits, kills once, and erases", async () => {
    nextPtyDiesOn = "default";
    const { manager, registry, sessionsRoot } = setup();
    let release = (): void => {};
    let started = (): void => {};
    const preparationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    resolveSessionLocationMock.mockImplementationOnce(async () => {
      started();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { where: "missing" };
    });

    const spawning = resume(manager);
    await preparationStarted;
    const deleting = manager.deleteSession(TAB, false);

    release();
    await spawning;
    await deleting;

    expect(fakePtys).toHaveLength(1);
    expect(fakePtys[0]!.kill).toHaveBeenCalledTimes(1);
    expect(manager.isLive(TAB)).toBe(false);
    expect(registry.sessions.some((record) => record.tabId === TAB)).toBe(false);
    expect(fs.existsSync(path.join(sessionsRoot, LINEAGE))).toBe(false);
  });

  it("a resume during an in-flight delete queues and rejects after the erase", async () => {
    nextPtyDiesOn = "default";
    const { manager } = setup();
    await resume(manager);
    let release = (): void => {};
    let deleteFilesStarted = (): void => {};
    const filesStepReached = new Promise<void>((resolve) => {
      deleteFilesStarted = resolve;
    });
    deleteSessionFilesMock.mockImplementationOnce(async () => {
      deleteFilesStarted();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return [];
    });

    const deleting = manager.deleteSession(TAB, false);
    const respawning = resume(manager);
    await filesStepReached;

    release();
    await deleting;
    await expect(respawning).rejects.toThrow(`unknown session tab ${TAB}`);
    expect(manager.isLive(TAB)).toBe(false);
  });

  it("killAll detaches and kills sessions and shells and disposes lineage watchers", async () => {
    const { manager } = setup();
    await manager.hydrateAll();
    await resume(manager);
    manager.launchShell(TAB, PROJECT, 80, 24);
    const session = fakePtys[0]!;
    const shell = fakeShells[0]!;

    manager.killAll();

    expect(session.detachData).toHaveBeenCalledTimes(1);
    expect(session.kill).toHaveBeenCalledTimes(1);
    expect(watcherDisposes).toHaveLength(2);
    expect(shell.detachData).toHaveBeenCalledTimes(1);
    expect(shell.kill).toHaveBeenCalledTimes(1);
    expect(watcherDisposes.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
    expect(manager.liveCount).toBe(0);
  });

});

describe("lineage watcher broadcast throttle (issue #187)", () => {
  const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c03";
  const FILE = `2026-08-13T00-00-00-000Z_${SESSION_ID}.jsonl`;

  // setImmediate stays real so the fs.promises inside hydrateSessionFile can
  // drain; only the throttle window and clock are fake. Poll the observable
  // effect rather than guessing a yield count — parallel workers stretch I/O.
  // Each iteration is one event-loop turn, so the turn budget doubles as an
  // I/O-latency budget: a release cut lands CI and the release lane in the
  // same window on the shared runner, and one backed-up fs round-trip has
  // stretched past 500 turns (issue #203). 5000 covers ~500ms at observed
  // turn rates; the hrtime deadline — untouched by the fake clock — bounds
  // the wait in wall time if turns themselves are starved.
  const flushUntil = async (cond: () => boolean): Promise<void> => {
    const deadline = process.hrtime.bigint() + 3_000_000_000n; // 3s
    for (let i = 0; i < 5000 && !cond(); i++) {
      if (process.hrtime.bigint() > deadline) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };

  it("throttles mtime-only churn and keeps identity changes immediate", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { manager, registry, broadcast, sessionsRoot } = setup();
      const watcherEvents: Parameters<typeof Core.watchLineageDir>[1][] = [];
      watchLineageDirMock.mockImplementation((_dir, onEvent) => {
        watcherEvents.push(onEvent);
        return vi.fn();
      });
      const filePath = path.join(sessionsRoot, LINEAGE, FILE);
      const write = (title: string, mtimeMs: number): void => {
        fs.writeFileSync(
          filePath,
          `${JSON.stringify({ type: "title", title })}\n` +
            `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`,
        );
        fs.utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
      };
      write("Alpha", 1_000);
      await manager.hydrateAll();
      broadcast.mockClear();
      const fire = (): void =>
        watcherEvents[0]!({ kind: "session-file", filePath });

      // First adoption (session id + title) is immediate.
      fire();
      await flushUntil(() => broadcast.mock.calls.length === 1);
      expect(broadcast).toHaveBeenCalledTimes(1);

      // Pure mtime bumps arrive at turn rate but coalesce into one trailing call.
      write("Alpha", 2_000);
      fire();
      await flushUntil(
        () =>
          registry.sessions[0]!.cachedModified === new Date(2_000).toISOString(),
      );
      expect(broadcast).toHaveBeenCalledTimes(1);
      write("Alpha", 3_000);
      fire();
      await flushUntil(
        () =>
          registry.sessions[0]!.cachedModified === new Date(3_000).toISOString(),
      );
      expect(broadcast).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(3_000);
      expect(broadcast).toHaveBeenCalledTimes(2);
      // The registry converged even while broadcasts were throttled.
      expect(registry.sessions[0]!.cachedModified).toBe(
        new Date(3_000).toISOString(),
      );

      // A title rewrite is identity, not churn — it jumps the throttle.
      write("Beta", 4_000);
      fire();
      await flushUntil(() => broadcast.mock.calls.length === 3);
      expect(broadcast).toHaveBeenCalledTimes(3);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(broadcast).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it("adopts a descendant from an ancestor event and keeps the held leaf on replay", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { manager, registry, broadcast, sessionsRoot, registryFile } = setup({
        mode: "rpc-ui",
      });
      const watcherEvents: Parameters<typeof Core.watchLineageDir>[1][] = [];
      watchLineageDirMock.mockImplementation((_dir, onEvent) => {
        watcherEvents.push(onEvent);
        return vi.fn();
      });
      const lineage = path.join(sessionsRoot, LINEAGE);
      const fileA = path.join(lineage, "2026-12-13T17-21-50-960Z_aaaa.jsonl");
      const fileB = path.join(lineage, "2026-12-13T17-22-00-000Z_bbbb.jsonl");
      writeLineageSessionFile(fileA, "aaaa", null, "Ancestor", 1_000);
      writeLineageSessionFile(fileB, "bbbb", fileA, "Leaf", 2_000);
      registry.updateSession(TAB, { sessionId: "aaaa" });
      await manager.hydrateAll();
      broadcast.mockClear();

      watcherEvents[0]!({ kind: "session-file", filePath: fileA });
      await flushUntil(() => registry.sessions[0]!.sessionId === "bbbb");
      expect(registry.findSession(TAB)?.sessionId).toBe("bbbb");
      expect(diskSession(registryFile, TAB)?.sessionId).toBe("bbbb");
      expect(diskSession(registryFile, TAB)?.cachedTitle).toBe("Leaf");

      writeLineageSessionFile(fileB, "bbbb", fileA, "Leaf Refreshed", 5_000);
      watcherEvents[0]!({ kind: "session-file", filePath: fileA });
      await flushUntil(
        () => registry.sessions[0]!.cachedTitle === "Leaf Refreshed",
      );
      expect(registry.sessions[0]!.sessionId).toBe("bbbb");
      expect(diskSession(registryFile, TAB)?.sessionId).toBe("bbbb");
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);
});

describe("lineage leaf identity adoption (#1806)", () => {
  it("adopts session_info_update frames immediately", async () => {
    const hooks = identityHooks();
    const { manager, registry, sessionsRoot, registryFile } = setup({
      mode: "rpc-ui",
      artifacts: hooks.artifacts,
      planReviews: hooks.planReviews,
    });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    expect(liveSessionRecord(manager, TAB)?.sessionId).toBeNull();
    writeLineageSessionFile(
      path.join(sessionsRoot, LINEAGE, "2026-12-13T17-22-00-000Z_bbbb.jsonl"),
      "bbbb",
      null,
      "Materialized",
      1_000,
    );

    rpc.frame({ type: "session_info_update", sessionId: "bbbb" });

    expect(registry.findSession(TAB)?.sessionId).toBe("bbbb");
    expect(liveSessionRecord(manager, TAB)?.sessionId).toBe("bbbb");
    expect(diskSession(registryFile, TAB)?.sessionId).toBe("bbbb");
    expect(hooks.observeSource).toHaveBeenCalledTimes(1);
    expect(hooks.observeSource).toHaveBeenCalledWith({
      lineageDir: path.resolve(sessionsRoot, LINEAGE),
      runtimeKey: expect.any(String),
      sessionId: "bbbb",
    });
    expect(hooks.noteSessionId).toHaveBeenCalledTimes(1);
    expect(hooks.noteSessionId).toHaveBeenCalledWith(TAB, "bbbb");
  });

  it("adopts successful get_state responses immediately", async () => {
    const hooks = identityHooks();
    const { manager, registry, sessionsRoot, registryFile } = setup({
      mode: "rpc-ui",
      artifacts: hooks.artifacts,
      planReviews: hooks.planReviews,
    });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    writeLineageSessionFile(
      path.join(sessionsRoot, LINEAGE, "2026-12-13T17-23-00-000Z_cccc.jsonl"),
      "cccc",
      null,
      "Materialized",
      1_000,
    );

    rpc.frame({
      type: "response",
      id: "get-state-1",
      command: "get_state",
      success: true,
      data: { sessionId: "cccc" },
    });

    expect(registry.findSession(TAB)?.sessionId).toBe("cccc");
    expect(liveSessionRecord(manager, TAB)?.sessionId).toBe("cccc");
    expect(diskSession(registryFile, TAB)?.sessionId).toBe("cccc");
    expect(hooks.observeSource).toHaveBeenCalledTimes(1);
    expect(hooks.observeSource).toHaveBeenCalledWith({
      lineageDir: path.resolve(sessionsRoot, LINEAGE),
      runtimeKey: expect.any(String),
      sessionId: "cccc",
    });
    expect(hooks.noteSessionId).toHaveBeenCalledTimes(1);
    expect(hooks.noteSessionId).toHaveBeenCalledWith(TAB, "cccc");
  });

  it("resumes the lineage leaf when the registry id is stale", async () => {
    const { manager, registry, registryFile, sessionsRoot } = setup({ mode: "rpc-ui" });
    const lineage = path.join(sessionsRoot, LINEAGE);
    const fileA = path.join(lineage, "2026-12-13T17-21-50-960Z_aaaa.jsonl");
    const fileB = path.join(lineage, "2026-12-13T17-22-00-000Z_bbbb.jsonl");
    writeLineageSessionFile(fileA, "aaaa", null, "Ancestor", 2_000);
    writeLineageSessionFile(fileB, "bbbb", fileA, "Leaf", 1_000);
    registry.updateSession(TAB, { sessionId: "aaaa" });

    await resume(manager);

    const opts = RpcClientMock.mock.calls.at(-1)![0];
    expect(opts.resumeSessionId).toBe("bbbb");
    expect(registry.findSession(TAB)?.sessionId).toBe("bbbb");
    expect(registry.findSession(TAB)?.cachedTitle).toBe("Leaf");
    expect(diskSession(registryFile, TAB)?.sessionId).toBe("bbbb");
  });

  it("keeps late internal history replies off the broadcast after timeout", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    const request = manager.internalRpcRequest(TAB, { type: "get_messages" }, 0);
    const id = (rpc.send.mock.calls.at(-1)![0] as Core.RpcFrame).id;
    await expect(request).resolves.toBeNull();
    rpc.frame({ type: "response", command: "get_messages", id, success: true, data: { messages: ["secret"] } });
    expect(sent.some(({ args }) => (args[1] as Core.RpcFrame)?.id === id)).toBe(false);

    // Client-chosen IDs with the internal prefix are not swallowed.
    const clientId = "omp-ui-internal-client-chosen";
    rpc.frame({ type: "response", command: "prompt", id: clientId, success: true });
    expect(sent.some(({ args }) => (args[1] as Core.RpcFrame)?.id === clientId)).toBe(true);
  });

  it("admits guarded feedback only to the observed session and strips owner provenance", async () => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.frame({ type: "session_info_update", sessionId: "first" });
    const binding = { root: PROJECT, sessionId: "first", runtimeKey: manager.artifactRuntimeKey(TAB)! };
    expect(manager.reviewBindingCurrent(TAB, binding)).toBe(true);
    expect(registry.findSession(TAB)?.sessionId).toBeNull();
    const prompt = { type: "prompt", id: "feedback", message: "selected" };
    expect(manager.clientRpcSend(TAB, { ...prompt, reviewGuard: { binding, requireApproval: true } })).toBe(false);
    expect(sent.some(({ args }) => args[0] === TAB && (args[1] as Core.RpcFrame)?.id === prompt.id &&
      (args[1] as Core.RpcFrame).success === false)).toBe(true);
    const guarded = { ...prompt, reviewGuard: { binding, requireApproval: false } };
    expect(manager.clientRpcSend(TAB, guarded)).toBe(true);
    expect(rpc.send).toHaveBeenCalledWith(prompt);
    expect(manager.clientRpcSend(TAB, { ...guarded, reviewGuard: {
      binding: { ...binding, runtimeKey: "another-owner" }, requireApproval: false,
    } })).toBe(false);
    rpc.frame({ type: "session_switch", sessionId: "second" });
    expect(manager.reviewBindingCurrent(TAB, binding)).toBe(false);
    expect(manager.clientRpcSend(TAB, guarded)).toBe(false);
  });

  it("ignores unmaterialized get_state sessionId so relaunching a fresh session succeeds (#1915)", async () => {
    const hooks = identityHooks();
    const { manager, registry, sessionsRoot, registryFile } = setup({
      mode: "rpc-ui",
      artifacts: hooks.artifacts,
      planReviews: hooks.planReviews,
    });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    const callsBefore = RpcClientMock.mock.calls.length;

    // omp reports its planned sessionId/sessionFile in get_state before any
    // .jsonl is written to disk (lazy materialization on first prompt).
    rpc.frame({
      type: "response",
      id: "get-state-fresh",
      command: "get_state",
      success: true,
      data: {
        sessionId: "unwritten",
        sessionFile: path.join(sessionsRoot, LINEAGE, "2026-12-26T00-00-00-000Z_unwritten.jsonl"),
        messageCount: 0,
      },
    });

    expect(registry.findSession(TAB)?.sessionId).toBeNull();
    expect(liveSessionRecord(manager, TAB)?.sessionId).toBeNull();
    expect(diskSession(registryFile, TAB)?.sessionId).toBeNull();
    expect(hooks.observeSource).not.toHaveBeenCalled();
    expect(hooks.noteSessionId).not.toHaveBeenCalled();

    // Multiplayer Collaborate calls setSessionApprovalMode("write") -> relaunch.
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await expect(manager.setSessionApprovalMode(TAB, "write")).resolves.toBeUndefined();
    expect(RpcClientMock.mock.calls.length).toBe(callsBefore + 1);
    expect(RpcClientMock.mock.calls.at(-1)![0].resumeSessionId).toBeUndefined();
    expect(registry.findSession(TAB)?.approvalMode).toBe("write");
  });
});

describe("turn latch published state (issue #434)", () => {
  it("rebuilds the sidebar once per real turn edge, never for repeated frames", async () => {
    // Fake clock only, like the #187 throttle suite: the assertions are on
    // real broadcast counts, not sleeps.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { manager, broadcast } = setup({ mode: "rpc-ui" });
      await resume(manager);
      const rpc = rpcInstances.at(-1)!;
      broadcast.mockClear();

      rpc.frame({ type: "agent_start" });
      // The observer sees the frame before any renderer does (deliverFrame
      // order), so the latch is already set for the rebuild it schedules.
      expect(manager.isTurnRunning(TAB)).toBe(true);
      // Past the throttle window since any churn: the edge rebuilds at once.
      expect(broadcast).toHaveBeenCalledTimes(1);

      // OMP 18 can repeat agent_start inside one turn; the deduped edge must
      // not become a broadcast storm.
      rpc.frame({ type: "agent_start" });
      expect(broadcast).toHaveBeenCalledTimes(1);

      rpc.frame({ type: "agent_end" });
      expect(manager.isTurnRunning(TAB)).toBe(false);
      // Same instant on the fake clock: the end rides the trailing throttle.
      expect(broadcast).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(broadcast).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("human-answer published state (issue #436)", () => {
  const dialogFrame = (id: string, method = "confirm"): Record<string, unknown> => ({
    type: "extension_ui_request",
    id,
    method,
    title: "Allow the tool?",
  });
  const answer = (id: string): Record<string, unknown> => ({
    type: "extension_ui_response",
    id,
    value: true,
  });

  it("raises on a blocking dialog frame and drops on the answer, rebuilding once each", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    broadcast.mockClear();

    rpc.frame(dialogFrame("c1"));
    // No gate involved: the dialog-gate component alone raises the level, so
    // the manager's own throttled patch is the one rebuild (fresh manager:
    // past the window, so it lands immediately).
    expect(manager.pendingAnswer(TAB)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    manager.rpcSend(TAB, answer("c1"));
    expect(manager.pendingAnswer(TAB)).toBe(false);
    // Within a second of the raise edge: the fall rides the trailing throttle
    // (WATCHER_BROADCAST_MS is now 3 s).
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(2), {
      timeout: 6_000,
    });
  });

  it("does not re-edge while a dialog is already open", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;
    broadcast.mockClear();

    rpc.frame(dialogFrame("q1", "select"));
    expect(manager.pendingAnswer(TAB)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    // A second dialog on an already-awaiting tab: true on true is no edge.
    rpc.frame(dialogFrame("q2", "select"));
    expect(broadcast).toHaveBeenCalledTimes(1);

    // Answering only q2 leaves q1 pending: the level holds, no broadcast.
    manager.rpcSend(TAB, answer("q2"));
    expect(manager.pendingAnswer(TAB)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    manager.rpcSend(TAB, answer("q1"));
    expect(manager.pendingAnswer(TAB)).toBe(false);
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(2), {
      timeout: 6_000,
    });
  });

  it("keeps one broadcast per plan proposal and per answer", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    await resume(manager);
    broadcast.mockClear();

    // The markdown sentinel select raises the gate only: the dialog tracker
    // excludes plan-review frames (#555). The gate component changed, so
    // publishAnswerEdge stands down: the PlanGateTracker's direct broadcast
    // is the only rebuild.
    rpcInstances.at(-1)!.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: "/l/auth-plan.md",
      })}`,
    });
    expect(manager.pendingAnswer(TAB)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    manager.rpcSend(TAB, {
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_EXECUTE,
    });
    // The settle drops both components together: the gate component changed,
    // so again the tracker's direct broadcast alone rebuilds.
    expect(manager.pendingAnswer(TAB)).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it("reports dialog transitions to the swarm hook with hasDialog and clears on answer", async () => {
    const onHumanAnswerPending = vi.fn();
    const onHumanAnswerCleared = vi.fn();
    const { manager } = setup({
      mode: "rpc-ui",
      swarm: { onHumanAnswerPending, onHumanAnswerCleared },
    });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;

    // Plan proposal raises pendingAnswer through the gate only (no dialog).
    rpc.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: "/l/auth-plan.md",
      })}`,
    });
    expect(onHumanAnswerPending).toHaveBeenCalledTimes(1);
    expect(onHumanAnswerPending).toHaveBeenLastCalledWith(TAB, false);

    // A blocking dialog on the already-awaiting tab re-edges with hasDialog true.
    rpc.frame(dialogFrame("c1"));
    expect(onHumanAnswerPending).toHaveBeenCalledTimes(2);
    expect(onHumanAnswerPending).toHaveBeenLastCalledWith(TAB, true);

    // Second dialog while one is open: dialog state unchanged, no re-edge.
    rpc.frame(dialogFrame("c2"));
    expect(onHumanAnswerPending).toHaveBeenCalledTimes(2);

    manager.rpcSend(TAB, answer("c1"));
    manager.rpcSend(TAB, answer("c2"));
    manager.rpcSend(TAB, { type: "extension_ui_response", id: "p1", value: Core.PLAN_EXECUTE });
    expect(manager.pendingAnswer(TAB)).toBe(false);
    expect(onHumanAnswerCleared).toHaveBeenCalledTimes(1);
    expect(onHumanAnswerCleared).toHaveBeenCalledWith(TAB);

    // A fresh dialog after the answer re-edges pending.
    rpc.frame(dialogFrame("c3"));
    expect(onHumanAnswerPending).toHaveBeenLastCalledWith(TAB, true);
    manager.rpcSend(TAB, answer("c3"));
    expect(onHumanAnswerCleared).toHaveBeenCalledTimes(2);
  });

  it("keeps the preflight hold unpublished and the gate published", async () => {
    let resolveVerify!: (r: Core.PlanRenderResult) => void;
    const planVerify = vi.fn<
      (html: string, themeId: string, signal: AbortSignal) => Promise<Core.PlanRenderResult>
    >(() => new Promise<Core.PlanRenderResult>((res) => (resolveVerify = res)));
    const { manager, broadcast, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resume(manager);
    broadcast.mockClear();
    const abs = path.join(sessionsRoot, LINEAGE, "auth-plan.html");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "<!doctype html>\n<html><body><p>plan</p></body></html>", "utf8");

    rpcInstances.at(-1)!.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.html",
        planAbsPath: abs,
      })}`,
    });
    await vi.waitFor(() => expect(planVerify).toHaveBeenCalledTimes(1));
    // Mid-validation: the hold guards the tab but publishes no human-answer
    // state, and the claimed frame never reaches the fan-out — no rebuild.
    expect(manager.pendingAnswer(TAB)).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();

    resolveVerify({ status: "passed", diagnostics: [] });
    await vi.waitFor(() => expect(manager.pendingAnswer(TAB)).toBe(true));
    // Delivered through deliverFrame, the gate component raises with the
    // frame: the tracker's direct broadcast is the only rebuild.
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1), {
      timeout: 3_000,
    });
  });

  it("clears the level when the process exits", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    await resume(manager);
    broadcast.mockClear();

    rpcInstances.at(-1)!.frame(dialogFrame("c1"));
    expect(manager.pendingAnswer(TAB)).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);

    rpcInstances.at(-1)!.exit(0);
    // onExit clears the open dialogs through the observers; handleExit's own
    // direct broadcast is the only rebuild — no extra edge patch.
    expect(manager.pendingAnswer(TAB)).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it("owns the open-dialog list for the summary (#555)", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const rpc = rpcInstances.at(-1)!;

    rpc.frame(dialogFrame("q1", "select"));
    rpc.frame(dialogFrame("q2", "input"));
    expect(manager.pendingDialogs(TAB).map((f) => f.id)).toEqual(["q1", "q2"]);

    // A sibling client's answer settles the frame in main, not just locally.
    manager.rpcSend(TAB, answer("q1"));
    expect(manager.pendingDialogs(TAB).map((f) => f.id)).toEqual(["q2"]);
    expect(manager.pendingAnswer(TAB)).toBe(true);

    manager.rpcSend(TAB, answer("q2"));
    expect(manager.pendingDialogs(TAB)).toEqual([]);
    expect(manager.pendingAnswer(TAB)).toBe(false);

    // The plan-review select is owned by its gate, never the dialog list.
    rpc.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: "/l/auth-plan.md",
      })}`,
    });
    expect(manager.pendingDialogs(TAB)).toEqual([]);
    expect(manager.pendingAnswer(TAB)).toBe(true);
  });

  it("reports no dialogs for a session with no live process", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    rpcInstances.at(-1)!.frame(dialogFrame("q1", "select"));
    rpcInstances.at(-1)!.exit(0);
    expect(manager.pendingDialogs(TAB)).toEqual([]);
  });

  it("enforces secret request eligibility, exact secret preservation, and settle/delete/revoke/killAll lifecycle wipes (ADR-0105)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });
    const tabId = registry.sessions.at(-1)!.tabId;

    // Setting off by default => ineligible.
    expect(manager.secretRequestEligibility(tabId)).toContain("disabled");
    registry.setSetting("secretAgentAccess", true);
    expect(manager.secretRequestEligibility(tabId)).toBeNull();

    // Private interactive session is allowed.
    registry.updateSession(tabId, { private: true });
    expect(manager.secretRequestEligibility(tabId)).toBeNull();
    registry.updateSession(tabId, { private: false });

    // Plan mode is refused.
    registry.updateSession(tabId, { agentMode: "plan" });
    expect(manager.secretRequestEligibility(tabId)).toContain("Plan mode");
    registry.updateSession(tabId, { agentMode: "build" });

    // Outside senders (webhook/mcp/routine), agent-dispatched fleet children, and swarm workers are refused.
    for (const kind of ["webhook", "mcp", "routine", "agent"] as const) {
      registry.updateSession(tabId, {
        fleet: {
          dispatchId: "d1",
          batchId: "b1",
          requestedBy: { instanceId: "i1", label: "x", kind, sourceTabId: null },
          dispatchedAt: "2026-12-02T00:00:00.000Z",
        },
      });
      expect(manager.secretRequestEligibility(tabId), kind).not.toBeNull();
    }
    for (const role of ["worker", "verifier"] as const) {
      registry.updateSession(tabId, { fleet: null, swarm: { swarmId: "sw1", handle: `${role}-1`, role, group: null, coordinatorTabId: "coord-1" } });
      expect(manager.secretRequestEligibility(tabId), role).toContain("swarm worker");
    }
    registry.updateSession(tabId, { swarm: null });
    expect(manager.secretRequestEligibility(tabId)).toBeNull();

    // Exact secret bytes (including surrounding spaces) ride through answerSecretRequestNew.
    const prompt: Core.SecretRequestPrompt = {
      promptId: "sr-1",
      kind: "exec",
      name: "deploy-key",
      reason: "deploy",
      held: false,
      alwaysUse: false,
      pinnedOrigin: null,
      argv: ["my-cli", "push"],
      cwd: "/proj",
      deliver: { kind: "stdin", appendNewline: true },
      persistsWarning: null,
      requestedAt: "2026-12-02T00:00:00.000Z",
    };
    const open = manager.secretRequests.request(tabId, prompt, new AbortController().signal);
    expect(manager.pendingAnswer(tabId)).toBe(true);
    expect(manager.answerSecretRequestNew(tabId, "sr-1", "", false)).toEqual({
      ok: false,
      reason: "enter a secret value to allow",
    });
    // Held-only allow is refused when held === false.
    expect(manager.answerSecretRequestHeld(tabId, "sr-1", "allow").ok).toBe(false);
    expect(manager.answerSecretRequestNew(tabId, "sr-1", "  exact-pass  ", true)).toEqual({ ok: true });
    expect(await open).toEqual({ kind: "allow-new", secret: "  exact-pass  ", keep: true });
    expect(manager.pendingAnswer(tabId)).toBe(false);
    // Duplicate/stale answer fails safely.
    expect(manager.answerSecretRequestNew(tabId, "sr-1", "x", false)).toEqual({
      ok: false,
      reason: "this request is no longer pending",
    });

    // Held secret survives idle hibernation + resume, and revoking cancels open held-reuse cards.
    const buf = Buffer.from("held-value-xyz");
    manager.secretStore.set(tabId, "deploy-key", buf);
    const heldPrompt: Core.SecretRequestPrompt = { ...prompt, promptId: "sr-2", held: true };
    const openHeld = manager.secretRequests.request(tabId, heldPrompt, new AbortController().signal);
    expect(manager.revokeSessionSecret(tabId, "deploy-key")).toEqual({ ok: true });
    expect(await openHeld).toBe("cancelled");
    expect(buf.every((b) => b === 0)).toBe(true);

    // Settle wipes held secrets and clearing settledAtMs (unsettle) never restores them.
    const settleBuf = Buffer.from("settle-wipe-secret");
    manager.secretStore.set(tabId, "settle-key", settleBuf);
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    expect(await manager.settleSession(tabId)).toBe(true);
    expect(settleBuf.every((b) => b === 0)).toBe(true);
    expect(manager.secretStore.summaries(tabId)).toEqual([]);
    registry.updateSession(tabId, { settledAtMs: null });
    expect(manager.secretStore.summaries(tabId)).toEqual([]);

    // killAll wipes every remaining buffer across tabs.
    const quitBuf = Buffer.from("quit-wipe-secret");
    manager.secretStore.set(tabId, "quit-key", quitBuf);
    manager.killAll();
    expect(quitBuf.every((b) => b === 0)).toBe(true);
  });
});

describe("plan-review gate (issue #215)", () => {
  const proposalFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
      title: "add auth",
      planFilePath: "local://auth-plan.md",
      planAbsPath: "/l/auth-plan.md",
    })}`,
  });

  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  it("records a proposal as its frame passes through, and broadcasts it", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    broadcast.mockClear();

    rpcInstances[0]!.frame(proposalFrame("p1"));

    expect(manager.planGate(TAB)).toEqual({
      pending: {
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: "/l/auth-plan.md",
        frameId: "p1",
        proposedAt: expect.any(String),
      },
      settle: null,
    });
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it("leaves the gate untouched for ordinary extension dialogs", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);

    rpcInstances[0]!.frame({
      type: "extension_ui_request",
      id: "q1",
      method: "select",
      title: "Pick an option",
    });

    expect(manager.planGate(TAB)).toBeUndefined();
  });

  it("settles the gate when its own answer comes back, still forwarding the verdict", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    rpcInstances[0]!.frame(proposalFrame("p1"));

    manager.rpcSend(TAB, {
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_EXECUTE,
    });

    expect(manager.planGate(TAB)).toEqual({
      pending: null,
      settle: { frameId: "p1", verdict: "executed" },
    });
    expect(rpcInstances[0]!.send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_EXECUTE,
    });
  });

  it("ignores an answer whose id matches no pending gate", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    rpcInstances[0]!.frame(proposalFrame("p1"));
    const before = manager.planGate(TAB);

    manager.rpcSend(TAB, {
      type: "extension_ui_response",
      id: "other",
      value: Core.PLAN_EXECUTE,
    });

    expect(manager.planGate(TAB)).toEqual(before);
  });

  it("drops the gate when the process exits", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    rpcInstances[0]!.frame(proposalFrame("p1"));

    rpcInstances[0]!.exit(0);

    expect(manager.planGate(TAB)).toBeUndefined();
  });
});

describe("html plan preflight (issue #312 follow-up)", () => {
  const htmlText = "<!doctype html>\n<html><body><p>plan</p></body></html>";
  const hashOf = (text: string): string =>
    createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

  /** Writes the artifact into the harness's real lineage dir; returns its path. */
  const planFile = (sessionsRoot: string, text = htmlText): string => {
    const abs = path.join(sessionsRoot, LINEAGE, "auth-plan.html");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text, "utf8");
    return abs;
  };

  const planFrame = (id: string, absPath: string): Record<string, unknown> => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
      title: "add auth",
      planFilePath: "local://auth-plan.html",
      planAbsPath: absPath,
    })}`,
  });

  const passedVerify = (): Mock =>
    vi.fn(async () => ({ status: "passed" as const, diagnostics: [] }));

  /** The machine reply the child received for a held proposal, parsed. */
  const preflightReply = (id: string) => {
    const call = rpcInstances[0]!.send.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find(
        (f) =>
          f.type === "extension_ui_response" &&
          f.id === id &&
          typeof f.value === "string" &&
          f.value.startsWith(Core.PLAN_PREFLIGHT_RESULT_PREFIX),
      );
    expect(call, `no preflight reply was sent for ${id}`).toBeDefined();
    return Core.parsePlanPreflightReply(call!.value as string)?.result;
  };

  it("holds an html proposal: no client sees it until verification concludes", async () => {
    let resolveVerify!: (r: Core.PlanRenderResult) => void;
    const planVerify = vi.fn<
      (html: string, themeId: string, signal: AbortSignal) => Promise<Core.PlanRenderResult>
    >(() => new Promise<Core.PlanRenderResult>((res) => (resolveVerify = res)));
    const { manager, broadcast, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    broadcast.mockClear();
    const abs = planFile(sessionsRoot);

    rpcInstances[0]!.frame(planFrame("p1", abs));

    // Claimed at the frame edge: the gate is not pending, nothing broadcast,
    // and the verifier is reading the artifact main owns.
    await vi.waitFor(() => expect(planVerify).toHaveBeenCalledTimes(1));
    expect(planVerify.mock.calls[0]![0]).toBe(htmlText);
    expect(manager.planGate(TAB)?.pending ?? null).toBeNull();
    expect(broadcast).not.toHaveBeenCalled();

    resolveVerify({ status: "passed", diagnostics: [] });
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    expect(broadcast).toHaveBeenCalledTimes(1);
    // Presented exactly once, enriched with main's own hash of the bytes.
    expect(manager.planGate(TAB)!.pending!.sourceHash).toBe(hashOf(htmlText));
  });

  it("fails a source-defective proposal back to the child, never to a client", async () => {
    const planVerify = vi.fn(async () => ({
      status: "failed" as const,
      diagnostics: [
        {
          code: "CODE_MARKUP" as const,
          stage: "source" as const,
          repair: "source" as const,
          severity: "error" as const,
          message: "a code block holds raw element markup",
        },
      ],
    }));
    const { manager, broadcast, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    broadcast.mockClear();

    rpcInstances[0]!.frame(planFrame("p1", planFile(sessionsRoot)));

    await vi.waitFor(() => expect(preflightReply("p1")?.status).toBe("failed"));
    expect(preflightReply("p1")!.diagnostics[0]!.code).toBe("CODE_MARKUP");
    expect(manager.planGate(TAB)?.pending ?? null).toBeNull();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("treats an inconclusive verification as neither presentation nor failure", async () => {
    const planVerify = vi.fn(async () => ({
      status: "unavailable" as const,
      diagnostics: [
        {
          code: "VERIFIER_TIMEOUT" as const,
          stage: "service" as const,
          repair: "application" as const,
          severity: "error" as const,
          message: "the verifier did not conclude within its deadline",
        },
      ],
    }));
    const { manager, broadcast, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    broadcast.mockClear();

    rpcInstances[0]!.frame(planFrame("p1", planFile(sessionsRoot)));

    await vi.waitFor(() => expect(preflightReply("p1")?.status).toBe("unavailable"));
    expect(manager.planGate(TAB)?.pending ?? null).toBeNull();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("fails closed when the artifact cannot be read — the verifier never runs", async () => {
    const planVerify = passedVerify();
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    const abs = path.join(sessionsRoot, LINEAGE, "auth-plan.html"); // never written

    rpcInstances[0]!.frame(planFrame("p1", abs));

    await vi.waitFor(() => expect(preflightReply("p1")?.status).toBe("failed"));
    const diagnostic = preflightReply("p1")!.diagnostics[0]!;
    expect(diagnostic.code).toBe("PLAN_READ_FAILED");
    expect(diagnostic.repair).toBe("source");
    expect(planVerify).not.toHaveBeenCalled();
  });

  it("refuses a second concurrent proposal instead of replacing the held one", async () => {
    let resolveVerify!: (r: Core.PlanRenderResult) => void;
    const planVerify = vi.fn(
      () => new Promise<Core.PlanRenderResult>((res) => (resolveVerify = res)),
    );
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);

    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() => expect(planVerify).toHaveBeenCalledTimes(1));
    rpcInstances[0]!.frame(planFrame("p2", abs));

    await vi.waitFor(() => expect(preflightReply("p2")?.status).toBe("unavailable"));
    expect(preflightReply("p2")!.diagnostics[0]!.code).toBe("VERIFIER_UNAVAILABLE");

    // p1 still owns the hold and presents when it concludes; p2 is already answered.
    resolveVerify({ status: "passed", diagnostics: [] });
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
  });

  it("serves the pending gate's artifact from the validated snapshot", async () => {
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify: passedVerify() });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);

    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    expect(manager.planSnapshotFor(TAB, abs)).toMatchObject({
      text: htmlText,
      sourceHash: hashOf(htmlText),
    });

    // Presentation reads what validation read, never freshly changed bytes.
    fs.writeFileSync(abs, htmlText + "<!-- later -->", "utf8");
    expect(manager.planSnapshotFor(TAB, abs)).toMatchObject({ text: htmlText });
  });

  it("acknowledges execute only for the exact validated bytes", async () => {
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify: passedVerify() });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);
    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    rpcInstances[0]!.send.mockClear();

    await expect(
      manager.answerPlanReview(TAB, "p1", "execute", hashOf(htmlText) + "0"),
    ).resolves.toEqual({ status: "rejected", reason: "stale" });
    expect(rpcInstances[0]!.send).not.toHaveBeenCalled();

    await expect(
      manager.answerPlanReview(TAB, "p1", "execute", hashOf(htmlText)),
    ).resolves.toEqual({ status: "accepted" });
    expect(rpcInstances[0]!.send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_EXECUTE,
    });
    expect(manager.planGate(TAB)).toEqual({
      pending: null,
      settle: { frameId: "p1", verdict: "executed" },
    });
  });

  it("invalidates the gate when the artifact changed under review", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", planVerify: passedVerify() });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);
    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    const hash = hashOf(htmlText);
    fs.writeFileSync(abs, htmlText + "<!-- edited after review -->", "utf8");

    await expect(manager.answerPlanReview(TAB, "p1", "execute", hash)).resolves.toEqual({
      status: "rejected",
      reason: "source-changed",
    });

    // No implementation prompt starts; the child hears SOURCE_CHANGED; the
    // clients see the gate invalidated, not answered.
    expect(
      rpcInstances[0]!.send.mock.calls.some(
        (c) => (c[0] as Record<string, unknown>).value === Core.PLAN_EXECUTE,
      ),
    ).toBe(false);
    expect(preflightReply("p1")!.diagnostics[0]!.code).toBe("SOURCE_CHANGED");
    expect(manager.planGate(TAB)).toEqual({
      pending: null,
      settle: { frameId: "p1", verdict: "invalidated" },
    });
    // ADR-0033: the persisted row settles too — invalidated is not a verdict
    // the user gave, so the pane must not keep offering it as pending.
    expect(
      registry.sessions.find((s) => s.tabId === TAB)!.proposedPlans,
    ).toEqual([{ key: "local://auth-plan.html", title: "add auth", status: "invalidated" }]);
  });

  it("lets refine answer without re-reading disk bytes", async () => {
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify: passedVerify() });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);
    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    const hash = hashOf(htmlText);
    fs.writeFileSync(abs, htmlText + "<!-- edited -->", "utf8");

    await expect(manager.answerPlanReview(TAB, "p1", "refine", hash)).resolves.toEqual({
      status: "accepted",
    });
    expect(
      rpcInstances[0]!.send.mock.calls.some(
        (c) =>
          typeof (c[0] as Record<string, unknown>).value === "string" &&
          ((c[0] as Record<string, unknown>).value as string).startsWith(
            Core.PLAN_PREFLIGHT_RESULT_PREFIX,
          ),
      ),
    ).toBe(false);
    expect(manager.planGate(TAB)).toEqual({
      pending: null,
      settle: { frameId: "p1", verdict: "refined" },
    });
  });

  it("lets dismiss answer without re-reading disk bytes", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", planVerify: passedVerify() });
    await resumeRpc(manager);
    const abs = planFile(sessionsRoot);
    rpcInstances[0]!.frame(planFrame("p1", abs));
    await vi.waitFor(() =>
      expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1"),
    );
    const hash = hashOf(htmlText);
    fs.writeFileSync(abs, htmlText + "<!-- edited -->", "utf8");

    // Dismiss needs the gate identity but NOT unchanged disk bytes: changed
    // on-disk bytes still answer accepted, like refine.
    await expect(manager.answerPlanReview(TAB, "p1", "dismiss", hash)).resolves.toEqual({
      status: "accepted",
    });
    expect(rpcInstances[0]!.send).toHaveBeenCalledWith({
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_DISMISS,
    });
    expect(manager.planGate(TAB)).toEqual({
      pending: null,
      settle: { frameId: "p1", verdict: "dismissed" },
    });
    expect(
      registry.sessions.find((s) => s.tabId === TAB)!.proposedPlans,
    ).toEqual([{ key: "local://auth-plan.html", title: "add auth", status: "dismissed" }]);
  });

  it("never runs the verifier for a markdown proposal", async () => {
    const planVerify = passedVerify();
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui", planVerify });
    await resumeRpc(manager);
    fs.mkdirSync(path.join(sessionsRoot, LINEAGE), { recursive: true });
    const abs = path.join(sessionsRoot, LINEAGE, "auth-plan.md");
    fs.writeFileSync(abs, "# add auth\n", "utf8");

    rpcInstances[0]!.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: abs,
      })}`,
    });

    // Markdown keeps the direct path: pending synchronously, verifier untouched.
    expect(manager.planGate(TAB)?.pending?.frameId).toBe("p1");
    expect(planVerify).not.toHaveBeenCalled();

    await expect(
      manager.answerPlanReview(TAB, "p1", "execute", null),
    ).resolves.toEqual({ status: "accepted" });
    expect(planVerify).not.toHaveBeenCalled();
  });
});

describe("OS attention hooks (issue #271)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  const attention = (): Attention =>
    ({
      turnStarted: vi.fn(),
      turnEnded: vi.fn(),
      planProposed: vi.fn(),
      planSettled: vi.fn(),
      projectRequested: vi.fn(),
      projectRequestSettled: vi.fn(),
      secretRequested: vi.fn(),
      secretRequestSettled: vi.fn(),
      viewedChanged: vi.fn(),
      sessionExit: vi.fn(),
    }) as Attention;

  it("legacy agent_end announces turn completion", async () => {
    const att = attention();
    const { manager } = setup({ mode: "rpc-ui", attention: att });
    await resumeRpc(manager);

    rpcInstances[0]!.frame({ type: "agent_start" });
    expect(att.turnStarted).toHaveBeenCalledWith(TAB);
    expect(att.turnEnded).not.toHaveBeenCalled();

    rpcInstances[0]!.frame({ type: "agent_end" });
    expect(att.turnEnded).toHaveBeenCalledTimes(1);
    expect(att.turnEnded).toHaveBeenCalledWith(TAB);
  });

  it("repeated starts converge at one authoritative end", async () => {
    const att = attention();
    const { manager } = setup({ mode: "rpc-ui", attention: att });
    await resumeRpc(manager);

    rpcInstances[0]!.frame({ type: "agent_start" });
    rpcInstances[0]!.frame({ type: "agent_start" });
    rpcInstances[0]!.frame({ type: "agent_end", isTerminal: true });

    expect(att.turnEnded).toHaveBeenCalledTimes(1);
    expect(att.turnEnded).toHaveBeenCalledWith(TAB);
  });

  it("a nonterminal end clears running state without announcing completion", async () => {
    vi.useFakeTimers();
    try {
      const att = attention();
      const { manager } = setup({ mode: "rpc-ui", attention: att });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({ type: "agent_end", isTerminal: false });
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(att.turnEnded).not.toHaveBeenCalled();
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      expect(manager.isStreamStalled(TAB)).toBe(false);

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "agent_end" });
      expect(att.turnEnded).toHaveBeenCalledTimes(1);
      expect(att.turnEnded).toHaveBeenCalledWith(TAB);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires onTurnEnded only on terminal agent_end, never on non-terminal pauses or process teardown", async () => {
    const onTurnEnded = vi.fn();
    const { manager } = setup({ mode: "rpc-ui", onTurnEnded });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;

    // Non-terminal loop pause must not fire onTurnEnded.
    rpc.frame({ type: "agent_start" });
    rpc.frame({ type: "agent_end", isTerminal: false });
    expect(onTurnEnded).not.toHaveBeenCalled();

    // Terminal end fires onTurnEnded once with the tabId.
    rpc.frame({ type: "agent_end", isTerminal: true });
    expect(onTurnEnded).toHaveBeenCalledTimes(1);
    expect(onTurnEnded).toHaveBeenCalledWith(TAB);

    // Duplicate end while already idle does not re-fire.
    rpc.frame({ type: "agent_end" });
    expect(onTurnEnded).toHaveBeenCalledTimes(1);

    // Process teardown mid-turn calls turns.clear() silently and must not fire onTurnEnded.
    rpc.frame({ type: "agent_start" });
    rpc.exit(0);
    expect(onTurnEnded).toHaveBeenCalledTimes(1);
  });

  it("planProposed on a proposal, turn end suppressed while the gate awaits, planSettled on the verdict", async () => {
    const att = attention();
    const { manager } = setup({ mode: "rpc-ui", attention: att });
    await resumeRpc(manager);

    rpcInstances[0]!.frame({ type: "agent_start" });
    rpcInstances[0]!.frame({
      type: "extension_ui_request",
      id: "p1",
      method: "select",
      title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
        title: "add auth",
        planFilePath: "local://auth-plan.md",
        planAbsPath: "/l/auth-plan.md",
      })}`,
    });
    expect(att.planProposed).toHaveBeenCalledWith(TAB, "add auth");

    // The turn ends with the gate pending: the plan owns the attention.
    rpcInstances[0]!.frame({ type: "agent_end" });
    expect(att.turnEnded).not.toHaveBeenCalled();

    // The verdict settles the gate; the next idle crossing announces again.
    manager.rpcSend(TAB, {
      type: "extension_ui_response",
      id: "p1",
      value: Core.PLAN_EXECUTE,
    });
    expect(att.planSettled).toHaveBeenCalledWith(TAB);
    rpcInstances[0]!.frame({ type: "agent_start" });
    rpcInstances[0]!.frame({ type: "agent_end" });
    expect(att.turnEnded).toHaveBeenCalledTimes(1);
  });

  it("isViewedInDesktop counts only the desktop client's fresh report", () => {
    const { manager } = setup();

    // A remote renderer's viewed report never claims the desktop.
    manager.setViewedTab("phone", TAB);
    expect(manager.isViewedInDesktop(TAB)).toBe(false);

    manager.noteDesktopClientId("desktop");
    manager.setViewedTab("desktop", TAB);
    expect(manager.isViewedInDesktop(TAB)).toBe(true);

    manager.setViewedTab("desktop", "other");
    expect(manager.isViewedInDesktop(TAB)).toBe(false);
  });

  it("a stale desktop viewed report stops counting", () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup();
      manager.noteDesktopClientId("desktop");
      manager.setViewedTab("desktop", TAB);
      expect(manager.isViewedInDesktop(TAB)).toBe(true);

      vi.advanceTimersByTime(15 * 60_000 + 1);
      manager.setViewedTab("phone", "other");
      expect(manager.isViewedInDesktop(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sessionExit on process exit, once per real death across a relaunch", async () => {
    const att = attention();
    const { manager } = setup({ mode: "rpc-ui", attention: att });
    await resumeRpc(manager);
    const predecessor = rpcInstances[0]!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));

    await manager.restart(TAB);
    expect(att.sessionExit).toHaveBeenCalledTimes(1);
    expect(att.sessionExit).toHaveBeenCalledWith(TAB);
    expect(manager.isLive(TAB)).toBe(true);

    rpcInstances[1]!.exit(0);
    expect(att.sessionExit).toHaveBeenCalledTimes(2);
  });

  it("sessionExit on pty exit", async () => {
    const att = attention();
    const { manager } = setup({ attention: att });
    await resume(manager);

    fakePtys[0]!.exit(0);
    expect(att.sessionExit).toHaveBeenCalledTimes(1);
    expect(att.sessionExit).toHaveBeenCalledWith(TAB);
  });
});

describe("worktree sessions (issue #224)", { timeout: 30_000 }, () => {
  const worktreesRoot = (): string => path.join(base, "worktrees");

  it("spawns a worktree session in its own checkout and persists it on the record", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-spawn";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    // base is the project's current branch at spawn time (issue #272; SHA when detached).
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    expect(fs.existsSync(worktreePath)).toBe(true);
    const call = spawnCalls[spawnCalls.length - 1]!;
    expect(call.id).toBe(tabId);
    expect(call.cwd).toBe(worktreePath);
  });

  it("rolls back a spawned child, record, watcher, and minted checkout when publication fails", async () => {
    const { manager, registry, broadcast } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-spawn-rollback";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const publicationFailure = new Error("state publication failed");
    nextPtyDiesOn = "default";
    broadcast.mockRejectedValueOnce(publicationFailure);

    await expect(
      manager.spawn({ origin: "new", projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  }),
    ).rejects.toBe(publicationFailure);

    expect(fakePtys.at(-1)?.signals).toEqual(["default"]);
    expect(registry.sessions.some((record) => record.worktree?.path === worktreePath)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect((await execFileP("git", ["branch", "--list", branch], { cwd: project })).stdout.trim()).toBe("");
    expect(watcherDisposes.at(-1)).toHaveBeenCalledTimes(1);
  });

  it("retains the record and minted checkout when record rollback cannot persist", async () => {
    const { manager, registry, broadcast } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-spawn-rollback-record-failure";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const publicationFailure = new Error("state publication failed");
    const removalFailure = new Error("registry write failed");
    nextPtyDiesOn = "default";
    broadcast.mockRejectedValueOnce(publicationFailure);
    const removeSession = vi.spyOn(registry, "removeSession").mockImplementationOnce(() => {
      throw removalFailure;
    });

    const error = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).cause).toBe(publicationFailure);
    expect((error as Error).message).toContain(
      "remove spawned session record: registry write failed",
    );
    expect(registry.sessions.some((record) => record.worktree?.path === worktreePath)).toBe(true);
    expect(fs.existsSync(worktreePath)).toBe(true);
    removeSession.mockRestore();
  });

  it("never reclaims a reused checkout during spawn rollback", async () => {
    const { manager, registry, broadcast } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-spawn-rollback-reuse";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const baseRef = await Core.addWorktree(project, worktreePath, branch, null);
    nextPtyDiesOn = "default";
    broadcast.mockRejectedValueOnce(new Error("state publication failed"));

    await expect(
      manager.spawn({ origin: "new", projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24, worktree: { reuse: { path: worktreePath, branch, base: baseRef } },  }),
    ).rejects.toThrow("state publication failed");

    expect(registry.sessions.some((record) => record.worktree?.path === worktreePath)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(true);
    expect((await execFileP("git", ["branch", "--list", branch], { cwd: project })).stdout).toContain(branch);
  });

  it("links the project's .omp into the checkout, so project MCP config reaches the session (issue #325)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(project, ".omp", "mcp.json"),
      JSON.stringify({ mcpServers: { ctx: { command: "ctx-bin" } } }),
    );
    const branch = "omp-ui/wt-omp-link";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });

    // omp resolves project scope from its cwd, and that cwd is the checkout —
    // which lives outside the project and carries no `.omp/` of its own.
    expect(spawnCalls[spawnCalls.length - 1]!.cwd).toBe(worktreePath);
    expect(fs.lstatSync(path.join(worktreePath, ".omp")).isSymbolicLink()).toBe(true);
    const isolated = {
      HOME: base,
      XDG_CONFIG_HOME: base,
      PI_CODING_AGENT_DIR: path.join(base, "agent"),
    };
    const { servers } = await Core.resolveMcpServers(worktreePath, isolated);
    expect(servers).toEqual([
      expect.objectContaining({
        name: "ctx",
        scope: "project",
        source: "native",
        sourcePath: path.join(worktreePath, ".omp", "mcp.json"),
        state: "enabled",
      }),
    ]);
  });

  it("records the detached HEAD commit as base when the project is detached (issue #272)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    await execFileP("git", ["checkout", "-q", "--detach"], { cwd: project });
    registry.addProject(project);
    const branch = "omp-ui/wt-detached";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });

    // No current branch to record: the detached commit itself is the base.
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: await headSha(project) });
    expect(fs.existsSync(worktreePath)).toBe(true);
  });

  it("persists an explicit baseRef verbatim on the record (issue #259)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    // A named ref distinct from HEAD; the record carries the ref, not its SHA.
    await execFileP("git", ["branch", "cut-point"], { cwd: project });
    const branch = "omp-ui/wt-baseref";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: "cut-point", baseBranch: null } },  });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "cut-point" });
    expect(fs.existsSync(worktreePath)).toBe(true);
  });

  it("creates the new base branch and records it when minting a worktree (issue #405)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/TECH-123/wt-newbase";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: "main", baseBranch: "TECH-123" } },  });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "TECH-123" });
    expect(fs.existsSync(worktreePath)).toBe(true);
    const { stdout: current } = await execFileP("git", ["branch", "--show-current"], {
      cwd: project,
    });
    expect(current.trim()).toBe("main");
  });

  it("resumes a worktree session in its persisted checkout, not the project root", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-resume";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    await Core.addWorktree(project, worktreePath, branch, null);
    const record = registry.addSession(
      ownedSessionRecord({
        tabId: "tab-wt",
        projectCwd: project,
        mode: "pty",
        worktree: { path: worktreePath, branch, base: null },
      }),
    );

    const { tabId } = await manager.spawn({
      origin: "resume",
      resumeTabId: record.tabId,
      cols: 80,
      rows: 24,
    });

    expect(tabId).toBe(record.tabId);
    const call = spawnCalls[spawnCalls.length - 1]!;
    expect(call.id).toBe(record.tabId);
    expect(call.cwd).toBe(worktreePath);
  });

  it("removes the checkout and prunes it from git when a worktree session is deleted", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-delete";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    expect(fs.existsSync(worktreePath)).toBe(true);
    // A branch-side commit: the branch is unmerged, so it must survive.
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });

    await manager.deleteSession(tabId, false);

    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout: worktrees } = await execFileP("git", ["worktree", "list"], {
      cwd: project,
    });
    expect(worktrees).not.toContain(worktreePath);
    const { stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    });
    expect(branches).toContain(branch);
  });

  it("refuses to delete a dirty worktree checkout when deleteSession is called with requireCleanWorktree: true", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-require-clean";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch, baseRef: null, baseBranch: null } },
    });
    // Uncommitted dirty file in the worktree.
    fs.writeFileSync(path.join(worktreePath, "uncommitted.txt"), "keep me\n");

    await manager.deleteSession(tabId, false, { requireCleanWorktree: true });

    expect(fs.existsSync(path.join(worktreePath, "uncommitted.txt"))).toBe(true);
  });

  it("keeps the checkout while a fork shares it, and removes it with the last session", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-fork";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    // forkSessionFile reads the source transcript — seed one in the lineage dir.
    const source = registry.sessions.find((s) => s.tabId === tabId)!;
    const transcript = path.join(
      base,
      "sessions",
      source.lineageDir,
      "2026-08-13T00-00-00-000Z_wt-source.jsonl",
    );
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({ type: "session", id: "wt-source", cwd: project })}\n`,
    );

    const { tabId: forkTabId } = await manager.forkSession(tabId);
    // A branch-side commit: the branch is unmerged, so it must survive both
    // deletes (issue #323 deletes only merged branches).
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });

    await manager.deleteSession(tabId, false);

    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    const fork = registry.sessions.find((s) => s.tabId === forkTabId)!;
    expect(fork.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    expect(fs.existsSync(worktreePath)).toBe(true);

    await manager.deleteSession(forkTabId, false);

    expect(registry.sessions.some((s) => s.tabId === forkTabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout: worktrees } = await execFileP("git", ["worktree", "list"], {
      cwd: project,
    });
    expect(worktrees).not.toContain(worktreePath);
    const { stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    });
    expect(branches).toContain(branch);
  });

  it("reclaims one shared checkout after every cascade member settles", async () => {
    const { manager, registry, sessionsRoot } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-cascade";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    const worktree = registry.sessions.find((record) => record.tabId === tabId)!.worktree!;
    const childLineage = "omp-ui--project--11111111-2222-4333-8444-555555555555";
    fs.mkdirSync(path.join(sessionsRoot, childLineage), { recursive: true });
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-cascade-child",
        lineageDir: childLineage,
        projectCwd: project,
        worktree,
        planImplementationSource: {
          sourceTabId: tabId,
          planTitle: "Shared checkout plan",
          planFilePath: "local://shared-plan.md",
        },
      }),
    );

    await expect(manager.deleteSession(tabId, true)).resolves.toEqual({
      deleted: [tabId, "tab-cascade-child"],
      failed: [],
    });
    expect(registry.sessions.some((record) => record.worktree?.path === worktreePath)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
  });

  it("keeps a shared checkout when one cascade member remains retryable", async () => {
    const { manager, registry, sessionsRoot } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-cascade-failed-child";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    const worktree = registry.sessions.find((record) => record.tabId === tabId)!.worktree!;
    const childLineage = "omp-ui--project--failed-cascade-child";
    fs.mkdirSync(path.join(sessionsRoot, childLineage), { recursive: true });
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-failed-cascade-child",
        lineageDir: childLineage,
        projectCwd: project,
        worktree,
        planImplementationSource: {
          sourceTabId: tabId,
          planTitle: "Shared checkout plan",
          planFilePath: "local://shared-plan.md",
        },
      }),
    );
    const realDelete = deleteSessionFilesMock.getMockImplementation()!;
    deleteSessionFilesMock.mockImplementation(async (sessionsRoot_, archiveRoot, lineageDir) => {
      if (lineageDir === childLineage) throw new Error("EBUSY: child transcript is busy");
      return realDelete(sessionsRoot_, archiveRoot, lineageDir);
    });

    const result = await manager.deleteSession(tabId, true);
    deleteSessionFilesMock.mockImplementation(realDelete);

    expect(result).toEqual({
      deleted: [tabId],
      failed: [{ tabId: "tab-failed-cascade-child", message: "EBUSY: child transcript is busy" }],
    });
    expect(registry.sessions.some((record) => record.tabId === tabId)).toBe(false);
    expect(registry.sessions.some((record) => record.tabId === "tab-failed-cascade-child")).toBe(true);
    expect(fs.existsSync(worktreePath)).toBe(true);
  });

  it("deletes a merged worktree branch when the last record is deleted (issue #323)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-merged";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    // Land the branch's work in main, so the delete can verify the merge.
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    await execFileP("git", ["merge", "-q", "--no-ff", "-m", "fold", branch], {
      cwd: project,
    });

    await manager.deleteSession(tabId, false);

    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    });
    expect(branches).not.toContain(branch);
  });

  it("keeps an unmerged worktree branch when the session is deleted (issue #323)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-unmerged";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });

    await manager.deleteSession(tabId, false);

    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    });
    expect(branches).toContain(branch);
  });

  it("removes a merged branch with the last session of a shared checkout (issue #323)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-shared";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    await execFileP("git", ["merge", "-q", "--no-ff", "-m", "fold", branch], {
      cwd: project,
    });
    // forkSessionFile reads the source transcript — seed one in the lineage dir.
    const source = registry.sessions.find((s) => s.tabId === tabId)!;
    const transcript = path.join(
      base,
      "sessions",
      source.lineageDir,
      "2026-08-13T00-00-00-000Z_wt-shared-source.jsonl",
    );
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({ type: "session", id: "wt-shared-source", cwd: project })}\n`,
    );
    const { tabId: forkTabId } = await manager.forkSession(tabId);

    await manager.deleteSession(tabId, false);

    // The fork still shares the checkout: neither the checkout nor the
    // branch goes with the first delete.
    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(true);
    let { stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    });
    expect(branches).toContain(branch);

    await manager.deleteSession(forkTabId, false);

    expect(registry.sessions.some((s) => s.tabId === forkTabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    ({ stdout: branches } = await execFileP("git", ["branch", "--list", branch], {
      cwd: project,
    }));
    expect(branches).not.toContain(branch);
  });

  it("refuses to resume a worktree session whose checkout was removed from disk", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-gone";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    fs.mkdirSync(worktreePath, { recursive: true });
    const record = registry.addSession(
      ownedSessionRecord({
        tabId: "tab-wt",
        projectCwd: project,
        mode: "pty",
        worktree: { path: worktreePath, branch, base: null },
      }),
    );

    fs.rmSync(worktreePath, { recursive: true, force: true });

    await expect(
      manager.spawn({
        origin: "resume",
        resumeTabId: record.tabId,
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow("worktree checkout is gone");
    expect(spawnOmpMock).not.toHaveBeenCalled();
  });

  it("spawns an rpc-ui worktree session in its checkout (RpcClient cwd)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-rpc";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    const opts = RpcClientMock.mock.calls.at(-1)![0] as { cwd: string };
    expect(opts.cwd).toBe(worktreePath);
  });

  it("leaves no record or checkout when the worktree branch already exists", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-taken";
    await execFileP("git", ["branch", branch], { cwd: project });
    const before = registry.sessions.length;

    await expect(
      manager.spawn({ origin: "new", projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  }),
    ).rejects.toThrow(/already exists/);

    expect(registry.sessions.length).toBe(before);
    expect(fs.existsSync(Core.mintWorktreePath(worktreesRoot(), project, branch))).toBe(false);
  });

  it("never cleans up outside the worktrees root, even for a corrupt record", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    // A corrupt registry value: branch ".." mints to the worktrees root
    // itself, which canonical-path equality alone would accept.
    const root = worktreesRoot();
    fs.mkdirSync(root, { recursive: true });
    const sentinel = path.join(root, "sentinel");
    fs.writeFileSync(sentinel, "keep\n");
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-wt-bad",
        projectCwd: project,
        mode: "pty",
        worktree: { path: root, branch: "..", base: null },
      }),
    );

    await manager.deleteSession("tab-wt-bad", false);

    expect(fs.existsSync(sentinel)).toBe(true);
    expect(registry.sessions.some((s) => s.tabId === "tab-wt-bad")).toBe(false);
  });

  it("spawns a fresh session into an existing checkout via the reuse arm (issue #316)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-reuse";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    await Core.addWorktree(project, worktreePath, branch, null);

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "rpc-ui",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { reuse: { path: worktreePath, branch, base: "main" } },  });

    // The record carries the source descriptor verbatim — no mint.
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    const opts = RpcClientMock.mock.calls.at(-1)![0] as { cwd: string };
    expect(opts.cwd).toBe(worktreePath);
    // Exactly one checkout still: no second cut under the worktrees root.
    // Compare the directory to itself — git's textual path output is
    // platform-dependent in shape and case (issue #317); a second cut
    // would add a leaf next to the reused checkout.
    const projectDir = path.dirname(worktreePath);
    expect(fs.readdirSync(projectDir)).toEqual([path.basename(worktreePath)]);
  });

  it("rejects a reuse arm whose checkout vanished from disk (issue #316)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-reuse-gone";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    fs.mkdirSync(worktreePath, { recursive: true });
    fs.rmSync(worktreePath, { recursive: true, force: true });
    const before = registry.sessions.length;

    await expect(
      manager.spawn({ origin: "new", projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24, worktree: { reuse: { path: worktreePath, branch, base: "main" } },  }),
    ).rejects.toThrow(/worktree checkout is gone/);
    expect(registry.sessions.length).toBe(before);
    expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("rejects a reuse arm outside the worktrees root (issue #316)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const outside = path.join(base, "elsewhere");
    fs.mkdirSync(outside, { recursive: true });
    const before = registry.sessions.length;

    await expect(
      manager.spawn({ origin: "new", projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24, worktree: { reuse: { path: outside, branch: "omp-ui/wt-outside", base: "main" } },  }),
    ).rejects.toThrow(/worktree checkout is gone/);
    expect(registry.sessions.length).toBe(before);
    expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("leaves the checkout when one of two records sharing it is deleted, and removes it with the last (issue #316)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-reuse-shared";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    const { tabId: reuseTabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { reuse: { path: worktreePath, branch, base: "main" } },  });

    await manager.deleteSession(tabId, false);
    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    // The second record still references the checkout: it stays on disk.
    expect(fs.existsSync(worktreePath)).toBe(true);

    await manager.deleteSession(reuseTabId, false);
    expect(registry.sessions.some((s) => s.tabId === reuseTabId)).toBe(false);
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout: worktrees } = await execFileP("git", ["worktree", "list"], {
      cwd: project,
    });
    expect(worktrees).not.toContain(worktreePath);
  });
});

describe("convert to worktree (issue #225)", { timeout: 30_000 }, () => {
  const worktreesRoot = (): string => path.join(base, "worktrees");

  it("kills a live session, patches the record, and respawns in the checkout", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-convert";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, });
    const predecessor = fakePtys[0]!;

    await manager.convertToWorktree(tabId, branch, null, null);

    // The idle process was killed (the fake exited on the default signal)…
    expect(predecessor.signals).toEqual(["default"]);
    // …the record carries the worktree…
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    // …the checkout exists on disk…
    expect(fs.existsSync(worktreePath)).toBe(true);
    // …and the successor runs in it.
    expect(spawnOmpMock).toHaveBeenCalledTimes(2);
    const call = spawnCalls[spawnCalls.length - 1]!;
    expect(call.id).toBe(tabId);
    expect(call.cwd).toBe(worktreePath);
    expect(manager.isLive(tabId)).toBe(true);
  });

  it("leaves the live session untouched when the branch already exists", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-taken";
    await execFileP("git", ["branch", branch], { cwd: project });
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, });
    const predecessor = fakePtys[0]!;

    await expect(manager.convertToWorktree(tabId, branch, null, null)).rejects.toThrow(
      /already exists/,
    );

    // Create-before-kill: no kill, no respawn, no record patch.
    expect(predecessor.kill).not.toHaveBeenCalled();
    expect(spawnOmpMock).toHaveBeenCalledTimes(1);
    expect(manager.isLive(tabId)).toBe(true);
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toBeNull();
    expect(fs.existsSync(Core.mintWorktreePath(worktreesRoot(), project, branch))).toBe(false);
  });

  it("patches a dormant record without killing or spawning", async () => {
    const { manager, registry, broadcast } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-dormant";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const record = registry.addSession(
      ownedSessionRecord({ tabId: "tab-dormant", projectCwd: project, mode: "pty" }),
    );

    await manager.convertToWorktree(record.tabId, branch, null, null);

    const updated = registry.sessions.find((s) => s.tabId === record.tabId)!;
    expect(updated.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    expect(fs.existsSync(worktreePath)).toBe(true);
    expect(spawnOmpMock).not.toHaveBeenCalled();
    expect(manager.isLive(record.tabId)).toBe(false);
    expect(broadcast).toHaveBeenCalled();
  });

  it("persists an explicit baseRef verbatim when converting (issue #259)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    await execFileP("git", ["branch", "cut-point"], { cwd: project });
    const branch = "omp-ui/wt-convert-baseref";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const record = registry.addSession(
      ownedSessionRecord({ tabId: "tab-convert-base", projectCwd: project, mode: "pty" }),
    );

    await manager.convertToWorktree(record.tabId, branch, "cut-point", null);

    const updated = registry.sessions.find((s) => s.tabId === record.tabId)!;
    expect(updated.worktree).toEqual({ path: worktreePath, branch, base: "cut-point" });
    expect(fs.existsSync(worktreePath)).toBe(true);
  });

  it("creates the new base branch and records it as the base (issue #405)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/TECH-123/wt-convert-newbase";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const record = registry.addSession(
      ownedSessionRecord({ tabId: "tab-convert-newbase", projectCwd: project, mode: "pty" }),
    );

    await manager.convertToWorktree(record.tabId, branch, "main", "TECH-123");

    const updated = registry.sessions.find((s) => s.tabId === record.tabId)!;
    // The recorded base is the NEW branch, not the trunk it was cut from.
    expect(updated.worktree).toEqual({ path: worktreePath, branch, base: "TECH-123" });
    expect(fs.existsSync(worktreePath)).toBe(true);
    // Both refs exist; the project checkout never moved off main.
    const { stdout: newBase } = await execFileP("git", ["branch", "--list", "TECH-123"], {
      cwd: project,
    });
    expect(newBase).toContain("TECH-123");
    const { stdout: current } = await execFileP("git", ["branch", "--show-current"], {
      cwd: project,
    });
    expect(current.trim()).toBe("main");
  });

  it("rolls the new base back when the session branch collides with it (issue #405)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const record = registry.addSession(
      ownedSessionRecord({ tabId: "tab-convert-collide", projectCwd: project, mode: "pty" }),
    );
    // The session branch name equals the new base name: git's worktree add
    // refuses after the base was created, so the helper deletes the ref.
    await expect(
      manager.convertToWorktree(record.tabId, "TECH-123", "main", "TECH-123"),
    ).rejects.toThrow(/already exists|already used/);

    const { stdout: branches } = await execFileP("git", ["branch", "--list", "TECH-123"], {
      cwd: project,
    });
    expect(branches).not.toContain("TECH-123");
    const updated = registry.sessions.find((s) => s.tabId === record.tabId)!;
    expect(updated.worktree).toBeNull();
  });

  it("recomposes a base-blind mint against the checkout's branch (issue #482)", async () => {
    // The spawn race: a payload composed before the renderer's listing
    // landed carries no base segment and a null baseRef. The host must
    // recompose from git's truth so the record's base names the middle
    // segment, on every entry — this is convertToWorktree's half.
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const prefix = Core.worktreeBranchPrefix(project);
    const blind = `${prefix}/abcd1234`;
    const branch = `${prefix}/main/abcd1234`;
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const record = registry.addSession(
      ownedSessionRecord({ tabId: "tab-convert-race", projectCwd: project, mode: "pty" }),
    );

    await manager.convertToWorktree(record.tabId, blind, null, null);

    const updated = registry.sessions.find((s) => s.tabId === record.tabId)!;
    expect(updated.worktree).toEqual({ path: worktreePath, branch, base: "main" });
    expect(fs.existsSync(worktreePath)).toBe(true);
    // The blind payload's path (would be slot `<prefix>-abcd1234`) was never
    // cut — the checkout exists only under the recomposed name.
    expect(
      fs.existsSync(Core.mintWorktreePath(worktreesRoot(), project, blind)),
    ).toBe(false);
  });
});

describe("release worktree (issue #334)", { timeout: 30_000 }, () => {
  const worktreesRoot = (): string => path.join(base, "worktrees");

  /**
   * A live pty worktree session whose branch is already folded into main —
   * the state a successful merge-back leaves behind.
   */
  async function mergedWorktreeSession(
    manager: SessionManager,
    registry: Core.Registry,
    branch: string,
  ): Promise<{ project: string; worktreePath: string; tabId: string }> {
    const project = await gitProject(base);
    registry.addProject(project);
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    await execFileP("git", ["merge", "-q", "--no-ff", "-m", "fold", branch], { cwd: project });
    return { project, worktreePath, tabId };
  }

  it("keeps a live session, moves it to the project checkout, and reclaims both", async () => {
    const { manager, registry } = setup();
    const { project, worktreePath, tabId } = await mergedWorktreeSession(
      manager,
      registry,
      "omp-ui/wt-release",
    );
    const predecessor = fakePtys[0]!;

    const result = await manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null });

    expect(result).toEqual({
      worktreePath,
      branch: "omp-ui/wt-release",
      projectCwd: project,
      checkoutKept: null,
      branchOutcome: "removed",
      checkoutSwitch: { kind: "none" },
    });
    // The child was reaped before the checkout was pulled out from under it…
    expect(predecessor.signals).toEqual(["default"]);
    // …the session survives, demoted to the project checkout…
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toBeNull();
    // …and it respawned there with --resume.
    expect(spawnOmpMock).toHaveBeenCalledTimes(2);
    const call = spawnCalls[spawnCalls.length - 1]!;
    expect(call.id).toBe(tabId);
    expect(call.cwd).toBe(project);
    expect(manager.isLive(tabId)).toBe(true);
    // The checkout and the merged branch are gone.
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout } = await execFileP("git", ["branch", "--list", "omp-ui/wt-release"], {
      cwd: project,
    });
    expect(stdout).not.toContain("omp-ui/wt-release");
  });

  it("returns when the generated .omp link is the only untracked entry (issue #417)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    fs.writeFileSync(path.join(project, ".gitignore"), ".omp/\n");
    await execFileP("git", ["add", ".gitignore"], { cwd: project });
    await execFileP("git", ["commit", "-q", "-m", "ignore project config"], { cwd: project });
    fs.mkdirSync(path.join(project, ".omp"));
    registry.addProject(project);
    const branch = "omp-ui/wt-release-omp-link";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch, baseRef: null, baseBranch: null } },
    });
    expect(fs.lstatSync(path.join(worktreePath, ".omp")).isSymbolicLink()).toBe(true);

    const result = await manager.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: null,
    });

    expect(result.checkoutKept).toBeNull();
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    expect(fs.existsSync(worktreePath)).toBe(false);
  });

  it("rebinds the session file's cwd so omp will resume it in the project", async () => {
    const { manager, registry } = setup();
    const { project, worktreePath, tabId } = await mergedWorktreeSession(
      manager,
      registry,
      "omp-ui/wt-release-rebind",
    );
    // omp binds a session to the directory it was created in; the header cwd
    // must move with the session or `--resume` dies on omp's own guard.
    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    const lineage = path.join(base, "sessions", record.lineageDir);
    fs.mkdirSync(lineage, { recursive: true });
    const file = path.join(lineage, "2026-08-13T00-00-00-000Z_wt-release-rebind.jsonl");
    fs.writeFileSync(
      file,
      `${JSON.stringify({ type: "session", version: 3, id: "wt-release-rebind", cwd: worktreePath })}\n`,
    );

    await manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null });

    const header = JSON.parse(fs.readFileSync(file, "utf8").trim()) as { cwd: string };
    expect(header.cwd).toBe(project);
  });

  it("demotes a dormant tab without killing or spawning", async () => {
    const { manager, registry, broadcast } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-dormant";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const base_ = await Core.addWorktree(project, worktreePath, branch, null);
    const record = registry.addSession(
      ownedSessionRecord({
        tabId: "tab-release-dormant",
        projectCwd: project,
        mode: "pty",
        worktree: { path: worktreePath, branch, base: base_ },
      }),
    );

    const result = await manager.releaseWorktree(record.tabId, { keepBranch: false, mergedInto: null });

    expect(result.checkoutKept).toBeNull();
    expect(result.branchOutcome).toBe("removed");
    expect(registry.sessions.find((s) => s.tabId === record.tabId)!.worktree).toBeNull();
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(spawnOmpMock).not.toHaveBeenCalled();
    expect(manager.isLive(record.tabId)).toBe(false);
    expect(broadcast).toHaveBeenCalled();
  });

  it("keeps a shared checkout and its branch alive for the other session", async () => {
    const { manager, registry } = setup();
    const { project, worktreePath, tabId } = await mergedWorktreeSession(
      manager,
      registry,
      "omp-ui/wt-release-shared",
    );
    const sharer = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-sharer",
        projectCwd: project,
        mode: "pty",
        worktree: sharer,
      }),
    );

    const result = await manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null });

    expect(result.checkoutKept).toBe("shared");
    expect(result.branchOutcome).toBe("not-attempted");
    // The released session moved; the sharer keeps the checkout and branch.
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    expect(registry.sessions.find((s) => s.tabId === "tab-sharer")!.worktree).toEqual(sharer);
    expect(fs.existsSync(worktreePath)).toBe(true);
    const { stdout } = await execFileP(
      "git",
      ["branch", "--list", "omp-ui/wt-release-shared"],
      { cwd: project },
    );
    expect(stdout).toContain("omp-ui/wt-release-shared");
    expect(spawnCalls[spawnCalls.length - 1]!.cwd).toBe(project);
  });

  it("removes the checkout but keeps an unmerged branch", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-unmerged";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);

    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });

    const result = await manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null });

    expect(result.checkoutKept).toBeNull();
    expect(result.branchOutcome).toBe("kept-unmerged");
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout } = await execFileP("git", ["branch", "--list", branch], { cwd: project });
    expect(stdout).toContain(branch);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
  });

  it("rejects a plain project session and an unknown tab", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({ origin: "new", worktree: null, projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, });

    await expect(manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null })).rejects.toThrow(
      "session does not run in a worktree",
    );
    await expect(manager.releaseWorktree("tab-nope", { keepBranch: false, mergedInto: null })).rejects.toThrow("unknown session tab");
    expect(manager.isLive(tabId)).toBe(true);
    expect(spawnOmpMock).toHaveBeenCalledTimes(1);
  });

  it("refuses to return a dirty checkout, leaving session and process intact (issue #388)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-dirty";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "draft.txt"), "uncommitted\n");

    await expect(
      manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: null }),
    ).rejects.toThrow(/uncommitted changes — commit or discard/);

    // Nothing moved: still a worktree session, checkout alive, child unsignaled.
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).not.toBeNull();
    expect(fs.existsSync(worktreePath)).toBe(true);
    expect(fakePtys.at(-1)!.signals).toEqual([]);
    expect(spawnOmpMock).toHaveBeenCalledTimes(1);
    expect(manager.isLive(tabId)).toBe(true);
  });

  it("keepBranch: checkout gone, ref alive, kept-requested reported (issue #386)", async () => {
    const { manager, registry } = setup();
    const { project, worktreePath, tabId } = await mergedWorktreeSession(
      manager,
      registry,
      "omp-ui/wt-release-keep",
    );

    const result = await manager.releaseWorktree(tabId, { keepBranch: true, mergedInto: null });

    expect(result.checkoutKept).toBeNull();
    expect(result.branchOutcome).toBe("kept-requested");
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout } = await execFileP("git", ["branch", "--list", "omp-ui/wt-release-keep"], {
      cwd: project,
    });
    expect(stdout).toContain("omp-ui/wt-release-keep");
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
  });

  it("mergedInto a branch the project never held deletes the worktree branch (issue #385)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-mergedinto";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    // The dialog merged into release/x — a branch the checkout never held.
    await execFileP("git", ["branch", "release/x", branch], { cwd: project });

    const result = await manager.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: "release/x",
    });

    expect(result.branchOutcome).toBe("removed");
    const { stdout } = await execFileP("git", ["branch", "--list", branch], { cwd: project });
    expect(stdout).not.toContain(branch);
    const { stdout: kept } = await execFileP("git", ["branch", "--list", "release/x"], {
      cwd: project,
    });
    expect(kept).toContain("release/x");
  });

  it("lands the project checkout on the branch the work landed in before respawning (issue #431)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-switch";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    // The finish merged into release/x — a branch the checkout holds nowhere,
    // so before #431 the return handed the session back on main, where the work
    // it just reported does not exist.
    await execFileP("git", ["branch", "release/x", branch], { cwd: project });
    // The switch must precede the respawn: omp starts inside the project
    // checkout, so a switch afterwards would leave a transcript open on a HEAD
    // that contradicts the notice the chips render. Record HEAD at spawn time.
    const realSpawn = spawnOmpMock.getMockImplementation()!;
    const headAtSpawn: string[] = [];
    spawnOmpMock.mockImplementationOnce((opts) => {
      headAtSpawn.push(
        execFileSync("git", ["branch", "--show-current"], { cwd: project, encoding: "utf8" }).trim(),
      );
      return realSpawn(opts);
    });

    const result = await manager.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: "release/x",
      checkoutOnReturn: "release/x",
    });

    const { stdout } = await execFileP("git", ["branch", "--show-current"], { cwd: project });
    expect(stdout.trim()).toBe("release/x");
    expect(result.checkoutSwitch).toEqual({ kind: "switched", branch: "release/x" });
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    // The respawn is at the project, and it spawned with the switch already done.
    expect(spawnCalls[spawnCalls.length - 1]!.cwd).toBe(project);
    expect(headAtSpawn).toEqual(["release/x"]);
  });

  it("a switch git refuses never undoes the release (issue #431)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-release-switch-refused";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });
    // The destination rewrites .seed, so the checkout would have to touch it…
    fs.writeFileSync(path.join(worktreePath, ".seed"), "from the worktree\n");
    await execFileP("git", ["add", ".seed"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "seed work"], { cwd: worktreePath });
    await execFileP("git", ["branch", "release/x", branch], { cwd: project });
    // …but the checkout holds an uncommitted .seed of its own, and git will not
    // silently drop it. The release still finishes; only the switch fails.
    fs.writeFileSync(path.join(project, ".seed"), "local edit\n");

    const result = await manager.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: "release/x",
      checkoutOnReturn: "release/x",
    });

    expect(manager.isLive(tabId)).toBe(true);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    const { stdout } = await execFileP("git", ["branch", "--show-current"], { cwd: project });
    expect(stdout.trim()).toBe("main");
    expect(result.checkoutSwitch).toEqual({
      kind: "failed",
      branch: "release/x",
      // The conflicted path proves it is git's own stderr, not a paraphrase,
      // and stays locale-independent (same stance as branches.test.ts).
      error: expect.stringContaining(".seed"),
    });
  });

  it("checkoutOnReturn naming the session's own branch switches nothing (issue #431)", async () => {
    const { manager, registry } = setup();
    const branch = "omp-ui/wt-release-self-pick";
    const { project, tabId } = await mergedWorktreeSession(manager, registry, branch);

    const result = await manager.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: null,
      checkoutOnReturn: branch,
    });

    // The reclaim just deleted that ref; switching onto it would either fail or
    // resurrect a branch the release just retired. The checkout stays put.
    expect(result.checkoutSwitch).toEqual({ kind: "none" });
    const { stdout } = await execFileP("git", ["branch", "--show-current"], { cwd: project });
    expect(stdout.trim()).toBe("main");
    const { stdout: refs } = await execFileP("git", ["branch", "--list", branch], { cwd: project });
    expect(refs).not.toContain(branch);
  });

  it("starts a worktree session on an existing branch, recording the default branch as base (issue #390)", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    // topic exists, with a commit of its own, checked out nowhere.
    const tmp = path.join(base, "tmp-topic");
    await execFileP("git", ["worktree", "add", "-q", "-b", "topic", tmp], { cwd: project });
    fs.writeFileSync(path.join(tmp, "topic.txt"), "t\n");
    await execFileP("git", ["add", "topic.txt"], { cwd: tmp });
    await execFileP("git", ["commit", "-q", "-m", "topic work"], { cwd: tmp });
    await execFileP("git", ["worktree", "remove", "--force", tmp], { cwd: project });

    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { checkout: { branch: "topic" } },  });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).toEqual({
      path: Core.mintWorktreePath(worktreesRoot(), project, "topic"),
      branch: "topic",
      base: "main",
    });
    // The branch's prior commit is present in the checkout.
    expect(fs.readFileSync(path.join(record.worktree!.path, "topic.txt"), "utf8")).toBe("t\n");
  });

  it("renameWorktreeBranch updates the record and the checkout's HEAD; syncWorktree merges in", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-rename";
    const worktreePath = Core.mintWorktreePath(worktreesRoot(), project, branch);
    const { tabId } = await manager.spawn({ origin: "new", projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, worktree: { mint: { branch, baseRef: null, baseBranch: null } },  });

    await manager.renameWorktreeBranch(tabId, "feat/renamed");

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree!.branch).toBe("feat/renamed");
    const { stdout: current } = await execFileP("git", ["branch", "--show-current"], {
      cwd: worktreePath,
    });
    expect(current.trim()).toBe("feat/renamed");
    // A rename colliding with an existing branch surfaces git's refusal.
    await expect(manager.renameWorktreeBranch(tabId, "main")).rejects.toThrow(/already exists/);

    // Sync brings main's new commit into the checkout (issue #387).
    fs.writeFileSync(path.join(project, "new.txt"), "n\n");
    await execFileP("git", ["add", "new.txt"], { cwd: project });
    await execFileP("git", ["commit", "-q", "-m", "main moves on"], { cwd: project });
    const sync = await manager.syncWorktree(tabId, "main");
    expect(sync.kind).toBe("merged");
    expect(fs.readFileSync(path.join(worktreePath, "new.txt"), "utf8")).toBe("n\n");

    // A plain session tab is not a worktree session.
    const { tabId: plainTab } = await manager.spawn({ origin: "new", worktree: null, projectCwd: project,
    mode: "pty",
    advisor: false,
    cols: 80,
    rows: 24, });
    await expect(manager.syncWorktree(plainTab, "main")).rejects.toThrow(
      "session does not run in a worktree",
    );
    await expect(manager.renameWorktreeBranch(plainTab, "whatever")).rejects.toThrow(
      "session does not run in a worktree",
    );
  });
});

describe("stream-stall watchdog (issue #248)", () => {
  /** Fixture default: 600s window; the sweep ticks every 15s. */
  const STALL_WINDOW = 600_000;

  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  const stallNotices = (sent: { channel: string; args: unknown[] }[]): unknown[] =>
    sent
      .filter((s) => s.channel === CH.onRpcFrame)
      .map((s) => s.args[1])
      .filter(
        (f) =>
          typeof f === "object" &&
          f !== null &&
          (f as Record<string, unknown>).type === "omp_ui_notice",
      );

  const proposalFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
      title: "add auth",
      planFilePath: "local://auth-plan.md",
      planAbsPath: "/l/auth-plan.md",
    })}`,
  });

  const blockingDialog = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: "Pick an option",
  });

  const answerDialog = (manager: SessionManager, id: string): void => {
    manager.rpcSend(TAB, { type: "extension_ui_response", id, value: "chosen" });
  };

  it("suppresses the watchdog while an ordinary dialog awaits an answer", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({ type: "tool_execution_start", toolCallId: "t1" });
      rpc.frame({ type: "tool_execution_end", toolCallId: "t1" });
      rpc.frame(blockingDialog("q1"));
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);

      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      expect(stallNotices(sent)).toHaveLength(0);
      expect(manager.isStreamStalled(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses the watchdog while plan review awaits a verdict", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({ type: "tool_execution_start", toolCallId: "t1" });
      rpc.frame({ type: "tool_execution_end", toolCallId: "t1" });
      rpc.frame(proposalFrame("p1"));
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);

      expect(manager.planGate(TAB)?.pending).not.toBeNull();
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      expect(stallNotices(sent)).toHaveLength(0);
      expect(manager.isStreamStalled(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a fresh silence interval after the final human answer", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame(blockingDialog("q1"));
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);
      answerDialog(manager, "q1");

      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      await vi.advanceTimersByTimeAsync(15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      expect(stallNotices(sent)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebases silence only after every outstanding dialog is answered", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame(blockingDialog("q1"));
      rpc.frame(blockingDialog("q2"));
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);
      answerDialog(manager, "q1");
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });

      answerDialog(manager, "q2");
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      await vi.advanceTimersByTimeAsync(15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      expect(stallNotices(sent)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a turn whose model stream has been silent past the window", async () => {
    vi.useFakeTimers();
    try {
      const { manager, broadcast, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send).toHaveBeenCalledWith({ type: "abort" });
      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      const notice = notices[0] as { level: string; message: string };
      expect(notice).toMatchObject({
        level: "warn",
        message: expect.stringMatching(/stalled turn #1.*turn started.*window 10m/),
      });
      expect(notice.message).toMatch(/buffer large tool calls or quiet reasoning/);
      expect(notice.message).not.toMatch(/keep-alives/i);
      expect(manager.isStreamStalled(TAB)).toBe(true);
      expect(broadcast).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a busy stream alone", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      for (let elapsed = 0; elapsed < STALL_WINDOW + 60_000; elapsed += 30_000) {
        rpc.frame({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "x" },
        });
        await vi.advanceTimersByTimeAsync(30_000);
      }

      expect(rpc.send).not.toHaveBeenCalled();
      expect(stallNotices(sent)).toHaveLength(0);
      expect(manager.isStreamStalled(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("suspends the watchdog while a tool execution is open and gives the next model call a fresh window", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({ type: "tool_execution_start", toolCallId: "t1" });

      // Half an hour inside one tool run: omp owns tool deadlines; the
      // provider stream owes nothing while local work executes (issue #253).
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });

      // The tool finishing starts the next model request's window.
      rpc.frame({ type: "tool_execution_end", toolCallId: "t1" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      await vi.advanceTimersByTimeAsync(15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        message: expect.stringMatching(/tool execution finished/),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a ghost tool_execution_end neither underflows nor rebases", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      // No matching start: must neither suspend the watchdog (underflow to
      // -1 would read as "open") nor extend the silence window.
      rpc.frame({ type: "tool_execution_end", toolCallId: "ghost" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send).toHaveBeenCalledWith({ type: "abort" });
      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        message: expect.stringMatching(/turn started/),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("an orphan tool_execution_update recovers a lost start", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      // The start frame was lost; the update proves a tool is open.
      rpc.frame({ type: "tool_execution_update", toolCallId: "t9" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });

      rpc.frame({ type: "tool_execution_end", toolCallId: "t9" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      expect(stallNotices(sent)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("turn boundaries clear leaked open tools", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      // Aborted teardown: the tool's end frame never arrives.
      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({ type: "tool_execution_start", toolCallId: "t1" });
      rpc.frame({ type: "agent_end" });

      // A leaked count must not suppress the watchdog for the next turn.
      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send).toHaveBeenCalledWith({ type: "abort" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("compaction and retry boundaries rebase the clock", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      rpc.frame({ type: "auto_compaction_start" });
      // Nearly two windows of total stream silence, but the compaction boundary
      // rebased: rebase — never suspend — so a wedged compaction still trips
      // the watchdog one full window later.
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });

      rpc.frame({ type: "auto_compaction_end" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        message: expect.stringMatching(/compaction finished/),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // Issue #1667 (omp 19.4.10): the run parks at a turn boundary until its
  // advisors catch up. A `strict` reviewer blocks that boundary with no
  // wall-clock cap, so this silence is by contract — the clock stays down for
  // the whole wait, then gets a fresh window when the review finishes.
  it("an advisor catch-up wait holds the clock down until it ends", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      rpc.frame({ type: "advisor_catchup_start", advisors: ["critic"] });

      // Three windows of advisor review: an uncapped wait must never abort.
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 3);
      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });

      rpc.frame({ type: "advisor_catchup_end" });
      // The request that follows still owes a full window...
      await vi.advanceTimersByTimeAsync(STALL_WINDOW - 15_000);
      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(0);

      // ...and a stream that stays quiet one window past the boundary trips.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        message: expect.stringMatching(/advisor review finished/),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the abort notice carries reason: stall-abort", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      const notices = stallNotices(sent);
      expect(notices).toHaveLength(1);
      // Machine-readable hook for the renderer's stall auto-continue
      // (issue #254): the aborted turn's end can never classify as a
      // stall end on its own.
      expect(notices[0]).toMatchObject({ reason: "stall-abort" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the stalled badge clears when a new turn starts", async () => {
    vi.useFakeTimers();
    try {
      const { manager, broadcast } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);
      expect(manager.isStreamStalled(TAB)).toBe(true);
      const broadcastsAtStall = broadcast.mock.calls.length;

      // The badge is a call-to-action; the next turn is that continuation,
      // whoever sent it (issue #255).
      rpc.frame({ type: "agent_start" });
      expect(manager.isStreamStalled(TAB)).toBe(false);
      expect(broadcast.mock.calls.length).toBeGreaterThan(broadcastsAtStall);
    } finally {
      vi.useRealTimers();
    }
  });

  it("authoritative agent_end disarms coalesced starts without disabling the next turn (issue #362)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      rpc.frame({
        type: "message_update",
        assistantMessageEvent: { type: "text_end" },
      });
      rpc.frame({ type: "agent_end", isTerminal: true });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 3);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(0);
      expect(stallNotices(sent)).toHaveLength(0);
      expect(manager.isStreamStalled(TAB)).toBe(false);

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);

      expect(rpc.send.mock.calls.filter(([cmd]) => cmd.type === "abort")).toHaveLength(1);
      expect(stallNotices(sent)).toHaveLength(1);
      expect(manager.isStreamStalled(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires once per wedged turn — a refused abort does not re-fire every tick", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 3);

      const aborts = rpc.send.mock.calls.filter(
        (call) =>
          typeof call[0] === "object" &&
          call[0] !== null &&
          (call[0] as Record<string, unknown>).type === "abort",
      );
      expect(aborts).toHaveLength(1);
      expect(stallNotices(sent)).toHaveLength(1);
      expect(manager.isStreamStalled(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the stalled badge when the session respawns", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW + 15_000);
      expect(manager.isStreamStalled(TAB)).toBe(true);

      rpc.exit(0);
      await resumeRpc(manager);
      expect(manager.isStreamStalled(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing while the setting is off", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.setSetting("streamStallAbortSeconds", 0);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "turn_start" });
      await vi.advanceTimersByTimeAsync(STALL_WINDOW * 2);

      expect(rpc.send).not.toHaveBeenCalledWith({ type: "abort" });
      expect(manager.isStreamStalled(TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("foreign omp launch notice (#1022)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  const foreignNotices = (sent: { channel: string; args: unknown[] }[]): unknown[] =>
    sent
      .filter((s) => s.channel === CH.onRpcFrame)
      .map((s) => s.args[1])
      .filter(
        (f) =>
          typeof f === "object" &&
          f !== null &&
          (f as Record<string, unknown>).reason === "foreign-omp-launch",
      );

  it("posts exactly one notice when the agent launches a bare omp", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;

    rpc.frame({ type: "agent_start" });
    rpc.frame({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "OMP_SESSION_LOG=/tmp/x omp 'hi' && echo done" } });
    rpc.frame({ type: "tool_execution_end", toolCallId: "t1" });
    rpc.frame({ type: "tool_execution_start", toolCallId: "t2", toolName: "bash", args: { command: "omp again" } });

    const notices = foreignNotices(sent);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "omp_ui_notice", level: "warn", reason: "foreign-omp-launch" });
  });

  // #1076, #1629: the advice rides the session's ACTUAL session-tool access — the same
  // `sessionToolAccess` rule the `set_host_tools` gate registers from — not a
  // blanket trip to a setting chats ignore and dispatched sessions can't flip.
  const launchAndNoticeMessage = async (
    manager: SessionManager,
    sent: { channel: string; args: unknown[] }[],
  ): Promise<string> => {
    const rpc = rpcInstances.at(-1)!;
    rpc.frame({ type: "agent_start" });
    rpc.frame({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "omp 'go'" } });
    const notices = foreignNotices(sent);
    expect(notices).toHaveLength(1);
    return String((notices[0] as Record<string, unknown>).message);
  };

  it("a chat with the setting off is sent to the tools it already has, not the setting (#1076)", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });

    const message = await launchAndNoticeMessage(manager, sent);
    expect(message).toContain("already has the session dispatch tools");
    expect(message).not.toContain("Let agents dispatch sessions");
  });

  it("an ordinary session with the setting on is sent to the tools, not the setting (#1076)", async () => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    await resumeRpc(manager);

    const message = await launchAndNoticeMessage(manager, sent);
    expect(message).toContain("already has the session dispatch tools");
    expect(message).not.toContain("Let agents dispatch sessions");
  });

  it("an ordinary session with the setting off is sent to the setting (#1076)", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);

    const message = await launchAndNoticeMessage(manager, sent);
    expect(message).toContain("Settings → Tools & Safety → Host access → “Session tools”");
  });

  it("an agent-dispatched session gets honest no-recursion advice even with the setting on (#1076)", async () => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.updateSession(TAB, {
      fleet: { dispatchId: "d-1076", batchId: null, dispatchedAt: "2026-11-06T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind: "agent", sourceTabId: "src" } },
    } as Partial<Core.OwnedSessionRecord>);
    await resumeRpc(manager);

    const message = await launchAndNoticeMessage(manager, sent);
    expect(message).toContain("dispatched by another agent");
    expect(message).toContain("ADR-0061");
    expect(message).not.toContain("Let agents dispatch sessions");
  });

  it.each(["webhook", "mcp", "routine"] as const)("a %s-started session gets honest outside-sender advice even with the setting on (#1076, ADR-0100)", async (kind) => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.updateSession(TAB, {
      fleet: { dispatchId: "d-1076", batchId: null, dispatchedAt: "2026-11-06T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: null } },
    } as Partial<Core.OwnedSessionRecord>);
    await resumeRpc(manager);

    const message = await launchAndNoticeMessage(manager, sent);
    expect(message).toContain("webhook, an MCP client, or a routine");
    expect(message).toContain("ADR-0075");
    expect(message).toContain("ADR-0100");
    expect(message).not.toContain("Let agents dispatch sessions");
  });

  it("stays silent for ordinary bash commands", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;

    rpc.frame({ type: "agent_start" });
    rpc.frame({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "npm run build && cat my-omp-config.toml" } });
    rpc.frame({ type: "tool_execution_end", toolCallId: "t1" });

    expect(foreignNotices(sent)).toHaveLength(0);
  });
});

describe("agent mode persistence (issue #263)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  const planStatusFrame = (id: string, enabled: boolean) => ({
    type: "extension_ui_request",
    id,
    method: "setStatus",
    statusKey: Core.PLAN_STATUS_KEY,
    statusText: JSON.stringify({ enabled, planFilePath: null, planAbsPath: null, approved: false }),
  });

  const lastSpawnMessages = (): unknown[] =>
    (
      RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands as
        | Array<{ message?: unknown }>
        | undefined
    )?.map((command) => command.message) ?? [];

  it("retains persisted mode and advisor values when resume overrides are omitted", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, {
      advisor: true,
      advisorModel: "openrouter/advisor",
      agentMode: "plan",
    });

    await resumeRpc(manager);

    expect(registry.sessions[0]).toMatchObject({
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "openrouter/advisor",
      agentMode: "plan",
    });
    expect(RpcClientMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ advisor: true }),
    );
    expect(lastSpawnMessages()).toContain(Core.planMessage(true, "html"));
  });

  it("applies explicit mode and advisor overrides on resume", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, {
      advisor: true,
      advisorModel: "openrouter/advisor",
    });

    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      mode: "pty",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
    });

    expect(registry.sessions[0]).toMatchObject({
      mode: "pty",
      advisor: false,
      advisorModel: null,
    });
    expect(spawnOmpMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ advisor: false }),
    );
  });

  it("persists the Plan mode the extension publishes", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    broadcast.mockClear();
    rpcInstances[0]!.frame(planStatusFrame("p1", true));
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
    expect(registry.sessions[0]?.agentMode).toBe("plan");
    expect(broadcast).toHaveBeenCalled();
  });

  it("persists the Build mode on a disabled frame", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    registry.updateSession(TAB, { agentMode: "plan" });
    rpcInstances[0]!.frame(planStatusFrame("p2", false));
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
    expect(registry.sessions[0]?.agentMode).toBe("build");
  });

  it("writes nothing when the mode is unchanged", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    registry.updateSession(TAB, { agentMode: "plan" });
    broadcast.mockClear();
    rpcInstances[0]!.frame(planStatusFrame("p3", true));
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
    expect(broadcast).toHaveBeenCalledTimes(0);
  });

  it("ignores a malformed status payload", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    registry.updateSession(TAB, { agentMode: "plan" });
    rpcInstances[0]!.frame({
      type: "extension_ui_request",
      id: "p4",
      method: "setStatus",
      statusKey: Core.PLAN_STATUS_KEY,
      statusText: "not-json",
    });
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
    expect(registry.sessions[0]?.agentMode).toBe("plan");
  });

  it("tracks live planStatus, rejects retired P1 after P2, and drops stale frames before forwarding (#1457)", async () => {
    const { manager, registry, sent, broadcast } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const revFrame = (id: string, enabled: boolean, processKey: string, revision: number) => ({
      type: "extension_ui_request",
      id,
      method: "setStatus",
      statusKey: Core.PLAN_STATUS_KEY,
      statusText: JSON.stringify({
        enabled,
        planFilePath: null,
        planAbsPath: null,
        approved: false,
        processKey,
        revision,
      }),
    });

    rpcInstances[0]!.frame(revFrame("r1", true, "P1", 1));
    expect(manager.planStatus(TAB)).toMatchObject({ enabled: true, processKey: "P1", revision: 1 });
    expect(registry.sessions[0]?.agentMode).toBe("plan");

    // Newer process P2 adopts ownership and retires P1.
    rpcInstances[0]!.frame(revFrame("r2", false, "P2", 1));
    expect(manager.planStatus(TAB)).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });
    expect(registry.sessions[0]?.agentMode).toBe("build");

    // Late frame from retired P1 is rejected and never forwarded to renderers.
    sent.length = 0;
    broadcast.mockClear();
    rpcInstances[0]!.frame(revFrame("r3", true, "P1", 2));
    expect(manager.planStatus(TAB)).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });
    expect(registry.sessions[0]?.agentMode).toBe("build");
    expect(sent).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();

    // Stale lower/equal revision from P2 is also rejected and not forwarded.
    rpcInstances[0]!.frame(revFrame("r4", true, "P2", 1));
    expect(manager.planStatus(TAB)).toMatchObject({ enabled: false, processKey: "P2", revision: 1 });
    expect(sent).toEqual([]);
    // Unrevisioned legacy frames are accepted without touching owners.
    rpcInstances[0]!.frame(planStatusFrame("u1", true));
    expect(manager.planStatus(TAB)).toMatchObject({ enabled: true });
    expect(registry.sessions[0]?.agentMode).toBe("plan");

    // Exiting clears live planStatus and broadcasts.
    broadcast.mockClear();
    rpcInstances[0]!.exit(0);
    expect(manager.planStatus(TAB)).toBeUndefined();
    expect(broadcast).toHaveBeenCalled();
  });

  it("ignores plan status frames for an unknown tab without retaining status (#1457)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    registry.removeSession(TAB);
    rpcInstances[0]!.frame(planStatusFrame("unknown-tab", true));
    expect(manager.planStatus(TAB)).toBeUndefined();
  });

  it("restores the persisted Plan mode on an ordinary resume", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, { agentMode: "plan" });
    await resumeRpc(manager);
    expect(lastSpawnMessages()).toContain(Core.planMessage(true, "html"));
  });

  it("lets an explicit planMode override the persisted record", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, { agentMode: "plan" });
    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
      planMode: false,
    });
    expect(lastSpawnMessages()).toContain(Core.planMessage(false, "html"));
  });

  it("keeps a legacy record (no persisted mode) in Build on resume", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    expect(lastSpawnMessages()).toContain(Core.planMessage(false, "html"));
  });
});

describe("hibernation (issue #246)", () => {
  /** The shipped default is off (issue #923); setup() pins 30 for this suite. */
  const WINDOW = 30 * 60_000;
  const PROBE_TIMEOUT = 5_000;
  /** SETTLE_WINDOW_MS in session-manager.ts. */
  const SETTLE = 30 * 60_000;

  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
    });

  const planStatusFrame = (id: string, enabled: boolean) => ({
    type: "extension_ui_request",
    id,
    method: "setStatus",
    statusKey: Core.PLAN_STATUS_KEY,
    statusText: JSON.stringify({ enabled, planFilePath: null, planAbsPath: null, approved: false }),
  });

  /** Microtask drain: probe settle → guard re-check → SIGTERM → reap. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  // The fake records raw command objects; the probe is the get_state call.
  const lastProbeId = (rpc: (typeof rpcInstances)[number]): string => {
    for (let i = rpc.send.mock.calls.length - 1; i >= 0; i -= 1) {
      const cmd = rpc.send.mock.calls[i]?.[0];
      if (cmd !== null && typeof cmd === "object" && "type" in cmd && "id" in cmd) {
        if (cmd.type === "get_state") return cmd.id;
      }
    }
    throw new Error("no get_state probe was sent");
  };

  const cleanProbe = (rpc: (typeof rpcInstances)[number]): void => {
    rpc.frame({
      type: "response",
      id: lastProbeId(rpc),
      command: "get_state",
      success: true,
      data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
    });
  };

  /**
   * Advances the clock while a live renderer keeps heartbeating its report
   * (every 5 min, as installViewedTabReporter does) — without it, the report
   * goes stale after 15 min and its protection lapses (issue #266).
   */
  const keepViewing = async (
    manager: SessionManager,
    clientId: string,
    tabId: string,
    ms: number,
  ): Promise<void> => {
    const step = 5 * 60_000;
    for (let remaining = ms; remaining > 0; remaining -= step) {
      await vi.advanceTimersByTimeAsync(Math.min(step, remaining));
      manager.setViewedTab(clientId, tabId);
    }
  };

  const proposalFrame = (id: string) => ({
    type: "extension_ui_request",
    id,
    method: "select",
    title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
      title: "add auth",
      planFilePath: "local://auth-plan.md",
      planAbsPath: "/l/auth-plan.md",
    })}`,
  });

  const IMPLEMENTATION_TAB = "tab-implementation";

  const addImplementation = (
    registry: Core.Registry,
    patch: Partial<Core.OwnedSessionRecord> = {},
  ): void => {
    registry.addSession(
      ownedSessionRecord({
        tabId: IMPLEMENTATION_TAB,
        lineageDir: "omp-ui--proj--aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        projectCwd: PROJECT,
        mode: "rpc-ui",
        planImplementationSource: {
          sourceTabId: TAB,
          planTitle: "add auth",
          planFilePath: "local://auth-plan.html",
        },
        ...patch,
      }),
    );
  };

  /**
   * Adds a dormant same-project session that is more recently active than TAB
   * (cachedModified 12:00 > TAB's launchedAt fallback 10:00), so TAB is not the
   * project's last active session and ordinary idle hibernation can proceed
   * (issue #304). `addSession` splices it to the top of the project's records.
   */
  const addNewerSibling = (
    registry: Core.Registry,
    patch: Partial<Core.OwnedSessionRecord> = {},
  ): void => {
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-newer",
        sessionId: null,
        lineageDir: "omp-ui--proj--99999999-8888-7777-6666-555555555555",
        projectCwd: PROJECT,
        mode: "rpc-ui",
        cachedModified: "2026-07-29T12:00:00.000Z",
        ...patch,
      }),
    );
  };

  const readyHandoff = async (): Promise<{
    manager: SessionManager;
    registry: Core.Registry;
    rpc: (typeof rpcInstances)[number];
    sent: { channel: string; args: unknown[] }[];
    crumbs: BreadcrumbEntry[];
    sessionsRoot: string;
  }> => {
    const harness = setup({ mode: "rpc-ui" });
    addImplementation(harness.registry);
    await resumeRpc(harness.manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.frame({ type: "agent_end" });
    return { ...harness, rpc };
  };

  it("arms on the first frame and hibernates after the quiet window", async () => {
    vi.useFakeTimers();
    try {
      const { manager, broadcast, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));
      broadcast.mockClear();

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpc.send).toHaveBeenCalledTimes(1);
      expect(rpc.send.mock.calls[0]![0]).toMatchObject({ type: "get_state" });

      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(rpc.kill.mock.calls[0]![0]).toBeUndefined(); // SIGTERM first
      expect(
        sent.some((s) => s.channel === CH.onSessionHibernated && s.args[0] === TAB),
      ).toBe(true);
      expect(sent.some((s) => s.channel === CH.onPtyExit)).toBe(false);
      expect(manager.liveCount).toBe(0);
      expect(broadcast).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never probes or kills while a turn is running", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_start" });
      await vi.advanceTimersByTimeAsync(WINDOW * 2);

      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers hibernation while messages are parked, and hibernates after they drain", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      rpc.frame({
        type: "response",
        id: lastProbeId(rpc),
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 1, isStreaming: false, hasPendingAsyncWork: false },
      });
      await flush();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);

      // The next real frame re-arms; a drained probe then hibernates.
      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.filter((s) => s.channel === CH.onSessionHibernated)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  for (const [label, data] of [
    ["an empty payload", {}],
    ["a non-numeric queuedMessageCount", { queuedMessageCount: "0" }],
    ["an absent isStreaming", { queuedMessageCount: 0, hasPendingAsyncWork: false }],
    ["an absent hasPendingAsyncWork", { queuedMessageCount: 0, isStreaming: false }],
  ] as const) {
    it(`refuses to hibernate on a malformed get_state reply (${label})`, async () => {
      vi.useFakeTimers();
      try {
        const { manager, registry } = setup({ mode: "rpc-ui" });
        addNewerSibling(registry);
        await resumeRpc(manager);
        const rpc = rpcInstances[0]!;
        rpc.frame({ type: "agent_end" });
        await vi.advanceTimersByTimeAsync(WINDOW);
        rpc.frame({
          type: "response",
          id: lastProbeId(rpc),
          command: "get_state",
          success: true,
          data,
        });
        await flush();
        // Malformed state reads as "cannot verify idle" — the documented
        // no-kill path — and the tab stays live for a later window.
        expect(rpc.kill).not.toHaveBeenCalled();
        expect(manager.isLive(TAB)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  }
  it("refuses to hibernate while background async work (e.g. a running subagent) is pending (issue #684)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      rpc.frame({
        type: "response",
        id: lastProbeId(rpc),
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: true },
      });
      await flush();
      // A parked root with a live background child (subagent or async job)
      // is not idle: killing the root would reap the child's process.
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves no dangling probe timer when the probe answer arrives early", async () => {
    // Pinned fake set (#910): the assertion counts EVERY pending fake timer, so
    // only setTimeout/clearTimeout/Date are taken over. Pinning cannot keep out
    // a foreign setTimeout arm — the harness's afterEach killAll() is what
    // stops an earlier test's self-re-arming chain (collab poll) from landing
    // here. This count is the desktop suite's only absolute vi.getTimerCount.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW); // arms the probe + its 5 s fallback
      // Parked work keeps the verdict at "rearm": the only surviving timer is
      // the re-armed idle window. The 5 s fallback must have been cleared by
      // the early response — if it leaked it would show here.
      rpc.frame({
        type: "response",
        id: lastProbeId(rpc),
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 1, isStreaming: false, hasPendingAsyncWork: false },
      });
      // Full drain (#910): tickAsync(0) empties the microtask queue (the
      // probe-settle → verdict → re-arm chain) instead of guessing a hop count;
      // vi.waitFor was rejected — it advances timers and would fire a leaked
      // fallback, hiding the leak this asserts against.
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(vi.getTimerCount()).toBe(1);
      expect(rpc.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-probes a quiet session every window when the probe never answers, never killing on silence", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpc.send).toHaveBeenCalledTimes(1); // the probe went out

      // No answer: the probe times out and the attempt is dropped — but the
      // clock re-arms (issue #247), so a still-quiet session is re-examined.
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT + 1);
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);

      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpc.send).toHaveBeenCalledTimes(2); // one re-probe per window
      expect(rpc.kill).not.toHaveBeenCalled(); // still silent: still not killed
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((s) => s.channel === CH.onPtyExit)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hibernates a quiet session on the re-probe after a transient probe failure (issue #247)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW); // probe #1 goes out
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT + 1); // it times out; clock re-arms
      await vi.advanceTimersByTimeAsync(WINDOW); // probe #2 goes out
      expect(rpc.send).toHaveBeenCalledTimes(2);

      cleanProbe(rpc); // the child answers the re-probe this time
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds hibernation across a plan review and the post-verdict settle window", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame(proposalFrame("p1"));
      expect(manager.planGate(TAB)?.pending).not.toBeNull();
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpc.send).not.toHaveBeenCalled(); // gate open: no probe

      manager.rpcSend(TAB, {
        type: "extension_ui_response",
        id: "p1",
        value: Core.PLAN_EXECUTE,
      });
      // The implementation turn ends the settle window and re-arms.
      rpc.frame({ type: "agent_start" });
      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hibernates a quiet session once the post-verdict settle window lapses (issue #247)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      // Window shorter than SETTLE, so the lapse falls off the re-arm
      // chain's grid: the verdict's one-shot is the only check that can
      // land exactly there (issue #247).
      registry.setSetting("hibernateIdleMinutes", 8);
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      // t=0: plan proposed (the frame arms t=8m). t=5m: reject, no frames
      // after — settle runs to 5m + SETTLE (t=35m) while the 8m re-arm
      // chain fires at t=8/16/24/32/40m. Without the one-shot, the first
      // check at or after the lapse would be t=40m, not the lapse itself.
      rpc.frame(proposalFrame("p1"));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      manager.rpcSend(TAB, {
        type: "extension_ui_response",
        id: "p1",
        value: Core.PLAN_REFINE,
      });
      expect(rpc.send).toHaveBeenCalledTimes(1); // just the verdict command

      // Every chain fire inside the open settle window: guard in force,
      // re-arm, no probe. The last is t=32m, 3m before the lapse.
      await vi.advanceTimersByTimeAsync(SETTLE - 3 * 60_000);
      expect(rpc.send).toHaveBeenCalledTimes(1);

      // The one-shot scheduled at the verdict lands exactly at the lapse.
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(rpc.send).toHaveBeenCalledTimes(2); // the get_state probe
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds hibernation while an extension dialog awaits an answer", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({
        type: "extension_ui_request",
        id: "q1",
        method: "select",
        title: "Pick an option",
      });
      await vi.advanceTimersByTimeAsync(WINDOW * 2);
      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();

      // The answer is a command, not a frame; the next real frame re-arms.
      manager.rpcSend(TAB, { type: "extension_ui_response", id: "q1", value: "a" });
      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hold hibernation on fire-and-forget extension requests", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      // setStatus/setWidget are state frames the renderer consumes without a
      // reply; tracking them would block hibernation forever (issue #246).
      rpc.frame({ type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "omp-ui:advisorStats" });
      rpc.frame({ type: "extension_ui_request", id: "w1", method: "setWidget", widgetKey: "ctx" });

      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never hibernates a PTY session", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup();
      await resume(manager);
      const pty = fakePtys[0]!;

      pty.dataCb?.(Buffer.from("hello"));
      await vi.advanceTimersByTimeAsync(WINDOW * 2);

      expect(pty.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never arms a timer when the setting is 0", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.setSetting("hibernateIdleMinutes", 0);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW * 2);

      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands back to the normal exit path when the child ignores both signals", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!; // kill is a no-op: the child ignores signals

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      await vi.advanceTimersByTimeAsync(3_000 + 2_000); // grace + SIGKILL windows

      expect(rpc.kill).toHaveBeenCalledTimes(2);
      expect(rpc.kill.mock.calls[1]![0]).toBe("SIGKILL");
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      expect(manager.isLive(TAB)).toBe(true); // still live: the kill was ignored

      // The later natural exit is a plain exit, not a phantom hibernation.
      rpc.exit(0);
      expect(sent.some((s) => s.channel === CH.onPtyExit)).toBe(true);
      expect(sent.filter((s) => s.channel === CH.onSessionHibernated)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes a concurrent resume wait for an in-flight reap instead of deduping", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      // SIGTERM acknowledged but the process lingers: the reap is observable.
      rpc.kill.mockImplementation(() => {});

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(true); // kill in flight, entry not reaped

      const resuming = resumeRpc(manager); // must not dedupe against the dying entry
      await flush();
      rpc.exit(0); // the reap completes
      await resuming;

      expect(RpcClientMock).toHaveBeenCalledTimes(2);
      expect(manager.liveCount).toBe(1);
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes a concurrent delete wait for an in-flight reap instead of re-killing", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry, sent } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      // SIGTERM acknowledged but the process lingers: the reap is observable.
      rpc.kill.mockImplementation(() => {});

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(true); // kill in flight, entry not reaped

      const deleting = manager.deleteSession(TAB, false); // must wait out the reap
      await flush();
      // Pre-fix, killAndReap had already re-killed the dying entry by here.
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(registry.sessions.some((s) => s.tabId === TAB)).toBe(true);

      rpc.exit(0); // the reap completes: hibernated fires while the session exists
      await deleting;

      // One hibernated, emitted before the delete removed anything.
      expect(sent.filter((s) => s.channel === CH.onSessionHibernated)).toHaveLength(1);
      expect(manager.isLive(TAB)).toBe(false);
      expect(registry.sessions.some((s) => s.tabId === TAB)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it("never hibernates the tab being viewed (issue #266)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      manager.setViewedTab("c1", TAB);
      rpc.frame({ type: "agent_end" });
      await keepViewing(manager, "c1", TAB, WINDOW * 3); // still being viewed

      // The guard precedes the probe: no get_state, no kill, still live.
      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hibernates a previously viewed tab once no renderer views it (issue #266)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      manager.setViewedTab("c1", TAB);
      rpc.frame({ type: "agent_end" });
      await keepViewing(manager, "c1", TAB, WINDOW); // check 1: viewed → re-arm
      manager.setViewedTab("c1", null); // the renderer looks away
      await vi.advanceTimersByTimeAsync(WINDOW); // check 2: unviewed → probe
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hibernates once the viewed report goes stale (issue #266)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      manager.setViewedTab("c1", TAB);
      rpc.frame({ type: "agent_end" });
      // No heartbeat: the renderer is gone, and the t=0 report is 30 min old
      // — past the 15-min freshness — at the first check (issue #266).
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps protecting while any of several renderers views the tab (issue #266)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      manager.setViewedTab("c1", TAB);
      manager.setViewedTab("c2", TAB);
      rpc.frame({ type: "agent_end" });
      // c1 stops heartbeating; c2 keeps viewing → re-arm, no probe.
      await keepViewing(manager, "c2", TAB, WINDOW);
      manager.setViewedTab("c1", null);
      await keepViewing(manager, "c2", TAB, WINDOW); // still viewed by c2 → re-arm
      expect(rpc.send).not.toHaveBeenCalled();
      manager.setViewedTab("c2", null);
      await vi.advanceTimersByTimeAsync(WINDOW); // unviewed → probe
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the persisted Plan mode after a hibernate (issue #263)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry, sent } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      // The status frame re-arms the idle clock, so one full window after the
      // last frame covers the check (issue #246).
      rpc.frame(planStatusFrame("p263", true));
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(registry.sessions.find((s) => s.tabId === TAB)?.agentMode).toBe("plan");
      expect(rpc.send).toHaveBeenCalledTimes(1);
      expect(rpc.send.mock.calls[0]![0]).toMatchObject({ type: "get_state" });

      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(false);
      expect(sent.filter((s) => s.channel === CH.onSessionHibernated)).toHaveLength(1);

      await resumeRpc(manager);
      const commands = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as
        | Array<{ message?: unknown }>
        | undefined;
      expect(commands?.map((command) => command.message)).toContain(Core.planMessage(true, "html"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a Build session in Build after a hibernate (issue #263)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      expect(rpc.send).toHaveBeenCalledTimes(1);
      expect(rpc.send.mock.calls[0]![0]).toMatchObject({ type: "get_state" });
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(false);
      expect(sent.filter((s) => s.channel === CH.onSessionHibernated)).toHaveLength(1);

      await resumeRpc(manager);
      const commands = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as
        | Array<{ message?: unknown }>
        | undefined;
      expect(commands?.map((command) => command.message)).toContain(Core.planMessage(false, "html"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a handed-off planning source and preserves its files (issue #238, #840)", async () => {
    const { manager, registry, rpc, sent, sessionsRoot } = await readyHandoff();
    const sentinel = path.join(sessionsRoot, LINEAGE, "source.jsonl");
    fs.writeFileSync(sentinel, "source transcript\n");
    rpc.kill.mockImplementation(() => rpc.exit(0));

    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);

    await expect(result).resolves.toBe(true);
    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(sent.filter((event) => event.channel === CH.onSessionHibernated)).toEqual([
      { channel: CH.onSessionHibernated, args: [TAB] },
    ]);
    expect(manager.isLive(TAB)).toBe(false);
    expect(registry.sessions.some((record) => record.tabId === TAB)).toBe(true);
    expect(fs.readFileSync(sentinel, "utf8")).toBe("source transcript\n");
  });

  it("a successful handoff hibernation leaves one breadcrumb and no exit row (issue #413)", async () => {
    const { manager, rpc, crumbs } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));
    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    await expect(result).resolves.toBe(true);
    expect(crumbs.map((entry) => entry.kind)).toEqual([
      "spawn-attempt",
      "session-resume",
      "session-hibernate",
    ]);
  });

  it("hibernation destroys the browser pane page and listener but keeps the last URL for the resume (#519)", async () => {
    const { manager, rpc, sent } = await readyHandoff();
    await manager.browserPaneEnsure(TAB);
    const page = fakeBrowserPanes[0]!;
    // The agent visited a page; its URL is the pane's memory.
    manager.browserPanes.navigate(TAB, { action: "goto", url: "https://example.com/docs" });
    await flush();
    expect(page.loadURL).toHaveBeenLastCalledWith("https://example.com/docs");
    page.commitNavigation();
    const listener = fakePaneListeners[0]!;
    sent.length = 0;

    rpc.kill.mockImplementation(() => rpc.exit(0));
    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    await expect(result).resolves.toBe(true);
    expect(page.destroy).toHaveBeenCalledTimes(1);
    expect(listener.close).toHaveBeenCalledTimes(1);
    // The pane's dead-state row precedes the hibernated row, so the renderer
    // never shows a live pane on a hibernated tab.
    const order = sent
      .filter((s) => s.channel === CH.onBrowserPaneState || s.channel === CH.onSessionHibernated)
      .map((s) => s.channel);
    expect(order).toEqual([CH.onBrowserPaneState, CH.onSessionHibernated]);

    await resumeRpc(manager);
    expect(fakePaneListeners).toHaveLength(2);
    await manager.browserPaneEnsure(TAB);
    expect(fakeBrowserPanes).toHaveLength(2);
    expect(fakeBrowserPanes[1]!.loadURL).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("ignores viewed-tab and post-verdict settle guards for a handoff stop (issue #840)", async () => {
    const { manager, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));
    manager.setViewedTab("renderer", TAB);
    rpc.frame(proposalFrame("handoff-plan"));
    manager.rpcSend(TAB, {
      type: "extension_ui_response",
      id: "handoff-plan",
      value: Core.PLAN_EXECUTE,
    });

    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);

    await expect(result).resolves.toBe(true);
    expect(rpc.kill).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid handoff relations before stopping anything (issue #840)", async () => {
    const selfRef = await readyHandoff();
    await expect(selfRef.manager.hibernatePlanSource(TAB, TAB)).rejects.toThrow(
      "plan source and implementation must be different sessions",
    );
    expect(selfRef.rpc.kill).not.toHaveBeenCalled();
    expect(selfRef.manager.isLive(TAB)).toBe(true);

    const unrelated = await readyHandoff();
    unrelated.registry.updateSession(IMPLEMENTATION_TAB, {
      planImplementationSource: {
        sourceTabId: "another-source",
        planTitle: "add auth",
        planFilePath: "local://auth-plan.html",
      },
    });
    await expect(
      unrelated.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).rejects.toThrow("does not belong");
    expect(unrelated.rpc.send).not.toHaveBeenCalled();
    expect(unrelated.rpc.kill).not.toHaveBeenCalled();

    const crossProject = await readyHandoff();
    crossProject.registry.updateSession(IMPLEMENTATION_TAB, { projectCwd: "/other" });
    await expect(
      crossProject.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).rejects.toThrow("same project");
    expect(crossProject.rpc.send).not.toHaveBeenCalled();
    expect(crossProject.rpc.kill).not.toHaveBeenCalled();

    const nonRpc = setup({ mode: "pty" });
    addImplementation(nonRpc.registry);
    await resume(nonRpc.manager);
    await expect(
      nonRpc.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).rejects.toThrow("rpc-ui mode");
    expect(fakePtys[0]!.kill).not.toHaveBeenCalled();

    const unknown = setup({ mode: "rpc-ui" });
    await expect(
      unknown.manager.hibernatePlanSource("missing-source", IMPLEMENTATION_TAB),
    ).rejects.toThrow("unknown plan source tab");
    await expect(
      unknown.manager.hibernatePlanSource(TAB, "missing-implementation"),
    ).rejects.toThrow("unknown plan implementation tab");
  });

  it("stops a handoff source with a running turn or blocking dialog (issue #840)", async () => {
    const running = await readyHandoff();
    running.rpc.kill.mockImplementation(() => running.rpc.exit(0));
    running.rpc.frame({ type: "agent_start" });
    await expect(
      running.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);
    expect(running.manager.isLive(TAB)).toBe(false);

    const blocked = await readyHandoff();
    blocked.rpc.kill.mockImplementation(() => blocked.rpc.exit(0));
    blocked.rpc.frame({
      type: "extension_ui_request",
      id: "question",
      method: "select",
      title: "Choose",
    });
    await expect(
      blocked.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);
    expect(blocked.manager.isLive(TAB)).toBe(false);
  });

  it("stops a handed-off source with idle hibernation disabled (issue #840)", async () => {
    const { manager, registry, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));
    registry.setSetting("hibernateIdleMinutes", 0);

    await expect(
      manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);
    expect(manager.isLive(TAB)).toBe(false);
  });

  it("is idempotent when the planning source is already dormant (issue #840)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    addImplementation(registry);

    await expect(
      manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);
  });

  it("stops a handed-off source during boot without probing (issue #840)", async () => {
    const harness = setup({ mode: "rpc-ui" });
    addImplementation(harness.registry);
    await resumeRpc(harness.manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));

    // No frame has passed yet (booting) and the probe never answers — the
    // seed ACK alone authorizes the stop (issue #840).
    await expect(
      harness.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);

    expect(rpc.send).not.toHaveBeenCalled();
    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(harness.manager.isLive(TAB)).toBe(false);
  });

  it("keeps a queued resume waiting for an in-flight handoff reap (issue #840)", async () => {
    const { manager, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => {});

    const hibernating = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    await flush();
    const resuming = resumeRpc(manager);
    await flush();
    rpc.exit(0);

    await expect(hibernating).resolves.toBe(true);
    await resuming;
    expect(RpcClientMock).toHaveBeenCalledTimes(2);
    expect(manager.liveCount).toBe(1);
  });

  it("reaps once for concurrent identical handoff requests (issue #840)", async () => {
    const { manager, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));

    const [first, second] = await Promise.all([
      manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
      manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ]);

    expect([first, second]).toEqual([true, true]);
    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(manager.liveCount).toBe(0);
  });

  it("serializes a queued delete and validates the registry after it deletes (issue #840)", async () => {
    const { manager, registry, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => {}); // the reap lingers: later ops queue behind it
    const hibernating = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    const deleting = manager.deleteSession(TAB, false);
    const second = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    rpc.exit(0);

    await expect(hibernating).resolves.toBe(true);
    await expect(deleting).resolves.toEqual({ deleted: [TAB], failed: [] });
    await expect(second).rejects.toThrow("unknown plan source tab");
    expect(registry.sessions.find((s) => s.tabId === TAB)).toBeUndefined();
    expect(rpc.kill).toHaveBeenCalledTimes(1);
  });

  it("protects a successor process when the captured entry is replaced or absent (issue #840)", async () => {
    vi.useFakeTimers();
    try {
      const replaced = await readyHandoff();
      // The relaunch reap lingers until SIGKILL; the queued handoff stop
      // must never touch the successor the relaunch spawns.
      replaced.rpc.kill.mockImplementation((signal) => {
        if (signal === "SIGKILL") replaced.rpc.exit(0);
      });
      const restarting = replaced.manager.restart(TAB);
      const queued = replaced.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
      await vi.advanceTimersByTimeAsync(3_000); // SIGTERM ignored; SIGKILL lands
      await restarting;
      const successor = rpcInstances.at(-1)!;

      await expect(queued).resolves.toBe(false);
      expect(successor.kill).not.toHaveBeenCalled();
      expect(replaced.manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    const absent = setup({ mode: "rpc-ui" });
    addImplementation(absent.registry);
    const resuming = resumeRpc(absent.manager);
    const early = absent.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);

    await expect(early).resolves.toBe(true);
    await resuming;
    expect(rpcInstances.at(-1)!.kill).not.toHaveBeenCalled();
    expect(absent.manager.isLive(TAB)).toBe(true);
  });

  it("returns false and leaves the source live when it survives SIGKILL (issue #840)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, rpc, sent } = await readyHandoff();
      const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
      await vi.advanceTimersByTimeAsync(5_000); // SIGTERM grace + SIGKILL observation

      await expect(result).resolves.toBe(false);
      expect(rpc.kill).toHaveBeenCalledTimes(2);
      expect(rpc.kill.mock.calls[1]![0]).toBe("SIGKILL");
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((event) => event.channel === CH.onSessionHibernated)).toBe(false);

      // The failed reap hands the source back to the normal exit path: a
      // later natural exit is a plain exit, not a phantom hibernation.
      rpc.exit(0);
      expect(sent.some((event) => event.channel === CH.onPtyExit)).toBe(true);
      expect(sent.filter((event) => event.channel === CH.onSessionHibernated)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never idle-hibernates the project's last active session (issue #304)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW * 3);

      // The exemption precedes the probe: no get_state, no kill, still live.
      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hibernates an idle session once a dormant sibling is more recently active (issue #304)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
      expect(manager.liveCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores more recently active sessions in other projects (issue #304)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      registry.addSession(
        ownedSessionRecord({
          tabId: "tab-other",
          sessionId: null,
          lineageDir: "omp-ui--other--99999999-8888-7777-6666-555555555555",
          projectCwd: "/other",
          mode: "rpc-ui",
          cachedModified: "2026-07-29T12:00:00.000Z",
        }),
      );
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW * 2);

      expect(rpc.send).not.toHaveBeenCalled();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("breaks recency ties to the earlier registry record (issue #304)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      // Same recency key as TAB (cachedModified null, equal launchedAt);
      // addSession splices the sibling ahead of TAB, so it wins the tie.
      addNewerSibling(registry, { cachedModified: null });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("chats as one recency group (issue #894)", () => {
    const chatsRoot = (): string => path.join(base, "chats");
    const addChat = (registry: Core.Registry, tabId: string, cachedModified: string): void => {
      registry.addSession(
        ownedSessionRecord({
          tabId,
          lineageDir: `omp-ui--chat--${tabId}`,
          projectCwd: Core.chatDirPath(chatsRoot()),
          chat: true,
          cachedModified,
        }),
      );
    };
    const resumeTab = (manager: SessionManager, tabId: string): Promise<{ tabId: string }> =>
      manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

    it("hibernates the older of two idle chats and keeps the newest warm", async () => {
      vi.useFakeTimers();
      try {
        const { manager, sent, registry } = setup({ mode: "rpc-ui" });
        addChat(registry, "chat-old", "2026-07-29T11:00:00.000Z");
        addChat(registry, "chat-new", "2026-07-29T12:00:00.000Z");
        await resumeTab(manager, "chat-old");
        await resumeTab(manager, "chat-new");
        const [oldRpc, newRpc] = [rpcInstances[0]!, rpcInstances[1]!];
        oldRpc.kill.mockImplementation(() => oldRpc.exit(0));
        newRpc.kill.mockImplementation(() => newRpc.exit(0));

        oldRpc.frame({ type: "agent_end" });
        newRpc.frame({ type: "agent_end" });
        await vi.advanceTimersByTimeAsync(WINDOW);
        cleanProbe(oldRpc);
        await flush();

        expect(oldRpc.kill).toHaveBeenCalledTimes(1);
        expect(sent.some((s) => s.channel === CH.onSessionHibernated && s.args[0] === "chat-old")).toBe(true);
        expect(newRpc.send).not.toHaveBeenCalled();
        expect(manager.isLive("chat-new")).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a more recently active chat does not shield the project's last session", async () => {
      vi.useFakeTimers();
      try {
        const { manager, sent, registry } = setup({ mode: "rpc-ui" });
        // TAB (launchedAt 10:00) is /proj's only session; the newer chat is
        // in the chats group, so TAB stays the project's last active session.
        addChat(registry, "chat-newest", "2026-07-29T13:00:00.000Z");
        await resume(manager);
        const projectRpc = rpcInstances[0]!;
        projectRpc.frame({ type: "agent_end" });
        await vi.advanceTimersByTimeAsync(WINDOW * 2);
        // A newer chat is not a sibling of TAB: TAB stays warm.
        expect(projectRpc.send).not.toHaveBeenCalled();
        expect(manager.isLive(TAB)).toBe(true);
        expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a lone chat stays warm beside more recently active project sessions", async () => {
      vi.useFakeTimers();
      try {
        const { manager, sent, registry } = setup({ mode: "rpc-ui" });
        addChat(registry, "chat-lone", "2026-07-29T09:00:00.000Z");
        addNewerSibling(registry);
        await resumeTab(manager, "chat-lone");
        const chatRpc = rpcInstances[0]!;
        chatRpc.frame({ type: "agent_end" });
        await vi.advanceTimersByTimeAsync(WINDOW * 2);
        expect(chatRpc.send).not.toHaveBeenCalled();
        expect(manager.isLive("chat-lone")).toBe(true);
        expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("hibernates on the next window after a newer session appears (issue #304)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      await vi.advanceTimersByTimeAsync(WINDOW); // last active: guard re-arms
      expect(rpc.send).not.toHaveBeenCalled();

      addNewerSibling(registry); // a more recently active session joins the project
      await vi.advanceTimersByTimeAsync(WINDOW); // re-check drops the exemption
      cleanProbe(rpc);
      await flush();

      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still hibernates a handed-off source that is the project's last active session (issue #304)", async () => {
    const { manager, registry, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));
    // Make TAB strictly the most recently active session in /proj.
    registry.updateSession(TAB, { cachedModified: "2026-08-01T00:00:00.000Z" });

    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);

    await expect(result).resolves.toBe(true);
    expect(rpc.kill).toHaveBeenCalledTimes(1);
  });

  /** One goal_updated event as omp publishes it natively (issue #381, ADR-0046). */
  const goalFrame = (
    rpc: (typeof rpcInstances)[number],
    goal: { status: string } | null,
  ): void => {
    const nativeGoal =
      goal === null
        ? null
        : {
            id: "g1",
            objective: "finish the migration",
            status: goal.status,
            tokensUsed: 10,
            timeUsedSeconds: 5,
            createdAt: 1,
            updatedAt: 1,
          };
    rpc.frame({
      type: "goal_updated",
      goal: nativeGoal,
      ...(nativeGoal === null
        ? {}
        : {
            state: {
              enabled: goal?.status === "active" || goal?.status === "budget-limited",
              mode: "active",
              goal: nativeGoal,
            },
          }),
    });
  };
  /** One vibe snapshot as the session's own bridge publishes it (issue #683). */
  let vibeRevision = 0;
  const vibeFrame = (
    rpc: (typeof rpcInstances)[number],
    workers: Array<{ state: string; killed: boolean; queued: number }>,
    enabled = true,
  ): void => {
    vibeRevision += 1;
    rpc.frame({
      type: "extension_ui_request",
      id: "vibe-frame-" + vibeRevision,
      method: "setStatus",
      statusKey: Core.VIBE_STATUS_KEY,
      statusText: JSON.stringify({
        version: 1,
        processKey: "proc-vibe",
        sessionId: "session-1",
        revision: vibeRevision,
        available: true,
        unavailable: null,
        enabled,
        workers: workers.map((worker, index) => ({
          id: "Worker" + index,
          cli: "fast",
          state: worker.state,
          killed: worker.killed,
          model: null,
          turns: 1,
          queued: worker.queued,
          turnMessage: null,
          currentTool: null,
          lastIntent: null,
          createdAt: 1,
        })),
        result: null,
      }),
    });
  };

  it("never idles out a session whose vibe workers are still running (issue #683)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      vibeFrame(rpc, [{ state: "running", killed: false, queued: 0 }]);
      await vi.advanceTimersByTimeAsync(WINDOW);
      await flush();
      expect(rpc.kill).not.toHaveBeenCalled();
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      expect(manager.liveCount).toBe(1);

      // A settled worker keeps the roster but owns no loop: idle rules apply.
      vibeFrame(rpc, [{ state: "idle", killed: false, queued: 0 }]);
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.liveCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never idles out a session whose goal is still working (issue #381)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, sent, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      goalFrame(rpc, { status: "active" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      await flush();

      expect(rpc.kill).not.toHaveBeenCalled();
      expect(sent.some((s) => s.channel === CH.onSessionHibernated)).toBe(false);
      expect(manager.liveCount).toBe(1);

      // Pausing is what makes the session idle-able again; the goal stays put.
      goalFrame(rpc, { status: "paused" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
      expect(manager.liveCount).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a dropped goal stops keeping a hidden tab alive (issue #381)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      addNewerSibling(registry);
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      rpc.kill.mockImplementation(() => rpc.exit(0));

      rpc.frame({ type: "agent_end" });
      goalFrame(rpc, { status: "active" });
      await vi.advanceTimersByTimeAsync(WINDOW);
      await flush();
      expect(rpc.kill).not.toHaveBeenCalled();

      // A dropped goal is no protection at all.
      goalFrame(rpc, null);
      await vi.advanceTimersByTimeAsync(WINDOW);
      cleanProbe(rpc);
      await flush();
      expect(rpc.kill).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a handed-off source even while its goal or vibe work is live (issue #840)", async () => {
    const { manager, registry, rpc } = await readyHandoff();
    rpc.kill.mockImplementation(() => rpc.exit(0));
    goalFrame(rpc, { status: "active" });

    const result = manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB);
    await expect(result).resolves.toBe(true);
    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(registry.sessions.find((s) => s.tabId === TAB)).toBeDefined();

    const vibe = await readyHandoff();
    vibe.rpc.kill.mockImplementation(() => vibe.rpc.exit(0));
    vibeFrame(vibe.rpc, [{ state: "running", killed: false, queued: 0 }]);
    await expect(
      vibe.manager.hibernatePlanSource(TAB, IMPLEMENTATION_TAB),
    ).resolves.toBe(true);
    expect(vibe.rpc.kill).toHaveBeenCalledTimes(1);
  });
});

describe("merged-finish settle (issue #924)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

  it("reaps a live rpc-ui session as hibernation: one kill, hibernated row, no exit event", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;
    rpc.kill.mockImplementation(() => rpc.exit(0));

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(sent.filter((event) => event.channel === CH.onSessionHibernated)).toEqual([
      { channel: CH.onSessionHibernated, args: [TAB] },
    ]);
    // The suppressExit discipline: a settled rpc-ui row is dormant, never an exit.
    expect(sent.some((event) => event.channel === CH.onPtyExit)).toBe(false);
    expect(manager.isLive(TAB)).toBe(false);
  });

  it("settles a PTY session terminate-style: signal, ordinary exit event, dormant row", async () => {
    nextPtyDiesOn = "default";
    const { manager, sent, crumbs } = setup();
    await resume(manager);
    const pty = fakePtys[0]!;

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(pty.signals).toEqual(["default"]);
    // Manual-terminate parity down to the breadcrumb and exit rows.
    expect(crumbs.map((entry) => entry.kind)).toEqual([
      "spawn-attempt",
      "session-resume",
      "session-terminate",
      "session-exit",
    ]);
    expect(sent.some((event) => event.channel === CH.onPtyExit)).toBe(true);
    expect(sent.some((event) => event.channel === CH.onSessionHibernated)).toBe(false);
    expect(manager.isLive(TAB)).toBe(false);
  });

  it("a settle kills the tab's drawer shell, live or dormant", async () => {
    const live = setup({ mode: "rpc-ui" });
    await resumeRpc(live.manager);
    const rpc = rpcInstances[0]!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    live.manager.launchShell(TAB, PROJECT, 80, 24);
    const liveShell = fakeShells.at(-1)!;
    await live.manager.settleSession(TAB);
    expect(liveShell.kill).toHaveBeenCalledOnce();

    const dormant = setup();
    dormant.manager.launchShell(TAB, PROJECT, 80, 24);
    const dormantShell = fakeShells.at(-1)!;
    expect(dormantShell).not.toBe(liveShell);
    await dormant.manager.settleSession(TAB);
    expect(dormantShell.kill).toHaveBeenCalledOnce();
  });

  it("an already-dormant session settles with nothing to reap", async () => {
    const { manager, sent } = setup();

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(fakePtys).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("settles unconditionally: the idle-hibernation setting is never consulted", async () => {
    const { manager } = setup({ mode: "rpc-ui", hibernateIdleMinutes: 0 });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;
    rpc.kill.mockImplementation(() => rpc.exit(0));

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(rpc.kill).toHaveBeenCalledTimes(1);
    expect(manager.isLive(TAB)).toBe(false);
  });

  it("protects a successor: a resume that replaces the capture is never reaped", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      // The relaunch reap lingers until SIGKILL; the queued settle must
      // never touch the successor the relaunch spawns (same discipline as
      // hibernatePlanSource's replacement guard, issue #840).
      rpc.kill.mockImplementation((signal) => {
        if (signal === "SIGKILL") rpc.exit(0);
      });
      const restarting = manager.restart(TAB);
      const settling = manager.settleSession(TAB);
      await vi.advanceTimersByTimeAsync(3_000); // SIGTERM ignored; SIGKILL lands
      await restarting;
      const successor = rpcInstances.at(-1)!;

      await expect(settling).resolves.toBe(false);
      expect(successor.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns false and leaves the session live when the child survives SIGKILL", async () => {
    vi.useFakeTimers();
    try {
      const { manager } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const rpc = rpcInstances[0]!;
      const settling = manager.settleSession(TAB);
      await vi.advanceTimersByTimeAsync(5_000); // SIGTERM grace + SIGKILL observation

      await expect(settling).resolves.toBe(false);
      // Escalates exactly like the plan-handoff reap: SIGTERM, then SIGKILL.
      expect(rpc.kill.mock.calls.map((call) => call[0])).toEqual([undefined, "SIGKILL"]);
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("queues behind the release's relaunch: the settle reaps the successor, never a mid-release death", { timeout: 30_000 }, async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    registry.addProject(project);
    const branch = "omp-ui/wt-settle";
    const worktreePath = Core.mintWorktreePath(path.join(base, "worktrees"), project, branch);
    nextPtyDiesOn = "default";
    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch, baseRef: null, baseBranch: null } },
    });
    const predecessor = fakePtys[0]!;
    fs.writeFileSync(path.join(worktreePath, "one.txt"), "one\n");
    await execFileP("git", ["add", "one.txt"], { cwd: worktreePath });
    await execFileP("git", ["commit", "-q", "-m", "one"], { cwd: worktreePath });
    await execFileP("git", ["merge", "-q", "--no-ff", "-m", "fold", branch], { cwd: project });

    // The dialog's order, one awaited step at a time: the release relaunches
    // into the project checkout, and only then does the settle capture.
    await manager.releaseWorktree(tabId, { keepBranch: false, mergedInto: branch });
    expect(predecessor.signals).toEqual(["default"]); // the release's own reap
    expect(manager.isLive(tabId)).toBe(true);

    await expect(manager.settleSession(tabId)).resolves.toBe(true);

    // The kill lands on the relaunched child (fakePtys[1]); the pre-release
    // child carries only the release's signal, never a second from settle.
    expect(fakePtys[1]!.signals).toEqual(["default"]);
    expect(predecessor.signals).toEqual(["default"]);
    expect(manager.isLive(tabId)).toBe(false);
  });

  it("clears a snooze on settle so the row files to Settled (issue #980)", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: Date.now() + 60_000 });
    broadcast.mockClear();

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({ snoozed: false, snoozedUntilMs: null });
    expect(broadcast).toHaveBeenCalled();
  });

  it("clears the snooze of an already-dormant snoozed session", async () => {
    const { manager, registry } = setup();
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: null });

    await expect(manager.settleSession(TAB)).resolves.toBe(true);

    expect(registry.sessions.find((s) => s.tabId === TAB)?.snoozed).toBe(false);
  });

  it("keeps the snooze when the reap fails: the session is still live", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: null });
      const settling = manager.settleSession(TAB);
      await vi.advanceTimersByTimeAsync(5_000); // child ignores SIGTERM and SIGKILL

      await expect(settling).resolves.toBe(false);
      expect(registry.sessions.find((s) => s.tabId === TAB)?.snoozed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("snooze-park reaps an idle native session without setting settledAtMs, and resume/prompt/view clear snooze & reminder (#1323)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances[0]!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    // Arm the tracker past boot.
    rpc.frame({ type: "agent_end" });
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: Date.now() + 86_400_000, settledAtMs: null });
    manager.requestSnoozePark(TAB);
    // Answer the pre-kill get_state probe as idle.
    const sentCmds = rpc.send.mock.calls.map((call: unknown[]) => call[0]);
    const probe = sentCmds.find(
      (cmd): cmd is { type: "get_state"; id: string } =>
        typeof cmd === "object" && cmd !== null && "type" in cmd && cmd.type === "get_state" && "id" in cmd && typeof cmd.id === "string",
    );
    expect(probe).toBeDefined();
    rpc.frame({
      type: "response",
      id: probe!.id,
      command: "get_state",
      success: true,
      data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
    });
    await vi.waitFor(() => expect(manager.isLive(TAB)).toBe(false));
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      snoozed: true,
      settledAtMs: null,
    });

    // Simulate expiry stamping reminderAtMs, then resume: clears snoozed, snoozedUntilMs, reminderAtMs.
    registry.updateSession(TAB, { snoozed: false, snoozedUntilMs: null, reminderAtMs: Date.now() });
    await resumeRpc(manager);
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
    });

    // Viewing a live reminded session clears reminderAtMs.
    registry.updateSession(TAB, { reminderAtMs: Date.now() });
    manager.setViewedTab("desktop", TAB);
    expect(registry.sessions.find((s) => s.tabId === TAB)?.reminderAtMs).toBeNull();

    // Sending a human prompt to a live snoozed session clears snooze and reminder.
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: Date.now() + 60_000, reminderAtMs: null });
    manager.rpcSend(TAB, { type: "prompt", id: "u1", message: "back to work" });
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
    });
  });

  it("refuses an oversized multi-image prompt over 64 MiB with a correlated error without writing to stdin or clearing snooze (#1483)", async () => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    rpc.send.mockClear();
    sent.length = 0;
    const snoozeUntil = Date.now() + 60_000;
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: snoozeUntil, reminderAtMs: null });

    const chunk = "A".repeat(22 * 1024 * 1024);
    manager.rpcSend(TAB, {
      type: "prompt",
      id: "oversized-prompt-1",
      message: "inspect these images",
      images: [
        { type: "image", mimeType: "image/png", data: chunk },
        { type: "image", mimeType: "image/png", data: chunk },
        { type: "image", mimeType: "image/png", data: chunk },
      ],
    });

    expect(rpc.send).not.toHaveBeenCalled();
    expect(registry.sessions.find((s) => s.tabId === TAB)).toMatchObject({
      snoozed: true,
      snoozedUntilMs: snoozeUntil,
    });
    const responseFrames = sent
      .filter((entry) => entry.channel === Core.CH.onRpcFrame)
      .map((entry) => entry.args[1] as Record<string, unknown>);
    expect(responseFrames).toContainEqual(
      expect.objectContaining({
        type: "response",
        id: "oversized-prompt-1",
        command: "prompt",
        success: false,
        error: expect.stringContaining("64 MiB"),
      }),
    );
  });

  it("snooze-park leaves a live PTY session running (#1323)", async () => {
    const { manager, registry } = setup({ mode: "pty" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: null });
    manager.requestSnoozePark(TAB);
    await Promise.resolve();
    expect(manager.isLive(TAB)).toBe(true);
  });

  it("cancels a probing snooze-park when unsnoozed or prompted before SIGTERM, and delivers a prompt sent mid-reap on the resumed process (#1323)", async () => {
    vi.useFakeTimers();
    try {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      await resumeRpc(manager);
      const first = rpcInstances[0]!;
      first.frame({ type: "agent_end" });

      // Part 1: unsnooze while get_state probe is in flight cancels before SIGTERM.
      registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: null });
      manager.requestSnoozePark(TAB);
      const probe1 = first.send.mock.calls
        .map((c: unknown[]) => c[0])
        .find((cmd): cmd is { type: "get_state"; id: string } =>
          typeof cmd === "object" && cmd !== null && "type" in cmd && cmd.type === "get_state",
        );
      expect(probe1).toBeDefined();
      registry.updateSession(TAB, { snoozed: false, snoozedUntilMs: null });
      const cancelled = manager.cancelSnoozePark(TAB);
      first.frame({
        type: "response",
        id: probe1!.id,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      });
      await cancelled;
      expect(first.kill).not.toHaveBeenCalled();
      expect(manager.isLive(TAB)).toBe(true);

      // Part 2: prompt arriving during the SIGTERM/grace window clears snooze,
      // waits out the in-flight reap, resumes the session, and delivers the prompt.
      first.send.mockClear();
      first.kill.mockImplementation(() => {
        // Simulate SIGTERM accepted (rpc.dead === true) while process lingers in grace window.
        Object.defineProperty(first, "dead", { value: true, configurable: true });
      });
      registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: null });
      manager.requestSnoozePark(TAB);
      const probe2 = first.send.mock.calls
        .map((c: unknown[]) => c[0])
        .find((cmd): cmd is { type: "get_state"; id: string } =>
          typeof cmd === "object" && cmd !== null && "type" in cmd && cmd.type === "get_state",
        );
      expect(probe2).toBeDefined();
      first.frame({
        type: "response",
        id: probe2!.id,
        command: "get_state",
        success: true,
        data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(first.kill).toHaveBeenCalledTimes(1);
      expect(manager.isLive(TAB)).toBe(true); // lingering in SIGTERM grace window

      const userPrompt = { type: "prompt", id: "mid-reap-1", message: "actually keep going" };
      manager.rpcSend(TAB, userPrompt);
      expect(registry.sessions.find((s) => s.tabId === TAB)?.snoozed).toBe(false);
      // Must not be written into the dying process.
      expect(
        first.send.mock.calls.some(
          (c: unknown[]) => typeof c[0] === "object" && c[0] !== null && "id" in c[0] && c[0].id === "mid-reap-1",
        ),
      ).toBe(false);

      // Complete the reap of the first process; queued resume starts the replacement and delivers the prompt on ready.
      first.exit(0);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(RpcClientMock).toHaveBeenCalledTimes(2));
      const secondOpts = RpcClientMock.mock.calls[1]![0] as Core.RpcClientOpts;
      const initial = typeof secondOpts.initialCommands === "function"
        ? secondOpts.initialCommands()
        : (secondOpts.initialCommands ?? []);
      expect(initial).toContainEqual(userPrompt);
      expect(manager.isLive(TAB)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists settledAtMs across settle, hibernate, resume, and killAll (issue #1137)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    // Fresh spawn starts unsettled (settledAtMs: null).
    expect(registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs).toBeNull();
    await resumeRpc(manager);
    const first = rpcInstances[0]!;
    first.kill.mockImplementation(() => first.exit(0));

    const beforeSettle = Date.now();
    await expect(manager.settleSession(TAB)).resolves.toBe(true);
    const settledStamp = registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs;
    expect(typeof settledStamp).toBe("number");
    expect(settledStamp!).toBeGreaterThanOrEqual(beforeSettle);

    // Resuming clears settledAtMs back to null.
    await resumeRpc(manager);
    expect(registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs).toBeNull();

    // App quit (killAll) and unexpected child exit leave settledAtMs: null untouched.
    const second = rpcInstances.at(-1)!;
    second.kill.mockImplementation(() => second.exit(0));
    await manager.killAll();
    expect(registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs).toBeNull();

    await resumeRpc(manager);
    rpcInstances.at(-1)!.exit(1);
    expect(registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs).toBeNull();

    // Settling an already-dormant unsettled session stamps settledAtMs.
    await expect(manager.settleSession(TAB)).resolves.toBe(true);
    expect(typeof registry.sessions.find((s) => s.tabId === TAB)?.settledAtMs).toBe("number");
  });
});

describe("session lifecycle breadcrumbs (issue #413)", () => {
  const kinds = (crumbs: BreadcrumbEntry[]): string[] => crumbs.map((entry) => entry.kind);

  it("marks a resume as session-resume with its mode", async () => {
    const { manager, crumbs } = setup();
    await resume(manager);
    expect(crumbs).toEqual([
      {
        at: new Date(0).toISOString(),
        seq: 1,
        kind: "spawn-attempt",
        detail: `origin=resume mode=unset tab=${TAB}`,
      },
      { at: new Date(0).toISOString(), seq: 2, kind: "session-resume", tabId: TAB, mode: "pty" },
    ]);
  });

  it("marks a fresh spawn as session-spawn", async () => {
    const { manager, crumbs } = setup();
    await manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
    });
    expect(kinds(crumbs)).toEqual(["spawn-attempt", "session-spawn"]);
  });

  it("records the attempt even when validateSpawnSemantics rejects (issue #789)", async () => {
    const { manager, crumbs } = setup();
    await expect(
      manager.spawn({
        origin: "new",
        worktree: null,
        projectCwd: PROJECT,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        planImplementationSource: {
          sourceTabId: "missing-source",
          planTitle: "Ship the handoff",
          planFilePath: "local://plans/ship-the-handoff.md",
        },
      }),
    ).rejects.toThrow("unknown plan source tab missing-source");
    expect(kinds(crumbs)).toEqual(["spawn-attempt"]);
  });

  it("delete suppresses the exit row but not the resume row", async () => {
    nextPtyDiesOn = "default";
    const { manager, crumbs } = setup();
    await resume(manager);
    await manager.deleteSession(TAB, false);
    expect(kinds(crumbs)).toEqual(["spawn-attempt", "session-resume"]);
  });

  it("a dormant mode switch records the target mode; a no-op records nothing", async () => {
    const { manager, crumbs } = setup();
    await manager.switchMode(TAB, "rpc-ui");
    expect(kinds(crumbs)).toEqual(["session-mode"]);
    expect(crumbs[0]).toMatchObject({ tabId: TAB, mode: "rpc-ui" });
    await manager.switchMode(TAB, "rpc-ui");
    expect(kinds(crumbs)).toEqual(["session-mode"]);
  });
});

describe("device pane lifecycle and agent access", () => {
  it("routes only live native sessions and advertises v2 without promoting accepted creation to ready", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    const state: Core.DevicePaneState = {
      serial: null, avd: "new_fold", phase: "provisioning", agent: "detached", error: null, open: true, display: null,
      bindingId: "11111111-2222-4333-8444-555555555555", geometryRevision: 1, rotation: null, posture: null, hingeAngle: null,
      screen: "unknown", inputReady: false,
      capabilities: { rotation: { available: false, reason: "Connecting" }, postures: { available: false, reason: "Connecting", supported: [] } },
      operation: { kind: "create", stage: "creating", avd: "new_fold" }, actionError: null,
    };
    const inventory: Core.DeviceInventory = {
      sdk: { status: "ready", sdkRoot: "/sdk" }, targets: [], profiles: [], images: [],
      creation: { available: true, reason: null, sdkRoot: "/sdk", installCommand: null },
    };
    const ensure = vi.spyOn(manager.devicePanes, "ensure").mockResolvedValue({ state, inventory });
    await expect(manager.devicePaneEnsure("missing")).resolves.toEqual({ status: "missing-session" });
    await expect(manager.devicePaneEnsure(TAB)).resolves.toEqual({ status: "not-live" });
    expect(ensure).not.toHaveBeenCalled();

    await resume(manager);
    await expect(manager.devicePaneEnsure(TAB)).resolves.toEqual({ status: "available", protocolVersion: 2, state, inventory });
    expect(ensure).toHaveBeenCalledTimes(1);

    rpcInstances[0]!.exit(0);
    await expect(manager.devicePaneEnsure(TAB)).resolves.toEqual({ status: "not-live" });
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("refuses terminal sessions before device discovery", async () => {
    const { manager } = setup();
    const ensure = vi.spyOn(manager.devicePanes, "ensure");
    await resume(manager);
    await expect(manager.devicePaneEnsure(TAB)).resolves.toEqual({ status: "terminal" });
    expect(ensure).not.toHaveBeenCalled();
  });

  it.each([
    ["setting off", false, null, false],
    ["setting on", true, null, true],
    ["user-dispatched", true, "user", true],
    ["agent-dispatched", true, "agent", true],
    ["webhook-started", true, "webhook", false],
    ["MCP-started", true, "mcp", false],
    ["routine-started", true, "routine", false],
  ] as const)("preserves device tool registration restrictions for %s", async (_label, access, kind, expected) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("deviceAgentAccess", access);
    if (kind !== null) {
      registry.updateSession(TAB, {
        fleet: { dispatchId: "device-dispatch", batchId: null, dispatchedAt: "2026-11-08T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "source-tab" : null } },
      } as Partial<Core.OwnedSessionRecord>);
    }
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.DEVICE_TOOL_NAME)).toBe(expected);
  });

  it.each([
    ["setting off", false, null, false],
    ["setting on", true, null, true],
    ["user-dispatched", true, "user", true],
    ["agent-dispatched", true, "agent", true],
    ["webhook-started", true, "webhook", false],
    ["MCP-started", true, "mcp", false],
    ["routine-started", true, "routine", false],
  ] as const)("preserves issue tool registration restrictions for %s (ADR-0095)", async (_label, access, kind, expected) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("issueAgentAccess", access);
    if (kind !== null) {
      registry.updateSession(TAB, {
        fleet: { dispatchId: "issue-dispatch", batchId: null, dispatchedAt: "2026-11-15T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "source-tab" : null } },
      } as Partial<Core.OwnedSessionRecord>);
    }
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.ISSUE_DRAFT_TOOL_NAME)).toBe(expected);
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.ISSUE_FILE_TOOL_NAME)).toBe(expected);
  });

  it.each([
    ["setting off", false, true, null, false],
    ["setting on", true, true, null, true],
    ["no theme dep", true, false, null, false],
    ["user-dispatched", true, true, "user", true],
    ["agent-dispatched", true, true, "agent", true],
    ["webhook-started", true, true, "webhook", false],
    ["MCP-started", true, true, "mcp", false],
    ["routine-started", true, true, "routine", false],
  ] as const)("registers the theme tool only when allowed: %s", async (_label, access, wired, kind, expected) => {
    const { manager, registry } = setup({
      mode: "rpc-ui",
      themes: wired
        ? {
            save: async () => ({ ok: false, reason: "invalid", message: "unused" }),
            apply: async () => null,
            list: async () => ({
              mode: "fixed" as const,
              effectiveLabel: "Graphite",
              scheme: "dark" as const,
              motion: true,
              slots: { themeId: "graphite", lightThemeId: "light", darkThemeId: "graphite" },
              themes: [],
            }),
            set: async () => ({ ok: false as const, reason: "unused" }),
          }
        : undefined,
    });
    registry.setSetting("themeAgentAccess", access);
    if (kind !== null) {
      registry.updateSession(TAB, {
        fleet: { dispatchId: "theme-dispatch", batchId: null, dispatchedAt: "2026-11-15T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "source-tab" : null } },
      } as Partial<Core.OwnedSessionRecord>);
    }
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.THEME_TOOL_NAME)).toBe(expected);
  });

  it.each([
    ["setting off", false, null, false],
    ["setting on", true, null, true],
    ["user-dispatched", true, "user", true],
    ["agent-dispatched", true, "agent", true],
    ["webhook-started", true, "webhook", false],
    ["MCP-started", true, "mcp", false],
    ["routine-started", true, "routine", false],
  ] as const)("preserves routine authoring tool registration restrictions for %s (ADR-0100 amendment)", async (_label, access, kind, expected) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("routinesEnabled", access);
    if (kind !== null) {
      registry.updateSession(TAB, {
        fleet: { dispatchId: "routine-dispatch", batchId: null, dispatchedAt: "2026-11-22T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "source-tab" : null } },
      } as Partial<Core.OwnedSessionRecord>);
    }
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.ROUTINE_CREATE_TOOL_NAME)).toBe(expected);
  });

  it.each([
    ["setting off", false, null, false],
    ["setting on", true, null, true],
    ["user-dispatched", true, "user", true],
    ["agent-dispatched", true, "agent", false],
    ["webhook-started", true, "webhook", false],
    ["MCP-started", true, "mcp", false],
    ["routine-started", true, "routine", false],
  ] as const)("registers the agent authoring tools only behind the Persistent Agents gate for %s", async (_label, access, kind, expected) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("persistentAgentsEnabled", access);
    if (kind !== null) {
      registry.updateSession(TAB, {
        fleet: { dispatchId: "agent-authoring-dispatch", batchId: null, dispatchedAt: "2026-12-19T00:00:00.000Z", requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: null } },
      } as Partial<Core.OwnedSessionRecord>);
    }
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    const names = tools.filter((tool: unknown) => Core.isObject(tool) && typeof tool.name === "string" && tool.name.startsWith("omp-ui_agents_")).map((tool: unknown) => (tool as { name: string }).name);
    if (expected) {
      expect(names).toEqual(["omp-ui_agents_propose_create", "omp-ui_agents_update", "omp-ui_agents_list"]);
    } else {
      expect(names).toEqual([]);
    }
  });

  it("never registers the agent authoring tools on a private session", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("persistentAgentsEnabled", true);
    registry.updateSession(TAB, { private: true });
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.AGENTS_PROPOSE_CREATE_TOOL_NAME)).toBe(false);
  });

  // The roster is only recomputed on rpc launch: a gate flipped off while a
  // session is live must still refuse the call at answer time, not just at
  // registration time.
  it("re-checks the Persistent Agents gate at call time for update and list", async () => {
    const authoring = {
      proposeCreate: vi.fn(async () => ({ ok: true as const })),
      update: vi.fn(async (_tabId: string, args: { name: string }) => ({ ok: true as const, agentId: "agent-1", name: args.name, revision: 4, state: "paused" as const, forcedPause: true })),
      list: vi.fn(async () => []),
    };
    const { manager, registry } = setup({ mode: "rpc-ui", agentAuthoring: authoring });
    registry.setSetting("persistentAgentsEnabled", true);
    await resume(manager);
    const rpc = rpcInstances[0]!;
    rpc.inputFrame({ type: "host_tool_call", id: "agents-update-live", toolCallId: "tc-1", toolName: Core.AGENTS_UPDATE_TOOL_NAME, arguments: { name: "Atlas", agentId: "agent-1", expectedRevision: 3 } });
    await vi.waitFor(() => expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "agents-update-live" })));
    expect(authoring.update).toHaveBeenCalledTimes(1);

    registry.setSetting("persistentAgentsEnabled", false);
    rpc.inputFrame({ type: "host_tool_call", id: "agents-update-off", toolCallId: "tc-2", toolName: Core.AGENTS_UPDATE_TOOL_NAME, arguments: { name: "Atlas", agentId: "agent-1", expectedRevision: 3 } });
    await vi.waitFor(() => expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "agents-update-off" })));
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
      id: "agents-update-off", isError: true,
      result: { content: [{ type: "text", text: expect.stringContaining("Persistent Agents is disabled on this host") }] },
    }));
    expect(authoring.update).toHaveBeenCalledTimes(1);

    rpc.inputFrame({ type: "host_tool_call", id: "agents-list-off", toolCallId: "tc-3", toolName: Core.AGENTS_LIST_TOOL_NAME, arguments: {} });
    await vi.waitFor(() => expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "agents-list-off" })));
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
      id: "agents-list-off", isError: true,
      result: { content: [{ type: "text", text: expect.stringContaining("Persistent Agents is disabled on this host") }] },
    }));
    expect(authoring.list).not.toHaveBeenCalled();
  });

  it("refuses agent authoring calls at call time from ineligible swarm worker sessions", async () => {
    const authoring = {
      proposeCreate: vi.fn(async () => ({ ok: true as const })),
      update: vi.fn(async () => ({ ok: true as const, agentId: "agent-1", name: "Atlas", revision: 4, state: "paused" as const, forcedPause: true })),
      list: vi.fn(async () => []),
    };
    const { manager, registry } = setup({ mode: "rpc-ui", agentAuthoring: authoring });
    registry.setSetting("persistentAgentsEnabled", true);
    registry.updateSession(TAB, {
      swarm: { swarmId: "sw-auth", handle: "worker-1", role: "worker", group: null, coordinatorTabId: "coord-1" },
    });
    await resume(manager);
    const rpc = rpcInstances[0]!;
    rpc.inputFrame({ type: "host_tool_call", id: "agents-update-worker", toolCallId: "tc-w1", toolName: Core.AGENTS_UPDATE_TOOL_NAME, arguments: { name: "Atlas", agentId: "agent-1", expectedRevision: 3 } });
    await vi.waitFor(() => expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "agents-update-worker" })));
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
      id: "agents-update-worker",
      isError: true,
      result: { content: [{ type: "text", text: expect.stringContaining("Persistent Agents is disabled on this host") }] },
    }));
    expect(authoring.update).not.toHaveBeenCalled();
  });

  it("never registers the agent authoring tools on non-coordinator swarm workers", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("persistentAgentsEnabled", true);
    registry.updateSession(TAB, {
      swarm: { swarmId: "sw-auth", handle: "worker-1", role: "worker", group: null, coordinatorTabId: "coord-1" },
    });
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.AGENTS_PROPOSE_CREATE_TOOL_NAME)).toBe(false);
  });

  it("never registers the agent authoring tools for plan reviewers", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("persistentAgentsEnabled", true);
    registry.updateSession(TAB, {
      planReview: { linkId: "pl-auth", role: "planner", partnerTabId: "builder-1" },
    } as Partial<Core.OwnedSessionRecord>);
    await resume(manager);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
    const registration = commands.find((command) => command.type === "set_host_tools");
    const tools = Array.isArray(registration?.tools) ? registration.tools : [];
    expect(tools.some((tool: unknown) => Core.isObject(tool) && tool.name === Core.AGENTS_PROPOSE_CREATE_TOOL_NAME)).toBe(false);
  });

  it("settles a stuck device owner command once and fences late results and renderer fallback", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("deviceAgentAccess", true);
    await resume(manager);
    const rpc = rpcInstances[0]!;
    const { promise: command, resolve: finishCommand } = Promise.withResolvers<{ content: Core.HostToolContent[]; isError: boolean }>();
    vi.spyOn(manager.devicePanes, "runAgentCommand").mockReturnValue(command);
    vi.useFakeTimers();
    try {
      rpc.inputFrame({ type: "host_tool_call", id: "device-stuck", toolCallId: "tc-device", toolName: Core.DEVICE_TOOL_NAME, arguments: { args: ["state"] } });
      await vi.advanceTimersByTimeAsync(HOST_ANSWER_WATCHDOG_MS);
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        type: "host_tool_result", id: "device-stuck", isError: true,
        result: { content: [{ type: "text", text: "omp-ui could not answer this request in time" }] },
      }));

      manager.rpcSend(TAB, { type: "host_tool_result", id: "device-stuck", isError: true, result: { content: [{ type: "text", text: "renderer fallback" }] } });
      finishCommand({ content: [{ type: "text", text: "late owner state" }], isError: false });
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      expect(rpc.send.mock.calls.filter(([frame]) => frame.id === "device-stuck")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("browser pane lifecycle (#519, U1)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
  /** Microtask drain: page factory → shared in-flight promise → navigation. */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  /** Opens the pane and commits one navigation so the tab has a URL to remember. */
  const visit = async (manager: SessionManager, url: string): Promise<FakeBrowserPane> => {
    await expect(manager.browserPaneEnsure(TAB)).resolves.toMatchObject({ status: "available" });
    const page = fakeBrowserPanes.at(-1)!;
    manager.browserPaneNavigate(TAB, { action: "goto", url });
    await flush();
    page.commitNavigation();
    return page;
  };

  it("mints the bridge endpoint at rpc spawn and arms the extension with it", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    expect(fakePaneListeners).toHaveLength(1);
    const { url } = fakePaneListeners[0]!;
    expect(url).toMatch(new RegExp(Core.BROWSER_PANE_ENDPOINT_PATTERN));
    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    expect(options?.extensions).toContainEqual(expect.stringMatching(/omp-ui-standing-guidance\.ts$/));
    const arms = standingGuidanceArms(options?.initialCommands as Array<Record<string, unknown>> | undefined);
    expect(arms).toHaveLength(1);
    expect(parseStandingGuidanceArm(arms[0]!).browserPane).toBe(Core.browserPaneStandingGuidance({ renderHtml: true, renderUi: true }));
    // No page until the user opens the pane or the agent connects.
    expect(fakeBrowserPanes).toHaveLength(0);
  });

  it("names no disabled render tool in the armed browserPane section (#1740, #1744)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("renderHtmlAgentAccess", false);
    await resumeRpc(manager);
    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    const arms = standingGuidanceArms(options?.initialCommands as Array<Record<string, unknown>> | undefined);
    expect(arms).toHaveLength(1);
    const browserPane = String(parseStandingGuidanceArm(arms[0]!).browserPane ?? "");
    expect(browserPane).toContain("[omp-ui browser pane]");
    expect(browserPane).not.toContain("omp-ui_render_html");
    expect(browserPane).toContain("omp-ui_render_ui");
  });

  it("answers the ladder head from the tab's lifecycle", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await expect(manager.browserPaneEnsure("nope")).resolves.toEqual({ status: "missing-session" });
    await expect(manager.browserPaneEnsure(TAB)).resolves.toEqual({ status: "not-live" });
    await resumeRpc(manager);
    await expect(manager.browserPaneEnsure(TAB)).resolves.toMatchObject({ status: "available" });
    expect(fakeBrowserPanes).toHaveLength(1);
  });

  it("answers terminal for a pty tab and never mints a listener for it", async () => {
    const { manager } = setup();
    await resume(manager);
    await expect(manager.browserPaneEnsure(TAB)).resolves.toEqual({ status: "terminal" });
    expect(fakePaneListeners).toHaveLength(0);
  });

  it("keeps the page and reuses the listener across a process exit", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const page = await visit(manager, "https://example.com/a");
    rpcInstances[0]!.exit(1);
    expect(page.destroy).not.toHaveBeenCalled();
    expect(fakePaneListeners[0]!.close).not.toHaveBeenCalled();

    await resumeRpc(manager);
    expect(fakePaneListeners).toHaveLength(1);
    const options = RpcClientMock.mock.calls.at(-1)?.[0];
    const arms = standingGuidanceArms(options?.initialCommands as Array<Record<string, unknown>> | undefined);
    expect(arms).toHaveLength(1);
    expect(parseStandingGuidanceArm(arms[0]!).browserPane).toBe(Core.browserPaneStandingGuidance({ renderHtml: true, renderUi: true }));
    expect(fakeBrowserPanes).toHaveLength(1);
  });

  it("delete destroys the page and listener and forgets the URL", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const page = await visit(manager, "https://example.com/a");
    rpcInstances[0]!.kill.mockImplementation(() => rpcInstances[0]!.exit(0));
    sent.length = 0;
    await manager.deleteSession(TAB, false);
    expect(page.destroy).toHaveBeenCalledTimes(1);
    expect(fakePaneListeners[0]!.close).toHaveBeenCalledTimes(1);
    const state = sent.find((s) => s.channel === CH.onBrowserPaneState)?.args[1];
    expect(state).toMatchObject({ alive: false, url: "https://example.com/a" });
    expect(manager.browserPaneDiagnostics()).toEqual([]);
    // A fresh page under the same tabId starts blank: the memory went with the delete.
    await manager.browserPanes.ensure(TAB);
    expect(fakeBrowserPanes.at(-1)!.loadURL).toHaveBeenCalledWith("about:blank");
  });

  it("switching to pty destroys the pane; switching back to rpc-ui restores the URL", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const page = await visit(manager, "https://example.com/a");
    rpcInstances[0]!.kill.mockImplementation(() => rpcInstances[0]!.exit(0));
    await manager.switchMode(TAB, "pty");
    expect(page.destroy).toHaveBeenCalledTimes(1);
    expect(fakePaneListeners[0]!.close).toHaveBeenCalledTimes(1);
    await expect(manager.browserPaneEnsure(TAB)).resolves.toEqual({ status: "terminal" });

    fakePtys[0]!.kill.mockImplementation(() => fakePtys[0]!.exit(0));
    await manager.switchMode(TAB, "rpc-ui");
    expect(fakePaneListeners).toHaveLength(2);
    await manager.browserPaneEnsure(TAB);
    expect(fakeBrowserPanes.at(-1)!.loadURL).toHaveBeenCalledWith("https://example.com/a");
  });

  it("killAll destroys every pane page and listener", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const page = await visit(manager, "https://example.com/a");
    manager.killAll();
    expect(page.destroy).toHaveBeenCalledTimes(1);
    expect(fakePaneListeners[0]!.close).toHaveBeenCalledTimes(1);
    expect(manager.browserPanes.deniedPorts().size).toBe(0);
  });

  it("viewing another tab drops the client's frame sink", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    await manager.browserPaneEnsure(TAB);
    manager.browserPaneSubscribe(TAB, "renderer", true);
    await flush();
    sent.length = 0;
    manager.setViewedTab("renderer", "tab-other");
    // The subscribe path stays intact for a client that comes back.
    manager.browserPaneSubscribe(TAB, "renderer", true);
    await flush();
    expect(manager.browserPaneDiagnostics()).toMatchObject([{ tabId: TAB, subscribers: 1 }]);
    manager.setViewedTab("renderer", null);
    expect(manager.browserPaneDiagnostics()).toMatchObject([{ tabId: TAB, subscribers: 0 }]);
  });
});

describe("event filter negotiation (issue #718)", () => {
  const spawnAndCommands = async (): Promise<{
    rpc: (typeof rpcInstances)[number];
    commands: Record<string, unknown>[];
  }> => {
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });
    const commands = RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands as
      | Record<string, unknown>[]
      | undefined;
    return { rpc: rpcInstances.at(-1)!, commands: commands ?? [] };
  };

  it("pushes the delta filter into initialCommands on every rpc-ui spawn", async () => {
    const { commands } = await spawnAndCommands();
    expect(commands).toContainEqual({
      id: "omp-ui-event-filter-1",
      type: "set_event_filter",
      events: null,
      messageUpdates: "delta",
    });
  });

  it("pushes the multi-question ask opt-in into initialCommands (issue #1234)", async () => {
    // One opt-in per process beside the delta filter; a build without the
    // command answers success:false and keeps the field-by-field walk.
    const { commands } = await spawnAndCommands();
    expect(commands).toContainEqual({
      id: "omp-ui-ask-dialog-1",
      type: "set_ask_dialog",
      enabled: true,
    });
  });

  it.each([
    ["a rejection (older runtime)", { success: false, error: "unknown command" }],
    ["a full-mode echo", { success: true, data: { events: null, messageUpdates: "full" } }],
  ])("warns once per spawn when the runtime answers %s", async (_case, response) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { rpc } = await spawnAndCommands();
      rpc.frame({ id: "omp-ui-event-filter-1", type: "response", ...response });
      rpc.frame({ id: "omp-ui-event-filter-1", type: "response", ...response });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain("messageUpdates in full");
    } finally {
      warn.mockRestore();
    }
  });

  it("stays silent when the echo confirms delta mode", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { rpc } = await spawnAndCommands();
      rpc.frame({
        id: "omp-ui-event-filter-1",
        type: "response",
        success: true,
        data: { events: null, messageUpdates: "delta" },
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("host tools and host URIs (issue #688, ADR-0043)", () => {
  const reviewFrame = (planAbsPath: string): Record<string, unknown> => ({
    type: "extension_ui_request",
    id: "e1",
    method: "select",
    title: `${Core.PLAN_REVIEW_SENTINEL}${JSON.stringify({
      title: "Ship it",
      planFilePath: "local://plan-abc-plan.md",
      planAbsPath,
    })}`,
  });
  /** Microtask drain: settles the synchronous notify answer path. */
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  /** The plan read is real fs I/O — await the answer landing, not a guessed duration. */
  const waitSent = (rpc: (typeof rpcInstances)[number], id: string): Promise<void> =>
    vi.waitFor(() => expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id })));


  it.each(["pty", "rpc-ui"] as const)("pins the built-in vault off on fresh and resumed %s spawns", async (mode) => {
    const { manager } = setup({ mode });
    await manager.spawn({ origin: "new", projectCwd: PROJECT, mode, advisor: false, cols: 80, rows: 24, worktree: null });
    await resume(manager);
    const captures = mode === "rpc-ui" ? RpcClientMock.mock.calls.map(([options]) => options) : spawnCalls;
    expect(captures).toHaveLength(2);
    for (const options of captures) {
      const overlays = Array.isArray(options.configOverlays) ? options.configOverlays : [];
      const vaultPins = overlays.filter((file) => typeof file === "string" && path.basename(file) === "omp-ui-vault.yml");
      expect(vaultPins).toHaveLength(1);
      expect(fs.readFileSync(vaultPins[0]!, "utf8")).toBe("vault:\n  enabled: false\n");
      const worktreePins = overlays.filter((file) => typeof file === "string" && path.basename(file) === "omp-ui-worktree.yml");
      expect(worktreePins).toHaveLength(1);
      if (mode === "pty") expect(options).not.toHaveProperty("initialCommands");
    }
    if (mode === "pty") expect(RpcClientMock).not.toHaveBeenCalled();
  });

  it("uses the project's pin, name and lineage rather than its worktree for vault writes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-manager-vault-"));
    const logs: string[] = [];
    try {
      fs.mkdirSync(path.join(root, "default"));
      fs.mkdirSync(path.join(root, "pinned"));
      const { manager, registry } = setup({
        mode: "rpc-ui",
        projectName: "Named Project!",
        knowledgeHome: { home: "docs", vault: "Pinned" },
        appVersion: "1.2.3",
        mainLog: (line) => logs.push(line),
      });
      registry.setSetting("vaultRegistry", {
        vaults: [
          { name: "Default", path: path.join(root, "default"), homeFolder: "omp-ui/", allowWritesOutsideHome: false },
          { name: "Pinned", path: path.join(root, "pinned"), homeFolder: "omp-ui/", allowWritesOutsideHome: false },
        ],
        defaultWriteVault: "Default",
      });
      await resume(manager);
      registry.updateSession(TAB, { worktree: { path: "/elsewhere/worktree", branch: "work", base: "main" } });
      const rpc = rpcInstances[0]!;
      rpc.inputFrame({
        type: "host_tool_call", id: "vault-create", toolCallId: "tc-create", toolName: "omp-ui_vault_create",
        arguments: { title: "wiring note", body: "A private body that must not reach the log." },
      });
      await waitSent(rpc, "vault-create");
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        id: "vault-create",
        result: expect.objectContaining({ details: expect.objectContaining({ vaultName: "Pinned", path: "omp-ui/named-project/Wiring Note.md" }) }),
      }));
      const note = fs.readFileSync(path.join(root, "pinned", "omp-ui", "named-project", "Wiring Note.md"), "utf8");
      expect(note).toContain('project: "Named Project!"\n');
      expect(note).toContain('lineage: "11111111-2222-3333-4444-555555555555"\n');
      expect(note).toContain('tool: "omp-ui 1.2.3"\n');
      expect(fs.existsSync(path.join(root, "default", "omp-ui"))).toBe(false);
      expect(logs).toEqual(["[vault] Pinned create omp-ui/named-project/Wiring Note.md"]);
      expect(manager.vaultCallCounts()).toEqual({ [TAB]: { create: 1 } });
      const detached = manager.vaultCallCounts();
      detached[TAB]!.create = 99;
      expect(manager.vaultCallCounts()).toEqual({ [TAB]: { create: 1 } });
      rpc.exit(0);
      expect(manager.vaultCallCounts()).toEqual({});
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  describe("private sessions (issue #852)", () => {
    const NOTES = { name: "Notes", path: "/notes", homeFolder: "omp-ui/", allowWritesOutsideHome: false };

    it("records the flag, pins the overlay, and arms the guard instead of the vault guidance", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome: { home: "vault" } });
      registry.setSetting("vaultRegistry", { vaults: [NOTES], defaultWriteVault: "Notes" });
      await manager.spawn({
        origin: "new", projectCwd: PROJECT, mode: "rpc-ui", advisor: false,
        cols: 80, rows: 24, worktree: null, planMode: false, private: true,
      });
      expect(registry.sessions.at(0)).toMatchObject({ private: true });
      const options = RpcClientMock.mock.calls.at(-1)?.[0] as {
        configOverlays?: string[];
        extensions?: string[];
        initialCommands?: Array<Record<string, unknown>>;
        childEnv?: NodeJS.ProcessEnv;
      };
      const pins = (options.configOverlays ?? []).filter(
        (file) => path.basename(file) === "omp-ui-private.yml",
      );
      expect(pins).toHaveLength(1);
      expect(fs.readFileSync(pins[0]!, "utf8")).toBe(
        "autolearn:\n  enabled: false\nmnemopi:\n  autoRetain: false\nhindsight:\n  autoRetain: false\n",
      );
      // #1094 & #1710: the overlay alone loses to an exported HINDSIGHT_AUTO_RETAIN,
      // so the rpc spawn carries the child-env pin alongside the session temp dir.
      expect(options.childEnv?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBe("false");
      expect(options.extensions).toContainEqual(
        expect.stringMatching(/omp-ui-private-guard\.ts$/),
      );
      const messages = (options.initialCommands ?? []).map((command) => command.message);
      expect(messages).toContain(Core.privateGuardArmMessage());
      // The proactive lesson-note guidance is what tells the agent to write;
      // a private session never hears it, even with a vault registered.
      const arms = standingGuidanceArms(options.initialCommands);
      expect(arms).toHaveLength(1);
      expect(parseStandingGuidanceArm(arms[0]!).knowledgeVault).toBeUndefined();
    });

    it("arms nothing and pins nothing for an ordinary session", async () => {
      const { manager } = setup({ mode: "rpc-ui" });
      await manager.spawn({
        origin: "new", projectCwd: PROJECT, mode: "rpc-ui", advisor: false,
        cols: 80, rows: 24, worktree: null, planMode: false,
      });
      const options = RpcClientMock.mock.calls.at(-1)?.[0] as {
        configOverlays?: string[];
        initialCommands?: Array<Record<string, unknown>>;
        childEnv?: NodeJS.ProcessEnv | undefined;
      };
      expect(
        (options.configOverlays ?? []).filter(
          (file) => path.basename(file) === "omp-ui-private.yml",
        ),
      ).toEqual([]);
      // #1094 & #1710: the private env pin is private-only — an ordinary spawn keeps the
      // user's own HINDSIGHT_AUTO_RETAIN while still carrying its isolated session TMPDIR.
      expect(options.childEnv?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBeUndefined();
      const messages = (options.initialCommands ?? []).map((command) => command.message);
      expect(messages).not.toContain(Core.privateGuardArmMessage());
    });

    it("pins the child env on the PTY builder too — new and resume alike (#1094)", async () => {
      const { manager, registry } = setup({ mode: "pty" });
      registry.updateSession(TAB, { private: true });

      await manager.spawn({
        origin: "new", projectCwd: PROJECT, mode: "pty", advisor: false,
        cols: 80, rows: 24, worktree: null, private: true,
      });
      expect((spawnCalls.at(-1)?.childEnv as NodeJS.ProcessEnv | undefined)?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBe("false");

      await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
      expect((spawnCalls.at(-1)?.childEnv as NodeJS.ProcessEnv | undefined)?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBe("false");
    });

    it("pins the child env on an rpc-ui resume (#1094)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.updateSession(TAB, { private: true });

      await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

      const options = RpcClientMock.mock.calls.at(-1)?.[0] as { childEnv?: NodeJS.ProcessEnv };
      expect(options.childEnv?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBe("false");
    });

    it("leaves an ordinary PTY spawn's env unpinned (#1094)", async () => {
      const { manager } = setup({ mode: "pty" });
      await manager.spawn({
        origin: "new", projectCwd: PROJECT, mode: "pty", advisor: false,
        cols: 80, rows: 24, worktree: null,
      });
      expect((spawnCalls.at(-1)?.childEnv as NodeJS.ProcessEnv | undefined)?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBeUndefined();
    });

    it("copies the flag to a fork", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      registry.updateSession(TAB, { private: true });
      const transcript = path.join(
        sessionsRoot,
        LINEAGE,
        "2026-08-13T00-00-00-000Z_appr-src.jsonl",
      );
      fs.writeFileSync(
        transcript,
        `${JSON.stringify({ type: "session", id: "appr-src", cwd: PROJECT })}\n`,
      );
      const { tabId: forkTabId } = await manager.forkSession(TAB);
      expect(registry.sessions.find((s) => s.tabId === forkTabId)).toMatchObject({
        private: true,
      });
    });
  });

  describe("knowledge vault guidance arm (issue #766, #1655)", () => {
    const NOTES = { name: "Notes", path: "/notes", homeFolder: "omp-ui/", allowWritesOutsideHome: false };

    it.each(["vault", "both"] as const)("arms the %s home's guidance in standing guidance before set_event_filter", async (home) => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome: { home } });
      registry.setSetting("vaultRegistry", { vaults: [NOTES], defaultWriteVault: "Notes" });
      await resume(manager);
      const options = RpcClientMock.mock.calls.at(-1)?.[0];
      expect(options?.extensions).toContainEqual(expect.stringMatching(/omp-ui-standing-guidance\.ts$/));
      const commands = options?.initialCommands as Array<Record<string, unknown>> | undefined;
      const arms = standingGuidanceArms(commands);
      expect(arms).toHaveLength(1);
      expect(arms[0]).toMatchObject({
        type: "prompt",
        id: expect.stringMatching(/^omp-ui-initial-standing-guidance-/),
      });
      const sections = parseStandingGuidanceArm(arms[0]!);
      expect(sections.knowledgeVault).toContain('Obsidian vault "Notes"');
      expect(sections.browserPane).toBe(Core.browserPaneStandingGuidance({ renderHtml: true, renderUi: true }));
      const armAt = commands!.indexOf(arms[0]!);
      const filterAt = commands!.findIndex((command) => command.type === "set_event_filter");
      expect(filterAt).toBeGreaterThan(armAt);
    });

    it.each([
      ["a pin to an unregistered vault", { home: "vault", vault: "Gone" }],
      ["the docs home", { home: "docs" }],
    ] as const)("sends day and reply-link guidance for %s", async (_case, knowledgeHome) => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome });
      registry.setSetting("vaultRegistry", { vaults: [NOTES], defaultWriteVault: "Notes" });
      await resume(manager);
      const options = RpcClientMock.mock.calls.at(-1)?.[0];
      expect(options?.extensions).toContainEqual(expect.stringMatching(/omp-ui-standing-guidance\.ts$/));
      const arms = standingGuidanceArms(options?.initialCommands as Array<Record<string, unknown>> | undefined);
      expect(arms).toHaveLength(1);
      const sections = parseStandingGuidanceArm(arms[0]!);
      expect(sections.knowledgeVault).toContain("omp-ui://guide/vault");
      expect(sections.knowledgeVault).toContain("Day write-ups");
      expect(sections.knowledgeVault).not.toContain('Obsidian vault "Notes"');
    });

    it.each(["user", "assistant"] as const)("serves the %s-voice sentence from omp-ui://guide/vault", async (voice) => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome: { home: "vault" } });
      registry.setSetting("vaultRegistry", { vaults: [NOTES], defaultWriteVault: "Notes" });
      registry.setSetting("vaultNoteVoice", voice);
      await resume(manager);
      const rpc = rpcInstances[0]!;
      rpc.inputFrame({
        type: "host_uri_request",
        id: `vault-guide-${voice}`,
        operation: "read",
        url: "omp-ui://guide/vault",
      });
      await waitSent(rpc, `vault-guide-${voice}`);
      const reply = rpc.send.mock.calls.find(([frame]) => (frame as { id?: string }).id === `vault-guide-${voice}`)?.[0] as {
        isError?: boolean;
        content?: string;
        contentType?: string;
      };
      expect(reply.isError).toBeUndefined();
      expect(reply.contentType).toBe("text/markdown");
      expect(reply.content).toContain(
        voice === "user" ? "the user's own voice" : "your own voice as the user's assistant",
      );
      expect(reply.content).not.toContain(
        voice === "user" ? "your own voice as the user's assistant" : "the user's own voice",
      );
    });

    it("sends no knowledgeVault section for an empty vault registry", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome: { home: "vault" } });
      registry.setSetting("vaultRegistry", { vaults: [], defaultWriteVault: null });
      await resume(manager);
      const options = RpcClientMock.mock.calls.at(-1)?.[0];
      expect(options?.extensions).toContainEqual(expect.stringMatching(/omp-ui-standing-guidance\.ts$/));
      const arms = standingGuidanceArms(options?.initialCommands as Array<Record<string, unknown>> | undefined);
      expect(arms).toHaveLength(1);
      expect(parseStandingGuidanceArm(arms[0]!).knowledgeVault).toBeUndefined();
    });
  });

  describe("on-demand omp-ui://guide/* resolution (#1656)", () => {
    it("serves session-aware dispatch, vault, and browser-pane guides", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", knowledgeHome: { home: "vault" } });
      registry.setSetting("vaultRegistry", {
        vaults: [{ name: "Notes", path: "/vault", homeFolder: "omp-ui/", allowWritesOutsideHome: false }],
        defaultWriteVault: "Notes",
      });
      await resume(manager);
      const rpc = rpcInstances[0]!;
      const cdpUrl = fakePaneListeners.at(-1)!.url;

      for (const [id, url] of [
        ["g-dispatch", "omp-ui://guide/dispatch"],
        ["g-vault", "omp-ui://guide/vault"],
        ["g-pane", "omp-ui://guide/browser-pane"],
      ] as const) {
        rpc.inputFrame({ type: "host_uri_request", id, operation: "read", url });
        await waitSent(rpc, id);
      }

      const byId = (id: string) =>
        rpc.send.mock.calls.find(([frame]) => (frame as { id?: string }).id === id)?.[0] as {
          isError?: boolean;
          content?: string;
          contentType?: string;
        };

      expect(byId("g-dispatch").isError).toBeUndefined();
      expect(byId("g-dispatch").content).toContain("# omp-ui Cross-Repository & Outside-Checkout Guide");
      expect(byId("g-dispatch").content).toContain("- **Current mode:** Build mode");

      expect(byId("g-vault").isError).toBeUndefined();
      expect(byId("g-vault").content).toContain("# omp-ui Knowledge Vault Guide");
      expect(byId("g-vault").content).toContain('Obsidian vault "Notes"');
      expect(byId("g-vault").content).toContain("omp-ui://sessions");

      expect(byId("g-pane").isError).toBeUndefined();
      expect(byId("g-pane").content).toContain("# omp-ui Browser Pane Guide");
      expect(byId("g-pane").content).toContain(`app: "${cdpUrl}" });`);
    });

    it("refuses omp-ui://guide/vault when no vaults are registered", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.setSetting("vaultRegistry", { vaults: [], defaultWriteVault: null });
      await resume(manager);
      const rpc = rpcInstances[0]!;
      rpc.inputFrame({
        type: "host_uri_request",
        id: "g-vault-empty",
        operation: "read",
        url: "omp-ui://guide/vault",
      });
      await waitSent(rpc, "g-vault-empty");
      expect(rpc.send).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "g-vault-empty",
          isError: true,
          error: "no Obsidian vault guide is available in this session",
        }),
      );
    });
  });

  it("writes vault notes into the remote owner/repo project folder (#794)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-manager-vault-"));
    try {
      const { manager, registry } = setup({
        mode: "rpc-ui",
        projectName: "Ansible",
        vaultProject: async () => ({
          key: "austinm731/ansible",
          folder: "AustinM731/ansible",
          indexTitle: "ansible Index",
          legacy: { suffixed: "ansible-austinm731", plain: "ansible" },
        }),
      });
      registry.setSetting("vaultRegistry", {
        vaults: [{ name: "Notes", path: root, homeFolder: "omp-ui/", allowWritesOutsideHome: false }],
        defaultWriteVault: "Notes",
      });
      await resume(manager);
      const rpc = rpcInstances[0]!;
      rpc.inputFrame({
        type: "host_tool_call", id: "keyed-create", toolCallId: "tc-keyed", toolName: "omp-ui_vault_create",
        arguments: { title: "collided name", body: "Filed under the owner/repo folder." },
      });
      await waitSent(rpc, "keyed-create");
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        id: "keyed-create",
        result: expect.objectContaining({ details: expect.objectContaining({ path: "omp-ui/AustinM731/ansible/Collided Name.md" }) }),
      }));
      expect(fs.existsSync(path.join(root, "omp-ui", "AustinM731", "ansible", "Collided Name.md"))).toBe(true);
      const index = fs.readFileSync(path.join(root, "omp-ui", "AustinM731", "ansible", "ansible Index.md"), "utf8");
      expect(index).toContain('project-key: "austinm731/ansible"');
      expect(index).toContain("[[omp-ui/AustinM731/ansible/Collided Name|Collided Name]]");
      expect(fs.existsSync(path.join(root, "omp-ui", "ansible-austinm731"))).toBe(false);
      expect(fs.existsSync(path.join(root, "omp-ui", "ansible"))).toBe(false);
      rpc.exit(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("coalesces Obsidian lookups and expires completed results five seconds from lookup start", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-manager-vault-"));
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      fs.writeFileSync(path.join(root, "Note.md"), "A note.");
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.setSetting("vaultRegistry", {
        vaults: [{ name: "Notes", path: root, homeFolder: "omp-ui/", allowWritesOutsideHome: false }],
        defaultWriteVault: "Notes",
      });
      await resume(manager);
      const rpc = rpcInstances[0]!;
      const firstLookup = Promise.withResolvers<Core.ObsidianList | null>();
      findObsidianListMock.mockReturnValueOnce(firstLookup.promise);
      const readNote = (id: string): void => rpc.inputFrame({
        type: "host_tool_call", id, toolCallId: `tc-${id}`, toolName: "omp-ui_vault_read", arguments: { path: "Note.md" },
      });
      readNote("read-1");
      readNote("read-2");
      await vi.waitFor(() => expect(findObsidianListMock).toHaveBeenCalledTimes(1));
      expect(findObsidianListMock).toHaveBeenCalledWith(process.env, process.platform, os.homedir());
      firstLookup.resolve({ file: "/obsidian.json", vaults: [{ id: "listed", path: fs.realpathSync.native(root), open: false }], cli: false });
      for (const id of ["read-1", "read-2"]) {
        await waitSent(rpc, id);
        expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
          id, result: expect.objectContaining({ details: expect.objectContaining({ vaultId: "listed", path: "Note.md" }) }),
        }));
      }
      expect(findObsidianListMock).toHaveBeenCalledTimes(1);
      const slowLookup = Promise.withResolvers<Core.ObsidianList | null>();
      findObsidianListMock.mockReturnValueOnce(slowLookup.promise);
      clock.mockReturnValue(7_000);
      readNote("read-3");
      await vi.waitFor(() => expect(findObsidianListMock).toHaveBeenCalledTimes(2));
      clock.mockReturnValue(13_000);
      slowLookup.resolve(null);
      await waitSent(rpc, "read-3");
      readNote("read-4");
      await waitSent(rpc, "read-4");
      expect(findObsidianListMock).toHaveBeenCalledTimes(3);
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        id: "read-4", result: expect.objectContaining({ details: expect.objectContaining({ vaultId: null, path: "Note.md" }) }),
      }));
      clock.mockReturnValue(17_999);
      readNote("read-5");
      await waitSent(rpc, "read-5");
      expect(findObsidianListMock).toHaveBeenCalledTimes(3);
      clock.mockReturnValue(18_000);
      readNote("read-6");
      await waitSent(rpc, "read-6");
      expect(findObsidianListMock).toHaveBeenCalledTimes(4);
      expect(manager.vaultCallCounts()).toEqual({ [TAB]: { read: 6 } });
      rpc.exit(0);
    } finally {
      clock.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("propagates a failed Obsidian lookup and clears it so the next call can succeed", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-manager-vault-"));
    try {
      fs.writeFileSync(path.join(root, "Note.md"), "A note.");
      const { manager, registry } = setup({ mode: "rpc-ui" });
      registry.setSetting("vaultRegistry", {
        vaults: [{ name: "Notes", path: root, homeFolder: "omp-ui/", allowWritesOutsideHome: false }],
        defaultWriteVault: "Notes",
      });
      await resume(manager);
      const rpc = rpcInstances[0]!;
      findObsidianListMock.mockRejectedValueOnce(new Error("lookup unavailable"));
      rpc.inputFrame({
        type: "host_tool_call", id: "failed-read", toolCallId: "tc-failed", toolName: "omp-ui_vault_read", arguments: { path: "Note.md" },
      });
      await waitSent(rpc, "failed-read");
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        id: "failed-read", isError: true,
      }));
      rpc.inputFrame({
        type: "host_tool_call", id: "recovered-read", toolCallId: "tc-recovered", toolName: "omp-ui_vault_read", arguments: { path: "Note.md" },
      });
      await waitSent(rpc, "recovered-read");
      expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({
        id: "recovered-read", result: expect.objectContaining({ details: expect.objectContaining({ path: "Note.md" }) }),
      }));
      expect(rpc.send.mock.calls.find(([frame]) => frame.id === "recovered-read")?.[0]).not.toHaveProperty("isError", true);
      expect(findObsidianListMock).toHaveBeenCalledTimes(2);
      rpc.exit(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("answers a host tool call on the owning spawn's pipe", async () => {
    const notices: [string, string | null, string][] = [];
    const { manager } = setup({ mode: "rpc-ui", hostNotify: (tabId, title, message) => {
      notices.push([tabId, title, message]);
      return "posted";
    } });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const rpc = rpcInstances[0]!;
    rpc.inputFrame({
      type: "host_tool_call",
      id: "h1",
      toolCallId: "tc1",
      toolName: "omp-ui_notify",
      arguments: { message: "deploy done", title: "proj" },
    });
    await settled();
    expect(notices).toEqual([[TAB, "proj", "deploy done"]]);
    expect(rpc.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "host_tool_result",
        id: "h1",
        result: { content: [{ type: "text", text: "posted" }] },
      }),
    );
  });

  it("consumes the renderer's fenced fallback for an answered request", async () => {
    const { manager } = setup({ mode: "rpc-ui", hostNotify: () => "posted" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const rpc = rpcInstances[0]!;
    rpc.inputFrame({
      type: "host_tool_call",
      id: "h1",
      toolCallId: "tc1",
      toolName: "omp-ui_notify",
      arguments: { message: "hi" },
    });
    await settled();
    rpc.send.mockClear();
    // The renderer stub's fallback answer for the SAME id must not reach the pipe.
    manager.rpcSend(TAB, {
      type: "host_tool_result",
      id: "h1",
      isError: true,
      result: { content: [{ type: "text", text: "omp-ui could not answer this host tool call" }] },
    });
    expect(rpc.send).not.toHaveBeenCalled();
    // An id main never owned passes through untouched.
    manager.rpcSend(TAB, { type: "host_tool_result", id: "other", isError: true });
    expect(rpc.send).toHaveBeenCalledTimes(1);
  });

  it("answers omp-ui://plan from the path captured at the review frame", async () => {
    const { manager, sessionsRoot } = setup({ mode: "rpc-ui" });
    const lineage = path.join(sessionsRoot, LINEAGE);
    fs.mkdirSync(lineage, { recursive: true });
    const planAbs = path.join(lineage, "plan-abc-plan.md");
    fs.writeFileSync(planAbs, "# captured plan");
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const rpc = rpcInstances[0]!;
    // The review frame rides the delivery seam — noteFrame captures the plan path from onFrame, mirroring the real client's both-seams order.
    rpc.frame(reviewFrame(planAbs));
    rpc.inputFrame({ type: "host_uri_request", id: "u1", operation: "read", url: "omp-ui://plan" });
    await waitSent(rpc, "u1");
    expect(rpc.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "host_uri_result",
        id: "u1",
        content: "# captured plan",
        contentType: "text/markdown",
      }),
    );
  });

  it("answers a plan read with an error when the session never proposed one", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const rpc = rpcInstances[0]!;
    rpc.inputFrame({ type: "host_uri_request", id: "u1", operation: "read", url: "omp-ui://plan" });
    await settled();
    expect(rpc.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "host_uri_result",
        id: "u1",
        isError: true,
        error: "no plan has been proposed for this session yet",
      }),
    );
  });

  it("a killed spawn never answers through its successor's pipe", async () => {
    const { manager } = setup({ mode: "rpc-ui", hostNotify: () => "posted" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const predecessor = rpcInstances[0]!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));
    await manager.restart(TAB);
    expect(rpcInstances).toHaveLength(2);
    const successor = rpcInstances[1]!;
    predecessor.inputFrame({
      type: "host_tool_call",
      id: "h1",
      toolCallId: "tc1",
      toolName: "omp-ui_notify",
      arguments: { message: "late" },
    });
    await settled();
    expect(predecessor.send).not.toHaveBeenCalled();
    expect(successor.send).not.toHaveBeenCalled();
    // The successor's own traffic still answers fine.
    successor.inputFrame({
      type: "host_tool_call",
      id: "h2",
      toolCallId: "tc2",
      toolName: "omp-ui_notify",
      arguments: { message: "now" },
    });
    await settled();
    expect(successor.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "host_tool_result", id: "h2" }),
    );
  });
});

describe("carryover context seed (issues #824, #896)", () => {
  const SEED = '<turn role="user">\nhello\n</turn>';
  const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c03";
  const carryoverArms = (): Array<{ id?: unknown; message?: unknown }> =>
    ((RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as Array<{ id?: unknown; message?: unknown }>).filter(
      (c) => typeof c.message === "string" && c.message.startsWith(`/${Core.CARRYOVER_CONTEXT_COMMAND} set `),
    );

  it("arms the seed as one hidden carryover message on a resume whose transcript never materialized", async () => {
    const { manager } = setup({ mode: "rpc-ui" });

    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
      carryoverContext: SEED,
    });

    expect(carryoverArms()).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^omp-ui-initial-carryover-/),
        message: Core.carryoverContextArmMessage(SEED),
      }),
    ]);
    const opts = RpcClientMock.mock.calls.at(-1)![0];
    expect(opts.extensions).toContainEqual(expect.stringMatching(/omp-ui-carryover-context\.ts$/));
  });

  it("drops the seed when a real resume target exists", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    fs.writeFileSync(
      path.join(sessionsRoot, LINEAGE, `2026-08-13T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`,
    );
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await manager.spawn({
      origin: "resume",
      resumeTabId: TAB,
      cols: 80,
      rows: 24,
      carryoverContext: SEED,
    });

    expect(carryoverArms()).toEqual([]);
  });

  it("lands the seed from manager.restart on the null-id successor spawn", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    expect(carryoverArms()).toEqual([]);
    const predecessor = rpcInstances[0]!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));

    await manager.restart(TAB, SEED);

    expect(carryoverArms()).toEqual([expect.objectContaining({ message: Core.carryoverContextArmMessage(SEED) })]);
  });

  it("drops a seed over the ceiling with a warning", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
      const predecessor = rpcInstances[0]!;
      predecessor.kill.mockImplementation(() => predecessor.exit(0));

      await manager.restart(TAB, "x".repeat(Core.CARRYOVER_CONTEXT_CHAR_MAX + 1));

      expect(carryoverArms()).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("[carryover]"));
    } finally {
      warn.mockRestore();
    }
  });
});

describe("warm-pool adoption hardening (issue #892)", () => {
  // The pool is inert under vitest by default; `warm: true` opts a harness
  // into forceWarmPool so these drive the REAL WarmRpcPool against the fake
  // RpcClient (deferArm children answer `ready` on a microtask).
  const settle = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

  it("refuses a reserved slot whose lineageDir a live row already owns", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-dir-"));
    try {
      const { manager, registry } = setup({ mode: "rpc-ui", warm: true, project: projectCwd });
      const addSession = vi.spyOn(registry, "addSession");
      // Record one mints DIR_A; the refill template is scripted to the SAME
      // dir, so the parked slot collides with a live row — the #892 state.
      const DIR_A = "omp-ui--warm--00000000-0000-4000-8000-00000000000a";
      mintLineageDirNameMock.mockReturnValueOnce(DIR_A).mockReturnValueOnce(DIR_A);
      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
      });
      await settle(); // let the pool's #build park its slot
      const slotClient = rpcInstances.at(-1)!;
      expect(slotClient.arm).not.toHaveBeenCalled(); // still parked, never armed

      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
      });
      const secondDir = addSession.mock.calls.at(-1)![0].lineageDir;
      expect(secondDir).not.toBe(DIR_A); // minted fresh, never adopted the collision
      const dirs = registry.sessions.map((session) => session.lineageDir);
      expect(new Set(dirs).size).toBe(dirs.length); // registry identity matches disk
      expect(slotClient.kill).not.toHaveBeenCalled(); // released back, not killed
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("plans slots by advisor pin: a foreign pin reserves nothing; the matching pin adopts", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-pin-"));
    try {
      const { manager, registry, crumbs } = setup({
        mode: "rpc-ui",
        warm: true,
        project: projectCwd,
      });
      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        advisorModel: "pin-x",
        cols: 80,
        rows: 24,
        worktree: null,
      });
      await settle();
      const slotClient = rpcInstances.at(-1)!; // the pool's deferred child (pin-x plan)
      const slotDir = mintLineageDirNameMock.mock.results.at(-1)!.value as string;

      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        advisorModel: "pin-y",
        cols: 80,
        rows: 24,
        worktree: null,
      });
      const yTab = registry.sessions.at(-1)!.tabId;
      // Foreign pin: no reservation ever happened — fresh mint, slot untouched.
      expect(registry.sessions.find((session) => session.tabId === yTab)!.lineageDir).not.toBe(
        slotDir,
      );
      expect(crumbs.filter((crumb) => crumb.kind.startsWith("warm"))).toEqual([]);
      expect(slotClient.kill).not.toHaveBeenCalled();

      const { tabId: xTab } = await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        advisorModel: "pin-x",
        cols: 80,
        rows: 24,
        worktree: null,
      });
      // Same pin: reserved, dir hash re-checked clean, adopted.
      expect(crumbs.some((crumb) => crumb.kind === "warm-adopt" && crumb.tabId === xTab)).toBe(
        true,
      );
      expect(registry.sessions.find((session) => session.tabId === xTab)!.lineageDir).toBe(slotDir);
      expect(slotClient.arm).toHaveBeenCalled();
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("records warm-miss and kills the slot when the re-hashed dir no longer matches", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-miss-"));
    try {
      const { manager, registry, crumbs } = setup({
        mode: "rpc-ui",
        warm: true,
        project: projectCwd,
      });
      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
      });
      await settle();
      const slotClient = rpcInstances.at(-1)!;
      // A plan-key-blind input changes the dir bytes: the parked child's
      // overlay set no longer describes this spawn.
      registry.setSetting("defaultCompactionMethod", "soft");
      const { tabId: missTab } = await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
      });
      expect(crumbs.some((crumb) => crumb.kind === "warm-miss" && crumb.tabId === missTab)).toBe(
        true,
      );
      // killWarmClient's SIGTERM; the fake child reaps on it, so no escalation.
      expect(slotClient.kill).toHaveBeenCalledTimes(1);
      expect(slotClient.arm).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("publishes an adopted record before arming its replayed ready (issue #907)", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-order-"));
    try {
      const { manager, registry, broadcast, crumbs } = setup({ mode: "rpc-ui", warm: true, project: projectCwd });
      const fresh = { origin: "new", projectCwd, mode: "rpc-ui", advisor: false, cols: 80, rows: 24, worktree: null } as const;
      await manager.spawn(fresh);
      await settle();
      const slotClient = rpcInstances.at(-1)!;
      const seen: Array<{ armed: boolean; tabIds: string[] }> = [];
      broadcast.mockImplementation(async () => {
        seen.push({ armed: slotClient.arm.mock.calls.length > 0, tabIds: registry.sessions.map((s) => s.tabId) });
      });
      const { tabId } = await manager.spawn(fresh);
      expect(crumbs.some((c) => c.kind === "warm-adopt" && c.tabId === tabId)).toBe(true);
      const firstWithTab = seen.find((s) => s.tabIds.includes(tabId));
      expect(firstWithTab?.armed).toBe(false);
      expect(slotClient.arm).toHaveBeenCalledTimes(1);
      expect(manager.isLive(tabId)).toBe(true);
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("boots cold when the parked child dies while the adopted record publishes", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-died-"));
    try {
      const { manager, broadcast, crumbs } = setup({ mode: "rpc-ui", warm: true, project: projectCwd });
      const fresh = { origin: "new", projectCwd, mode: "rpc-ui", advisor: false, cols: 80, rows: 24, worktree: null } as const;
      await manager.spawn(fresh);
      await settle();
      const slotClient = rpcInstances.at(-1)!;
      broadcast.mockImplementationOnce(async () => {
        slotClient.kill();
      });
      const constructed = RpcClientMock.mock.calls.length;
      const { tabId } = await manager.spawn(fresh);
      expect(crumbs.filter((c) => c.tabId === tabId).map((c) => c.kind)).toEqual(
        expect.arrayContaining(["warm-adopt", "warm-miss"]),
      );
      expect(slotClient.arm).not.toHaveBeenCalled();
      const coldOpts = RpcClientMock.mock.calls[constructed]?.[0] as { deferArm?: boolean } | undefined;
      expect(coldOpts?.deferArm).not.toBe(true);
      expect(manager.isLive(tabId)).toBe(true);
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("publishes a cold fresh rpc-ui record before constructing RpcClient (issue #1636)", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    const handoff = {
      sourceTabId: TAB,
      planTitle: "Cold plan handoff",
      planFilePath: "local://plans/cold-plan-handoff.md",
    };
    const callsBefore = RpcClientMock.mock.calls.length;
    const seen: Array<{ constructedDelta: number; tabIds: string[] }> = [];
    broadcast.mockImplementation(async () => {
      seen.push({
        constructedDelta: RpcClientMock.mock.calls.length - callsBefore,
        tabIds: registry.sessions.map((s) => s.tabId),
      });
    });

    const { tabId } = await manager.spawn({
      origin: "new",
      worktree: null,
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      planImplementationSource: handoff,
    });

    const firstWithTab = seen.find((s) => s.tabIds.includes(tabId));
    expect(firstWithTab).toBeDefined();
    expect(firstWithTab?.constructedDelta).toBe(0);
    expect(RpcClientMock.mock.calls.length - callsBefore).toBe(1);
    const coldOpts = RpcClientMock.mock.calls[callsBefore]?.[0] as { deferArm?: boolean } | undefined;
    expect(coldOpts?.deferArm).not.toBe(true);
    expect(manager.isLive(tabId)).toBe(true);
  });

  it("aborts a cold fresh rpc-ui spawn without constructing RpcClient if deleted during pre-spawn broadcast (issue #1636)", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    const callsBefore = RpcClientMock.mock.calls.length;
    broadcast.mockImplementationOnce(async () => {
      const child = registry.sessions.find((s) => s.tabId !== TAB);
      if (child) registry.removeSession(child.tabId);
    });

    await expect(
      manager.spawn({
        origin: "new",
        worktree: null,
        projectCwd: PROJECT,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/was deleted while starting/);

    expect(RpcClientMock.mock.calls.length).toBe(callsBefore);
    expect(registry.sessions.map((s) => s.tabId)).toEqual([TAB]);
  });

  it("does not add an extra pre-spawn broadcast for origin: resume (issue #1636)", async () => {
    const { manager, broadcast } = setup({ mode: "rpc-ui" });
    const callsBefore = RpcClientMock.mock.calls.length;
    const constructedAtBroadcast: number[] = [];
    broadcast.mockImplementation(async () => {
      constructedAtBroadcast.push(RpcClientMock.mock.calls.length - callsBefore);
    });

    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });

    expect(constructedAtBroadcast).toEqual([1]);
    expect(manager.isLive(TAB)).toBe(true);
  });
});

describe("chat sessions (issue #894)", () => {
  const settle = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
  const chatsRoot = (): string => path.join(base, "chats");
  const spawnChat = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });
  const recordOf = (registry: Core.Registry, tabId: string): Core.OwnedSessionRecord =>
    registry.sessions.find((s) => s.tabId === tabId)!;
  const seedTranscript = (sessionsRoot: string, record: Core.OwnedSessionRecord): void => {
    const dir = path.join(sessionsRoot, record.lineageDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "2026-08-13T00-00-00-000Z_chat-src.jsonl"),
      `${JSON.stringify({ type: "session", id: "chat-src", cwd: record.projectCwd })}\n`,
    );
  };

  it("mints a canonical scratch dir, records chat:true there, and launches in Build", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const { tabId } = await spawnChat(manager);

    const record = recordOf(registry, tabId);
    expect(record.chat).toBe(true);
    expect(path.dirname(record.projectCwd)).toBe(chatsRoot());
    expect(path.basename(record.projectCwd)).toMatch(Core.CHAT_DIR_RE);
    expect(fs.statSync(record.projectCwd).isDirectory()).toBe(true);
    // The harness defaults to defaultAgentMode "plan"; a chat ignores it.
    const messages = armMessages(RpcClientMock.mock.calls.at(-1)?.[0].initialCommands);
    expect(messages).toContainEqual(Core.planMessage(false, "html"));
    expect(messages).not.toContainEqual(Core.planMessage(true, "html"));
  });

  it("makes no warm reservation and schedules no refill", async () => {
    const { manager, crumbs } = setup({ mode: "rpc-ui", warm: true });
    await spawnChat(manager);
    await settle();
    await spawnChat(manager);
    await settle();
    // Two chat children and nothing else: no parked pool slot was built.
    expect(rpcInstances).toHaveLength(2);
    expect(crumbs.filter((crumb) => crumb.kind.startsWith("warm"))).toEqual([]);
  });

  it("seeds the model from chatLastModel, not any project", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("chatLastModel", "p/chat-model");
    registry.setSetting("chatLastThinkingLevel", "low");
    const { tabId } = await spawnChat(manager);
    expect(recordOf(registry, tabId)).toMatchObject({ model: "p/chat-model", thinkingLevel: "low" });
  });

  it("deleting a chat removes its scratch dir", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const { tabId } = await spawnChat(manager);
    const dir = recordOf(registry, tabId).projectCwd;
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));

    await manager.deleteSession(tabId, false);

    expect(registry.sessions.some((s) => s.tabId === tabId)).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("a branch shares the dir: deleting the source keeps it, deleting the branch removes it", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const { tabId } = await spawnChat(manager);
    const source = recordOf(registry, tabId);
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    seedTranscript(sessionsRoot, source);

    const { tabId: branchTabId } = await manager.forkSession(tabId);
    expect(recordOf(registry, branchTabId)).toMatchObject({ chat: true, projectCwd: source.projectCwd });

    await manager.deleteSession(tabId, false);
    expect(fs.existsSync(source.projectCwd)).toBe(true);

    await manager.deleteSession(branchTabId, false);
    expect(fs.existsSync(source.projectCwd)).toBe(false);
  });

  it("resuming a chat whose dir was removed recreates it", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const dir = Core.chatDirPath(chatsRoot());
    registry.addSession(
      ownedSessionRecord({ tabId: "chat-gone", lineageDir: "omp-ui--chat--gone", projectCwd: dir, chat: true }),
    );
    expect(fs.existsSync(dir)).toBe(false);

    await manager.spawn({ origin: "resume", resumeTabId: "chat-gone", cols: 80, rows: 24 });

    expect(fs.statSync(dir).isDirectory()).toBe(true);
    expect(manager.isLive("chat-gone")).toBe(true);
  });

  it.each(["new", "resume"] as const)(
    "registers session & project tools (and fleet tools only when remotes exist) on a %s chat with settings off (#945, #1629)",
    async (origin) => {
      const { manager, registry } = setup({ mode: "rpc-ui", hasRemoteInstances: () => false });
      registry.setSetting("sessionToolsAgentAccess", false);
      registry.setSetting("fleetAgentHostTools", false);
      registry.setSetting("vaultRegistry", { vaults: [], defaultWriteVault: null });
      if (origin === "new") {
        await spawnChat(manager);
      } else {
        registry.addSession(
          ownedSessionRecord({
            tabId: "chat-fleet",
            lineageDir: "omp-ui--chat--fleet",
            projectCwd: Core.chatDirPath(chatsRoot()),
            chat: true,
          }),
        );
        await manager.spawn({ origin: "resume", resumeTabId: "chat-fleet", cols: 80, rows: 24 });
      }
      const commands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
      const registration = commands.find((c) => c.type === "set_host_tools");
      const names = (Array.isArray(registration?.tools) ? registration.tools : []).map((tool: unknown) =>
        Core.isObject(tool) ? tool.name : null,
      );
      // 0 remotes: Chats get session + project tools, no fleet host tools.
      expect(names).toEqual([
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        ...Core.SESSION_TOOLS,
        ...Core.PROJECT_TOOLS,
      ]);

      // With remotes: Chats also get fleet host tools even when fleetAgentHostTools is off.
      const withRemotes = setup({ mode: "rpc-ui", hasRemoteInstances: () => true });
      withRemotes.registry.setSetting("sessionToolsAgentAccess", false);
      withRemotes.registry.setSetting("fleetAgentHostTools", false);
      withRemotes.registry.setSetting("vaultRegistry", { vaults: [], defaultWriteVault: null });
      await spawnChat(withRemotes.manager);
      const remoteCommands = (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Array<Record<string, unknown>>;
      const remoteReg = remoteCommands.find((c) => c.type === "set_host_tools");
      const remoteNames = (Array.isArray(remoteReg?.tools) ? remoteReg.tools : []).map((tool: unknown) =>
        Core.isObject(tool) ? tool.name : null,
      );
      expect(remoteNames).toEqual([
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        ...Core.SESSION_TOOLS,
        ...Core.PROJECT_TOOLS,
        ...Core.FLEET_TOOLS,
      ]);
    },
  );

  it("refuses to switch a chat to the terminal", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    const { tabId } = await spawnChat(manager);
    await expect(manager.switchMode(tabId, "pty")).rejects.toThrow(/native mode only/);
    expect(spawnShellMock).not.toHaveBeenCalled();
  });

  it("a failing chat spawn removes both the record and the dir", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui" });
    const failure = new Error("state publication failed");
    const callsBefore = RpcClientMock.mock.calls.length;
    // First broadcast is the pre-spawn publication (#1636): failing there
    // rolls back record + chat dir before any RpcClient child is constructed.
    broadcast.mockRejectedValueOnce(failure);

    await expect(spawnChat(manager)).rejects.toBe(failure);

    expect(RpcClientMock.mock.calls.length).toBe(callsBefore);
    expect(registry.sessions.some((s) => s.chat)).toBe(false);
    expect(fs.readdirSync(chatsRoot())).toEqual([]);
  });

  describe("ask chats (issue #895)", () => {
    const SOURCE_SID = "01990000-aaaa-7bbb-8ccc-dddddddddddd";
    const askChat = (
      manager: SessionManager,
      askSource: { tabId: string; title: string },
    ): Promise<{ tabId: string }> =>
      manager.spawn({ origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24, askSource });
    /** A dormant project session with one landed assistant reply on disk. */
    const seedSource = (
      registry: Core.Registry,
      sessionsRoot: string,
      patch: Partial<Core.OwnedSessionRecord> = {},
    ): Core.OwnedSessionRecord => {
      const record = registry.addSession(
        ownedSessionRecord({
          tabId: "ask-src",
          sessionId: SOURCE_SID,
          lineageDir: "omp-ui--proj--ask-src",
          projectCwd: PROJECT,
          mode: "rpc-ui",
          cachedTitle: "Source work",
          ...patch,
        }),
      );
      const dir = path.join(sessionsRoot, record.lineageDir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `2026-10-20T00-00-00-000Z_${SOURCE_SID}.jsonl`),
        [
          JSON.stringify({ type: "session", id: SOURCE_SID, cwd: PROJECT }),
          JSON.stringify({
            type: "message",
            message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Landed: MARKER-PELICAN" }] },
          }),
        ].join("\n") + "\n",
      );
      return record;
    };
    type Cmd = { type: string; name?: string; message?: string };
    const commandsOf = (): Cmd[] => (RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as Cmd[];
    const askArm = (commands: Cmd[]): Cmd[] =>
      commands.filter((c) => c.type === "prompt" && c.message?.startsWith(`/${Core.ASK_CONTEXT_COMMAND} set `));

    it("records the source and title, stages the pinned summary, and arms title plus context", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      seedSource(registry, sessionsRoot);
      const { tabId } = await askChat(manager, { tabId: "ask-src", title: "  Ask: Source work  " });

      const record = recordOf(registry, tabId);
      expect(record).toMatchObject({
        chat: true,
        private: false,
        askSource: { tabId: "ask-src", sessionId: SOURCE_SID },
        cachedTitle: "Ask: Source work",
      });
      const staged = Core.readAskContext(path.join(sessionsRoot, record.lineageDir));
      expect(staged).toContain("MARKER-PELICAN");
      expect(staged).toContain(`session id ${SOURCE_SID}`);
      // The pinned context always points to the read/archive route (#1214).
      expect(staged).toContain(`read its file at "${path.join(sessionsRoot, "omp-ui--proj--ask-src")}`);
      expect(staged).not.toContain("sourceSession");

      const commands = commandsOf();
      expect(commands).toContainEqual(expect.objectContaining({ type: "set_session_name", name: "Ask: Source work" }));
      expect(askArm(commands).map((c) => c.message)).toEqual([Core.askContextArmMessage(staged!)]);
    });

    it("is private when the source is private", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      seedSource(registry, sessionsRoot, { private: true });
      const { tabId } = await askChat(manager, { tabId: "ask-src", title: "Ask: Source work" });
      expect(recordOf(registry, tabId).private).toBe(true);
    });

    it("a materialized Ask chat re-arms the context on resume but never re-sends the title", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      seedSource(registry, sessionsRoot);
      const { tabId } = await askChat(manager, { tabId: "ask-src", title: "Ask: Source work" });
      // The child exits on its own; the chat goes dormant.
      rpcInstances.at(-1)!.exit(0);
      await settle();
      expect(manager.isLive(tabId)).toBe(false);
      // omp materialized the chat: its transcript now holds the pinned message.
      seedTranscript(sessionsRoot, recordOf(registry, tabId));
      registry.updateSession(tabId, { sessionId: "chat-src" });

      await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

      const commands = commandsOf();
      expect(commands.some((c) => c.type === "set_session_name")).toBe(false);
      expect(askArm(commands)).toHaveLength(1);
      expect(askArm(commands)[0]!.message).toContain("MARKER-PELICAN");
    });

    it.each([
      ["an unknown source", (): void => {}, "nope"],
      [
        "a never-materialized source",
        (registry: Core.Registry): void => {
          registry.addSession(ownedSessionRecord({ tabId: "fresh-src", sessionId: null, lineageDir: "omp-ui--proj--fresh" }));
        },
        "fresh-src",
      ],
    ])("refuses %s and writes no record and no chat dir", async (_label, seed, sourceTabId) => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      seed(registry);
      const before = registry.sessions.length;

      await expect(askChat(manager, { tabId: sourceTabId, title: "Ask: X" })).rejects.toThrow(
        "this session has no saved transcript to ask about yet",
      );

      expect(registry.sessions).toHaveLength(before);
      expect(fs.existsSync(chatsRoot()) ? fs.readdirSync(chatsRoot()) : []).toEqual([]);
      expect(rpcInstances).toHaveLength(0);
    });

    it("a branch keeps the pin and its spawn re-renders the artifact into the new lineage dir", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      seedSource(registry, sessionsRoot);
      const { tabId } = await askChat(manager, { tabId: "ask-src", title: "Ask: Source work" });
      const chat = recordOf(registry, tabId);
      const rpc = rpcInstances.at(-1)!;
      rpc.kill.mockImplementation(() => rpc.exit(0));
      seedTranscript(sessionsRoot, chat);

      const { tabId: branchTabId } = await manager.forkSession(tabId);
      const branch = recordOf(registry, branchTabId);
      expect(branch.askSource).toEqual({ tabId: "ask-src", sessionId: SOURCE_SID });
      const branchDir = path.join(sessionsRoot, branch.lineageDir);
      expect(Core.readAskContext(branchDir)).toBeNull();

      await manager.spawn({ origin: "resume", resumeTabId: branchTabId, cols: 80, rows: 24 });

      expect(Core.readAskContext(branchDir)).toContain("MARKER-PELICAN");
      expect(askArm(commandsOf())).toHaveLength(1);
    });

    it("a resume whose source was deleted and whose artifact is gone still launches, unarmed", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      registry.addSession(
        ownedSessionRecord({
          tabId: "orphan-ask",
          sessionId: "chat-src",
          lineageDir: "omp-ui--chat--orphan",
          projectCwd: Core.chatDirPath(chatsRoot()),
          mode: "rpc-ui",
          chat: true,
          askSource: { tabId: "deleted-src", sessionId: SOURCE_SID },
        }),
      );
      seedTranscript(sessionsRoot, recordOf(registry, "orphan-ask"));

      await manager.spawn({ origin: "resume", resumeTabId: "orphan-ask", cols: 80, rows: 24 });

      expect(manager.isLive("orphan-ask")).toBe(true);
      expect(askArm(commandsOf())).toEqual([]);
    });
  });
});

describe("fleet dispatch on the owning side (issue #899, ADR-0061)", () => {
  type Cmd = { type: string; id?: string; name?: string; message?: string; tools?: unknown };
  const settle = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
  const DISPATCH = "dispatch-0001";
  const PROMPT = "Fix the flaky retry test\n\nThen run the suite.";
  const commandsOf = (): Cmd[] => (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Cmd[];
  const fleetSpawn = (
    manager: SessionManager,
    opts: {
      dispatchId?: string;
      projectCwd?: string;
      kind?: Core.FleetRequester["kind"];
      planMode?: boolean;
      model?: string;
      preferredModel?: string;
      thinkingLevel?: string;
      routine?: Core.SessionRoutine;
    } = {},
  ): Promise<Core.SpawnAnswer> =>
    manager.spawn({
      origin: "new",
      projectCwd: opts.projectCwd ?? PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: opts.planMode ?? false,
      fleet: {
        dispatchId: opts.dispatchId ?? DISPATCH,
        batchId: null,
        title: "Fix the flake",
        prompt: PROMPT,
        requestedBy: {
          instanceId: "inst-a",
          label: "host-a",
          kind: opts.kind ?? "user",
          sourceTabId: opts.kind === "agent" ? "src-tab" : opts.kind === "mcp" ? "mcp-client" : null,
        },
        ...(opts.model === undefined ? {} : { model: opts.model }),
        ...(opts.preferredModel === undefined ? {} : { preferredModel: opts.preferredModel }),
        ...(opts.thinkingLevel === undefined ? {} : { thinkingLevel: opts.thinkingLevel }),
        ...(opts.routine === undefined ? {} : { routine: opts.routine }),
      },
    });
  const recordOf = (registry: Core.Registry, tabId: string): Core.OwnedSessionRecord =>
    registry.sessions.find((s) => s.tabId === tabId)!;
  const promptsFor = (commands: Cmd[]): Cmd[] =>
    commands.filter((c) => c.type === "prompt" && c.id === Core.fleetPromptCommandId(DISPATCH));

  it("delivers the title then the prompt as the last two initial commands, after set_host_tools", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const { tabId } = await fleetSpawn(manager);

    const record = recordOf(registry, tabId);
    expect(record.fleet).toMatchObject({ dispatchId: DISPATCH, batchId: null, requestedBy: { kind: "user", label: "host-a" } });
    expect(record.cachedTitle).toBe("Fix the flake");
    expect(record.autoTitled).toBe(false);
    expect(Core.readFleetPrompt(path.join(sessionsRoot, record.lineageDir))).toBe(PROMPT);
    const commands = commandsOf();
    expect(commands.slice(-2)).toEqual([
      { type: "set_session_name", id: `omp-ui-fleet-title-${DISPATCH}`, name: "Fix the flake" },
      { type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: PROMPT },
    ]);
    const registration = commands.findIndex((c) => c.type === "set_host_tools");
    expect(registration).toBeGreaterThan(-1);
    expect(registration).toBeLessThan(commands.length - 2);
  });

  it("arms Plan mode before the dispatched prompt when planMode is true", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await fleetSpawn(manager, { planMode: true });

    const commands = commandsOf();
    const planIdx = commands.findIndex((c) => c.type === "prompt" && c.message === Core.planMessage(true, "html"));
    const fleetIdx = commands.findIndex((c) => c.id === Core.fleetPromptCommandId(DISPATCH));
    expect(planIdx).toBeGreaterThanOrEqual(0);
    expect(fleetIdx).toBeGreaterThanOrEqual(0);
    expect(planIdx).toBeLessThan(fleetIdx);
  });

  it("a success response consumes the staged prompt, and a resume sends no prompt", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const { tabId } = await fleetSpawn(manager);
    const lineage = path.join(sessionsRoot, recordOf(registry, tabId).lineageDir);
    const rpc = rpcInstances.at(-1)!;
    rpc.frame({ type: "response", id: Core.fleetPromptCommandId(DISPATCH), command: "prompt", success: true });
    expect(Core.readFleetPrompt(lineage)).toBeNull();

    rpc.exit(0);
    await settle();
    await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

    expect(RpcClientMock).toHaveBeenCalledTimes(2);
    expect(promptsFor(commandsOf())).toEqual([]);
    expect(commandsOf().some((c) => c.type === "set_session_name")).toBe(false);
  });

  it("a failure response keeps the staged prompt, and a resume of the materialized session re-sends it without the title", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { tabId } = await fleetSpawn(manager);
      const record = recordOf(registry, tabId);
      const lineage = path.join(sessionsRoot, record.lineageDir);
      const rpc = rpcInstances.at(-1)!;
      rpc.frame({ type: "response", id: Core.fleetPromptCommandId(DISPATCH), command: "prompt", success: false, error: "busy" });
      expect(Core.readFleetPrompt(lineage)).toBe(PROMPT);
      expect(warn).toHaveBeenCalledWith("[fleet] dispatched prompt rejected:", tabId);

      rpc.exit(0);
      await settle();
      // omp materialized the session before the crash: the header owns the title now.
      fs.writeFileSync(
        path.join(lineage, "2026-10-20T00-00-00-000Z_fleet-sid.jsonl"),
        `${JSON.stringify({ type: "session", id: "fleet-sid", cwd: record.projectCwd })}\n`,
      );
      registry.updateSession(tabId, { sessionId: "fleet-sid" });
      await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

      const commands = commandsOf();
      expect(promptsFor(commands)).toEqual([{ type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: PROMPT }]);
      expect(commands.at(-1)).toMatchObject({ id: Core.fleetPromptCommandId(DISPATCH) });
      expect(commands.some((c) => c.type === "set_session_name")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("a restarted unmaterialized dispatch arms the carryover before re-delivering the prompt", async () => {
    const SEED = '<turn role="user">\nhello\n</turn>';
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const { tabId } = await fleetSpawn(manager);
    expect(recordOf(registry, tabId).sessionId).toBeNull();
    const predecessor = rpcInstances.at(-1)!;
    predecessor.kill.mockImplementation(() => predecessor.exit(0));

    await manager.restart(tabId, SEED);

    const commands = commandsOf();
    const carryover = commands.findIndex(
      (c) => c.type === "prompt" && c.message === Core.carryoverContextArmMessage(SEED),
    );
    const prompt = commands.findIndex((c) => c.id === Core.fleetPromptCommandId(DISPATCH));
    expect(carryover).toBeGreaterThan(-1);
    expect(prompt).toBeGreaterThan(-1);
    expect(carryover).toBeLessThan(prompt);
  });

  it("a second spawn with the same dispatchId, concurrent or later, returns the same tab and starts one process", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const [first, concurrent] = await Promise.all([fleetSpawn(manager), fleetSpawn(manager)]);
    const later = await fleetSpawn(manager);

    expect(concurrent.tabId).toBe(first.tabId);
    expect(later.tabId).toBe(first.tabId);
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
    expect(registry.sessions.filter((s) => s.fleet?.dispatchId === DISPATCH)).toHaveLength(1);
  });

  it("never adopts a parked warm child", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-warm-fleet-"));
    try {
      const { manager, registry, crumbs } = setup({ mode: "rpc-ui", warm: true, project: projectCwd });
      await manager.spawn({ origin: "new", projectCwd, mode: "rpc-ui", advisor: false, cols: 80, rows: 24, worktree: null });
      await settle(); // the pool parks a slot for this exact plan key
      const slotClient = rpcInstances.at(-1)!;
      const slotDir = mintLineageDirNameMock.mock.results.at(-1)!.value as string;

      const { tabId } = await fleetSpawn(manager, { projectCwd });

      expect(recordOf(registry, tabId).lineageDir).not.toBe(slotDir);
      expect(crumbs.some((crumb) => crumb.kind === "warm-adopt")).toBe(false);
      expect(slotClient.arm).not.toHaveBeenCalled();
      expect(slotClient.kill).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it.each([
    ["setting off, user-dispatched, no remotes", false, false, false, "user", false, false],
    ["setting on, user-dispatched, no remotes", true, true, false, "user", true, false],
    ["setting on, host tools off, remotes exist, user-dispatched", true, false, true, "user", true, false],
    ["setting on, host tools on, remotes exist, user-dispatched", true, true, true, "user", true, true],
    ["setting on, agent-dispatched, remotes exist", true, true, true, "agent", false, false],
    ["setting on, webhook-started, remotes exist", true, true, true, "webhook", false, false],
    ["setting on, MCP-started, remotes exist", true, true, true, "mcp", false, false],
    ["setting on, routine-started, remotes exist", true, true, true, "routine", false, false],
    ["setting on, host tools on, remotes exist, not dispatched", true, true, true, null, true, true],
    ["setting on, host tools off, remotes exist, not dispatched", true, false, true, null, true, false],
  ] as const)(
    "registers session/project and fleet tools only when allowed (%s)",
    async (_label, dispatchSetting, hostSetting, hasRemotes, kind, expectSessions, expectFleet) => {
      const { manager, registry } = setup({ mode: "rpc-ui", hasRemoteInstances: () => hasRemotes });
      registry.setSetting("sessionToolsAgentAccess", dispatchSetting);
      registry.setSetting("projectToolsAgentAccess", dispatchSetting);
      registry.setSetting("fleetAgentHostTools", hostSetting);
      if (kind === null) await resume(manager);
      else await fleetSpawn(manager, { kind });

      const registration = commandsOf().find((c) => c.type === "set_host_tools");
      const names = (Array.isArray(registration?.tools) ? registration.tools : []).map((tool: unknown) =>
        Core.isObject(tool) ? tool.name : null,
      );
      const expected = [
        "omp-ui_notify",
        "omp-ui_render_html",
        "omp-ui_render_ui",
        ...(expectSessions ? [...Core.SESSION_TOOLS, ...Core.PROJECT_TOOLS] : []),
        ...(expectFleet ? [...Core.FLEET_TOOLS] : []),
      ];
      expect(names).toEqual(expected);
    },
  );

  it("stamps routine metadata, private pin, always-ask approvalMode, routine guard arm, and keeps vault tools while excluding outside-sender host tools (U8, ADR-0100)", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-routine-vault-"));
    try {
      registry.setSetting("sessionToolsAgentAccess", true);
      registry.setSetting("deviceAgentAccess", true);
      registry.setSetting("issueAgentAccess", true);
      registry.setSetting("themeAgentAccess", true);
      registry.setSetting("vaultRegistry", {
        vaults: [{ name: "Notes", path: vaultRoot, homeFolder: "omp-ui", allowWritesOutsideHome: false }],
        defaultWriteVault: "Notes",
      });
      const routine: Core.SessionRoutine = {
        id: "abcdefghijklmnopqrstuv",
        name: "Morning brief",
        approvalEntries: { read: "allow", bash: "deny", "mcp__gmail_send": "prompt" },
        deniedBuiltins: ["bash"],
        warnCostUsd: 2,
        maxCostUsd: 5,
      };
      const { tabId } = await fleetSpawn(manager, { kind: "routine", routine });
      const record = recordOf(registry, tabId);
      expect(record.routine).toEqual(routine);
      expect(record.approvalMode).toBe("always-ask");
      expect(record.private).toBe(true);

      const rpcOpts = RpcClientMock.mock.calls.at(-1)?.[0] as {
        initialCommands?: Cmd[];
        extensions?: string[];
        configOverlays?: string[];
        childEnv?: Record<string, string>;
      };
      const lineageDir = path.join(sessionsRoot, record.lineageDir);
      expect(rpcOpts.childEnv?.[Core.HINDSIGHT_AUTO_RETAIN_ENV]).toBe("false");
      expect(rpcOpts.configOverlays).toContain(Core.approvalOverlayPath(lineageDir));
      expect(rpcOpts.configOverlays).toContain(Core.spendOverlayPath(lineageDir));
      expect(rpcOpts.configOverlays).toContain(Core.privateOverlayPath(lineageDir));
      expect(rpcOpts.extensions).toContain(Core.routineGuardExtensionPath(lineageDir));

      const commands = rpcOpts.initialCommands ?? [];
      expect(commands.some((c) => c.type === "prompt" && c.message === Core.privateGuardArmMessage())).toBe(true);
      expect(commands.some((c) => c.type === "prompt" && c.message === Core.routineGuardArmMessage())).toBe(true);

      const registration = commands.find((c) => c.type === "set_host_tools");
      const names = (Array.isArray(registration?.tools) ? registration.tools : []).map((tool: unknown) =>
        Core.isObject(tool) ? String(tool.name) : "",
      );
      expect(names.some((n) => n.startsWith("omp-ui_session_"))).toBe(false);
      expect(names.some((n) => n.startsWith("omp-ui_project_"))).toBe(false);
      expect(names.some((n) => n.startsWith("omp-ui_fleet_"))).toBe(false);
      expect(names).not.toContain(Core.DEVICE_TOOL_NAME);
      expect(names).not.toContain(Core.ISSUE_DRAFT_TOOL_NAME);
      expect(names).not.toContain(Core.ISSUE_FILE_TOOL_NAME);
      expect(names).not.toContain(Core.THEME_TOOL_NAME);
      expect(names.some((n) => n.startsWith("omp-ui_vault_"))).toBe(true);

      // Standing guidance carries projectScope with "no-dispatch" role for routine runs.
      const standingArms = standingGuidanceArms(commands);
      expect(standingArms).toHaveLength(1);
      expect(parseStandingGuidanceArm(standingArms[0]!).projectScope).toContain(
        "This session cannot dispatch work to other sessions",
      );
    } finally {
      fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  describe("model choice (#956)", () => {
    const catalog = (...keys: string[]): Core.ModelCatalogSnapshot => ({
      models: keys.map((key) => {
        const slash = key.indexOf("/");
        return { provider: key.slice(0, slash), id: key.slice(slash + 1), name: key };
      }),
      discovered: true,
      error: null,
    });

    it("starts an agent dispatch on the first catalogued favorite and answers the choice", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", readModelCatalog: async () => catalog("a/fav") });
      registry.toggleFavorite("a/missing");
      registry.toggleFavorite("a/fav");

      const answer = await fleetSpawn(manager, { kind: "agent" });

      const record = recordOf(registry, answer.tabId);
      expect(record.model).toBe("a/fav");
      const overlay = Core.modelOverlayPath(path.join(sessionsRoot, record.lineageDir));
      expect(fs.readFileSync(overlay, "utf8")).toContain('default: "a/fav');
      expect(answer).toEqual({ tabId: answer.tabId, choice: { model: "a/fav", thinkingLevel: record.thinkingLevel } });
    });

    it("refuses an explicit model missing from the catalog before minting anything", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", readModelCatalog: async () => catalog("a/fav") });
      const before = registry.sessions.length;

      await expect(fleetSpawn(manager, { model: "x/nope" })).rejects.toThrow(
        "model x/nope is not in this machine's model catalog",
      );

      expect(registry.sessions.length).toBe(before);
      expect(registry.sessions.some((s) => s.fleet?.dispatchId === DISPATCH)).toBe(false);
      expect(RpcClientMock).not.toHaveBeenCalled();
    });

    it("keeps the project default for a user dispatch without reading the catalog", async () => {
      const readModelCatalog = vi.fn(async () => catalog("a/fav"));
      const { manager, registry } = setup({ mode: "rpc-ui", readModelCatalog });
      registry.toggleFavorite("a/fav");
      registry.setProjectDefaultModel(PROJECT, "pin/model");

      const answer = await fleetSpawn(manager, { kind: "user" });

      expect(recordOf(registry, answer.tabId).model).toBe("pin/model");
      expect(answer.choice?.model).toBe("pin/model");
      expect(readModelCatalog).not.toHaveBeenCalled();
    });

    it("prefers preferredModel over favorites when catalogued and falls back when absent (#1329)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", readModelCatalog: async () => catalog("a/fav", "b/active") });
      registry.toggleFavorite("a/fav");

      const picked = await fleetSpawn(manager, { dispatchId: "d-pref-1", kind: "agent", preferredModel: "b/active" });
      expect(recordOf(registry, picked.tabId).model).toBe("b/active");
      expect(picked.choice?.model).toBe("b/active");

      const fallback = await fleetSpawn(manager, { dispatchId: "d-pref-2", kind: "agent", preferredModel: "x/not-here" });
      expect(recordOf(registry, fallback.tabId).model).toBe("a/fav");
      expect(fallback.choice?.model).toBe("a/fav");
    });

    it("attaches the dispatching session's live active model as preferredModel on omp-ui_session_dispatch (#1329, #1629)", async () => {
      const dispatched: Array<{ req: Core.FleetDispatchRequest; who: unknown }> = [];
      const fakeHosts = {
        machines: async (): Promise<Core.FleetMachine[]> => [
          {
            key: Core.LOCAL_MACHINE_KEY,
            nickname: null,
            status: "ready",
            error: null,
            preference: "normal",
            receivedAt: Date.now(),
            address: null,
            sshReachable: null,
            maintenance: null,
            report: {
              instanceId: "inst-local",
              label: "local",
              version: "1.0.0",
              platform: "linux",
              arch: "x64",
              cpuCount: 8,
              cpuUtilization: 0.1,
              totalMemoryBytes: 16e9,
              availableMemoryBytes: 8e9,
              liveSessions: 1,
              runningTurns: 0,
              sampledAt: Date.now(),
              projects: [
                { path: PROJECT, name: "proj", repositoryKey: null, headCommit: null, providerReady: true, advisor: false, advisorModel: null },
              ],
              user: "u",
              projectRoots: [],
              os: null,
              packageManagers: null,
              ompVersion: null,
              ompPath: null,
              ompPinned: false,
              ompBelowMinimum: false,
              packageFormat: null,
              appLatestVersion: null,
              appUpdateStaged: false,
              modelFavorites: [],
            },
          },
        ],
        localMachine: async (): Promise<Core.FleetMachine> => (await fakeHosts.machines())[0]!,
      };
      const fakeScheduler = {
        dispatch: async (req: Core.FleetDispatchRequest, who: unknown): Promise<Core.FleetDispatchResult> => {
          dispatched.push({ req, who });
          return {
            batchId: null,
            outcomes: [{ dispatchId: "d-1", machineKey: Core.LOCAL_MACHINE_KEY, projectCwd: PROJECT, status: "started", tabId: "child-tab", choice: null }],
          };
        },
      };
      const { manager, registry } = setup({
        mode: "rpc-ui",
        fleetHosts: () => fakeHosts as never,
        sessionScheduler: () => fakeScheduler as never,
      });
      registry.setSetting("sessionToolsAgentAccess", true);
      registry.setSessionModel(TAB, "anthropic/claude-boot", "high");
      await resume(manager);
      const rpc = rpcInstances.at(-1)!;

      // 1. Before any RPC model frame, falls back to record.model.
      rpc.frame({
        type: "host_tool_call",
        id: "call-1",
        toolCallId: "tc-call-1",
        toolName: "omp-ui_session_dispatch",
        arguments: { prompt: "do work", project: PROJECT },
      });
      await settle();
      expect(dispatched[0]?.req.preferredModel).toBe("anthropic/claude-boot");
      expect(dispatched[0]?.req.model).toBeUndefined();

      // 2. After a mid-session model switch observed via config_update, uses the new live model.
      rpc.frame({
        type: "config_update",
        model: { provider: "openrouter", id: "google/gemini-4-neon" },
      });
      rpc.frame({
        type: "host_tool_call",
        id: "call-2",
        toolCallId: "tc-call-2",
        toolName: "omp-ui_session_dispatch",
        arguments: { prompt: "do more work", project: PROJECT },
      });
      await settle();
      expect(dispatched[1]?.req.preferredModel).toBe("openrouter/google/gemini-4-neon");
      expect(dispatched[1]?.req.model).toBeUndefined();

      // 3. Explicit model overrides and omits preferredModel.
      rpc.frame({
        type: "host_tool_call",
        id: "call-3",
        toolCallId: "tc-call-3",
        toolName: "omp-ui_session_dispatch",
        arguments: { prompt: "use explicit", project: PROJECT, model: "zai/glm-flash" },
      });
      await settle();
      expect(dispatched[2]?.req.model).toBe("zai/glm-flash");
      expect(dispatched[2]?.req.preferredModel).toBeUndefined();
    });

    it("omp-ui_project_list calls localMachine() when 0 remotes exist and machines() when remotes exist (#1629)", async () => {
      const makeMachine = (key: string, nickname: string | null, projPath: string, repoKey: string | null): Core.FleetMachine => ({
        key,
        nickname,
        status: "ready",
        error: null,
        preference: "normal",
        receivedAt: Date.now(),
        address: null,
        sshReachable: null,
        maintenance: null,
        report: {
          instanceId: `inst-${key}`,
          label: key,
          version: "1.0.0",
          platform: "linux",
          arch: "x64",
          cpuCount: 8,
          cpuUtilization: 0.1,
          totalMemoryBytes: 16e9,
          availableMemoryBytes: 8e9,
          liveSessions: 0,
          runningTurns: 0,
          sampledAt: Date.now(),
          projects: [
            { path: projPath, name: "proj", repositoryKey: repoKey, headCommit: null, providerReady: true, advisor: false, advisorModel: null },
          ],
          user: "u",
          projectRoots: [],
          os: null,
          packageManagers: null,
          ompVersion: null,
          ompPath: null,
          ompPinned: false,
          ompBelowMinimum: false,
          packageFormat: null,
          appLatestVersion: null,
          appUpdateStaged: false,
          modelFavorites: [],
        },
      });
      const localM = makeMachine(Core.LOCAL_MACHINE_KEY, null, PROJECT, "github.com/acme/proj");
      const remoteM = makeMachine("r1", "studio", "/srv/proj", "github.com/acme/proj");

      // Case 1: 0 remotes -> calls localMachine() only, never machines().
      const localOnlyHosts = {
        localMachine: vi.fn(async () => localM),
        machines: vi.fn(async () => [localM, remoteM]),
      };
      const h0 = setup({
        mode: "rpc-ui",
        fleetHosts: () => localOnlyHosts as never,
        hasRemoteInstances: () => false,
      });
      h0.registry.setSetting("sessionToolsAgentAccess", true);
      h0.registry.setSetting("projectToolsAgentAccess", true);
      await resume(h0.manager);
      const rpc0 = rpcInstances.at(-1)!;
      rpc0.frame({
        type: "host_tool_call",
        id: "pl-0",
        toolCallId: "tc-pl-0",
        toolName: "omp-ui_project_list",
        arguments: {},
      });
      await settle();
      expect(localOnlyHosts.localMachine).toHaveBeenCalledTimes(1);
      expect(localOnlyHosts.machines).not.toHaveBeenCalled();
      const reply0 = rpc0.send.mock.calls.find(([f]) => (f as Record<string, unknown>).id === "pl-0")?.[0] as Record<string, unknown>;
      expect(JSON.stringify(reply0)).toContain("Projects on this computer:");
      expect(JSON.stringify(reply0)).not.toContain("Available on fleet machines:");

      // Case 2: remotes exist -> calls machines(), never localMachine().
      const remoteHosts = {
        localMachine: vi.fn(async () => localM),
        machines: vi.fn(async () => [localM, remoteM]),
      };
      const h1 = setup({
        mode: "rpc-ui",
        fleetHosts: () => remoteHosts as never,
        hasRemoteInstances: () => true,
      });
      h1.registry.setSetting("sessionToolsAgentAccess", true);
      h1.registry.setSetting("projectToolsAgentAccess", true);
      await resume(h1.manager);
      const rpc1 = rpcInstances.at(-1)!;
      rpc1.frame({
        type: "host_tool_call",
        id: "pl-1",
        toolCallId: "tc-pl-1",
        toolName: "omp-ui_project_list",
        arguments: {},
      });
      await settle();
      expect(remoteHosts.machines).toHaveBeenCalledTimes(1);
      expect(remoteHosts.localMachine).not.toHaveBeenCalled();
      const reply1 = rpc1.send.mock.calls.find(([f]) => (f as Record<string, unknown>).id === "pl-1")?.[0] as Record<string, unknown>;
      expect(JSON.stringify(reply1)).toContain("Available on fleet machines:");
      expect(JSON.stringify(reply1)).toContain("studio");
    });
  });

  describe("scheduled artifact refresh boot wrap (ADR-0101)", () => {
    const ROUTINE: Core.SessionRoutine = {
      id: "abcdefghijklmnopqrstuv",
      name: "Refresher",
      approvalEntries: {},
      deniedBuiltins: [],
      warnCostUsd: 2,
      maxCostUsd: 5,
      artifact: { artifactId: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b", datasetIds: ["rows"], autoApply: true },
    };

    it("wraps the staged fleet prompt with the host-minted refresh blocks and never re-asks on resume", async () => {
      const preparedTabs = new Set<string>();
      const prepareRoutineRefresh = vi.fn((request: { tabId: string; promptText: string }) => {
        preparedTabs.add(request.tabId);
        return { wirePrompt: `<artifact refresh>\nscheduled for ${request.tabId}\n</artifact refresh>\n\n${request.promptText}` };
      });
      const artifacts = {
        admitPrompt: vi.fn(),
        hasPreparedRefreshFor: (tabId: string) => preparedTabs.has(tabId),
        prepareRoutineRefresh,
      } as unknown as NonNullable<Parameters<typeof setup>[0]>["artifacts"];
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", artifacts });

      const { tabId } = await fleetSpawn(manager, { kind: "routine", routine: ROUTINE });
      const record = recordOf(registry, tabId);
      // The binding rides the record byte-for-byte.
      expect(record.routine?.artifact).toEqual(ROUTINE.artifact);
      const commands = commandsOf();
      const wrapped = promptsFor(commands)[0]!;
      expect(wrapped.message).toBe(`<artifact refresh>\nscheduled for ${tabId}\n</artifact refresh>\n\n${PROMPT}`);
      expect(prepareRoutineRefresh).toHaveBeenCalledTimes(1);
      expect(prepareRoutineRefresh.mock.calls[0]![0]).toMatchObject({
        tabId,
        artifactId: ROUTINE.artifact!.artifactId,
        datasetIds: ["rows"],
        autoApply: true,
        routineName: "Refresher",
        promptText: PROMPT,
      });

      // A failed delivery re-delivers on resume, but the tab already owns the
      // prepared refresh: no second ask, plain staged prompt instead.
      const rpc = rpcInstances.at(-1)!;
      rpc.frame({ type: "response", id: Core.fleetPromptCommandId(DISPATCH), command: "prompt", success: false, error: "busy" });
      rpc.exit(0);
      await settle();
      fs.writeFileSync(
        path.join(path.join(sessionsRoot, record.lineageDir), "2026-10-20T00-00-00-000Z_fleet-sid.jsonl"),
        `${JSON.stringify({ type: "session", id: "fleet-sid", cwd: record.projectCwd })}\n`,
      );
      registry.updateSession(tabId, { sessionId: "fleet-sid" });
      await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

      expect(prepareRoutineRefresh).toHaveBeenCalledTimes(1);
      expect(promptsFor(commandsOf())).toEqual([{ type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: PROMPT }]);
    });

    it("boots plain when the selection goes stale between preflight and boot", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const artifacts = {
          admitPrompt: vi.fn(),
          hasPreparedRefreshFor: () => false,
          prepareRoutineRefresh: () => {
            throw new Error("stale selection");
          },
        } as unknown as NonNullable<Parameters<typeof setup>[0]>["artifacts"];
        const { manager } = setup({ mode: "rpc-ui", artifacts });
        await fleetSpawn(manager, { kind: "routine", routine: ROUTINE });
        expect(promptsFor(commandsOf())).toEqual([{ type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: PROMPT }]);
        expect(warn.mock.calls.some((call) => String(call[0]).includes("scheduled refresh skipped"))).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it("never consults the artifact service for an unbound routine run", async () => {
      const hasPreparedRefreshFor = vi.fn(() => false);
      const artifacts = { admitPrompt: vi.fn(), hasPreparedRefreshFor } as unknown as NonNullable<Parameters<typeof setup>[0]>["artifacts"];
      const { manager } = setup({ mode: "rpc-ui", artifacts });
      await fleetSpawn(manager, { kind: "routine", routine: { ...ROUTINE, artifact: undefined } });
      expect(hasPreparedRefreshFor).not.toHaveBeenCalled();
      expect(promptsFor(commandsOf())).toEqual([{ type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: PROMPT }]);
    });

    it("omits omp-ui_artifact_capture on ordinary sessions, enables it on bound routines/prepared refreshes/enableArtifactCaptureHostTool/rpcSend fallback (#1654)", async () => {
      const preparedTabs = new Set<string>();
      const artifacts = {
        admitPrompt: vi.fn(),
        hasPreparedRefreshFor: (tabId: string) => preparedTabs.has(tabId),
        prepareRoutineRefresh: vi.fn((request: { tabId: string; promptText: string }) => {
          preparedTabs.add(request.tabId);
          return { wirePrompt: `<artifact refresh>\nscheduled for ${request.tabId}\n</artifact refresh>\n\n${request.promptText}` };
        }),
      } as unknown as NonNullable<Parameters<typeof setup>[0]>["artifacts"];
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", artifacts });
      const toolNamesOf = (cmds: Cmd[]): string[] => {
        const reg = cmds.find((c) => c.type === "set_host_tools");
        return Array.isArray(reg?.tools) ? (reg.tools as Array<{ name: string }>).map((t) => t.name) : [];
      };

      // 1. Ordinary fresh session omits omp-ui_artifact_capture.
      const { tabId: plainTab } = await manager.spawn({
        origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24,
      });
      expect(toolNamesOf(commandsOf())).not.toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);

      // 2. Interactive enableArtifactCaptureHostTool registers omp-ui_artifact_capture on the live session.
      const plainRpc = rpcInstances.at(-1)!;
      const initialReg = commandsOf().find((c) => c.type === "set_host_tools")!;
      plainRpc.frame({ type: "ready" });
      plainRpc.frame({ type: "response", id: initialReg.id, command: "set_host_tools", success: true });
      const enablePromise = manager.enableArtifactCaptureHostTool(plainTab);
      await settle();
      const sentEnable = plainRpc.send.mock.calls.map((c) => c[0] as Cmd).find((c) => c.type === "set_host_tools")!;
      expect(toolNamesOf([sentEnable])).toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);
      plainRpc.frame({ type: "response", id: sentEnable.id, command: "set_host_tools", success: true });
      expect(await enablePromise).toBe(true);

      // 3. Defense-in-depth: rpcSend carrying <artifact refresh> on a session without artifactCapture upgrades before forwarding.
      const { tabId: fallbackTab } = await manager.spawn({
        origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24,
      });
      expect(toolNamesOf(commandsOf())).not.toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);
      const fallbackRpc = rpcInstances.at(-1)!;
      const fallbackReg = commandsOf().find((c) => c.type === "set_host_tools")!;
      fallbackRpc.frame({ type: "ready" });
      fallbackRpc.frame({ type: "response", id: fallbackReg.id, command: "set_host_tools", success: true });
      const refreshMsg = Core.withArtifactRefreshContext("Refresh now", [{
        version: 1,
        refreshRequestId: "11111111-1111-4111-8111-111111111111",
        artifactId: "22222222-2222-4222-8222-222222222222",
        title: "Chart",
        datasetIds: ["rows"],
      }]);
      manager.rpcSend(fallbackTab, { type: "prompt", id: "p-ref", message: refreshMsg });
      await settle();
      const sentCalls = fallbackRpc.send.mock.calls.map((c) => c[0] as Cmd);
      expect(sentCalls.some((c) => c.type === "prompt" && c.id === "p-ref")).toBe(false);
      const upgradeCmd = sentCalls.find((c) => c.type === "set_host_tools")!;
      expect(toolNamesOf([upgradeCmd])).toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);
      fallbackRpc.frame({ type: "response", id: upgradeCmd.id, command: "set_host_tools", success: true });
      await settle();
      expect(fallbackRpc.send.mock.calls.map((c) => c[0] as Cmd).some((c) => c.type === "prompt" && c.id === "p-ref")).toBe(true);

      // 4. Resuming a tab with hasPreparedRefreshFor(tabId) === true boots with omp-ui_artifact_capture.
      const plainRecord = recordOf(registry, plainTab);
      preparedTabs.add(plainTab);
      plainRpc.exit(0);
      await settle();
      fs.writeFileSync(
        path.join(path.join(sessionsRoot, plainRecord.lineageDir), "2026-10-20T00-00-00-000Z_plain-sid.jsonl"),
        `${JSON.stringify({ type: "session", id: "plain-sid", cwd: plainRecord.projectCwd })}\n`,
      );
      registry.updateSession(plainTab, { sessionId: "plain-sid" });
      await manager.spawn({ origin: "resume", resumeTabId: plainTab, cols: 80, rows: 24 });
      expect(toolNamesOf(commandsOf())).toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);

      // 5. Artifact-bound routine boots with omp-ui_artifact_capture.
      await fleetSpawn(manager, { kind: "routine", routine: ROUTINE });
      expect(toolNamesOf(commandsOf())).toContain(Core.ARTIFACT_CAPTURE_TOOL_NAME);
    });
  });
});

// Issue #932: a fresh session whose pinned model's endpoint does not answer
// boots unpinned and held until the user picks a model.
describe("model hold on an unreachable pinned endpoint (issue #932)", () => {
  const HOLD = { reason: "unreachable", model: "litellm/Qwen", provider: "litellm", endpoint: "192.168.110.6:4000" } as const;
  const freshSpawn = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });
  const modelOverlay = (): string => {
    const overlays = (RpcClientMock.mock.calls.at(-1)?.[0] as { configOverlays?: string[] }).configOverlays ?? [];
    return fs.readFileSync(overlays.find((file) => path.basename(file) === "omp-ui-model.yml")!, "utf8");
  };
  const responses = (sent: { channel: string; args: unknown[] }[]): unknown[] =>
    sent
      .filter((entry) => entry.channel === CH.onRpcFrame)
      .map((entry) => entry.args[1])
      .filter((frame) => (frame as { type?: unknown }).type === "response");

  it("boots unpinned and held, keeping the record's model for the next spawn", async () => {
    const probed: string[] = [];
    const { manager, registry, crumbs } = setup({
      mode: "rpc-ui",
      resolveModelHold: async (model) => {
        probed.push(model);
        return HOLD;
      },
    });
    registry.setSessionModel(TAB, "litellm/Qwen", "auto");

    const { tabId } = await freshSpawn(manager);

    expect(probed).toEqual(["litellm/Qwen"]);
    expect(modelOverlay()).toBe('defaultThinkingLevel: "auto"\n');
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({ model: "litellm/Qwen" });
    expect(manager.modelHold(tabId)).toEqual(HOLD);
    expect(crumbs).toContainEqual(expect.objectContaining({ kind: "model-hold", tabId, detail: "litellm" }));
  });

  it("boots pinned when the endpoint answers", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui", resolveModelHold: async () => null });
    registry.setSessionModel(TAB, "litellm/Qwen", null);

    const { tabId } = await freshSpawn(manager);

    expect(modelOverlay()).toBe('modelRoles:\n  default: "litellm/Qwen"\n');
    expect(manager.modelHold(tabId)).toBeNull();
  });

  it("never probes a materialized resume: omp restores its model from the transcript", async () => {
    const SESSION_ID = "019ffc67-522c-7000-95a3-01eca0266c03";
    const resolveModelHold = vi.fn(async () => HOLD);
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", resolveModelHold });
    registry.setSessionModel(TAB, "litellm/Qwen", null);
    fs.writeFileSync(
      path.join(sessionsRoot, LINEAGE, `2026-08-13T00-00-00-000Z_${SESSION_ID}.jsonl`),
      `${JSON.stringify({ type: "session", id: SESSION_ID, cwd: PROJECT })}\n`,
    );
    registry.updateSession(TAB, { sessionId: SESSION_ID });

    await resume(manager);

    expect(resolveModelHold).not.toHaveBeenCalled();
    expect(manager.modelHold(TAB)).toBeNull();
  });

  it("holds a never-materialized resume, which omp boots fresh", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui", resolveModelHold: async () => HOLD });
    registry.setSessionModel(TAB, "litellm/Qwen", null);

    await resume(manager);

    expect(manager.modelHold(TAB)).toEqual(HOLD);
  });

  it("refuses turn-starting commands while held but passes hidden bridge commands", async () => {
    const { manager, registry, sent } = setup({ mode: "rpc-ui", resolveModelHold: async () => HOLD });
    registry.setSessionModel(TAB, "litellm/Qwen", null);
    const { tabId } = await freshSpawn(manager);
    const client = rpcInstances.at(-1)!;
    client.send.mockClear();

    manager.rpcSend(tabId, { type: "prompt", id: "p1", message: "hello" });
    manager.rpcSend(tabId, { type: "steer", id: "s1", message: "faster" });
    // #1272: omp 19.1's continue / interrupt-and-deliver-queue start a turn
    // exactly like abort_and_prompt, so a held session refuses them too.
    manager.rpcSend(tabId, { type: "resume", id: "r1" });
    manager.rpcSend(tabId, { type: "abort_and_deliver_queue", id: "d1" });
    manager.rpcSend(tabId, { type: "prompt", id: "b1", message: "/omp-ui-plan on markdown" });
    manager.rpcSend(tabId, { type: "get_state", id: "g1" });

    expect(client.send.mock.calls.map(([cmd]) => (cmd as { id: string }).id)).toEqual(["b1", "g1"]);
    expect(responses(sent)).toEqual([
      expect.objectContaining({ id: "p1", command: "prompt", success: false, error: expect.stringContaining("192.168.110.6:4000") }),
      expect.objectContaining({ id: "s1", command: "steer", success: false }),
      expect.objectContaining({ id: "r1", command: "resume", success: false }),
      expect.objectContaining({ id: "d1", command: "abort_and_deliver_queue", success: false }),
    ]);
  });

  it("lifts the hold when a set_model sent while held succeeds, and not on a failed one", async () => {
    const { manager, registry, broadcast } = setup({ mode: "rpc-ui", resolveModelHold: async () => HOLD });
    registry.setSessionModel(TAB, "litellm/Qwen", null);
    const { tabId } = await freshSpawn(manager);
    const client = rpcInstances.at(-1)!;

    manager.rpcSend(tabId, { type: "set_model", id: "m1", provider: "openrouter", modelId: "x" });
    client.frame({ type: "response", id: "m1", success: false, error: "nope" });
    expect(manager.modelHold(tabId)).toEqual(HOLD);

    // A response to an unrelated command never lifts it.
    client.frame({ type: "response", id: "other", success: true });
    expect(manager.modelHold(tabId)).toEqual(HOLD);

    broadcast.mockClear();
    manager.rpcSend(tabId, { type: "set_model", id: "m2", provider: "openrouter", modelId: "x" });
    client.frame({ type: "response", id: "m2", success: true, data: {} });
    expect(manager.modelHold(tabId)).toBeNull();
    expect(broadcast).toHaveBeenCalled();

    client.send.mockClear();
    manager.rpcSend(tabId, { type: "prompt", id: "p2", message: "hello" });
    expect(client.send).toHaveBeenCalledWith(expect.objectContaining({ id: "p2" }));
  });
});

// Issue #970: omp ≥ 18.14 resolves a provider-qualified model selector only by
// exact id or alias. The stderr lines below are verbatim from omp 18.14.0.
describe("stale provider-qualified model pins on omp 18.14 (issue #970)", () => {
  const BOOT_WARNING =
    "Warning: Default model openrouter/claude-opus-4.8 not found. Using openrouter/openai/gpt-5.5";
  const SELECTOR_ERROR =
    'Model "openrouter/claude-opus-4.8" not found. Did you mean openrouter/anthropic/claude-opus-4.8, ' +
    "openrouter/anthropic/claude-opus-4.8-fast, openrouter/anthropic/claude-opus-4.8:batch?";
  const freshSpawn = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "new", worktree: null, projectCwd: PROJECT, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });

  it("holds a session whose overlay pin omp could not find, with omp's suggestions, until a pick succeeds", async () => {
    const readModelSelectorError = vi.fn(async () => SELECTOR_ERROR);
    const { manager, registry, sent, broadcast } = setup({ mode: "rpc-ui", readModelSelectorError });
    registry.setSessionModel(TAB, "openrouter/claude-opus-4.8", null);
    const { tabId } = await freshSpawn(manager);
    const client = rpcInstances.at(-1)!;
    broadcast.mockClear();

    client.stderr(BOOT_WARNING);
    expect(manager.modelHold(tabId)).toEqual({
      reason: "not-found",
      model: "openrouter/claude-opus-4.8",
      message: "Default model openrouter/claude-opus-4.8 not found. Using openrouter/openai/gpt-5.5",
    });
    expect(broadcast).toHaveBeenCalled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(readModelSelectorError).toHaveBeenCalledWith("openrouter/claude-opus-4.8", PROJECT);
    expect(manager.modelHold(tabId)).toMatchObject({ reason: "not-found", message: SELECTOR_ERROR });
    // The record keeps the pin: the fallback model never replaces it.
    expect(registry.sessions.find((s) => s.tabId === tabId)).toMatchObject({ model: "openrouter/claude-opus-4.8" });

    // A prompt is refused with omp's own words instead of running on the fallback.
    client.send.mockClear();
    manager.rpcSend(tabId, { type: "prompt", id: "p1", message: "hello" });
    expect(client.send).not.toHaveBeenCalled();
    expect(sent).toContainEqual({
      channel: CH.onRpcFrame,
      args: [tabId, expect.objectContaining({ id: "p1", success: false, error: expect.stringContaining("Did you mean openrouter/anthropic/claude-opus-4.8") })],
    });

    // The existing picker path lifts it.
    manager.rpcSend(tabId, { type: "set_model", id: "m1", provider: "openrouter", modelId: "anthropic/claude-opus-4.8" });
    client.frame({ type: "response", id: "m1", success: true, data: {} });
    expect(manager.modelHold(tabId)).toBeNull();
  });

  it("does not hold on unrelated stderr, or when no pin rides the overlay", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSessionModel(TAB, "openrouter/anthropic/claude-opus-4.8", null);
    const { tabId } = await freshSpawn(manager);
    rpcInstances.at(-1)!.stderr("Connected to MCP server: rea.");
    expect(manager.modelHold(tabId)).toBeNull();

    const unpinned = setup({ mode: "rpc-ui" });
    const fresh = await freshSpawn(unpinned.manager);
    rpcInstances.at(-1)!.stderr(BOOT_WARNING);
    expect(unpinned.manager.modelHold(fresh.tabId)).toBeNull();
  });

  it("routes a --model boot that omp rejects to the recovery picker", async () => {
    const { manager, sent } = setup({ mode: "rpc-ui" });
    await resume(manager);
    sent.length = 0;
    rpcInstances.at(-1)!.error(`omp exited with code 1; stderr: ${SELECTOR_ERROR}`);
    expect(sent).toContainEqual({
      channel: CH.onRpcFrame,
      args: [TAB, expect.objectContaining({ type: "omp_ui_error", failedModel: "openrouter/claude-opus-4.8" })],
    });
  });
});

// ADR-0069 / issues #957 + #959: staged fleet wakes and fleet_send on the owner.
describe("fleet wake and fleet send (issues #957, #959)", () => {
  type Cmd = { type: string; id?: string; message?: string; streamingBehavior?: string };
  const settle = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
  const DISPATCH = "dispatch-0002";
  const HOLD = { reason: "unreachable", model: "litellm/Qwen", provider: "litellm", endpoint: "192.168.110.6:4000" } as const;
  const commandsOf = (): Cmd[] => (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Cmd[];
  const wake = (wakeId: string): Core.FleetWakeMessage => ({
    card: {
      wakeId,
      dispatchId: DISPATCH,
      kind: "result",
      title: "Fix the flake",
      machine: "this computer",
      childTabId: "child-tab",
      outcome: "complete",
    },
    text: `Fleet result ${wakeId}`,
  });
  const ledger = (staged: Core.FleetWakeMessage[]) => {
    const delivered = vi.fn<(tabId: string, wakeId: string) => void>();
    return { access: { staged: () => staged, delivered }, delivered };
  };
  const requester = (sourceTabId: string | null = "src-tab", instanceId = "inst-a"): Core.FleetRequester => ({
    instanceId,
    label: "host-a",
    kind: "agent",
    sourceTabId,
  });
  const sendReq = (over: Partial<Core.FleetSendRequest> = {}): Core.FleetSendRequest => ({
    requester: requester(),
    dispatchId: DISPATCH,
    message: "Now reply with OK.",
    mode: "queue",
    ...over,
  });
  const mcpRequester = (sourceTabId = "client-1"): Core.FleetRequester => ({ ...requester(sourceTabId), kind: "mcp" });
  const childSpawn = (manager: SessionManager, requestedBy: Core.FleetRequester = requester()): Promise<Core.SpawnAnswer> =>
    manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      fleet: {
        dispatchId: DISPATCH,
        batchId: null,
        title: "Fix the flake",
        prompt: "Fix it.",
        requestedBy,
      },
    });
  const lineageOf = (registry: Core.Registry, sessionsRoot: string, tabId: string): string =>
    path.join(sessionsRoot, registry.sessions.find((s) => s.tabId === tabId)!.lineageDir);

  it("arms staged wakes after the fleet prompt, then the inbox prompts as followUps", async () => {
    const { access } = ledger([wake(`${DISPATCH}.result`)]);
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui", fleetWake: () => access });
    const { tabId } = await childSpawn(manager);
    rpcInstances.at(-1)!.exit(0);
    await settle();
    Core.stageFleetInbox(lineageOf(registry, sessionsRoot, tabId), { id: "in-1", text: "follow", mode: "queue" });

    await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });

    expect(commandsOf().slice(-3)).toEqual([
      { type: "prompt", id: Core.fleetPromptCommandId(DISPATCH), message: "Fix it." },
      {
        type: "prompt",
        id: Core.fleetWakeCommandId(`${DISPATCH}.result`),
        message: Core.fleetWakeArmMessage(wake(`${DISPATCH}.result`)),
      },
      { type: "prompt", id: Core.fleetSendCommandId("in-1"), message: "follow", streamingBehavior: "followUp" },
    ]);
  });

  it("flushFleetWakes arms each staged wake once on a live tab", async () => {
    const staged: Core.FleetWakeMessage[] = [];
    const { access } = ledger(staged);
    const { manager } = setup({ mode: "rpc-ui", fleetWake: () => access });
    await resume(manager);
    const client = rpcInstances.at(-1)!;
    client.send.mockClear();
    staged.push(wake("w.result"), wake("w.q0"));

    manager.flushFleetWakes(TAB);
    manager.flushFleetWakes(TAB);

    expect(client.send.mock.calls.map(([cmd]) => (cmd as Cmd).id)).toEqual([
      Core.fleetWakeCommandId("w.result"),
      Core.fleetWakeCommandId("w.q0"),
    ]);
  });

  it("flushFleetWakes sends nothing while the model is held", async () => {
    const staged: Core.FleetWakeMessage[] = [];
    const { access } = ledger(staged);
    const { manager, registry } = setup({ mode: "rpc-ui", fleetWake: () => access, resolveModelHold: async () => HOLD });
    registry.setSessionModel(TAB, "litellm/Qwen", null);
    await resume(manager);
    expect(manager.modelHold(TAB)).toEqual(HOLD);
    const client = rpcInstances.at(-1)!;
    client.send.mockClear();
    staged.push(wake("w.result"));

    manager.flushFleetWakes(TAB);

    expect(client.send).not.toHaveBeenCalled();
  });

  it("flushFleetWakes resumes a dormant tab at most once per 60 s", async () => {
    const { access } = ledger([wake("w.result")]);
    const { manager } = setup({ mode: "rpc-ui", fleetWake: () => access });

    manager.flushFleetWakes(TAB);
    manager.flushFleetWakes(TAB);
    await vi.waitFor(() => expect(manager.isLive(TAB)).toBe(true));
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
    expect(commandsOf().map((c) => c.id)).toContain(Core.fleetWakeCommandId("w.result"));

    rpcInstances.at(-1)!.exit(0);
    await settle();
    manager.flushFleetWakes(TAB);
    await settle();
    expect(RpcClientMock).toHaveBeenCalledTimes(1);
  });

  it("settles a wake on its message_end and on the bridge's setStatus acknowledgement", async () => {
    const { access, delivered } = ledger([]);
    const { manager } = setup({ mode: "rpc-ui", fleetWake: () => access });
    await resume(manager);
    const client = rpcInstances.at(-1)!;

    client.frame({
      type: "message_end",
      message: { role: "custom", customType: Core.FLEET_WAKE_CUSTOM_TYPE, content: "x", display: true, details: wake("w.result").card },
    });
    client.frame({
      type: "extension_ui_request",
      id: "st-1",
      method: "setStatus",
      statusKey: Core.FLEET_WAKE_STATUS_KEY,
      statusText: JSON.stringify({ wakeId: "w.q0" }),
    });

    expect(delivered.mock.calls).toEqual([
      [TAB, "w.result"],
      [TAB, "w.q0"],
    ]);
  });

  describe("fleetSend", () => {
    it("refuses a caller that did not dispatch the session", async () => {
      const { manager } = setup({ mode: "rpc-ui" });
      await childSpawn(manager);
      const client = rpcInstances.at(-1)!;
      client.send.mockClear();

      await expect(manager.fleetSend(sendReq({ requester: requester("other-tab") }))).resolves.toEqual({
        status: "refused",
        reason: "only the session that dispatched this work can send to it",
      });
      await expect(manager.fleetSend(sendReq({ requester: requester("src-tab", "inst-b") }))).resolves.toMatchObject({
        status: "refused",
      });
      expect(client.send).not.toHaveBeenCalled();
    });

    it("refuses an MCP requester carrying the dispatching tab's id (ADR-0080)", async () => {
      const { manager } = setup({ mode: "rpc-ui" });
      await childSpawn(manager);
      const client = rpcInstances.at(-1)!;
      client.send.mockClear();

      await expect(manager.fleetSend(sendReq({ requester: { ...requester(), kind: "mcp" } }))).resolves.toEqual({
        status: "refused",
        reason: "only the session that dispatched this work can send to it",
      });
      expect(client.send).not.toHaveBeenCalled();
    });

    it("refuses while the session waits on the user's answer", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      const { tabId } = await childSpawn(manager);
      const client = rpcInstances.at(-1)!;
      client.frame({ type: "extension_ui_request", id: "q1", method: "select", title: "Pick" });
      client.send.mockClear();

      await expect(manager.fleetSend(sendReq())).resolves.toEqual({
        status: "refused",
        reason: "the session is waiting for the user's answer; only the user can answer it",
      });
      expect(client.send).not.toHaveBeenCalled();
      expect(Core.readFleetInbox(lineageOf(registry, sessionsRoot, tabId))).toEqual([]);
    });

    it("refuses a held session and a terminal-mode session", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui", resolveModelHold: async () => HOLD });
      registry.setSessionModel(TAB, "litellm/Qwen", null);
      // A fleet record is never probed for a hold (#956), so the dispatch rides on after the held boot.
      await resume(manager);
      expect(manager.modelHold(TAB)).toEqual(HOLD);
      registry.updateSession(TAB, { fleet: { dispatchId: DISPATCH, batchId: null, requestedBy: requester() } } as Partial<Core.OwnedSessionRecord>);

      await expect(manager.fleetSend(sendReq())).resolves.toEqual({
        status: "refused",
        reason: expect.stringContaining("litellm/Qwen"),
      });

      registry.updateSession(TAB, { mode: "pty" });
      await expect(manager.fleetSend(sendReq())).resolves.toEqual({
        status: "refused",
        reason: "the dispatched session runs in terminal mode",
      });
    });

    it.each([
      ["queue", "followUp"],
      ["steer", "steer"],
    ] as const)("live %s → prompt with %s; a success response delivers and consumes the inbox", async (mode, behavior) => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      const { tabId } = await childSpawn(manager);
      const lineage = lineageOf(registry, sessionsRoot, tabId);
      const client = rpcInstances.at(-1)!;
      client.send.mockClear();

      const outcome = manager.fleetSend(sendReq({ mode }));
      expect(client.send).toHaveBeenCalledTimes(1);
      const cmd = client.send.mock.calls[0]![0] as Cmd;
      expect(cmd).toMatchObject({
        type: "prompt",
        message: Core.fleetSendText("Now reply with OK.", "agent"),
        streamingBehavior: behavior,
      });
      expect(cmd.id!.startsWith(Core.FLEET_SEND_COMMAND_PREFIX)).toBe(true);
      expect(Core.readFleetInbox(lineage)).toHaveLength(1);

      client.frame({ type: "response", id: cmd.id, command: "prompt", success: true });

      await expect(outcome).resolves.toEqual({ status: "delivered" });
      expect(Core.readFleetInbox(lineage)).toEqual([]);
    });

    it("a dormant session is queued and resumed with the message in its inbox", async () => {
      const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
      const { tabId } = await childSpawn(manager);
      rpcInstances.at(-1)!.exit(0);
      await settle();

      const outcome = await manager.fleetSend(sendReq());

      expect(outcome).toMatchObject({ status: "queued" });
      const inbox = Core.readFleetInbox(lineageOf(registry, sessionsRoot, tabId));
      expect(inbox).toEqual([{ id: expect.any(String), text: Core.fleetSendText("Now reply with OK.", "agent"), mode: "queue" }]);
      await vi.waitFor(() => expect(RpcClientMock).toHaveBeenCalledTimes(2));
      expect(commandsOf().at(-1)).toEqual({
        type: "prompt",
        id: Core.fleetSendCommandId(inbox[0]!.id),
        message: Core.fleetSendText("Now reply with OK.", "agent"),
        streamingBehavior: "followUp",
      });
    });
  });

  describe("fleetStop / fleetSettle (#1164, #1165)", () => {
    const sessionReq = (by: Core.FleetRequester = mcpRequester()): Core.FleetSessionRequest => ({ requester: by, dispatchId: DISPATCH });
    const notices = (sent: { channel: string; args: unknown[] }[]): unknown[] =>
      sent
        .filter((s) => s.channel === CH.onRpcFrame)
        .map((s) => s.args[1])
        .filter((f) => (f as Record<string, unknown> | null)?.type === "omp_ui_notice");

    it("fleetStop aborts a running turn and answers once omp acks", async () => {
      const { manager, sent } = setup({ mode: "rpc-ui" });
      await childSpawn(manager, mcpRequester());
      const client = rpcInstances.at(-1)!;

      client.send.mockClear();
      await expect(manager.fleetStop(sessionReq())).resolves.toEqual({ status: "idle" });
      expect(client.send).not.toHaveBeenCalled();

      client.frame({ type: "agent_start" });
      client.send.mockClear();
      const outcome = manager.fleetStop(sessionReq());
      expect(client.send).toHaveBeenCalledTimes(1);
      const cmd = client.send.mock.calls[0]![0] as Cmd;
      expect(cmd).toEqual({ type: "abort", id: expect.stringMatching(/^omp-ui-fleet-stop-/) });
      client.frame({ type: "response", id: cmd.id, command: "abort", success: true });
      await expect(outcome).resolves.toEqual({ status: "stopped" });
      expect(notices(sent)).toEqual([expect.objectContaining({ level: "info", message: "The MCP client that started this session stopped its turn." })]);
    });

    it("fleetStop refuses a stranger and a session waiting on the user's answer, sending nothing", async () => {
      const { manager } = setup({ mode: "rpc-ui" });
      await childSpawn(manager, mcpRequester());
      const client = rpcInstances.at(-1)!;
      client.frame({ type: "agent_start" });
      client.send.mockClear();
      await expect(manager.fleetStop(sessionReq(mcpRequester("client-2")))).resolves.toEqual({
        status: "refused",
        reason: "only the MCP client that started this session can stop it",
      });
      client.frame({ type: "extension_ui_request", id: "q1", method: "select", title: "Pick" });
      await expect(manager.fleetStop(sessionReq())).resolves.toEqual({
        status: "refused",
        reason: "the session is waiting for the user's answer; only the user can answer it",
      });
      expect(client.send).not.toHaveBeenCalled();
    });

    it("fleetSettle refuses mid-turn, then settles an idle child", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { tabId } = await childSpawn(manager, mcpRequester());
      const client = rpcInstances.at(-1)!;
      client.kill.mockImplementation(() => client.exit(0));
      client.frame({ type: "agent_start" });
      await expect(manager.fleetSettle(sessionReq())).resolves.toEqual({
        status: "refused",
        reason: "the session is still working; stop it first",
      });
      expect(manager.isLive(tabId)).toBe(true);

      client.frame({ type: "agent_end", messages: [] });
      await expect(manager.fleetSettle(sessionReq())).resolves.toEqual({ status: "settled" });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.settledAtMs).toEqual(expect.any(Number));
    });

    it("accepts the agent requester that dispatched the child for stop and settle (#1400)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { tabId } = await childSpawn(manager, requester());
      const client = rpcInstances.at(-1)!;
      client.kill.mockImplementation(() => client.exit(0));

      client.frame({ type: "agent_start" });
      const outcome = manager.fleetStop(sessionReq(requester()));
      const cmd = client.send.mock.calls[0]![0] as Cmd;
      client.frame({ type: "response", id: cmd.id, command: "abort", success: true });
      await expect(outcome).resolves.toEqual({ status: "stopped" });

      client.frame({ type: "agent_end", messages: [] });
      await expect(manager.fleetSettle(sessionReq(requester()))).resolves.toEqual({ status: "settled" });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.settledAtMs).toEqual(expect.any(Number));
    });
  });

  // Real git worktrees (spawn, commit, cherry-pick, worktree removal): on the
  // cold Windows runners each test lands at 2–5 s against the 5 s default and
  // one of them loses per run (#1314 — two different victims on two attempts
  // of the same SHA). Give the block a budget that fits.
  describe("fleetFinish (#978)", { timeout: 30_000 }, () => {
    const finishReq = (over: Partial<Core.FleetFinishRequest> = {}): Core.FleetFinishRequest => ({
      requester: requester(),
      dispatchId: DISPATCH,
      ...over,
    });
    /** reflog seconds are git's clock: an explicit date orders a branch before or after the worktree. */
    const gitAt = (cwd: string, at: number, args: string[]) =>
      execFileP("git", args, { cwd, env: { ...process.env, GIT_COMMITTER_DATE: `@${at} +0000` } });
    const branches = async (cwd: string): Promise<string[]> =>
      (await execFileP("git", ["branch", "--format=%(refname:short)"], { cwd })).stdout.split("\n").filter(Boolean).sort();

    async function worktreeChild(manager: SessionManager, registry: Core.Registry, requestedBy: Core.FleetRequester = requester()) {
      const project = await gitProject(base);
      registry.addProject(project);
      const minted = "omp-ui/main/f1n15h00";
      const { tabId } = await manager.spawn({
        origin: "new",
        projectCwd: project,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: { mint: { branch: minted, baseRef: null, baseBranch: null } },
        planMode: false,
        fleet: { dispatchId: DISPATCH, batchId: null, title: "Fix the flake", prompt: "Fix it.", requestedBy },
      });
      const rpc = rpcInstances.at(-1)!;
      rpc.kill.mockImplementation(() => rpc.exit(0));
      const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
      return { project, tabId, wt, minted };
    }

    it("refuses unlanded work and leaves the session, worktree, and branches untouched", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { project, tabId, wt } = await worktreeChild(manager, registry);
      // The agent's own working branch carries a commit main lacks.
      await execFileP("git", ["checkout", "-q", "-b", "fix/978-x"], { cwd: wt.path });
      fs.writeFileSync(path.join(wt.path, "fix.txt"), "fix\n");
      await execFileP("git", ["add", "fix.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "fix"], { cwd: wt.path });

      await expect(manager.fleetFinish(finishReq({ requester: requester("other-tab") }))).resolves.toEqual({
        status: "refused",
        reason: "only the session that dispatched this work can finish it",
      });
      await expect(manager.fleetFinish(finishReq())).resolves.toEqual({
        status: "refused",
        reason: "the worktree's checked-out fix/978-x holds commits main lacks; land the work first",
      });

      expect(manager.isLive(tabId)).toBe(true);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toEqual(wt);
      expect(fs.existsSync(wt.path)).toBe(true);
      expect(await branches(project)).toContain("fix/978-x");
    });

    it("an MCP record finishes only for its own client (#1166)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { wt } = await worktreeChild(manager, registry, mcpRequester());
      fs.writeFileSync(path.join(wt.path, "fix.txt"), "fix\n");
      await execFileP("git", ["add", "fix.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "fix"], { cwd: wt.path });

      // Past the owner check, the git facts refuse: the work is not landed.
      await expect(manager.fleetFinish(finishReq({ requester: mcpRequester() }))).resolves.toMatchObject({
        status: "refused",
        reason: expect.stringContaining("land the work first"),
      });
      await expect(manager.fleetFinish(finishReq({ requester: { ...mcpRequester(), kind: "agent" } }))).resolves.toEqual({
        status: "refused",
        reason: "only the MCP client that started this session can finish it",
      });
    });

    it("settles a landed session, removes its worktree, and deletes only the merged branches it made", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { project, tabId, wt } = await worktreeChild(manager, registry);
      // The harness fakes Date; git stamps reflogs from the real clock, so read the worktree's birth from git.
      const { stdout } = await execFileP("git", ["reflog", "show", "--date=unix", "--format=%gd", "HEAD"], { cwd: wt.path });
      const now = Math.min(...[...stdout.matchAll(/@\{(\d+)\}/g)].map((m) => Number(m[1])));
      // A branch the user had before the worktree, visited by the agent: never deleted.
      await gitAt(project, now - 3_600, ["branch", "release/keep"]);
      await execFileP("git", ["checkout", "-q", "release/keep"], { cwd: wt.path });
      // The agent's own working branch, landed on main by fast-forward.
      await gitAt(wt.path, now + 60, ["checkout", "-q", "-b", "fix/978-x"]);
      fs.writeFileSync(path.join(wt.path, "fix.txt"), "fix\n");
      await execFileP("git", ["add", "fix.txt"], { cwd: wt.path });
      await gitAt(wt.path, now + 61, ["commit", "-q", "-m", "fix"]);
      await execFileP("git", ["merge", "-q", "--ff-only", "fix/978-x"], { cwd: project });

      const outcome = await manager.fleetFinish(finishReq());

      expect(outcome).toEqual({
        status: "finished",
        destination: "main",
        worktreePath: wt.path,
        checkoutKept: null,
        branch: wt.branch,
        branchOutcome: "removed",
        workingBranches: expect.arrayContaining([
          { branch: "release/keep", outcome: "not-made-here" },
          { branch: "fix/978-x", outcome: "removed" },
        ]),
      });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
      expect(fs.existsSync(wt.path)).toBe(false);
      expect(await branches(project)).toEqual(["main", "release/keep"]);
      // Released dormant: no relaunch after the settle.
      expect(RpcClientMock).toHaveBeenCalledTimes(1);
    });

    it("settles a session whose branch landed rebased, not merged (#1313)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { project, tabId, wt } = await worktreeChild(manager, registry);
      // The supervisor landed the content as a patch-equivalent copy (the
      // rebase + fast-forward recipe): main holds the same patch at another
      // SHA, so raw ancestry fails while the finish gate must accept.
      fs.writeFileSync(path.join(wt.path, "done.txt"), "done\n");
      await execFileP("git", ["add", "done.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
      const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();
      // Advance main with unrelated work first: on an unmoved base git would
      // re-create the identical commit object and ancestry would pass.
      fs.writeFileSync(path.join(project, "other.txt"), "other\n");
      await execFileP("git", ["add", "other.txt"], { cwd: project });
      await execFileP("git", ["commit", "-q", "-m", "other work lands first"], { cwd: project });
      await execFileP("git", ["cherry-pick", "--quiet", sha], { cwd: project });

      const outcome = await manager.fleetFinish(finishReq());

      expect(outcome).toEqual({
        status: "finished",
        destination: "main",
        worktreePath: wt.path,
        checkoutKept: null,
        branch: wt.branch,
        // Patch equivalence licenses the -D as fully landed (#1313): the
        // strict-ancestry build reported kept-unmerged here.
        branchOutcome: "removed",
        workingBranches: [],
      });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
      expect(fs.existsSync(wt.path)).toBe(false);
      expect(await branches(project)).toEqual(["main"]);
    });

    it("settles a session whose checkout was removed out-of-band (#1014)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { project, tabId, wt } = await worktreeChild(manager, registry);
      // Land the minted branch on main, then yank the checkout from under us.
      fs.writeFileSync(path.join(wt.path, "done.txt"), "done\n");
      await execFileP("git", ["add", "done.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
      await execFileP("git", ["merge", "-q", "--ff-only", wt.branch], { cwd: project });
      fs.rmSync(wt.path, { recursive: true, force: true });

      const outcome = await manager.fleetFinish(finishReq());

      expect(outcome).toEqual({
        status: "finished",
        destination: "main",
        worktreePath: wt.path,
        checkoutKept: "gone",
        branch: wt.branch,
        branchOutcome: "removed",
        workingBranches: [],
      });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
      expect(await branches(project)).toEqual(["main"]);
    });

    it("finishes onto a declared destination instead of the base (#1013)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { project, tabId, wt } = await worktreeChild(manager, registry);
      // The work landed on feature/x, not the base main: point the
      // nowhere-checked-out branch at the commit from the project side.
      fs.writeFileSync(path.join(wt.path, "land.txt"), "land\n");
      await execFileP("git", ["add", "land.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "land"], { cwd: wt.path });
      const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();
      await execFileP("git", ["update-ref", "refs/heads/feature/x", sha], { cwd: project });

      // Without the declaration the finish refuses: main lacks the work.
      await expect(manager.fleetFinish(finishReq())).resolves.toMatchObject({
        status: "refused",
        reason: expect.stringContaining("land the work first"),
      });

      const outcome = await manager.fleetFinish(finishReq({ landedOn: "feature/x" }));
      expect(outcome).toEqual({
        status: "finished",
        destination: "feature/x",
        worktreePath: wt.path,
        checkoutKept: null,
        branch: wt.branch,
        branchOutcome: "removed",
        workingBranches: [],
      });
      expect(manager.isLive(tabId)).toBe(false);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
      expect(await branches(project)).toEqual(["feature/x", "main"]);
    });

    it("names the declared branch in the refusal when the destination is missing (#1013)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { tabId, wt } = await worktreeChild(manager, registry);
      await expect(
        manager.fleetFinish(finishReq({ landedOn: "feature/nope" })),
      ).resolves.toEqual({
        status: "refused",
        reason: "the base branch feature/nope no longer exists",
      });
      expect(manager.isLive(tabId)).toBe(true);
      expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toEqual(wt);
    });

    it("still refuses a gone checkout whose branch provably lags the destination (#1014)", async () => {
      const { manager, registry } = setup({ mode: "rpc-ui" });
      const { wt } = await worktreeChild(manager, registry);
      fs.writeFileSync(path.join(wt.path, "hot.txt"), "hot\n");
      await execFileP("git", ["add", "hot.txt"], { cwd: wt.path });
      await execFileP("git", ["commit", "-q", "-m", "hot"], { cwd: wt.path });
      fs.rmSync(wt.path, { recursive: true, force: true });

      await expect(manager.fleetFinish(finishReq())).resolves.toEqual({
        status: "refused",
        reason: `${wt.branch} has 1 commit main lacks; land the work first`,
      });
    });
  });
});

// Issue #1090: renderers reduce the same frames independently and latch only
// their own copy, so first-title ownership is one atomic per-tab claim here —
// every first-shot dispatch route must win it before spending `/rename`. These
// tests exercise the arbiter directly; the renderer store tests cover who
// calls it when, including both race orderings.
describe("first-title claim (issue #1090)", () => {
  it("grants the first claim and denies every later one — whichever route arrives first", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    // One claim, one winner: the ordering that reaches main first owns the
    // shot whether it came from the early arm or the deferred context — the
    // two routes are indistinguishable to the arbiter by design.
    expect(manager.claimFirstTitle(TAB)).toBe(true);
    expect(manager.claimFirstTitle(TAB)).toBe(false);
    expect(manager.claimFirstTitle(TAB)).toBe(false);
  });

  it("refuses a stale tabId without holding state", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    // A stale renderer must not allocate ownership for an id this host has no
    // session for (and certainly not spend a model request on it).
    expect(manager.claimFirstTitle("tab-gone")).toBe(false);
    // And the refusal is not a one-way door: the real tab still claims.
    expect(manager.claimFirstTitle(TAB)).toBe(true);
  });

  it("a title that landed first — typed from any window, or by the generator — refuses the claim", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    await resume(manager);
    registry.updateSession(TAB, { cachedTitle: "Renamed from another window" });
    expect(manager.claimFirstTitle(TAB)).toBe(false);
  });

  it("a PTY session's claim is refused — omp titles those itself", async () => {
    const { manager } = setup();
    await resume(manager);
    expect(manager.claimFirstTitle(TAB)).toBe(false);
  });

  it("a process exit releases the claim for the successor", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    expect(manager.claimFirstTitle(TAB)).toBe(true);
    rpcInstances.at(-1)!.exit(0);
    await Promise.resolve();
    expect(manager.claimFirstTitle(TAB)).toBe(true);
  });

  it("delete releases the claim", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    expect(manager.claimFirstTitle(TAB)).toBe(true);
    // The fake rpc proc answers SIGTERM with its exit edge (same idiom as
    // the kill-and-reap tests): delete waits on it.
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await manager.deleteSession(TAB, false);
    // The record is gone with it: no re-grant, and no entry left behind.
    expect(manager.claimFirstTitle(TAB)).toBe(false);
  });
});

describe("project scope guidance arm (#1226, #1227)", () => {
  type Command = Record<string, unknown>;
  const lastCommands = (): Command[] =>
    (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Command[];
  const scopeArms = (commands: Command[]): Command[] => standingGuidanceArms(commands);
  const scopeText = (arm: Command): string => {
    const text = parseStandingGuidanceArm(arm).projectScope;
    expect(typeof text).toBe("string");
    return text!;
  };
  const sessionTools = (commands: Command[]): boolean => {
    const registration = commands.find((c) => c.type === "set_host_tools");
    const names = (Array.isArray(registration?.tools) ? registration.tools : []).map((tool: unknown) =>
      Core.isObject(tool) ? tool.name : null,
    );
    return [...Core.SESSION_TOOLS, ...Core.PROJECT_TOOLS].every((name) => names.includes(name));
  };
  const dispatchedBy = (kind: "agent" | "mcp"): Partial<Core.OwnedSessionRecord> => ({
    fleet: {
      dispatchId: "d-1226",
      batchId: null,
      dispatchedAt: "2026-11-18T00:00:00.000Z",
      requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "parent-tab" : "mcp-client" },
    },
  });

  it("arms dispatch text once, ahead of the event filter and the tool registration", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    await resume(manager);
    const commands = lastCommands();
    const arms = scopeArms(commands);
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain(`the project "proj" at ${PROJECT}.`);
    expect(text).toContain("omp-ui_session_dispatch");
    const at = commands.indexOf(arms[0]!);
    expect(at).toBeLessThan(commands.findIndex((c) => c.type === "set_event_filter"));
    expect(at).toBeLessThan(commands.findIndex((c) => c.type === "set_host_tools"));
  });

  it("arms the no-dispatch text with the setting off", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const arms = scopeArms(lastCommands());
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain("This session cannot dispatch work to other sessions");
    expect(text).not.toContain("omp-ui_session_dispatch");
    expect(text).toContain("omp-ui://guide/dispatch");
  });

  it("arms the chat opening with the dispatch text in a chat, which carries the session and project tools", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.addSession(
      ownedSessionRecord({ tabId: "chat-scope", lineageDir: "omp-ui--chat--scope", projectCwd: Core.chatDirPath(path.join(base, "chats")), chat: true }),
    );
    await manager.spawn({ origin: "resume", resumeTabId: "chat-scope", cols: 80, rows: 24 });
    const commands = lastCommands();
    expect(sessionTools(commands)).toBe(true);
    const arms = scopeArms(commands);
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain("belongs to no project");
    expect(text).toContain("omp-ui_session_dispatch");
    expect(text).toContain("omp-ui_project_add");
  });

  it("gives a private session the report-to-user text", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.updateSession(TAB, { private: true });
    await resume(manager);
    const arms = scopeArms(lastCommands());
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain("This is a private session");
    expect(text).not.toContain("omp-ui_session_dispatch");
  });

  it("gives an agent-dispatched session the report-to-parent text before its fleet prompt", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.updateSession(TAB, dispatchedBy("agent"));
    Core.stageFleetPrompt(path.join(sessionsRoot, LINEAGE), "change the thing");
    await resume(manager);
    const commands = lastCommands();
    const arms = scopeArms(commands);
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain("Another session dispatched this one");
    expect(text).not.toContain("omp-ui_session_dispatch");
    const prompt = commands.findIndex((c) => c.id === Core.fleetPromptCommandId("d-1226"));
    expect(prompt).toBeGreaterThan(-1);
    expect(commands.indexOf(arms[0]!)).toBeLessThan(prompt);
  });

  it("arms the no-dispatch text in an MCP-started session", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.updateSession(TAB, dispatchedBy("mcp"));
    await resume(manager);
    const arms = scopeArms(lastCommands());
    expect(arms).toHaveLength(1);
    const text = scopeText(arms[0]!);
    expect(text).toContain("This session cannot dispatch work to other sessions");
    expect(text).not.toContain("omp-ui_session_dispatch");
  });

  it("names the worktree checkout", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", true);
    const worktreePath = path.join(base, "wt-scope");
    fs.mkdirSync(worktreePath);
    registry.updateSession(TAB, { worktree: { path: worktreePath, branch: "omp-ui/scope", base: null } });
    await resume(manager);
    const arms = scopeArms(lastCommands());
    expect(arms).toHaveLength(1);
    expect(scopeText(arms[0]!)).toContain(`working in the checkout ${worktreePath}`);
  });

  it.each([
    ["off at spawn, on at readiness", false, true],
    ["on at spawn, off at readiness", true, false],
  ] as const)("decides at readiness with the fleet tools: %s", async (_label, atSpawn, atReady) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("sessionToolsAgentAccess", atSpawn);
    registry.setSetting("projectToolsAgentAccess", atSpawn);
    const real = RpcClientMock.getMockImplementation()!;
    RpcClientMock.mockImplementation(function (this: unknown, opts: Core.RpcClientOpts) {
      registry.setSetting("sessionToolsAgentAccess", atReady);
      registry.setSetting("projectToolsAgentAccess", atReady);
      return (real as unknown as (this: unknown, o: Core.RpcClientOpts) => unknown).call(this, opts);
    } as unknown as typeof Core.RpcClient);
    await resume(manager);
    const commands = lastCommands();
    expect(sessionTools(commands)).toBe(atReady);
    const arms = scopeArms(commands);
    expect(arms).toHaveLength(1);
    expect(scopeText(arms[0]!).includes("omp-ui_session_dispatch")).toBe(atReady);
  });
});

describe("OpenUI guidance arm (#1597)", () => {
  type Command = Record<string, unknown>;
  const lastCommands = (): Command[] =>
    (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Command[];
  const openUiSection = (commands: Command[]): { arm: Command; text: string } | null => {
    const arms = standingGuidanceArms(commands);
    expect(arms).toHaveLength(1);
    const text = parseStandingGuidanceArm(arms[0]!).openUi;
    return text !== undefined ? { arm: arms[0]!, text } : null;
  };
  const dispatchedBy = (kind: "user" | "agent" | "mcp" | "webhook" | "routine"): Partial<Core.OwnedSessionRecord> => ({
    fleet: {
      dispatchId: "d-1597",
      batchId: null,
      dispatchedAt: "2026-12-04T00:00:00.000Z",
      requestedBy: { instanceId: "inst-a", label: "host-a", kind, sourceTabId: kind === "agent" ? "parent-tab" : null },
    },
  });

  it("arms project posture once on a human project session, ahead of set_event_filter and set_host_tools", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resume(manager);
    const commands = lastCommands();
    const found = openUiSection(commands);
    expect(found).not.toBeNull();
    expect(found!.text).toContain("Reach for omp-ui_render_ui proactively");
    expect(found!.text).toContain("omp-ui://openui/spec");
    const at = commands.indexOf(found!.arm);
    expect(at).toBeLessThan(commands.findIndex((c) => c.type === "set_event_filter"));
    expect(at).toBeLessThan(commands.findIndex((c) => c.type === "set_host_tools"));
  });

  it("arms chat posture on a Chat session", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.addSession(
      ownedSessionRecord({ tabId: "chat-openui", lineageDir: "omp-ui--chat--openui", projectCwd: Core.chatDirPath(path.join(base, "chats")), chat: true }),
    );
    await manager.spawn({ origin: "resume", resumeTabId: "chat-openui", cols: 80, rows: 24 });
    const found = openUiSection(lastCommands());
    expect(found).not.toBeNull();
    expect(found!.text).toContain("Prefer omp-ui_render_ui by default");
  });

  it("arms on a user-initiated fleet dispatch", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, dispatchedBy("user"));
    await resume(manager);
    const found = openUiSection(lastCommands());
    expect(found).not.toBeNull();
    expect(found!.text).toContain("Reach for omp-ui_render_ui proactively");
  });

  it("arms on a swarm coordinator", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, {
      swarm: { swarmId: "sw-1597", handle: "coord", role: "coordinator", group: null, coordinatorTabId: TAB },
    });
    await resume(manager);
    expect(openUiSection(lastCommands())).not.toBeNull();
  });

  it.each(["agent", "mcp", "webhook", "routine"] as const)("skips arming on %s-dispatched sessions", async (kind) => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, dispatchedBy(kind));
    await resume(manager);
    expect(openUiSection(lastCommands())).toBeNull();
  });

  it("skips arming on routine sessions even without fleet metadata", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, {
      routine: {
        id: "r-1597-abcdefghijklmnop",
        name: "Nightly",
        approvalEntries: {},
        deniedBuiltins: [],
        warnCostUsd: 2,
        maxCostUsd: 5,
      },
    });
    await resume(manager);
    expect(openUiSection(lastCommands())).toBeNull();
  });

  it("skips arming on non-coordinator swarm workers", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.updateSession(TAB, {
      swarm: { swarmId: "sw-1597", handle: "worker-1", role: "worker", group: null, coordinatorTabId: "coord-1" },
    });
    await resume(manager);
    expect(openUiSection(lastCommands())).toBeNull();
  });
});

describe("reserveCheckout & checkout-mode convertToWorktree (Slice 2)", { timeout: 30_000 }, () => {
  it("serializes two blank Build tabs on the same project and releases the claim on settle or Plan switch", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const tab2 = "tab-2";
    registry.addSession(
      ownedSessionRecord({
        tabId: tab2,
        projectCwd: registry.sessions[0]!.projectCwd,
        agentMode: "build",
        sessionId: null,
      }),
    );
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24, planMode: false });
    const rpc1 = rpcInstances.at(-1)!;
    rpc1.kill.mockImplementation(() => rpc1.exit(0));
    await manager.spawn({ origin: "resume", resumeTabId: tab2, cols: 80, rows: 24, planMode: false });
    const rpc2 = rpcInstances.at(-1)!;
    rpc2.kill.mockImplementation(() => rpc2.exit(0));

    expect(manager.reserveCheckout(TAB)).toEqual({ status: "claimed" });
    expect(manager.reserveCheckout(TAB)).toEqual({ status: "claimed" });
    const second = manager.reserveCheckout(tab2);
    expect(second.status).toBe("occupied");
    if (second.status === "occupied") expect(second.occupantTabId).toBe(TAB);

    await manager.settleSession(TAB);
    expect(manager.reserveCheckout(tab2)).toEqual({ status: "claimed" });
  });

  it("silently reclaims an empty/clean worktree on settleSession while preserving a dirty worktree (Slice 3.2)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId: emptyTab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/empty-clean", baseRef: "main", baseBranch: null } },
    });
    const rpcEmpty = rpcInstances.at(-1)!;
    rpcEmpty.kill.mockImplementation(() => rpcEmpty.exit(0));
    const emptyWt = registry.sessions.find((s) => s.tabId === emptyTab)!.worktree!;
    expect(fs.existsSync(emptyWt.path)).toBe(true);
    await manager.settleSession(emptyTab);
    expect(registry.sessions.find((s) => s.tabId === emptyTab)!.worktree).toBeNull();
    expect(fs.existsSync(emptyWt.path)).toBe(false);

    const { tabId: dirtyTab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/has-commit", baseRef: "main", baseBranch: null } },
    });
    const rpcDirty = rpcInstances.at(-1)!;
    rpcDirty.kill.mockImplementation(() => rpcDirty.exit(0));
    const dirtyWt = registry.sessions.find((s) => s.tabId === dirtyTab)!.worktree!;
    fs.writeFileSync(path.join(dirtyWt.path, "work.txt"), "work\n");
    await manager.settleSession(dirtyTab);
    expect(registry.sessions.find((s) => s.tabId === dirtyTab)!.worktree?.path).toBe(dirtyWt.path);
    expect(fs.existsSync(dirtyWt.path)).toBe(true);
  });

  it("never reclaims a moved source's empty worktree on settle or merged reclaim (#1858)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/moved-clean", baseRef: "main", baseBranch: null } },
    });
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    expect(fs.existsSync(wt.path)).toBe(true);
    registry.updateSession(tabId, {
      movedTo: { instanceId: "inst-a", tabId: "target-tab", label: "box-a", movedAtMs: 1_700_000_000_000 },
    });

    await manager.settleSession(tabId);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree?.path).toBe(wt.path);
    expect(fs.existsSync(wt.path)).toBe(true);
    await expect(manager.reclaimMergedWorktree(tabId)).resolves.toBe(false);
    expect(fs.existsSync(wt.path)).toBe(true);
  });

  it("serializes empty-worktree reclaim in settleSession against a concurrent resume", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/settle-race", baseRef: "main", baseBranch: null } },
    });
    const rpcFirst = rpcInstances.at(-1)!;
    rpcFirst.kill.mockImplementation(() => rpcFirst.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    expect(fs.existsSync(wt.path)).toBe(true);

    const settlePromise = manager.settleSession(tabId);
    const resumePromise = manager.spawn({
      origin: "resume",
      resumeTabId: tabId,
      cols: 80,
      rows: 24,
      planMode: false,
    });
    const [settled] = await Promise.all([settlePromise, resumePromise]);
    expect(settled).toBe(true);
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    const rpcResumed = rpcInstances.at(-1)!;
    expect(rpcResumed).not.toBe(rpcFirst);
    expect(rpcResumed.dead).toBe(false);
  });

  it("reclaims merged-PR worktrees on settleSession (Tier 1 deletes branch, Tier 2 keeps branch, unsafe states preserved) (#1408)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    await execFileP("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], { cwd: project });
    registry.addProject(project);

    // 1. Tier 1: clean squash-merged PR matching headRefOid -> checkout & local branch removed, PR chip preserved.
    const { tabId: tier1Tab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/merged-t1", baseRef: "main", baseBranch: null } },
    });
    const rpc1 = rpcInstances.at(-1)!;
    rpc1.kill.mockImplementation(() => rpc1.exit(0));
    const wt1 = registry.sessions.find((s) => s.tabId === tier1Tab)!.worktree!;
    fs.writeFileSync(path.join(wt1.path, "feat.txt"), "v1\n");
    await execFileP("git", ["add", "feat.txt"], { cwd: wt1.path });
    await execFileP("git", ["commit", "-q", "-m", "feat"], { cwd: wt1.path });
    const sha1 = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt1.path })).stdout.trim();
    const pr1 = { number: 101, url: "https://github.com/acme/repo/pull/101", state: "merged" as const, checks: "passing" as const, headRefOid: sha1 };
    registry.updateSession(tier1Tab, { pullRequests: [pr1] });

    await manager.settleSession(tier1Tab);
    const rec1 = registry.sessions.find((s) => s.tabId === tier1Tab)!;
    expect(rec1.worktree).toBeNull();
    expect(rec1.pullRequests).toEqual([pr1]);
    expect(fs.existsSync(wt1.path)).toBe(false);
    expect((await execFileP("git", ["branch", "--list", wt1.branch], { cwd: project })).stdout.trim()).toBe("");

    // 2. Tier 2: remote-only headRefOid covered by matching remote tracking ref -> checkout removed, local branch kept.
    const { tabId: tier2Tab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/merged-t2", baseRef: "main", baseBranch: null } },
    });
    const rpc2 = rpcInstances.at(-1)!;
    rpc2.kill.mockImplementation(() => rpc2.exit(0));
    const wt2 = registry.sessions.find((s) => s.tabId === tier2Tab)!.worktree!;
    fs.writeFileSync(path.join(wt2.path, "t2.txt"), "t2\n");
    await execFileP("git", ["add", "t2.txt"], { cwd: wt2.path });
    await execFileP("git", ["commit", "-q", "-m", "t2"], { cwd: wt2.path });
    const sha2 = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt2.path })).stdout.trim();
    await execFileP("git", ["update-ref", `refs/remotes/origin/${wt2.branch}`, sha2], { cwd: project });
    registry.updateSession(tier2Tab, {
      pullRequests: [
        { number: 102, url: "https://github.com/acme/repo/pull/102", state: "merged", checks: "passing", headRefOid: "beef".repeat(10) },
      ],
    });

    await manager.settleSession(tier2Tab);
    expect(registry.sessions.find((s) => s.tabId === tier2Tab)!.worktree).toBeNull();
    expect(fs.existsSync(wt2.path)).toBe(false);
    expect((await execFileP("git", ["branch", "--list", wt2.branch], { cwd: project })).stdout.trim()).toBe(wt2.branch);

    // 3. Ahead of headRefOid -> preserved.
    const { tabId: aheadTab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/merged-ahead", baseRef: "main", baseBranch: null } },
    });
    const rpc3 = rpcInstances.at(-1)!;
    rpc3.kill.mockImplementation(() => rpc3.exit(0));
    const wt3 = registry.sessions.find((s) => s.tabId === aheadTab)!.worktree!;
    fs.writeFileSync(path.join(wt3.path, "a.txt"), "a\n");
    await execFileP("git", ["add", "a.txt"], { cwd: wt3.path });
    await execFileP("git", ["commit", "-q", "-m", "a"], { cwd: wt3.path });
    const sha3Merged = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt3.path })).stdout.trim();
    fs.writeFileSync(path.join(wt3.path, "b.txt"), "b\n");
    await execFileP("git", ["add", "b.txt"], { cwd: wt3.path });
    await execFileP("git", ["commit", "-q", "-m", "b"], { cwd: wt3.path });
    registry.updateSession(aheadTab, {
      pullRequests: [
        { number: 103, url: "https://github.com/acme/repo/pull/103", state: "merged", checks: "passing", headRefOid: sha3Merged },
      ],
    });
    await manager.settleSession(aheadTab);
    expect(registry.sessions.find((s) => s.tabId === aheadTab)!.worktree?.path).toBe(wt3.path);
    expect(fs.existsSync(wt3.path)).toBe(true);

    // 4. Detached unpushed HEAD on empty path -> preserved.
    const { tabId: detachedTab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/empty-detached", baseRef: "main", baseBranch: null } },
    });
    const rpc4 = rpcInstances.at(-1)!;
    rpc4.kill.mockImplementation(() => rpc4.exit(0));
    const wt4 = registry.sessions.find((s) => s.tabId === detachedTab)!.worktree!;
    await execFileP("git", ["checkout", "-q", "--detach", "HEAD"], { cwd: wt4.path });
    fs.writeFileSync(path.join(wt4.path, "orphan.txt"), "o\n");
    await execFileP("git", ["add", "orphan.txt"], { cwd: wt4.path });
    await execFileP("git", ["commit", "-q", "-m", "orphan"], { cwd: wt4.path });
    await manager.settleSession(detachedTab);
    expect(registry.sessions.find((s) => s.tabId === detachedTab)!.worktree?.path).toBe(wt4.path);
    expect(fs.existsSync(wt4.path)).toBe(true);

    // 5. Clean-only removal fails (locked worktree) -> record.worktree preserved.
    const { tabId: lockedTab } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/merged-locked", baseRef: "main", baseBranch: null } },
    });
    const rpc5 = rpcInstances.at(-1)!;
    rpc5.kill.mockImplementation(() => rpc5.exit(0));
    const wt5 = registry.sessions.find((s) => s.tabId === lockedTab)!.worktree!;
    await execFileP("git", ["worktree", "lock", wt5.path], { cwd: project });
    await manager.settleSession(lockedTab);
    expect(registry.sessions.find((s) => s.tabId === lockedTab)!.worktree?.path).toBe(wt5.path);
    expect(fs.existsSync(wt5.path)).toBe(true);
    await execFileP("git", ["worktree", "unlock", wt5.path], { cwd: project });
  });

  it("reclaimMergedWorktree reclaims a settled session's merged worktree and serializes safely against concurrent resume (#1408)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/settled-later-merged", baseRef: "main", baseBranch: null } },
    });
    const rpc1 = rpcInstances.at(-1)!;
    rpc1.kill.mockImplementation(() => rpc1.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    fs.writeFileSync(path.join(wt.path, "work.txt"), "done\n");
    await execFileP("git", ["add", "work.txt"], { cwd: wt.path });
    await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
    const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();

    // Settle while PR is still open -> worktree stays.
    registry.updateSession(tabId, {
      pullRequests: [{ number: 201, url: "https://github.com/acme/repo/pull/201", state: "open", checks: "passing", headRefOid: sha }],
    });
    await manager.settleSession(tabId);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree?.path).toBe(wt.path);

    // PR later merges -> reclaimMergedWorktree races with concurrent Resume safely on the settle queue.
    registry.updateSession(tabId, {
      pullRequests: [{ number: 201, url: "https://github.com/acme/repo/pull/201", state: "merged", checks: "passing", headRefOid: sha }],
    });
    const [reclaimed] = await Promise.all([
      manager.reclaimMergedWorktree(tabId),
      manager.spawn({
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
        planMode: false,
      }),
    ]);
    expect(reclaimed).toBe(true);
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    expect((await execFileP("git", ["branch", "--list", wt.branch], { cwd: project })).stdout.trim()).toBe("");
    const rpcResumed = rpcInstances.at(-1)!;
    expect(rpcResumed).not.toBe(rpc1);
    expect(rpcResumed.dead).toBe(false);
  });

  it("reclaims an unsettled dormant merged record through reclaimMergedWorktree (reclaim is a condition)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/uns-settled-merged", baseRef: "main", baseBranch: null } },
    });
    const rpc1 = rpcInstances.at(-1)!;
    rpc1.kill.mockImplementation(() => rpc1.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    fs.writeFileSync(path.join(wt.path, "work.txt"), "done\n");
    await execFileP("git", ["add", "work.txt"], { cwd: wt.path });
    await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
    const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();
    registry.updateSession(tabId, {
      pullRequests: [{ number: 211, url: "https://github.com/acme/repo/pull/211", state: "open", checks: "passing", headRefOid: sha }],
    });
    // Kill the process without reclaiming: the PR is open, and the test owns
    // the reclaim below.
    await manager.settleSession(tabId, { reclaimWorktree: false });
    expect(fs.existsSync(wt.path)).toBe(true);
    // Now dormant, unsettled (lost pendingSettle), PR merged: the relaxed
    // manager guard licenses the reclaim — only the checkout is stale state.
    registry.updateSession(tabId, {
      settledAtMs: null,
      pullRequests: [{ number: 211, url: "https://github.com/acme/repo/pull/211", state: "merged", checks: "passing", headRefOid: sha }],
    });
    expect(registry.sessions.find((s) => s.tabId === tabId)!.settledAtMs).toBeNull();
    await expect(manager.reclaimMergedWorktree(tabId)).resolves.toBe(true);
    expect(registry.sessions.find((s) => s.tabId === tabId)!.worktree).toBeNull();
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it("reclaims a shared dormant checkout once and nulls every sharer's pointer", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId: tabA } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/shared-a", baseRef: "main", baseBranch: null } },
    });
    const rpcA = rpcInstances.at(-1)!;
    rpcA.kill.mockImplementation(() => rpcA.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabA)!.worktree!;
    fs.writeFileSync(path.join(wt.path, "work.txt"), "done\n");
    await execFileP("git", ["add", "work.txt"], { cwd: wt.path });
    await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
    const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();

    // A second record shares the same checkout path (the /branch fork shape).
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-shared-b",
        sessionId: null,
        lineageDir: "lineage-shared-b",
        projectCwd: project,
        worktree: { ...wt },
        mode: "rpc-ui",
        cachedTitle: "Shared B",
      }),
    );

    const mergedPr = { number: 221, url: "https://github.com/acme/repo/pull/221", state: "merged" as const, checks: "passing" as const, headRefOid: sha };
    registry.updateSession(tabA, { pullRequests: [mergedPr] });
    registry.updateSession("tab-shared-b", { pullRequests: [mergedPr] });
    // Both dormant, without reclaiming: the test owns the shared reclaim below.
    await manager.settleSession(tabA, { reclaimWorktree: false });
    await manager.settleSession("tab-shared-b", { reclaimWorktree: false });
    expect(fs.existsSync(wt.path)).toBe(true);

    // The merged-PR reclaim from one sharer removes the shared checkout and
    // nulls BOTH pointers (change 6: all sharers excluded from the survivor
    // check, and every pointer re-checked at write time).
    await expect(manager.reclaimMergedWorktree(tabA)).resolves.toBe(true);
    expect(registry.sessions.find((s) => s.tabId === tabA)!.worktree).toBeNull();
    expect(registry.sessions.find((s) => s.tabId === "tab-shared-b")!.worktree).toBeNull();
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it("wins a sharer's resume against an in-flight reclaim through the checkout mutex", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId: tabA } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/mutex-a", baseRef: "main", baseBranch: null } },
    });
    const rpcA = rpcInstances.at(-1)!;
    rpcA.kill.mockImplementation(() => rpcA.exit(0));
    const wt = registry.sessions.find((s) => s.tabId === tabA)!.worktree!;
    fs.writeFileSync(path.join(wt.path, "work.txt"), "done\n");
    await execFileP("git", ["add", "work.txt"], { cwd: wt.path });
    await execFileP("git", ["commit", "-q", "-m", "done"], { cwd: wt.path });
    const sha = (await execFileP("git", ["rev-parse", "HEAD"], { cwd: wt.path })).stdout.trim();

    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-mutex-b",
        sessionId: null,
        lineageDir: "lineage-mutex-b",
        projectCwd: project,
        worktree: { ...wt },
        mode: "rpc-ui",
        cachedTitle: "Mutex B",
      }),
    );

    const mergedPr = { number: 231, url: "https://github.com/acme/repo/pull/231", state: "merged" as const, checks: "passing" as const, headRefOid: sha };
    registry.updateSession(tabA, { pullRequests: [mergedPr] });
    registry.updateSession("tab-mutex-b", { pullRequests: [mergedPr] });
    // Both dormant, without reclaiming: the test owns the concurrent step below.
    await manager.settleSession(tabA, { reclaimWorktree: false });
    await manager.settleSession("tab-mutex-b", { reclaimWorktree: false });

    // Reclaim from tabA, resume on tabB concurrently: the mutex serializes
    // them, and whichever sharer is live after ordering wins. This harness's
    // spawn starts the child immediately, so the resume wins and the reclaim
    // must refuse (a live sharer) — the checkout survives.
    const [reclaimed] = await Promise.all([
      manager.reclaimMergedWorktree(tabA),
      manager.spawn({ origin: "resume", resumeTabId: "tab-mutex-b", cols: 80, rows: 24, planMode: false }),
    ]);
    if (reclaimed === false) {
      expect(fs.existsSync(wt.path)).toBe(true);
    } else {
      expect(fs.existsSync(wt.path)).toBe(false);
    }
  });

  it("runs opt-in worktreeSetup copyPaths and async postCreateCommand, emitting worktree:setupState (Slice 3.3)", async () => {
    const { manager, registry, sent } = setup();
    const project = await gitProject(base);
    fs.writeFileSync(path.join(project, ".gitignore"), ".env\n");
    await execFileP("git", ["add", ".gitignore"], { cwd: project });
    await execFileP("git", ["commit", "-q", "-m", "ignore env"], { cwd: project });
    fs.writeFileSync(path.join(project, ".env"), "HELLO=world\n");

    registry.addProject(project);
    registry.setProjectWorktreeSetup(project, {
      copyPaths: [".env"],
      copyMode: "copy",
      postCreateCommand: "echo setup-ok > setup-marker.txt",
    });

    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/with-setup", baseRef: "main", baseBranch: null } },
    });
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    expect(fs.readFileSync(path.join(wt.path, ".env"), "utf8")).toBe("HELLO=world\n");

    await vi.waitFor(() => {
      expect(
        sent.some(
          (msg) =>
            msg.channel === Core.CH.onWorktreeSetupState &&
            msg.args[0] === tabId &&
            (msg.args[1] as { phase?: string } | null)?.phase === "done",
        ),
      ).toBe(true);
    });
    expect(fs.readFileSync(path.join(wt.path, "setup-marker.txt"), "utf8").trim()).toBe("setup-ok");
  });
});

// PR-Agent race fix: the MCP-only path re-checks busy state inside the queued
// op body, so a turn that starts between the pre-enqueue guards and the op
// running refuses as busy instead of letting the mask apply mid-turn.
describe("capability overrides refuse busy at send time (PR review)", () => {
  const resumeRpc = (manager: SessionManager): Promise<{ tabId: string }> =>
    manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  const roster = (): string =>
    JSON.stringify({
      version: 1,
      processKey: "proc-1",
      sessionId: null,
      revision: 3,
      updatedAt: 1_700_000_000_000,
      ompVersion: "18.1.10",
      skillCommandsEnabled: true,
      skills: { status: "available", items: [] },
      tools: { status: "available", items: [] },
      magicKeywords: { status: "unavailable", reason: "missing-api" },
      mcpResources: { status: "unavailable", reason: "missing-api" },
      toolControl: "available",
      toolMutation: null,
      overrideMutation: null,
    });
  const publish = (rpc: (typeof rpcInstances)[number], statusText: string): void => {
    rpc.frame({
      type: "extension_ui_request",
      id: `cap-race-${Math.random()}`,
      method: "setStatus",
      statusKey: Core.CAPABILITIES_STATUS_KEY,
      statusText,
    });
  };

  it("a turn started inside the enqueue window refuses the queued verb as busy", async () => {
    const { manager } = setup({ mode: "rpc-ui" });
    await resumeRpc(manager);
    const rpc = rpcInstances.at(-1)!;
    publish(rpc, roster());

    // The pre-enqueue guards run synchronously at invocation (the async body
    // has not awaited yet), so they pass. The turn frame lands while the op
    // still waits behind the broadcast await — the op body's own re-check is
    // what must refuse, exactly the window the review flagged.
    const pending = manager.setSessionCapabilityOverrides(TAB, { mcpServers: { drive: false }, skills: {} });
    rpc.frame({ type: "agent_start" });
    await flush();
    await expect(pending).resolves.toMatchObject({ skills: "persisted", mcp: "busy" });
    // No override prompt left the session.
    const overridePrompts = rpc.send.mock.calls.filter(
      (call) =>
        (call[0] as { type?: unknown; message?: unknown }).type === "prompt" &&
        typeof (call[0] as { message?: unknown }).message === "string" &&
        ((call[0] as { message: string }).message).includes(
          `/${Core.CAPABILITIES_COMMAND} ${Core.CAPABILITIES_OVERRIDE_ARG_PREFIX}`,
        ),
    );
    expect(overridePrompts).toHaveLength(0);
  });
});

describe("swarm worker spawn & resume hardening (#1499, #1500)", { timeout: 30_000 }, () => {
  it("forces Build mode on spawnSwarmWorker and resumeForSwarm even when defaultAgentMode is plan, and builds brief after worktree minting", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    registry.setSetting("defaultAgentMode", "plan");
    const project = await gitProject(base);
    registry.addProject(project);

    const seenWorktrees: Array<Core.SessionWorktree | null> = [];
    const { tabId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: { mint: { branch: "swarm/test-worker", baseRef: "main", baseBranch: null } },
        swarm: {
          swarmId: "sw-test",
          memberId: "m-test",
          role: "worker",
          handle: "core-worker",
          group: null,
          coordinatorTabId: TAB,
          initialBrief: "Build slice",
        },
      },
      buildInitialCommands: (wt) => {
        seenWorktrees.push(wt);
        return [
          {
            id: "omp-ui-swarm-brief-m-test",
            type: "prompt",
            message: `Brief in ${wt?.path ?? "MISSING"}`,
          },
        ];
      },
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });

    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(rec.worktree).not.toBeNull();
    expect(seenWorktrees).toEqual([rec.worktree]);

    const spawnInitial = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as Core.RpcFrame[];
    const spawnArms = armMessages(spawnInitial);
    expect(spawnArms).toContainEqual(Core.planMessage(false, "html"));
    expect(spawnArms).not.toContainEqual(Core.planMessage(true, "html"));
    expect(
      spawnInitial.some(
        (c) =>
          c.type === "prompt" &&
          typeof c.message === "string" &&
          c.message.includes(`Brief in ${rec.worktree!.path}`),
      ),
    ).toBe(true);

    // Park/exit then resumeForSwarm — must still force Build mode even if record had agentMode="plan"
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await manager.settleSession(tabId, { reclaimWorktree: false });
    registry.updateSession(tabId, { agentMode: "plan" });

    await manager.resumeForSwarm(tabId, [{ id: "wake-1", type: "prompt", message: "Wake up" }]);
    const resumeInitial = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as Core.RpcFrame[];
    const resumeArms = armMessages(resumeInitial);
    expect(resumeArms).toContainEqual(Core.planMessage(false, "html"));
    expect(resumeArms).not.toContainEqual(Core.planMessage(true, "html"));
  });

  type TitleCmd = { type: string; id?: string; name?: string; message?: string };
  const spawnTitleSetup = async (
    manager: SessionManager,
    project: string,
    handle: string,
    briefId: string,
  ) => {
    const { tabId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: null,
        swarm: {
          swarmId: "sw-test",
          memberId: `m-${handle}`,
          role: "worker",
          handle,
          group: null,
          coordinatorTabId: TAB,
          initialBrief: "Do the slice",
        },
      },
      initialCommands: [{ id: briefId, type: "prompt", message: "Here is your brief" }],
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });
    return tabId;
  };

  it("arms the seeded worker title before the brief while unmaterialized", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const tabId = await spawnTitleSetup(manager, project, "core-worker", "omp-ui-swarm-brief-m-core-worker");

    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(rec.sessionId).toBeNull();
    expect(rec.cachedTitle).toBe("@core-worker (worker)");

    const commands = (RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as TitleCmd[];
    const titleIndex = commands.findIndex(
      (c) => c.type === "set_session_name" && c.id?.startsWith("omp-ui-initial-swarm-title-"),
    );
    const briefIndex = commands.findIndex((c) => c.type === "prompt" && c.id === "omp-ui-swarm-brief-m-core-worker");
    expect(titleIndex).toBeGreaterThanOrEqual(0);
    expect(commands[titleIndex]).toMatchObject({ type: "set_session_name", name: "@core-worker (worker)" });
    expect(briefIndex).toBeGreaterThanOrEqual(0);
    // The title must land before the brief's first turn starts.
    expect(titleIndex).toBeLessThan(briefIndex);
  });

  it("re-arms while still unmaterialized on resume, then never once materialized", async () => {
    const { manager, registry, sessionsRoot } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const tabId = await spawnTitleSetup(manager, project, "core-worker", "omp-ui-swarm-brief-m-core-worker");

    // A dormant park with no materialized session id keeps re-arming the title.
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await manager.settleSession(tabId, { reclaimWorktree: false });
    await manager.resumeForSwarm(tabId, [{ id: "wake-1", type: "prompt", message: "Wake up" }]);
    let commands = (RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as TitleCmd[];
    expect(
      commands.some((c) => c.type === "set_session_name" && c.id?.startsWith("omp-ui-initial-swarm-title-")),
    ).toBe(true);

    // omp materialized the worker: the .jsonl header owns the title now, so a
    // user rename must win over any stale cachedTitle.
    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    const lineageDir = path.join(sessionsRoot, rec.lineageDir);
    fs.mkdirSync(lineageDir, { recursive: true });
    fs.writeFileSync(
      path.join(lineageDir, "2026-08-13T00-00-00-000Z_worker-sid.jsonl"),
      `${JSON.stringify({ type: "session", id: "worker-sid", cwd: rec.projectCwd })}\n`,
    );
    rpcInstances.at(-1)!.kill.mockImplementation(() => rpcInstances.at(-1)!.exit(0));
    await manager.settleSession(tabId, { reclaimWorktree: false });
    registry.updateSession(tabId, { sessionId: "worker-sid" });

    await manager.resumeForSwarm(tabId, [{ id: "wake-2", type: "prompt", message: "Wake again" }]);
    commands = (RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as TitleCmd[];
    expect(commands.some((c) => c.type === "set_session_name")).toBe(false);
  });

  it("never arms a swarm title for the coordinator role", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const tabId = await spawnTitleSetup(manager, project, "coord-worker", "omp-ui-swarm-brief-m-coord-worker");
    // Park while still unmaterialized, then resume as a coordinator record.
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await manager.settleSession(tabId, { reclaimWorktree: false });
    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(rec.sessionId).toBeNull();
    registry.updateSession(tabId, { swarm: { ...rec.swarm!, role: "coordinator" } });

    await manager.resumeForSwarm(tabId, [{ id: "wake-1", type: "prompt", message: "Wake up" }]);
    const commands = (RpcClientMock.mock.calls.at(-1)?.[0].initialCommands ?? []) as TitleCmd[];
    expect(
      commands.some((c) => c.type === "set_session_name" && c.id?.startsWith("omp-ui-initial-swarm-title-")),
    ).toBe(false);
  });
});

describe("swarm graduation session-manager hardening (M6.1)", { timeout: 30_000 }, () => {
  it("rpcSend requeues /omp-ui-fleet-wake during hibernate park without clearing manual snooze", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      worktree: null,
      advisor: false,
      cols: 120,
      rows: 36,
    });
    const firstRpc = rpcInstances.at(-1)!;
    registry.updateSession(tabId, {
      snoozed: true,
      swarm: {
        swarmId: "sw-wake",
        role: "worker",
        handle: "worker-a",
        group: null,
        coordinatorTabId: TAB,
      },
    });
    // 1. Live swarm wake must NOT clear manual snooze (unlike a user turn command)
    const liveWakeCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-wake-live",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} live wake`,
    };
    manager.rpcSend(tabId, liveWakeCmd);
    expect(registry.sessions.find((s) => s.tabId === tabId)?.snoozed).toBe(true);

    // 2. Hold park in-flight with rpc.dead = true until we release kill
    let isDead = false;
    Object.defineProperty(firstRpc, "dead", { get: () => isDead, configurable: true });
    const { promise: killGate, resolve: releaseKill } = Promise.withResolvers<void>();
    firstRpc.kill.mockImplementation(() => {
      isDead = true;
      void killGate.then(() => firstRpc.exit(0));
    });

    const parkPromise = manager.parkForSwarm(tabId);
    await vi.waitFor(() => expect(firstRpc.dead).toBe(true));

    const wakeCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-wake-test",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} wake payload`,
    };
    manager.rpcSend(tabId, wakeCmd);
    releaseKill();
    await parkPromise;

    // Replacement process must have been spawned with the requeued wake command
    await vi.waitFor(() => expect(rpcInstances.length).toBeGreaterThanOrEqual(2));
    const resumedInitial = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as Core.RpcFrame[];
    expect(resumedInitial.some((c) => c.id === "omp-ui-swarm-wake-test")).toBe(true);
  });

  it("resumeForSwarm splices only added commands on spawn failure and drains remaining commands when already live", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      worktree: null,
      advisor: false,
      cols: 120,
      rows: 36,
    });
    const liveRpc = rpcInstances.at(-1)!;
    liveRpc.send.mockClear();

    // Already live: resumeForSwarm early-returns from spawnInner and drains commands via rpcSend
    const liveCmd: Core.RpcFrame = { id: "wake-live-1", type: "prompt", message: "hello live" };
    await manager.resumeForSwarm(tabId, [liveCmd]);
    expect(liveRpc.send).toHaveBeenCalledWith(liveCmd);

    // Park so next resume actually spawns, then force spawn failure
    liveRpc.kill.mockImplementation(() => liveRpc.exit(0));
    await manager.settleSession(tabId, { reclaimWorktree: false });

    const failCmd: Core.RpcFrame = { id: "wake-fail-1", type: "prompt", message: "fail wake" };
    const spawnSpy = vi.spyOn(manager, "spawn").mockRejectedValueOnce(new Error("spawn boom"));
    await expect(manager.resumeForSwarm(tabId, [failCmd])).rejects.toThrow("spawn boom");
    spawnSpy.mockRestore();

    // Subsequent successful resume must NOT contain the spliced-out failCmd
    const okCmd: Core.RpcFrame = { id: "wake-ok-1", type: "prompt", message: "ok wake" };
    await manager.resumeForSwarm(tabId, [okCmd]);
    const initial = RpcClientMock.mock.calls.at(-1)?.[0].initialCommands as Core.RpcFrame[];
    expect(initial.some((c) => c.id === "wake-fail-1")).toBe(false);
    expect(initial.some((c) => c.id === "wake-ok-1")).toBe(true);
  });

  it("settleSession and switchMode('pty') refuse active swarm members unless allowActiveSwarm is true", async () => {
    const swarmStub = {
      isActiveMember: (id: string) =>
        id === "tab-worker-fence" ? { role: "worker" as const, handle: "worker-a" } : null,
      preventsModeTransition: (id: string) => id === "tab-worker-fence",
      onFrame: () => {},
      onExit: () => {},
      dispose: () => {},
    };
    const { manager, registry } = setup({
      mode: "rpc-ui",
      swarm: swarmStub as never,
    });
    const project = await gitProject(base);
    registry.addProject(project);
    registry.addSession(
      ownedSessionRecord({
        tabId: "tab-worker-fence",
        projectCwd: project,
        lineageDir: "lin-fence",
        mode: "rpc-ui",
        worktree: null,
      }),
    );

    await expect(manager.settleSession("tab-worker-fence")).rejects.toThrow(
      /Retire @worker-a or stop the swarm/i,
    );
    await expect(manager.switchMode("tab-worker-fence", "pty")).rejects.toThrow(
      /Swarm members run in native mode only/i,
    );
    // allowActiveSwarm: true bypasses the fence
    await expect(
      manager.settleSession("tab-worker-fence", { reclaimWorktree: false, allowActiveSwarm: true }),
    ).resolves.toBe(true);
  });

  it("deleteSessionPreview includes swarmWorkerTabIds and deleteSession reclaims empty workers while promoting dirty ones", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId: coordTabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      worktree: null,
      advisor: false,
      cols: 120,
      rows: 36,
    });
    registry.updateSession(coordTabId, {
      cachedTitle: "My Swarm",
      swarm: {
        swarmId: "sw-del",
        role: "coordinator",
        handle: "coordinator",
        group: null,
        coordinatorTabId: coordTabId,
      },
    });

    // Spawn two workers in worktrees: one stays empty/clean, one gets a dirty file
    const { tabId: cleanWorkerId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: { mint: { branch: "swarm/del-clean", baseRef: "main", baseBranch: null } },
        swarm: {
          swarmId: "sw-del",
          memberId: "m-clean",
          role: "worker",
          handle: "clean-w",
          group: null,
          coordinatorTabId: coordTabId,
          initialBrief: "Clean work",
        },
      },
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });
    const { tabId: dirtyWorkerId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: { mint: { branch: "swarm/del-dirty", baseRef: "main", baseBranch: null } },
        swarm: {
          swarmId: "sw-del",
          memberId: "m-dirty",
          role: "worker",
          handle: "dirty-w",
          group: null,
          coordinatorTabId: coordTabId,
          initialBrief: "Dirty work",
        },
      },
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });

    const dirtyRec = registry.sessions.find((s) => s.tabId === dirtyWorkerId)!;
    fs.writeFileSync(path.join(dirtyRec.worktree!.path, "uncommitted.txt"), "keep me\n");

    // Preview must include both swarm workers in descendants
    const preview = await manager.deleteSessionPreview(coordTabId);
    expect(preview.descendants.map((d) => d.tabId)).toEqual(
      expect.arrayContaining([cleanWorkerId, dirtyWorkerId]),
    );

    // Allow killAndReap to finish cleanly
    for (const inst of rpcInstances) {
      inst.kill.mockImplementation(() => inst.exit(0));
    }

    await manager.deleteSession(coordTabId, false);

    // Clean worker deleted; dirty worker preserved with swarm: null and fallback title
    expect(registry.sessions.find((s) => s.tabId === coordTabId)).toBeUndefined();
    expect(registry.sessions.find((s) => s.tabId === cleanWorkerId)).toBeUndefined();
    const promoted = registry.sessions.find((s) => s.tabId === dirtyWorkerId);
    expect(promoted).toBeDefined();
    expect(promoted?.swarm).toBeNull();
    expect(promoted?.worktree).not.toBeNull();
    expect(fs.existsSync(path.join(dirtyRec.worktree!.path, "uncommitted.txt"))).toBe(true);
  });

  it("landedFinishSwarmWorktree passes requireClean: true and preserves worktree pointer when reclaim keeps checkout", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      worktree: { mint: { branch: "swarm/non-removable", baseRef: "main", baseBranch: null } },
      advisor: false,
      cols: 120,
      rows: 36,
    });
    const wt = registry.sessions.find((s) => s.tabId === tabId)!.worktree!;
    for (const inst of rpcInstances) {
      inst.kill.mockImplementation(() => inst.exit(0));
    }

    const reclaimSpy = vi.spyOn(WorktreeOps.prototype, "reclaimOne").mockResolvedValueOnce({
      checkoutKept: "failed",
      branchOutcome: "not-attempted",
    });

    const res = await manager.landedFinishSwarmWorktree(tabId);
    expect(res).toEqual({ ok: false, reason: "worktree checkout was not removed (failed)" });
    expect(reclaimSpy).toHaveBeenCalledWith(
      project,
      wt,
      expect.objectContaining({ keepBranch: false, requireClean: true }),
    );
    expect(registry.sessions.find((s) => s.tabId === tabId)?.worktree).toEqual(wt);
  });

  it("deleteSessionPreview and deleteSession treat shared-worktree swarm workers as non-worktree and delete them without reclaiming coordinator worktree", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    const { tabId: coordTabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      worktree: { mint: { branch: "feat/coord-wt", baseRef: "main", baseBranch: null } },
      advisor: false,
      cols: 120,
      rows: 36,
    });
    const coordWorktree = registry.sessions.find((s) => s.tabId === coordTabId)!.worktree!;
    fs.writeFileSync(path.join(coordWorktree.path, "coord-change.txt"), "coord dirty\n");
    registry.updateSession(coordTabId, {
      cachedTitle: "Worktree Swarm",
      swarm: {
        swarmId: "sw-shared-wt",
        role: "coordinator",
        handle: "coordinator",
        group: null,
        coordinatorTabId: coordTabId,
      },
    });

    // Shared verifier reuses coordinator's worktree
    const { tabId: verifierTabId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: { reuse: coordWorktree },
        swarm: {
          swarmId: "sw-shared-wt",
          memberId: "m-verifier",
          role: "verifier",
          handle: "verifier",
          group: null,
          coordinatorTabId: coordTabId,
          initialBrief: "Verify",
        },
      },
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });
    // Isolated worker with unlanded dirty file
    const { tabId: isolatedWorkerId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 120,
        rows: 36,
        worktree: { mint: { branch: "swarm/isolated-dirty", baseRef: "main", baseBranch: null } },
        swarm: {
          swarmId: "sw-shared-wt",
          memberId: "m-isolated",
          role: "worker",
          handle: "isolated-w",
          group: null,
          coordinatorTabId: coordTabId,
          initialBrief: "Isolated work",
        },
      },
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });
    const isolatedRec = registry.sessions.find((s) => s.tabId === isolatedWorkerId)!;
    fs.writeFileSync(path.join(isolatedRec.worktree!.path, "worker-dirty.txt"), "keep\n");

    const preview = await manager.deleteSessionPreview(coordTabId);
    const verifierRow = preview.descendants.find((d) => d.tabId === verifierTabId);
    const isolatedRow = preview.descendants.find((d) => d.tabId === isolatedWorkerId);
    expect(verifierRow).toBeDefined();
    expect(verifierRow?.worktree).toBe(false);
    expect(verifierRow?.worktreeEmptyClean).toBeUndefined();
    expect(isolatedRow).toBeDefined();
    expect(isolatedRow?.worktree).toBe(true);
    expect(isolatedRow?.worktreeEmptyClean).toBe(false);

    for (const inst of rpcInstances) {
      inst.kill.mockImplementation(() => inst.exit(0));
    }

    await manager.deleteSession(coordTabId, false);

    // Shared verifier is deleted (not promoted); isolated dirty worker is promoted
    expect(registry.sessions.find((s) => s.tabId === coordTabId)).toBeUndefined();
    expect(registry.sessions.find((s) => s.tabId === verifierTabId)).toBeUndefined();
    const promoted = registry.sessions.find((s) => s.tabId === isolatedWorkerId);
    expect(promoted).toBeDefined();
    expect(promoted?.swarm).toBeNull();
    expect(promoted?.worktree?.path).toBe(isolatedRec.worktree!.path);
  });
});

describe("MCP preferences overlay worktree link ordering (issue #1567)", { timeout: 30_000 }, () => {
  it("links .omp into a fresh worktree before writing omp-ui-mcp-preferences.yml in spawnRpc so project disabledExtensions are preserved", async () => {
    const { manager, registry } = setup();
    const project = await gitProject(base);
    // Write an untracked project .omp/config.yml with an existing disabledExtensions entry.
    fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
    fs.writeFileSync(
      path.join(project, ".omp", "config.yml"),
      "disabledExtensions:\n  - mcp:from-project-config\n",
      "utf8",
    );
    registry.addProject(project);
    registry.setGlobalMcpServerEnabled("from-global-pref", false);

    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: project,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/mcp-wt-order", baseRef: null, baseBranch: null } },
    });

    const record = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(record.worktree).not.toBeNull();
    const overlayPath = path.join(base, "sessions", record.lineageDir, "omp-ui-mcp-preferences.yml");
    expect(fs.existsSync(overlayPath)).toBe(true);
    const yaml = fs.readFileSync(overlayPath, "utf8");
    expect(yaml).toContain('"mcp:from-project-config"');
    expect(yaml).toContain('"mcp:from-global-pref"');
    expect(manager.sessionMcpDisabledKey(tabId)).toBe(
      JSON.stringify(["from-global-pref", "from-project-config"]),
    );
  });
});

describe("interactive top-level ephemeralWorkspace and forwarded-key model resolution", { timeout: 30_000 }, () => {
  const UUID_WS = "11111111-2222-4333-8444-555555555555";

  function stageWsDir(baseDir: string): string {
    const wsDir = path.join(baseDir, "fleet-workspaces", `ws-${UUID_WS}`);
    fs.mkdirSync(wsDir, { recursive: true });
    return wsDir;
  }

  function makeEw(wsDir: string): Core.FleetEphemeralWorkspace {
    return {
      workspacePath: wsDir,
      projectName: "demo",
      originRepositoryKey: "github.com/acme/demo",
      originProjectCwd: "/local/demo",
      originInstanceId: "inst-local",
      originBaseSha: "a".repeat(40),
      ephemeralBaseSha: "b".repeat(40),
      branch: "omp-ui/demo",
      syncId: "sync-1",
    };
  }

  it("spawns interactive rpc-ui with top-level ephemeralWorkspace, preferredModel, and forwarded keys, then cleans up on settle and refuses resume", async () => {
    const readModelCatalog = vi.fn(async () => ({
      discovered: true,
      error: null,
      models: [
        { provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", thinking: { efforts: ["low", "high"] } },
      ],
    }));
    const { manager, registry } = setup({
      mode: "rpc-ui",
      providerEnv: {},
      readModelCatalog,
    });
    const wsDir = stageWsDir(base);
    const ew = makeEw(wsDir);

    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: wsDir,
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      ephemeralWorkspace: ew,
      preferredModel: "anthropic/claude-sonnet-4-5",
      ephemeralProviderEnv: { ANTHROPIC_API_KEY: "sk-ant-forwarded" },
    });

    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(rec.fleet).toBeNull();
    expect(rec.ephemeralWorkspace).toEqual(ew);
    expect(rec.model).toBe("anthropic/claude-sonnet-4-5");
    expect(readModelCatalog).toHaveBeenCalledWith({ ANTHROPIC_API_KEY: "sk-ant-forwarded" });

    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => rpc.exit(0));
    await manager.settleSession(tabId);
    expect(fs.existsSync(wsDir)).toBe(false);

    await expect(
      manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 }),
    ).rejects.toThrow(/cleaned up when the session settled; start a new session from the orchestrating machine/);
  });

  it("falls back to the first reachable catalog model backed by forwarded env keys when no preferredModel is set", async () => {
    const readModelCatalog = vi.fn(async () => ({
      discovered: true,
      error: null,
      models: [
        { provider: "openai", id: "gpt-5", name: "GPT-5" },
        { provider: "openrouter", id: "openai/gpt-5.6-luna", name: "Luna", thinking: { efforts: ["medium"] } },
      ],
    }));
    const { manager, registry } = setup({
      mode: "rpc-ui",
      providerEnv: {},
      readModelCatalog,
    });
    const wsDir = stageWsDir(base);
    const ew = makeEw(wsDir);

    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: wsDir,
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      ephemeralWorkspace: ew,
      ephemeralProviderEnv: { OPENROUTER_API_KEY: "sk-or-forwarded" },
    });

    const rec = registry.sessions.find((s) => s.tabId === tabId)!;
    expect(rec.model).toBe("openrouter/openai/gpt-5.6-luna");
  });

  it("fails with an actionable error and removes the unclaimed canonical workspace dir when no catalog model matches forwarded keys", async () => {
    const readModelCatalog = vi.fn(async () => ({
      discovered: true,
      error: null,
      models: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }],
    }));
    const { manager } = setup({
      mode: "rpc-ui",
      providerEnv: {},
      readModelCatalog,
    });
    const wsDir = stageWsDir(base);
    const ew = makeEw(wsDir);

    await expect(
      manager.spawn({
        origin: "new",
        mode: "rpc-ui",
        projectCwd: wsDir,
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
        ephemeralWorkspace: ew,
        ephemeralProviderEnv: { ANTHROPIC_API_KEY: "sk-ant-forwarded" },
      }),
    ).rejects.toThrow(/No reachable model in this machine's catalog matches the forwarded provider credentials/);
    expect(fs.existsSync(wsDir)).toBe(false);
  });
});

describe("linked plan-to-build review pair atomic worktree & lifecycle rules (issue #1690)", { timeout: 30_000 }, () => {
  async function makeLinkedPair(
    manager: SessionManager,
    registry: Core.Registry,
    branch: string,
  ): Promise<{ project: string; worktreePath: string; plannerId: string; builderId: string; linkId: string }> {
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId: plannerId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: true,
    });
    const linkId = "link-atomic-1";
    const { tabId: builderId } = await manager.spawnPlanReviewBuilder({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        advisor: false,
        cols: 80,
        rows: 24,
        planMode: false,
        worktree: { mint: { branch, baseRef: null, baseBranch: null } },
        planImplementationSource: {
          sourceTabId: plannerId,
          planFilePath: "local://demo-plan.html",
          planTitle: "Demo Plan",
        },
        planReview: { linkId, role: "builder", partnerTabId: plannerId },
      },
      approvalMode: null,
    });
    const wt = registry.findSession(builderId)!.worktree!;
    registry.updateSession(plannerId, {
      worktree: { ...wt },
      planReview: { linkId, role: "planner", partnerTabId: builderId },
    });
    manager.releaseCheckoutClaim(plannerId);
    return { project, worktreePath: wt.path, plannerId, builderId, linkId };
  }

  it("shares one worktree across builder and nested planner, refuses planner releaseWorktree, and reclaims cleanly via builder releaseWorktree", async () => {
    const closeLinkForTab = vi.fn(async () => null);
    const { manager, registry } = setup({
      mode: "rpc-ui",
      planReviews: () => ({ closeLinkForTab, preventsModeTransition: () => false, hostToolRoleForRecord: () => "none", stagedInitialCommands: () => [], preventsSettleHibernation: () => false, suppressesTurnEnded: () => false, onTurnStarted: () => {}, onTurnEnded: () => {}, onExit: () => {}, onWakeDelivered: () => {}, onHumanBuilderPrompt: () => {}, noteSessionId: () => {}, disposeForDeletedTab: () => {} }) as never,
    });
    const { project, worktreePath, plannerId, builderId } = await makeLinkedPair(manager, registry, "omp-ui/linked-rel");
    for (const rpc of rpcInstances) rpc.kill.mockImplementation(() => rpc.exit(0));

    expect(registry.findSession(builderId)?.worktree?.path).toBe(worktreePath);
    expect(registry.findSession(plannerId)?.worktree?.path).toBe(worktreePath);

    // Direct releaseWorktree on nested planner is refused
    await expect(
      manager.releaseWorktree(plannerId, { keepBranch: false, mergedInto: null }),
    ).rejects.toThrow(/Finish the worktree from the linked builder session/);

    // Release on builder settles nested planner, clears both worktrees, and reclaims cleanly (never checkoutKept: "shared")
    const res = await manager.releaseWorktree(builderId, { keepBranch: false, mergedInto: null });
    expect(res.checkoutKept).toBeNull();
    expect(closeLinkForTab).toHaveBeenCalledWith(builderId);
    expect(registry.findSession(builderId)?.worktree).toBeNull();
    expect(registry.findSession(plannerId)?.worktree).toBeNull();
    expect(registry.findSession(plannerId)?.settledAtMs).not.toBeNull();
    expect(registry.findSession(builderId)?.settledAtMs).toBeNull();
    expect(fs.existsSync(worktreePath)).toBe(false);
    const { stdout } = await execFileP("git", ["branch", "--list", "omp-ui/linked-rel"], { cwd: project });
    expect(stdout.trim()).toBe("");
  });

  it("settleSession on builder atomically settles nested planner and reclaims empty-clean worktree", async () => {
    const closeLinkForTab = vi.fn(async () => null);
    const { manager, registry } = setup({
      mode: "rpc-ui",
      planReviews: () => ({ closeLinkForTab, preventsModeTransition: () => false, hostToolRoleForRecord: () => "none", stagedInitialCommands: () => [], preventsSettleHibernation: () => false, suppressesTurnEnded: () => false, onTurnStarted: () => {}, onTurnEnded: () => {}, onExit: () => {}, onWakeDelivered: () => {}, onHumanBuilderPrompt: () => {}, noteSessionId: () => {}, disposeForDeletedTab: () => {} }) as never,
    });
    const { worktreePath, plannerId, builderId } = await makeLinkedPair(manager, registry, "omp-ui/linked-settle");
    for (const rpc of rpcInstances) rpc.kill.mockImplementation(() => rpc.exit(0));

    // Direct settle on active linked planner is refused
    await expect(manager.settleSession(plannerId)).rejects.toThrow(/Settle the linked builder session/);

    const ok = await manager.settleSession(builderId);
    expect(ok).toBe(true);
    expect(closeLinkForTab).toHaveBeenCalledWith(builderId);
    expect(registry.findSession(plannerId)?.settledAtMs).not.toBeNull();
    expect(registry.findSession(builderId)?.settledAtMs).not.toBeNull();
    expect(registry.findSession(plannerId)?.planReview).toBeNull();
    expect(registry.findSession(builderId)?.planReview).toBeNull();
    expect(registry.findSession(builderId)?.worktree).toBeNull();
    expect(registry.findSession(plannerId)?.worktree).toBeNull();
    expect(fs.existsSync(worktreePath)).toBe(false);
  });

  it("deleteSessionPreview reports real worktreeEmptyClean and deleteSession deletes both records & reclaims worktree", async () => {
    const disposeForDeletedTab = vi.fn();
    const { manager, registry } = setup({
      mode: "rpc-ui",
      planReviews: () => ({ disposeForDeletedTab, preventsModeTransition: () => false, hostToolRoleForRecord: () => "none", stagedInitialCommands: () => [], preventsSettleHibernation: () => false, suppressesTurnEnded: () => false, onTurnStarted: () => {}, onTurnEnded: () => {}, onExit: () => {}, onWakeDelivered: () => {}, onHumanBuilderPrompt: () => {}, noteSessionId: () => {} }) as never,
    });
    const { worktreePath, plannerId, builderId } = await makeLinkedPair(manager, registry, "omp-ui/linked-del");
    for (const rpc of rpcInstances) rpc.kill.mockImplementation(() => rpc.exit(0));

    const preview = await manager.deleteSessionPreview(builderId);
    expect(preview.worktreeEmptyClean).toBe(true);
    const plannerDesc = preview.descendants.find((d) => d.tabId === plannerId);
    expect(plannerDesc?.worktree).toBe(false);

    // Even with cascade: false, deleting the builder removes the nested planner and reclaims the clean worktree
    const del = await manager.deleteSession(builderId, false);
    expect(del.deleted).toContain(builderId);
    expect(del.deleted).toContain(plannerId);
    expect(disposeForDeletedTab).toHaveBeenCalledWith(builderId);
    expect(registry.findSession(builderId)).toBeUndefined();
    expect(registry.findSession(plannerId)).toBeUndefined();
    expect(fs.existsSync(worktreePath)).toBe(false);
  });

  it("renameWorktreeBranch updates builder and nested planner in lockstep, forkSession strips planReview, and rpcSend blocks mode transitions", async () => {
    const { manager, registry, sent, sessionsRoot } = setup({
      mode: "rpc-ui",
      planReviews: () => ({ preventsModeTransition: (id: string) => id === plannerId, hostToolRoleForRecord: () => "none", stagedInitialCommands: () => [], preventsSettleHibernation: () => false, suppressesTurnEnded: () => false, onTurnStarted: () => {}, onTurnEnded: () => {}, onExit: () => {}, onWakeDelivered: () => {}, onHumanBuilderPrompt: () => {}, noteSessionId: () => {}, disposeForDeletedTab: () => {} }) as never,
    });
    const { plannerId, builderId } = await makeLinkedPair(manager, registry, "omp-ui/linked-ren");

    await expect(manager.renameWorktreeBranch(plannerId, "omp-ui/bad")).rejects.toThrow(/linked builder session/);
    await manager.renameWorktreeBranch(builderId, "omp-ui/linked-renamed");
    expect(registry.findSession(builderId)?.worktree?.branch).toBe("omp-ui/linked-renamed");
    expect(registry.findSession(plannerId)?.worktree?.branch).toBe("omp-ui/linked-renamed");

    // rpcSend refuses exiting Plan mode on nested planner while link is active
    manager.rpcSend(plannerId, { type: "prompt", id: "cmd-exit-plan", message: "/omp-ui-plan off" });
    const refusal = sent.find(
      (m) =>
        m.channel === Core.CH.onRpcFrame &&
        m.args[0] === plannerId &&
        (m.args[1] as Record<string, unknown>).id === "cmd-exit-plan",
    );
    expect(refusal?.args[1]).toMatchObject({ success: false });

    // forkSession strips planReview: null
    const builderRec = registry.findSession(builderId)!;
    const sessId = "0195a000-0000-7000-8000-000000000099";
    const lineagePath = path.join(sessionsRoot, builderRec.lineageDir);
    fs.mkdirSync(lineagePath, { recursive: true });
    fs.writeFileSync(
      path.join(lineagePath, `2026-12-10T00-00-00-000Z_${sessId}.jsonl`),
      JSON.stringify({ type: "session", version: 1, id: sessId, timestamp: "2026-12-10T00:00:00.000Z", cwd: builderRec.projectCwd }) + "\n",
    );
    registry.updateSession(builderId, { sessionId: sessId });
    const forked = await manager.forkSession(builderId);
    expect(registry.findSession(forked.tabId)?.planReview).toBeNull();
  });

  it("refuses direct deleteSession on an active nested planner and ignores system wakes in rpcSend", async () => {
    const onHumanBuilderPrompt = vi.fn();
    const { manager, registry } = setup({
      mode: "rpc-ui",
      planReviews: () =>
        ({
          onHumanBuilderPrompt,
          preventsModeTransition: () => false,
          hostToolRoleForRecord: () => "none",
          stagedInitialCommands: () => [],
          preventsSettleHibernation: () => false,
          suppressesTurnEnded: () => false,
          onTurnStarted: () => {},
          onExit: () => {},
          onTurnEnded: () => {},
          onWakeDelivered: () => {},
          noteSessionId: () => {},
          disposeForDeletedTab: () => {},
        }) as never,
    });
    const { plannerId, builderId } = await makeLinkedPair(manager, registry, "omp-ui/linked-guard-2");

    await expect(manager.deleteSession(plannerId, false)).rejects.toThrow(
      /Delete the linked builder session instead of its nested planner/,
    );

    manager.rpcSend(builderId, {
      type: "prompt",
      id: "omp-ui-plan-review-wake-w1",
      message: "/omp-ui-fleet-wake deliver {}",
    });
    expect(onHumanBuilderPrompt).not.toHaveBeenCalled();

    manager.rpcSend(builderId, {
      type: "prompt",
      id: "human-1",
      message: "Please also update docs",
    });
    expect(onHumanBuilderPrompt).toHaveBeenCalledWith(builderId);
  });
});

describe("session temp isolation and lifecycle cleanup (issue #1710)", () => {
  it("creates and passes per-session temp dir on cold RPC and PTY spawns, removes on settle, and recreates on resume", async () => {
    const { manager, registry, tempBaseDir } = setup({ mode: "rpc-ui", platform: "linux" });
    const { tabId } = await manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
    });
    const rec = registry.findSession(tabId)!;
    const expectedDir = Core.sessionTempDirPath(rec.lineageDir, tempBaseDir);
    const rpcOpts = RpcClientMock.mock.calls.at(-1)?.[0] as { childEnv?: NodeJS.ProcessEnv };
    expect(rpcOpts.childEnv).toEqual(Core.sessionTempChildEnv(expectedDir, "linux"));
    expect(fs.existsSync(expectedDir)).toBe(true);
    expect(manager.isTempLineageRetained(rec.lineageDir)).toBe(true);

    // Settle reaps the child and deletes the session temp dir.
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => {
      rpc.exit(0);
    });
    await expect(manager.settleSession(tabId)).resolves.toBe(true);
    expect(fs.existsSync(expectedDir)).toBe(false);
    expect(manager.isTempLineageRetained(rec.lineageDir)).toBe(false);

    // Resuming a settled session recreates the temp dir cleanly.
    await manager.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 });
    expect(fs.existsSync(expectedDir)).toBe(true);
    expect(manager.isTempLineageRetained(rec.lineageDir)).toBe(true);

    // PTY spawn also receives and creates its isolated temp dir.
    const { tabId: ptyTabId } = await manager.spawn({
      origin: "new",
      projectCwd: PROJECT,
      mode: "pty",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
    });
    const ptyRec = registry.findSession(ptyTabId)!;
    const expectedPtyDir = Core.sessionTempDirPath(ptyRec.lineageDir, tempBaseDir);
    expect(spawnCalls.at(-1)?.childEnv).toEqual(Core.sessionTempChildEnv(expectedPtyDir, "linux"));
    expect(fs.existsSync(expectedPtyDir)).toBe(true);
  });

  it("retains the session temp dir across idle hibernation and removes it on deleteSession", async () => {
    const { manager, registry, tempBaseDir } = setup({ mode: "rpc-ui", platform: "linux" });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    const expectedDir = Core.sessionTempDirPath(LINEAGE, tempBaseDir);
    expect(fs.existsSync(expectedDir)).toBe(true);

    // Idle/snooze park: record remains unsettled so temp dir stays retained.
    const rpc = rpcInstances.at(-1)!;
    rpc.kill.mockImplementation(() => {
      rpc.exit(0);
    });
    rpc.frame({ type: "agent_end" });
    registry.updateSession(TAB, { snoozed: true, snoozedUntilMs: Date.now() + 86_400_000, settledAtMs: null });
    manager.requestSnoozePark(TAB);
    const sentCmds = rpc.send.mock.calls.map((call: unknown[]) => call[0]);
    const probe = sentCmds.find(
      (cmd): cmd is { type: "get_state"; id: string } =>
        typeof cmd === "object" && cmd !== null && "type" in cmd && cmd.type === "get_state" && "id" in cmd && typeof cmd.id === "string",
    );
    expect(probe).toBeDefined();
    rpc.frame({
      type: "response",
      id: probe!.id,
      command: "get_state",
      success: true,
      data: { queuedMessageCount: 0, isStreaming: false, hasPendingAsyncWork: false },
    });
    await vi.waitFor(() => {
      expect(manager.isLive(TAB)).toBe(false);
    });
    expect(fs.existsSync(expectedDir)).toBe(true);
    expect(manager.isTempLineageRetained(LINEAGE)).toBe(true);

    // deleteSession removes the session temp dir.
    await manager.deleteSession(TAB, false);
    expect(fs.existsSync(expectedDir)).toBe(false);
    expect(manager.isTempLineageRetained(LINEAGE)).toBe(false);
  });

  it("removes the session temp dir during rollbackSpawn when fresh spawn fails", async () => {
    const { manager, tempBaseDir } = setup({ mode: "rpc-ui", platform: "linux" });
    const mintedLineage = "omp-ui--proj--99999999-8888-7777-6666-555555555555";
    mintLineageDirNameMock.mockReturnValueOnce(mintedLineage);
    RpcClientMock.mockImplementationOnce(() => {
      throw new Error("boom during rpc boot");
    });

    await expect(
      manager.spawn({
        origin: "new",
        projectCwd: PROJECT,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
        planMode: false,
      }),
    ).rejects.toThrow("boom during rpc boot");

    const expectedDir = Core.sessionTempDirPath(mintedLineage, tempBaseDir);
    expect(fs.existsSync(expectedDir)).toBe(false);
  });

  it("skips per-session temp isolation on win32 across cold RPC, PTY, private, and warm-adopted spawns (issue #1739)", async () => {
    const projectCwd = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-win-temp-"));
    try {
      const { manager, crumbs, tempBaseDir } = setup({
        mode: "rpc-ui",
        warm: true,
        project: projectCwd,
        platform: "win32",
      });
      const freshRpc = {
        origin: "new",
        projectCwd,
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
        planMode: false,
      } as const;

      // 1. Cold RPC spawn: no temp dir created, no TEMP/TMP/TMPDIR override.
      const callsBeforeCold = RpcClientMock.mock.calls.length;
      await manager.spawn(freshRpc);
      // Wait for the background warm-pool refill triggered by the first spawn to park.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(RpcClientMock.mock.calls.length).toBeGreaterThanOrEqual(callsBeforeCold + 2);
      const coldRpcOpts = RpcClientMock.mock.calls[callsBeforeCold]?.[0] as { childEnv?: NodeJS.ProcessEnv };
      const warmBuildOpts = RpcClientMock.mock.calls.at(-1)?.[0] as { childEnv?: NodeJS.ProcessEnv };
      for (const env of [coldRpcOpts.childEnv, warmBuildOpts.childEnv]) {
        expect(env).toEqual({});
        expect(env?.TEMP).toBeUndefined();
        expect(env?.TMP).toBeUndefined();
        expect(env?.TMPDIR).toBeUndefined();
      }
      expect(fs.readdirSync(tempBaseDir)).toEqual([]);

      // 2. Warm-slot adoption: adopts the parked slot without creating an ou-* dir.
      const { tabId: warmTabId } = await manager.spawn(freshRpc);
      expect(crumbs.some((c) => c.kind === "warm-adopt" && c.tabId === warmTabId)).toBe(true);
      expect(fs.readdirSync(tempBaseDir)).toEqual([]);

      // 3. Private RPC spawn: preserves HINDSIGHT_AUTO_RETAIN without temp overrides.
      await manager.spawn({ ...freshRpc, private: true });
      const privateRpcOpts = RpcClientMock.mock.calls.at(-1)?.[0] as { childEnv?: NodeJS.ProcessEnv };
      expect(privateRpcOpts.childEnv).toEqual({ [Core.HINDSIGHT_AUTO_RETAIN_ENV]: "false" });
      expect(privateRpcOpts.childEnv?.TEMP).toBeUndefined();
      expect(privateRpcOpts.childEnv?.TMP).toBeUndefined();
      expect(privateRpcOpts.childEnv?.TMPDIR).toBeUndefined();
      expect(fs.readdirSync(tempBaseDir)).toEqual([]);

      // 4. PTY spawn: no temp dir created, no temp overrides.
      await manager.spawn({
        origin: "new",
        projectCwd,
        mode: "pty",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
      });
      const ptyEnv = spawnCalls.at(-1)?.childEnv as NodeJS.ProcessEnv | undefined;
      expect(ptyEnv).toEqual({});
      expect(ptyEnv?.TEMP).toBeUndefined();
      expect(ptyEnv?.TMP).toBeUndefined();
      expect(ptyEnv?.TMPDIR).toBeUndefined();
      expect(fs.readdirSync(tempBaseDir)).toEqual([]);
    } finally {
      fs.rmSync(projectCwd, { recursive: true, force: true });
    }
  });

  it("applies per-project and Chat hostToolOverrides to set_host_tools, set_host_uri_schemes, and standing guidance (#1740)", async () => {
    type Cmd = Record<string, unknown>;
    const commandsOf = (): Cmd[] => (RpcClientMock.mock.calls.at(-1)?.[0]?.initialCommands ?? []) as Cmd[];
    const { manager, registry } = setup({ mode: "rpc-ui", hasRemoteInstances: () => true });
    registry.setSetting("renderUiAgentAccess", true);
    registry.setSetting("renderHtmlAgentAccess", true);
    registry.setSetting("sessionToolsAgentAccess", true);
    registry.setSetting("projectToolsAgentAccess", true);
    registry.setSetting("fleetAgentHostTools", true);

    // 1. Project with all 4 overrides disabled.
    const projPath = registry.projects[0]!.path;
    registry.setProjectHostToolOverride(projPath, "renderUi", "disabled");
    registry.setProjectHostToolOverride(projPath, "renderHtml", "disabled");
    registry.setProjectHostToolOverride(projPath, "sessionTools", "disabled");
    registry.setProjectHostToolOverride(projPath, "projectTools", "disabled");

    await resume(manager);
    const projCmds = commandsOf();
    const projToolsCmd = projCmds.find((c) => c.type === "set_host_tools");
    const projToolNames = (Array.isArray(projToolsCmd?.tools) ? projToolsCmd.tools : []).map((t: unknown) =>
      Core.isObject(t) ? t.name : null,
    );
    expect(projToolNames).not.toContain("omp-ui_render_ui");
    expect(projToolNames).not.toContain("omp-ui_render_html");
    expect(projToolNames.some((n) => typeof n === "string" && n.startsWith("omp-ui_session_"))).toBe(false);
    expect(projToolNames.some((n) => typeof n === "string" && n.startsWith("omp-ui_project_"))).toBe(false);
    expect(projToolNames.some((n) => typeof n === "string" && n.startsWith("omp-ui_fleet_"))).toBe(false);

    const projUriCmd = projCmds.find((c) => c.type === "set_host_uri_schemes");
    expect(JSON.stringify(projUriCmd)).not.toContain("omp-ui://openui/spec");

    const projGuidanceCmd = projCmds.find(
      (c) => c.type === "prompt" && typeof c.message === "string" && c.message.startsWith("/omp-ui-standing-guidance set "),
    );
    const projGuidanceMsg = String(projGuidanceCmd?.message ?? "");
    expect(projGuidanceMsg).not.toContain("openUi");
    expect(projGuidanceMsg).not.toContain("omp-ui_session_dispatch");
    expect(projGuidanceMsg).not.toContain("omp-ui_project_");

    // 2. Chat default-on (with globals off) still gets session, project, and fleet tools.
    registry.setSetting("sessionToolsAgentAccess", false);
    registry.setSetting("projectToolsAgentAccess", false);
    registry.setSetting("fleetAgentHostTools", false);
    const chatDefaultTab = "chat-default-1740";
    registry.addSession(
      ownedSessionRecord({
        tabId: chatDefaultTab,
        lineageDir: "omp-ui--chat--1740-default",
        projectCwd: Core.chatDirPath(path.join(base, "chats")),
        chat: true,
      }),
    );
    await manager.spawn({ origin: "resume", resumeTabId: chatDefaultTab, cols: 80, rows: 24 });
    const chatDefaultTools = (
      (commandsOf().find((c) => c.type === "set_host_tools")?.tools as Array<{ name?: string }>) ?? []
    ).map((t) => t.name);
    expect(chatDefaultTools).toContain("omp-ui_session_dispatch");
    expect(chatDefaultTools).toContain("omp-ui_project_list");
    expect(chatDefaultTools).toContain("omp-ui_fleet_machines");

    // 3. Chat with sessionTools & projectTools overridden off loses session, project, and fleet tools.
    registry.setChatHostToolOverride("sessionTools", "disabled");
    registry.setChatHostToolOverride("projectTools", "disabled");
    const chatOffTab = "chat-off-1740";
    registry.addSession(
      ownedSessionRecord({
        tabId: chatOffTab,
        lineageDir: "omp-ui--chat--1740-off",
        projectCwd: Core.chatDirPath(path.join(base, "chats")),
        chat: true,
      }),
    );
    await manager.spawn({ origin: "resume", resumeTabId: chatOffTab, cols: 80, rows: 24 });
    const chatOffTools = (
      (commandsOf().find((c) => c.type === "set_host_tools")?.tools as Array<{ name?: string }>) ?? []
    ).map((t) => t.name);
    expect(chatOffTools).not.toContain("omp-ui_session_dispatch");
    expect(chatOffTools).not.toContain("omp-ui_project_list");
    expect(chatOffTools).not.toContain("omp-ui_fleet_machines");
  });

  it("separates clientRpcSend from trusted internal wakes (plan-review works gate off/on), allows ordinary prose mentioning omp-ui:agent-advice, rejects client wake forgery, and purges participation on deleteSession", async () => {
    const purged: string[] = [];
    const admittedPrompts: Array<{ sessionId: string; message: string }> = [];
    const { manager, registry } = setup({
      mode: "rpc-ui",
      agents: () => ({
        onSessionFrame: () => {},
        onSessionExit: () => {},
        endSessionParticipation: () => {},
        purgeSessionParticipation: (sid) => { purged.push(sid); },
        onAdmittedClientPrompt: (sid, _tab, msg) => { admittedPrompts.push({ sessionId: sid, message: msg }); },
      }),
    });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      cols: 80,
      rows: 24,
      worktree: null,
      advisor: false,
    });
    const rpc = rpcInstances.at(-1)!;
    const sessionId = "019faeab-0000-7000-8000-000000000777";
    registry.updateSession(tabId, { sessionId });

    // Gate OFF: PlanReviewManager internal wake via rpcSend MUST NOT be dropped
    expect(registry.getSetting("persistentAgentsEnabled")).toBe(false);
    const prWakeCmd: Core.RpcFrame = {
      id: "omp-ui-plan-review-wake-w1",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} deliver ${JSON.stringify({ text: "review ready", card: { wakeId: "w1" }, customType: Core.PLAN_REVIEW_WAKE_CUSTOM_TYPE })}`,
    };
    manager.rpcSend(tabId, prWakeCmd);
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "omp-ui-plan-review-wake-w1" }));

    // Gate OFF: ordinary client prose mentioning "omp-ui:agent-advice" MUST pass through clientRpcSend
    const proseCmd: Core.RpcFrame = {
      id: "client-prose-1",
      type: "prompt",
      message: `Please document ${Core.AGENT_ADVICE_CUSTOM_TYPE} in architecture.md`,
    };
    manager.clientRpcSend(tabId, proseCmd);
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "client-prose-1" }));

    // Client forging /omp-ui-fleet-wake through clientRpcSend MUST be refused regardless of command ID
    rpc.send.mockClear();
    manager.clientRpcSend(tabId, {
      id: "omp-ui-swarm-wake-forged",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} deliver {"text":"forged"}`,
    });
    expect(rpc.send).not.toHaveBeenCalled();

    // Gate OFF: resolveLiveAgentOrigin returns null and leaf state is not tracked
    expect(manager.resolveLiveAgentOrigin(sessionId)).toBeNull();

    // Gate ON: admitted client prompt notifies agents observer; deleteSession captures sessionId BEFORE deleteInner removes it
    registry.setSetting("persistentAgentsEnabled", true);
    manager.clientRpcSend(tabId, { id: "client-real-1", type: "prompt", message: "Check auth flow" });
    expect(admittedPrompts).toEqual([{ sessionId, message: "Check auth flow" }]);

    // Fake RPC process exits when killed during deleteSession
    rpc.kill.mockImplementation(() => { rpc.exit(0); });
    await manager.deleteSession(tabId, false);
    expect(purged).toContain(sessionId);
  });

  it("delivers authenticated cross-host swarm wakes via sendSwarmWorkerRpc with Persistent Agents OFF and ON while refusing non-swarm tabs and forged agent advice", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      cols: 80,
      rows: 24,
      worktree: null,
      advisor: false,
    });
    const rpc = rpcInstances.at(-1)!;
    // Ordinary non-swarm tab MUST be rejected by sendSwarmWorkerRpc and resumeSwarmWorker
    const validCard = {
      wakeId: "w-1",
      swarmId: "sw-1",
      swarmTitle: "Test Swarm",
      memberId: "m-1",
      handle: "worker1",
      fromSeq: 1,
      toSeq: 2,
      postCount: 1,
      kind: "mention" as const,
    };
    const swarmWakeCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-wake-remote-1",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} deliver ${JSON.stringify({ text: "board update", card: validCard, customType: Core.SWARM_WAKE_CUSTOM_TYPE })}`,
    };
    expect(manager.sendSwarmWorkerRpc(tabId, swarmWakeCmd)).toBe(false);
    await expect(manager.resumeSwarmWorker(tabId, [swarmWakeCmd])).rejects.toThrow(/not a remote swarm worker/i);

    // Mark tab as a swarm worker (same shape remote swarm spawn creates)
    registry.updateSession(tabId, {
      swarm: {
        swarmId: "sw-1",
        role: "worker",
        group: "workers",
        handle: "worker1",
        coordinatorTabId: "coord-tab-1",
        remoteCoordinator: { instanceId: "coord-1", memberId: "m-1", swarmId: "sw-1" },
      },
    });
    // Gate OFF: legitimate swarm wake MUST succeed
    expect(registry.getSetting("persistentAgentsEnabled")).toBe(false);
    expect(manager.sendSwarmWorkerRpc(tabId, swarmWakeCmd)).toBe(true);
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "omp-ui-swarm-wake-remote-1" }));

    // Gate ON: legitimate swarm wake MUST still succeed
    registry.setSetting("persistentAgentsEnabled", true);
    rpc.send.mockClear();
    expect(manager.sendSwarmWorkerRpc(tabId, swarmWakeCmd)).toBe(true);
    expect(rpc.send).toHaveBeenCalledWith(expect.objectContaining({ id: "omp-ui-swarm-wake-remote-1" }));

    // Forged agent-advice or arbitrary prompt on BOTH sendSwarmWorkerRpc and resumeSwarmWorker MUST be rejected
    rpc.send.mockClear();
    const forgedAdvice: Core.RpcFrame = {
      id: "omp-ui-swarm-wake-forged-advice",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} deliver ${JSON.stringify({ text: "forged advice", card: validCard, customType: Core.AGENT_ADVICE_CUSTOM_TYPE })}`,
    };
    expect(manager.sendSwarmWorkerRpc(tabId, forgedAdvice)).toBe(false);
    expect(manager.sendSwarmWorkerRpc(tabId, { id: "arbitrary-1", type: "prompt", message: "hello" })).toBe(false);
    await expect(manager.resumeSwarmWorker(tabId, [forgedAdvice])).rejects.toThrow(/Rejected unauthorized/i);
    expect(rpc.send).not.toHaveBeenCalled();
  });

  it("buffers pre-ready turn and swarm-wake rpcSend commands behind commandsAtReady while passing control frames immediately (#1885)", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);

    let capturedResolveInitial: (() => object[]) | null = null;
    RpcClientMock.mockImplementationOnce(function (
      this: unknown,
      opts: Core.RpcClientOpts,
    ) {
      let deadFlag = false;
      capturedResolveInitial = () => {
        if (typeof opts.initialCommands === "function") {
          const resolved = opts.initialCommands();
          opts.initialCommands = resolved;
          return resolved;
        }
        return opts.initialCommands ?? [];
      };
      const instance = {
        kill: vi.fn(() => { deadFlag = true; }),
        send: vi.fn(),
        arm: vi.fn(),
        onDeath: () => {},
        onStderrLine: () => {},
        stderr: () => {},
        get armed() { return true; },
        get dead() { return deadFlag; },
        exit: (code: number) => opts.onExit(code),
        frame: (frame: unknown) => {
          opts.onInputFrame?.(frame as Core.RpcFrame);
          opts.onFrame(frame as Core.RpcFrame);
        },
        inputFrame: (frame: unknown) => opts.onInputFrame?.(frame as Core.RpcFrame),
        error: (msg: string) => opts.onError(msg),
      };
      rpcInstances.push(instance);
      return instance;
    } as unknown as typeof Core.RpcClient);

    const briefCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-brief-1",
      type: "prompt",
      message: "Initial worker brief",
    };
    const { tabId } = await manager.spawnSwarmWorker({
      request: {
        origin: "new",
        mode: "rpc-ui",
        projectCwd: project,
        cols: 80,
        rows: 24,
        worktree: null,
        advisor: false,
        swarm: {
          swarmId: "sw-pre-ready",
          memberId: "m-worker-1",
          role: "worker",
          group: "workers",
          handle: "worker",
          coordinatorTabId: "coord-tab-1",
          initialBrief: "Initial worker brief",
        },
      },
      initialCommands: [briefCmd],
      model: null,
      thinkingLevel: null,
      approvalMode: null,
    });
    const rpc = rpcInstances.at(-1)!;
    expect(capturedResolveInitial).not.toBeNull();

    // Before commandsAtReady fires: turn and swarm-wake commands are buffered,
    // while non-turn control frames pass directly to rpc.send.
    const steerCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-steer-4",
      type: "prompt",
      message: "Steer worker",
      streamingBehavior: "steer",
    };
    const wakeCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-wake-3",
      type: "prompt",
      message: `${Core.FLEET_WAKE_COMMAND_PREFIX} deliver {"text":"mention"}`,
    };
    const controlCmd: Core.RpcFrame = {
      id: "ctrl-dialog-1",
      type: "extension_ui_response",
      confirmed: true,
    };

    expect(manager.rpcSend(tabId, steerCmd)).toBe(true);
    expect(manager.rpcSend(tabId, wakeCmd)).toBe(true);
    expect(manager.rpcSend(tabId, controlCmd)).toBe(true);

    expect(rpc.send).toHaveBeenCalledTimes(1);
    expect(rpc.send).toHaveBeenCalledWith(controlCmd);

    // Once commandsAtReady fires, set_host_tools and the initial brief precede
    // the buffered pre-ready commands in FIFO order.
    const readyCommands = capturedResolveInitial!() as Array<{ type?: string; id?: string }>;
    const hostToolsIdx = readyCommands.findIndex((c) => c.type === "set_host_tools");
    const briefIdx = readyCommands.findIndex((c) => c.id === "omp-ui-swarm-brief-1");
    const steerIdx = readyCommands.findIndex((c) => c.id === "omp-ui-swarm-steer-4");
    const wakeIdx = readyCommands.findIndex((c) => c.id === "omp-ui-swarm-wake-3");
    expect(hostToolsIdx).toBeGreaterThanOrEqual(0);
    expect(briefIdx).toBeGreaterThan(hostToolsIdx);
    expect(steerIdx).toBeGreaterThan(briefIdx);
    expect(wakeIdx).toBeGreaterThan(steerIdx);

    // After commandsAtReady, subsequent turn commands write immediately to rpc.send.
    rpc.send.mockClear();
    const afterReadyCmd: Core.RpcFrame = {
      id: "omp-ui-swarm-steer-5",
      type: "prompt",
      message: "After ready",
      streamingBehavior: "steer",
    };
    expect(manager.rpcSend(tabId, afterReadyCmd)).toBe(true);
    expect(rpc.send).toHaveBeenCalledTimes(1);
    expect(rpc.send).toHaveBeenCalledWith(afterReadyCmd);
  });

  /** Captures the `initialCommands` resolver for the next spawned RpcClient mock, as #1885's test does. */
  async function spawnWithCapturedResolver(manager: SessionManager, project: string) {
    let capturedResolveInitial: (() => object[]) | null = null;
    RpcClientMock.mockImplementationOnce(function (
      this: unknown,
      opts: Core.RpcClientOpts,
    ) {
      let deadFlag = false;
      capturedResolveInitial = () => {
        if (typeof opts.initialCommands === "function") {
          const resolved = opts.initialCommands();
          opts.initialCommands = resolved;
          return resolved;
        }
        return opts.initialCommands ?? [];
      };
      const instance = {
        kill: vi.fn(() => { deadFlag = true; }),
        send: vi.fn(),
        arm: vi.fn(),
        onDeath: () => {},
        onStderrLine: () => {},
        stderr: () => {},
        get armed() { return true; },
        get dead() { return deadFlag; },
        exit: (code: number) => opts.onExit(code),
        frame: (frame: unknown) => {
          opts.onInputFrame?.(frame as Core.RpcFrame);
          opts.onFrame(frame as Core.RpcFrame);
        },
        inputFrame: (frame: unknown) => opts.onInputFrame?.(frame as Core.RpcFrame),
        error: (msg: string) => opts.onError(msg),
      };
      rpcInstances.push(instance);
      return instance;
    } as unknown as typeof Core.RpcClient);

    const { tabId } = await manager.spawn({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: project,
      cols: 80,
      rows: 24,
      worktree: null,
      advisor: false,
    });
    expect(capturedResolveInitial).not.toBeNull();
    return { tabId, rpc: rpcInstances.at(-1)!, resolveInitial: () => capturedResolveInitial!() };
  }

  it("keeps commandRailStarted false and preReadyCommands intact when commandsAtReady throws", async () => {
    const { manager, registry } = setup({ mode: "rpc-ui" });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId, resolveInitial } = await spawnWithCapturedResolver(manager, project);
    const entry = manager["live"].get(tabId)!;
    expect(entry.kind).toBe("rpc-ui");
    if (entry.kind !== "rpc-ui") throw new Error("expected rpc-ui entry");

    const steerCmd: Core.RpcFrame = {
      id: "omp-ui-steer-throws",
      type: "prompt",
      message: "Steer before rail",
      streamingBehavior: "steer",
    };
    expect(manager.rpcSend(tabId, steerCmd)).toBe(true);
    expect(entry.preReadyCommands).toEqual([steerCmd]);

    const spy = vi.spyOn(manager as unknown as { resolveHostToolsFor: (s: unknown) => unknown }, "resolveHostToolsFor")
      .mockImplementation(() => { throw new Error("host tools exploded"); });
    try {
      expect(() => resolveInitial()).toThrow("host tools exploded");
      expect(entry.commandRailStarted).toBe(false);
      expect(entry.preReadyCommands).toEqual([steerCmd]);
    } finally {
      spy.mockRestore();
    }
  });

  it("logs and clears buffered pre-ready commands when the rpc child exits (#1889 follow-up)", async () => {
    const logs: string[] = [];
    const { manager, registry } = setup({ mode: "rpc-ui", mainLog: (line) => logs.push(line) });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId, rpc } = await spawnWithCapturedResolver(manager, project);
    const entry = manager["live"].get(tabId)!;
    expect(entry.kind).toBe("rpc-ui");
    if (entry.kind !== "rpc-ui") throw new Error("expected rpc-ui entry");

    expect(manager.rpcSend(tabId, {
      id: "omp-ui-steer-death",
      type: "prompt",
      message: "Steer before death",
      streamingBehavior: "steer",
    })).toBe(true);

    rpc.exit(1);
    expect(entry.preReadyCommands).toHaveLength(0);
    expect(logs.some((line) => line.includes("pre-ready"))).toBe(true);
  });

  it("caps pre-ready commands at MAX_PRE_READY_COMMANDS and warns once on overflow (#1889 follow-up)", async () => {
    const logs: string[] = [];
    const { manager, registry } = setup({ mode: "rpc-ui", mainLog: (line) => logs.push(line) });
    const project = await gitProject(base);
    registry.addProject(project);
    const { tabId } = await spawnWithCapturedResolver(manager, project);
    const entry = manager["live"].get(tabId)!;
    expect(entry.kind).toBe("rpc-ui");
    if (entry.kind !== "rpc-ui") throw new Error("expected rpc-ui entry");

    for (let i = 0; i < MAX_PRE_READY_COMMANDS + 1; i++) {
      expect(manager.rpcSend(tabId, {
        id: `omp-ui-steer-${i}`,
        type: "prompt",
        message: `Steer ${i}`,
        streamingBehavior: "steer",
      })).toBe(true);
    }
    expect(entry.preReadyCommands).toHaveLength(MAX_PRE_READY_COMMANDS);
    expect((entry.preReadyCommands[0] as Core.RpcFrame).id).toBe("omp-ui-steer-1");
    expect(logs.filter((line) => line.includes("overflow"))).toHaveLength(1);
  });
});

describe("Canvas grants in Plan mode", () => {
  it("allows Edit on solo and shared scopes in Plan mode, survives reconcile, and still blocks planReview", async () => {
    let audience = false;
    const { manager, registry } = setup({
      mode: "rpc-ui",
      canvas: {
        hasSessionAudience: () => audience,
        onAccessChanged: () => {},
        onRevoked: () => {},
        onTabDeleted: () => {},
        run: async () => ({ content: [], details: {} }),
      },
    });
    await manager.spawn({ origin: "resume", resumeTabId: TAB, cols: 80, rows: 24 });
    registry.updateSession(TAB, { agentMode: "plan" });

    const entry = manager["live"].get(TAB);
    expect(entry?.kind).toBe("rpc-ui");
    if (!entry || entry.kind !== "rpc-ui") throw new Error("expected rpc-ui entry");
    entry.hostToolsReady = true;

    const setCanvasSpy = vi
      .spyOn(manager["hostToolController"], "setCanvas")
      .mockResolvedValue(true);

    try {
      // Solo scope in Plan mode (no audience)
      const solo = await manager.setCanvasAccess("solo", TAB, "edit", "");
      expect(solo).toMatchObject({ level: "edit", blockedReason: null, registered: true });
      manager.reconcileCanvasGrants();
      expect(manager.getCanvasAccess("solo", TAB)).toMatchObject({ level: "edit", blockedReason: null });

      // Enabling Multiplayer revokes solo and allows shared Edit in Plan mode
      audience = true;
      manager.reconcileCanvasGrants();
      expect(manager.getCanvasAccess("solo", TAB).level).toBe("off");

      const shared = await manager.setCanvasAccess("shared", TAB, "edit", "");
      expect(shared).toMatchObject({ level: "edit", blockedReason: null, registered: true });
      manager.reconcileCanvasGrants();
      expect(manager.getCanvasAccess("shared", TAB)).toMatchObject({ level: "edit", blockedReason: null });

      // Linked planner sub-sessions (planReview) remain blocked
      registry.updateSession(TAB, {
        planReview: { parentTabId: "parent-tab", reviewId: "rev-1", planPath: "/tmp/plan.md" } as never,
      });
      manager.reconcileCanvasGrants();
      expect(manager.getCanvasAccess("shared", TAB).level).toBe("off");
      expect(manager.getCanvasAccess("shared", TAB).blockedReason).toContain("Linked planner sessions");
    } finally {
      setCanvasSpy.mockRestore();
    }
  });
});

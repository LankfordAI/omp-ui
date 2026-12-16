import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  FLEET_EXEC_OUTPUT_MAX,
  FLEET_RUNGS,
  FLEET_TERMINAL_LEASE_MS,
  FleetPeerStore,
  Registry,
  type AppUpdateState,
  type FleetRequester,
  type FleetRung,
  type FleetSendOutcome,
  type FleetSendRequest,
  type FleetSessionRequest,
  type FleetSettleOutcome,
  type FleetStopOutcome,
  type FleetUpdateMemberRequest,
  type PtyHandle,
} from "@omp-ui/core";
import {
  credentialDigest,
  withRemoteAuth,
} from "@omp-ui/server";

// Fleet update verbs reach core's omp machinery only inside maintenance jobs;
// stub the network/install layer (precedent: diagnostics.test.ts) so no test
// ever touches npm or renames a binary. Everything else stays real core.
const updateStubs = vi.hoisted(() => ({
  checkOmpUpdate: vi.fn(),
  fetchLatestOmpVersion: vi.fn(),
  downloadOmp: vi.fn(),
  readInstalledOmpVersion: vi.fn(),
  managedOmpPath: vi.fn(() => "/managed/omp"),
}));
vi.mock("@omp-ui/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@omp-ui/core")>();
  return {
    ...core,
    checkOmpUpdate: updateStubs.checkOmpUpdate,
    fetchLatestOmpVersion: updateStubs.fetchLatestOmpVersion,
    downloadOmp: updateStubs.downloadOmp,
    readInstalledOmpVersion: updateStubs.readInstalledOmpVersion,
    managedOmpPath: updateStubs.managedOmpPath,
  };
});
// fleet-server pulls app-update.ts (isAutoUpdateFormat) which touches only electron's shell.
vi.mock("electron", () => ({ shell: { openExternal: async () => {}, openPath: async () => "", showItemInFolder: () => {} } }));
import { FleetServer, runFleetCommand } from "./fleet-server";

const posix = process.platform === "win32" ? describe.skip : describe;

const A: FleetRequester = { instanceId: "inst-a", label: "studio", kind: "agent", sourceTabId: "tab-1" };

let base: string;
let registry: Registry;
let installProviderKey: (envName: string, value: string) => void;
let live: FleetServer[];
let clientEvents: Array<{ channel: string; args: unknown[] }>;

/** A PTY stand-in for fleet terminals: records writes and kill signals, emits on demand. */
interface FakeTerminal extends PtyHandle {
  writes: string[];
  killed: boolean;
  /** Every kill in order; the default (hangup) records as "default". */
  signals: string[];
  emit(data: Buffer): void;
  exit(code: number): void;
}
let spawned: FakeTerminal[];

function fakeTerminal(id: string): FakeTerminal {
  let onData: ((data: Buffer) => void) | null = null;
  let onExit: ((e: { exitCode: number }) => void) | null = null;
  const term: FakeTerminal = {
    id,
    pid: 4242,
    writes: [],
    killed: false,
    signals: [],
    onData: (cb) => {
      onData = cb;
      return () => {
        onData = null;
      };
    },
    onExit: (cb) => {
      onExit = cb;
    },
    write: (data) => term.writes.push(data),
    resize: () => {},
    kill: (signal) => {
      term.killed = true;
      term.signals.push(signal ?? "default");
    },
    emit: (data) => onData?.(data),
    exit: (code) => onExit?.({ exitCode: code }),
  };
  spawned.push(term);
  return term;
}

// Fleet update seams: every dep is a mutable holder so each test flips only
// what it asserts; server() reads them through at call time.
function appStateOf(over: Partial<AppUpdateState> = {}): AppUpdateState {
  return {
    status: "idle",
    currentVersion: "0.31.0",
    latestVersion: null,
    releaseUrl: null,
    releaseName: null,
    format: "appimage",
    progress: null,
    downloadedPath: null,
    installOnQuit: false,
    error: null,
    ...over,
  };
}
let ompInstallPath: string | null;
let onOmpApplied: Mock;
let appState: AppUpdateState;
let stageAppUpdate: Mock;
let armAppUpdateOnQuit: Mock;
let liveSessions: number;
let pinned: boolean;
let deliverSend: Mock<(req: FleetSendRequest) => Promise<FleetSendOutcome>>;
let deliverStop: Mock<(req: FleetSessionRequest) => Promise<FleetStopOutcome>>;
let deliverSettle: Mock<(req: FleetSessionRequest) => Promise<FleetSettleOutcome>>;

function server(
  execGit?: ConstructorParameters<typeof FleetServer>[0]["execGit"],
  addProject?: ConstructorParameters<typeof FleetServer>[0]["addProject"],
  commandDeps?: ConstructorParameters<typeof FleetServer>[0]["commandDeps"],
  peers?: FleetPeerStore,
): FleetServer {
  const s = new FleetServer({
    registry,
    ...(peers === undefined ? {} : { peers }),
    logDir: path.join(base, "logs"),
    broadcast: () => {},
    addProject:
      addProject ??
      (async (dir) => {
        registry.addProject(dir);
      }),
    installProviderKey: (envName, value) => installProviderKey(envName, value),
    ompInstallPath: () => ompInstallPath,
    onOmpApplied: (version) => onOmpApplied(version),
    appUpdateState: () => appState,
    stageAppUpdate: () => stageAppUpdate(),
    armAppUpdateOnQuit: () => armAppUpdateOnQuit(),
    liveSessions: () => liveSessions,
    pinned: () => pinned,
    deliverSend: (req) => deliverSend(req),
    deliverFinish: async () => ({ status: "refused", reason: "not wired in this fixture" }),
    deliverStop: (req) => deliverStop(req),
    deliverSettle: (req) => deliverSettle(req),
    sendToClients: (channel, args) => clientEvents.push({ channel, args }),
    terminalSpawn: (opts) => fakeTerminal(opts.id),
    ...(execGit === undefined ? {} : { execGit }),
    ...(commandDeps === undefined ? {} : { commandDeps }),
  });
  live.push(s);
  return s;
}

function grant(instanceId: string, rung: FleetRung): void {
  registry.setSetting("fleetGrants", { ...registry.getSetting("fleetGrants"), [instanceId]: { rung, label: "x", updatedAt: "t" } });
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-server-"));
  registry = Registry.load(path.join(base, "registry.json"));
  installProviderKey = () => {};
  live = [];
  clientEvents = [];
  spawned = [];
  ompInstallPath = null;
  onOmpApplied = vi.fn();
  appState = appStateOf();
  stageAppUpdate = vi.fn(async () => "staged" as const);
  armAppUpdateOnQuit = vi.fn(() => true);
  liveSessions = 0;
  pinned = false;
  deliverSend = vi.fn<(req: FleetSendRequest) => Promise<FleetSendOutcome>>(async () => ({ status: "delivered" }));
  deliverStop = vi.fn<(req: FleetSessionRequest) => Promise<FleetStopOutcome>>(async () => ({ status: "stopped" }));
  deliverSettle = vi.fn<(req: FleetSessionRequest) => Promise<FleetSettleOutcome>>(async () => ({ status: "settled" }));
  updateStubs.checkOmpUpdate.mockReset().mockResolvedValue({
    installPath: null,
    installedVersion: null,
    latestVersion: null,
    updateAvailable: false,
    belowMinimum: false,
    error: null,
  });
  updateStubs.fetchLatestOmpVersion.mockReset().mockResolvedValue(null);
  updateStubs.downloadOmp.mockReset().mockResolvedValue(undefined);
  updateStubs.readInstalledOmpVersion.mockReset().mockResolvedValue(null);
  updateStubs.managedOmpPath.mockReset().mockReturnValue("/managed/omp");
});

afterEach(() => {
  for (const s of live) s.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("FleetServer personal-fleet trust model (issue #901)", () => {
  it("grants full terminal capability to authenticated peers and returns compat grantRung", () => {
    const s = server();
    expect(s.grantRung(A)).toEqual({ rung: "terminal", ceiling: "terminal", execEnabled: true });
    for (const need of FLEET_RUNGS) {
      expect(s.check(A, need)).toEqual({ ok: true, rung: "terminal" });
    }
    expect(s.check({ ...A, instanceId: "__proto__" }, "observe")).toEqual({
      ok: false,
      reason: "dispatcher id must not be a prototype key",
    });
  });
});

posix("FleetServer fleet terminal (issue #991)", () => {
  const B: FleetRequester = { instanceId: "inst-b", label: "laptop", kind: "user", sourceTabId: null };
  const open = (s: FleetServer, who: FleetRequester, terminalId: string) =>
    s.terminalOpen({ requester: who, terminalId, cols: 80, rows: 24 });
  const openLadder = () => {};

  it("refuses a revoked peer without spawning and audits the refusal", () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const s = server(undefined, undefined, undefined, peers);
    expect(withRemoteAuth(peerAuth, () => open(s, A, "t-1"))).toEqual({
      status: "refused",
      reason: "peer credential revoked",
    });
    expect(spawned).toEqual([]);
    expect(s.auditEntries()).toEqual([expect.objectContaining({ action: "terminal", accepted: false, rung: "terminal" })]);
  });
  it("streams to clients, takes only its dispatcher's input, and ends on the owner's end", () => {
    openLadder();
    grant(A.instanceId, "terminal");
    grant(B.instanceId, "terminal");
    const s = server();
    expect(open(s, A, "t-1")).toEqual({ status: "accepted" });
    const term = spawned[0]!;
    term.emit(Buffer.from("prompt$ "));
    expect(clientEvents).toEqual([{ channel: "fleet:memberTerminalData", args: ["t-1", Buffer.from("prompt$ ")] }]);

    s.terminalWrite("inst-b", "t-1", "rm -rf ~\r"); // another dispatcher's keystrokes are dropped
    s.terminalWrite("inst-a", "t-1", "ls\r");
    expect(term.writes).toEqual(["ls\r"]);

    s.terminalEnd({ requester: B, terminalId: "t-1" }); // not B's to end
    expect(term.killed).toBe(false);
    s.terminalEnd({ requester: A, terminalId: "t-1" });
    expect(term.killed).toBe(true);
    term.exit(0);
    expect(clientEvents.at(-1)).toEqual({ channel: "fleet:memberTerminalExit", args: ["t-1", 0] });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "terminal", detail: "t-1 ended (closed)", exitCode: 0 });
    expect(s.terminalRenew({ requester: A, terminalIds: ["t-1"] })).toEqual({ alive: [] });
  });

  it("ends a shell whose lease lapses unrenewed and keeps a renewed one", () => {
    vi.useFakeTimers();
    try {
      openLadder();
      grant(A.instanceId, "terminal");
      const s = server();
      open(s, A, "t-kept");
      open(s, A, "t-lapsed");
      vi.advanceTimersByTime(FLEET_TERMINAL_LEASE_MS - 1_000);
      expect(s.terminalRenew({ requester: A, terminalIds: ["t-kept"] })).toEqual({ alive: ["t-kept"] });
      vi.advanceTimersByTime(2_000);
      expect(spawned.map((t) => [t.id, t.killed])).toEqual([
        ["t-kept", false],
        ["t-lapsed", true],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // An interactive zsh ignores node-pty's hangup and SIGTERM, so a close that
  // only asked politely would leave the shell running on the member forever.
  it("forces a shell that ignores the hangup and stops forcing once it exits", () => {
    vi.useFakeTimers();
    try {
      openLadder();
      grant(A.instanceId, "terminal");
      const s = server();
      open(s, A, "t-stubborn");
      open(s, A, "t-polite");
      const [stubborn, polite] = spawned;
      s.terminalEnd({ requester: A, terminalId: "t-stubborn" });
      s.terminalEnd({ requester: A, terminalId: "t-polite" });
      polite!.exit(0); // the hangup was enough
      vi.advanceTimersByTime(5_000);
      expect(stubborn!.signals).toEqual(["default", "SIGKILL"]);
      expect(polite!.signals).toEqual(["default"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

posix("FleetServer.exec", () => {
  it("refuses a revoked peer without spawning and audits the refusal", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const spawnFn = vi.fn();
    const s = server(undefined, undefined, { spawnFn }, peers);
    const outcome = await withRemoteAuth(peerAuth, () => s.exec({ requester: A, command: "echo hi", cwd: null, timeoutMs: null }));
    expect(outcome).toEqual({ status: "refused", reason: "peer credential revoked" });
    expect(spawnFn).not.toHaveBeenCalled();
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "exec", rung: "full", accepted: false, detail: "echo hi", dispatcherId: "inst-a" }),
    ]);
  });

  it("runs for an authenticated peer and records the terminal rung", async () => {
    const s = server();
    const outcome = await s.exec({ requester: A, command: "echo hi; exit 3", cwd: base, timeoutMs: null });
    expect(outcome).toMatchObject({ status: "accepted", exitCode: 3, stdout: "hi\n", truncated: false, timedOut: false });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "exec", rung: "terminal", accepted: true, exitCode: 3 });
    const log = fs.readFileSync(path.join(base, "logs", "fleet-audit.log"), "utf8");
    expect(log).toContain('"action":"exec"');
  });

  it("caps the audit ring at 200, newest last", async () => {
    const s = server();
    for (let i = 0; i < 250; i += 1) await s.exec({ requester: A, command: `cmd ${i}`, cwd: null, timeoutMs: null });
    const entries = s.auditEntries();
    expect(entries).toHaveLength(200);
    expect(entries[0]!.detail).toBe("cmd 50");
    expect(entries.at(-1)!.detail).toBe("cmd 249");
  });
});

posix("runFleetCommand", () => {
  it("keeps the owner's agent variables out of a real Fleet shell", async () => {
    vi.stubEnv("OMP_UI_AGENT_KEY_TEST", "private");
    vi.stubEnv("OMP_UI_AGENT_PEERS", "private");
    try {
      const outcome = await runFleetCommand({
        command: 'test -z "${OMP_UI_AGENT_KEY_TEST+x}${OMP_UI_AGENT_PEERS+x}"', cwd: null, timeoutMs: null,
      });
      expect(outcome).toMatchObject({ status: "accepted", exitCode: 0 });
      expect(process.env.OMP_UI_AGENT_PEERS).toBe("private");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("captures stdout, stderr, and the exit code", async () => {
    const outcome = await runFleetCommand({ command: "echo out; echo err >&2; exit 7", cwd: null, timeoutMs: null });
    expect(outcome).toEqual({ status: "accepted", exitCode: 7, stdout: "out\n", stderr: "err\n", truncated: false, timedOut: false });
  });

  it("refuses a missing cwd before spawning", async () => {
    const spawnFn = vi.fn();
    const outcome = await runFleetCommand({ command: "true", cwd: path.join(base, "nope"), timeoutMs: null }, { spawnFn });
    expect(outcome).toEqual({ status: "refused", reason: expect.stringContaining("is not a directory") });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("caps each stream by bytes, multibyte output included", async () => {
    // 3-byte "€" repeated past the cap: the cut lands mid-character at worst.
    const outcome = await runFleetCommand({ command: `yes € | head -c ${FLEET_EXEC_OUTPUT_MAX * 2}`, cwd: null, timeoutMs: null });
    expect(outcome.status).toBe("accepted");
    if (outcome.status !== "accepted") return;
    expect(outcome.truncated).toBe(true);
    // Decoding may expand one split tail into U+FFFD (3 bytes) — never more.
    expect(Buffer.byteLength(outcome.stdout)).toBeLessThanOrEqual(FLEET_EXEC_OUTPUT_MAX + 2);
    expect(outcome.stdout.length).toBeGreaterThan(0);
  });

  it("kills the whole process tree on timeout and keeps partial output", async () => {
    const pidFile = path.join(base, "child.pid");
    // A grandchild sleeper: only a group kill reaches it.
    const outcome = await runFleetCommand({
      command: `echo started; sleep 30 & echo $! > ${pidFile}; wait`,
      cwd: null,
      timeoutMs: 300,
    });
    expect(outcome).toMatchObject({ status: "accepted", timedOut: true, stdout: "started\n" });
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 2_000 });
  });

  it("clamps a timeout below the floor up to 100 ms", async () => {
    const started = Date.now();
    const outcome = await runFleetCommand({ command: "sleep 5", cwd: null, timeoutMs: 1 });
    expect(outcome).toMatchObject({ status: "accepted", timedOut: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
  });
});

describe("FleetServer.grantRaise compat stub", () => {
  it("returns terminal for an authenticated non-revoked peer and refuses a revoked peer", () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const s = server(undefined, undefined, undefined, peers);
    expect(withRemoteAuth(peerAuth, () => s.grantRaise({ requester: A, targetRung: "manage", credential: "" }))).toEqual({
      ok: true,
      rung: "terminal",
    });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "grant-raise", accepted: true });

    peers.revoke(peer.peerId);
    expect(withRemoteAuth(peerAuth, () => s.grantRaise({ requester: A, targetRung: "manage", credential: "" }))).toEqual({
      ok: false,
      reason: "peer credential revoked",
    });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "grant-raise", accepted: false });
  });
});

describe("FleetServer.projectManage", () => {
  const execGit = vi.fn(async () => ({ stdout: Buffer.from("") }));

  beforeEach(() => {
    execGit.mockClear();
    registry.setSetting("fleetExecCeiling", "manage");
    grant(A.instanceId, "manage");
  });

  it("refuses below rung 3 without touching git", async () => {
    grant(A.instanceId, "dispatch");
    const outcome = await server(execGit).projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/repo.git" });
    expect(outcome.status).toBe("refused");
    expect(execGit).not.toHaveBeenCalled();
  });

  it("refuses when no roots are declared", async () => {
    const outcome = await server(execGit).projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/repo.git" });
    expect(outcome).toEqual({ status: "refused", reason: "no project roots are declared on this machine" });
  });

  it.each([
    ["http://github.com/acme/repo.git", "https URLs only"],
    ["ssh://git@github.com/acme/repo.git", "https URLs only"],
    ["https://user:pw@github.com/acme/repo.git", "must not carry credentials"],
    ["https://github.com/", "no usable repository name"],
    ["not a url", "valid URL"],
  ])("refuses clone of %s before git runs", async (repositoryUrl, reason) => {
    registry.setSetting("fleetProjectRoots", [base]);
    const outcome = await server(execGit).projectManage({ requester: A, verb: "clone", repositoryUrl });
    expect(outcome).toEqual({ status: "refused", reason: expect.stringContaining(reason) });
    expect(execGit).not.toHaveBeenCalled();
  });

  it("clones into the first free root under a sanitized name and registers it", async () => {
    const rootA = path.join(base, "a");
    const rootB = path.join(base, "b");
    fs.mkdirSync(path.join(rootA, "re24po"), { recursive: true }); // collision in the first root
    fs.mkdirSync(rootB);
    registry.setSetting("fleetProjectRoots", [rootA, rootB]);
    const outcome = await server(execGit).projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/re%24po.git" });
    expect(outcome).toMatchObject({ status: "accepted", path: path.join(rootB, "re24po") });
    expect(execGit).toHaveBeenCalledWith("git", ["clone", "--filter=blob:none", "--", "https://github.com/acme/re%24po.git", path.join(rootB, "re24po")], expect.objectContaining({ cwd: rootB }));
    expect(registry.projects.map((p) => p.path)).toContain(path.join(rootB, "re24po"));
  });

  it("returns the full stderr, not the first line, when the clone fails", async () => {
    registry.setSetting("fleetProjectRoots", [base]);
    const failing = vi.fn(async () => {
      throw new Error("fatal: transport failed\nerror: RPC failed");
    });
    const outcome = await server(failing).projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/repo" });
    expect(outcome).toEqual({
      status: "refused",
      reason: "git clone failed: fatal: transport failed\nerror: RPC failed",
    });
  });

  it("maps a git timeout to the long-running-setup hint", async () => {
    registry.setSetting("fleetProjectRoots", [base]);
    const failing = vi.fn(async () => {
      throw new Error("Command failed: timed out");
    });
    const outcome = await server(failing).projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/repo" });
    expect(outcome).toEqual({ status: "refused", reason: "clone timed out — use fleet.exec for long-running setup" });
  });

  it("registers existing directories (git or plain) under a declared root and refuses files or escapes", async () => {
    const root = path.join(base, "root");
    const checkout = path.join(root, "app");
    const plain = path.join(root, "plain");
    const file = path.join(root, "readme.txt");
    fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
    fs.mkdirSync(plain);
    fs.writeFileSync(file, "not a directory\n");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-outside-"));
    fs.mkdirSync(path.join(outside, ".git"));
    registry.setSetting("fleetProjectRoots", [root]);
    try {
      const s = server(execGit);
      expect(await s.projectManage({ requester: A, verb: "register", path: file })).toEqual({
        status: "refused",
        reason: expect.stringContaining("is not a directory"),
      });
      expect(await s.projectManage({ requester: A, verb: "register", path: outside })).toEqual({
        status: "refused",
        reason: expect.stringContaining("not under a declared project root"),
      });
      // A symlink inside the root pointing outside it resolves out of bounds.
      fs.symlinkSync(outside, path.join(root, "escape"));
      expect((await s.projectManage({ requester: A, verb: "register", path: path.join(root, "escape") })).status).toBe("refused");
      // A plain directory under the root registers without invoking git.
      expect(await s.projectManage({ requester: A, verb: "register", path: plain })).toEqual({
        status: "accepted",
        path: fs.realpathSync(plain),
        headCommit: null,
      });
      expect(execGit).not.toHaveBeenCalled();
      expect(await s.projectManage({ requester: A, verb: "register", path: checkout })).toMatchObject({ status: "accepted", path: fs.realpathSync(checkout) });
      expect(execGit).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses register when the shared add path rejects, after the checks pass", async () => {
    const root = path.join(base, "root");
    const checkout = path.join(root, "app");
    fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
    registry.setSetting("fleetProjectRoots", [root]);
    const rejecting = async (): Promise<void> => {
      throw new Error("omp-ui's chats folder can't be registered as a project");
    };
    const s = server(execGit, rejecting);
    expect(await s.projectManage({ requester: A, verb: "register", path: checkout })).toEqual({
      status: "refused",
      reason: "registration failed: omp-ui's chats folder can't be registered as a project",
    });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "manage", accepted: false });
  });

  it("rejects a declared project root symlink that resolves to the filesystem root", async () => {
    const fsRoot = path.parse(base).root;
    const symlinkRoot = path.join(base, "root-link");
    const checkout = path.join(base, "app");
    fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
    fs.symlinkSync(fsRoot, symlinkRoot);
    registry.setSetting("fleetProjectRoots", [symlinkRoot]);
    const s = server(execGit);
    expect(await s.projectManage({ requester: A, verb: "register", path: checkout })).toEqual({
      status: "refused",
      reason: expect.stringContaining("not under a declared project root"),
    });
    expect(await s.projectManage({ requester: A, verb: "clone", repositoryUrl: "https://github.com/acme/repo.git" })).toMatchObject({
      status: "refused",
    });
    expect(execGit).not.toHaveBeenCalled();
  });
});

posix("FleetServer.projectFiles (Project copy, issue #992)", () => {
  const b64 = (text: string): string => Buffer.from(text).toString("base64");
  let root: string;
  let checkout: string;

  beforeEach(() => {
    registry.setSetting("fleetExecCeiling", "manage");
    grant(A.instanceId, "manage");
    root = path.join(base, "root");
    checkout = path.join(root, "app");
    fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
    registry.setSetting("fleetProjectRoots", [root]);
    registry.addProject(checkout);
  });

  it("refuses a revoked peer without writing", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const outcome = await withRemoteAuth(peerAuth, () =>
      server(undefined, undefined, undefined, peers).projectFiles({
        requester: A,
        path: checkout,
        files: [{ path: ".env", data: b64("A=1"), executable: false }],
      }),
    );
    expect(outcome).toEqual({ status: "refused", reason: "peer credential revoked" });
    expect(fs.existsSync(path.join(checkout, ".env"))).toBe(false);
  });

  it("refuses a checkout that is not a registered project under a declared root", async () => {
    const stray = path.join(root, "stray");
    fs.mkdirSync(stray);
    expect(await server().projectFiles({ requester: A, path: stray, files: [{ path: ".env", data: b64("A=1"), executable: false }] })).toEqual({
      status: "refused",
      reason: expect.stringContaining("not a registered project"),
    });
  });

  it("writes new files owner-only, never overwrites, and never follows a folder out of the checkout", async () => {
    fs.writeFileSync(path.join(checkout, "tracked.txt"), "keep");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-copy-outside-"));
    fs.symlinkSync(outside, path.join(checkout, "link"));
    try {
      const outcome = await server().projectFiles({
        requester: A,
        path: checkout,
        files: [
          { path: "config/local.json", data: b64("{}"), executable: false },
          { path: "bin/run.sh", data: b64("#!/bin/sh"), executable: true },
          { path: "tracked.txt", data: b64("clobber"), executable: false },
          { path: "link/escape.txt", data: b64("x"), executable: false },
        ],
      });
      expect(outcome).toEqual({
        status: "accepted",
        written: ["config/local.json", "bin/run.sh"],
        failed: [
          { path: "tracked.txt", reason: "already exists in the new checkout" },
          { path: "link/escape.txt", reason: "its folder resolves outside the checkout" },
        ],
      });
      expect(fs.readFileSync(path.join(checkout, "tracked.txt"), "utf8")).toBe("keep");
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(fs.statSync(path.join(checkout, "config/local.json")).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(checkout, "bin/run.sh")).mode & 0o777).toBe(0o700);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses projectFiles when the only declared root is a symlink to the filesystem root", async () => {
    const fsRoot = path.parse(base).root;
    const symlinkRoot = path.join(base, "root-link");
    fs.symlinkSync(fsRoot, symlinkRoot);
    registry.setSetting("fleetProjectRoots", [symlinkRoot]);
    const outcome = await server().projectFiles({
      requester: A,
      path: checkout,
      files: [{ path: ".env", data: b64("A=1"), executable: false }],
    });
    expect(outcome).toEqual({
      status: "refused",
      reason: expect.stringContaining("not under a declared project root"),
    });
    expect(fs.existsSync(path.join(checkout, ".env"))).toBe(false);
  });
});

function openFull(instanceId: string): void {
  registry.setSetting("fleetExecCeiling", "full");
  grant(instanceId, "full");
}

posix("FleetServer detached exec (issue #905)", () => {
  it("refuses a revoked peer without starting detached exec", () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const s = server(undefined, undefined, undefined, peers);
    expect(withRemoteAuth(peerAuth, () => s.execDetach({ requester: A, command: "sleep 1", cwd: null, timeoutMs: null }))).toEqual({
      status: "refused",
      reason: "peer credential revoked",
    });
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "exec-detached", rung: "full", accepted: false, detail: "sleep 1" }),
    ]);
  });

  it("starts, audits the start and the finish, and never audits a poll", async () => {
    openFull(A.instanceId);
    const s = server();
    const start = s.execDetach({ requester: A, command: "echo hi; exit 2", cwd: base, timeoutMs: null });
    if (start.status !== "accepted") throw new Error(start.reason);
    const id8 = start.execId.slice(0, 8);
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "exec-detached", rung: "terminal", accepted: true, detail: `${id8} echo hi; exit 2`, exitCode: null }),
    ]);
    const outcome = await s.execPoll({ requester: A, execId: start.execId, waitMs: 5_000, cancel: false });
    expect(outcome).toMatchObject({ status: "accepted", state: "exited", exitCode: 2, stdout: "hi\n" });
    await s.execPoll({ requester: A, execId: start.execId, waitMs: 0, cancel: false });
    expect(s.auditEntries().map((e) => [e.action, e.detail, e.exitCode])).toEqual([
      ["exec-detached", `${id8} echo hi; exit 2`, null],
      ["exec-detached", `${id8} exited`, 2],
    ]);
    const log = fs.readFileSync(path.join(base, "logs", "fleet-audit.log"), "utf8");
    expect(log).toContain('"action":"exec-detached"');
  });

});

describe("FleetServer.providerKeys (issue #905)", () => {
  const OPENAI = "sk-openai-secret-value-0001";
  const ANTHROPIC = "sk-ant-secret-value-0002";
  const keys = [
    { envName: "OPENAI_API_KEY", value: OPENAI },
    { envName: "ANTHROPIC_API_KEY", value: ANTHROPIC },
  ];

  function expectNoValueLogged(s: FleetServer): void {
    const log = fs.readFileSync(path.join(base, "logs", "fleet-audit.log"), "utf8");
    for (const text of [log, JSON.stringify(s.auditEntries())]) {
      expect(text).not.toContain(OPENAI);
      expect(text).not.toContain(ANTHROPIC);
    }
  }

  it("refuses a revoked peer without installing and audits names only", () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const install = vi.fn();
    installProviderKey = install;
    const s = server(undefined, undefined, undefined, peers);
    expect(withRemoteAuth(peerAuth, () => s.providerKeys({ requester: A, keys }))).toEqual({
      status: "refused",
      reason: "peer credential revoked",
    });
    expect(install).not.toHaveBeenCalled();
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "keys", rung: "full", accepted: false, detail: "OPENAI_API_KEY, ANTHROPIC_API_KEY" }),
    ]);
    expectNoValueLogged(s);
  });

  it("answers accepted with the failures when some installs throw, and never logs a value", () => {
    openFull(A.instanceId);
    const stored = new Map<string, string>();
    installProviderKey = (envName, value) => {
      if (envName === "ANTHROPIC_API_KEY") throw new Error("no OS credential store on this machine");
      stored.set(envName, value);
    };
    const s = server();
    expect(s.providerKeys({ requester: A, keys })).toEqual({
      status: "accepted",
      installed: ["OPENAI_API_KEY"],
      failed: [{ envName: "ANTHROPIC_API_KEY", reason: "no OS credential store on this machine" }],
    });
    expect(stored.get("OPENAI_API_KEY")).toBe(OPENAI);
    expect(s.auditEntries().at(-1)).toMatchObject({
      action: "keys",
      rung: "terminal",
      accepted: false,
      detail: "installed OPENAI_API_KEY; failed ANTHROPIC_API_KEY",
    });
    expectNoValueLogged(s);
  });
});

const B: FleetRequester = { instanceId: "inst-b", label: "lab", kind: "agent", sourceTabId: null };

function updateReq(over: Partial<Omit<FleetUpdateMemberRequest, "requester">> & { requester?: FleetRequester } = {}): FleetUpdateMemberRequest {
  return { requester: A, target: "omp", action: "check", version: null, allowLiveSessions: false, ...over };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

describe("FleetServer.updateMember (fleet remote version update)", () => {
  it("refuses a revoked peer and audits the verb", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const s = server(undefined, undefined, undefined, peers);
    expect(await withRemoteAuth(peerAuth, () => s.updateMember(updateReq()))).toEqual({
      status: "refused",
      reason: "peer credential revoked",
    });
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "update", dispatcherId: "inst-a", rung: "full", accepted: false, detail: "omp check" }),
    ]);
    expect(updateStubs.checkOmpUpdate).not.toHaveBeenCalled();
  });

  it("answers omp/check from this machine's install facts and audits versions only", async () => {
    openFull(A.instanceId);
    ompInstallPath = "/opt/omp/bin/omp";
    updateStubs.checkOmpUpdate.mockResolvedValue({
      installPath: "/opt/omp/bin/omp",
      installedVersion: "18.12.0",
      latestVersion: "18.13.1",
      updateAvailable: true,
      belowMinimum: false,
      error: null,
    });
    pinned = true;
    const s = server();
    expect(await s.updateMember(updateReq())).toEqual({
      status: "accepted",
      check: {
        target: "omp",
        installedVersion: "18.12.0",
        installPath: "/opt/omp/bin/omp",
        latestVersion: "18.13.1",
        updateAvailable: true,
        belowMinimum: false,
        pinned: true,
      },
    });
    expect(updateStubs.checkOmpUpdate).toHaveBeenCalledWith({ installPath: "/opt/omp/bin/omp" });
    const entry = s.auditEntries().at(-1)!;
    expect(entry).toMatchObject({ action: "update", accepted: true, detail: "omp check 18.12.0→18.13.1" });
    expect(JSON.stringify(s.auditEntries())).not.toContain("/opt/omp");
  });

  it("refuses omp/stage on a pinned machine without naming any path", async () => {
    openFull(A.instanceId);
    ompInstallPath = "/home/dev/secretpin/omp";
    pinned = true;
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage" }));
    expect(ack).toEqual({
      status: "refused",
      reason: "omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin",
    });
    const text = JSON.stringify(ack) + JSON.stringify(s.auditEntries());
    expect(text).not.toContain("secretpin");
    expect(updateStubs.downloadOmp).not.toHaveBeenCalled();
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "update", accepted: false, detail: "omp stage" });
  });

  it("refuses omp/stage when no release is available", async () => {
    openFull(A.instanceId);
    updateStubs.fetchLatestOmpVersion.mockResolvedValue(null);
    const s = server();
    expect(await s.updateMember(updateReq({ action: "stage" }))).toEqual({
      status: "refused",
      reason: "no omp release is available for this machine",
    });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "update", accepted: false, detail: "omp stage" });
  });

  it("starts an omp/stage job, reports progress, and applies the binary on success", async () => {
    openFull(A.instanceId);
    updateStubs.fetchLatestOmpVersion.mockResolvedValue("18.13.1");
    updateStubs.readInstalledOmpVersion.mockResolvedValue("18.12.0");
    const dl = deferred<void>();
    let onProgress: ((percent: number | null) => void) | null = null;
    updateStubs.downloadOmp.mockImplementation((opts: { onProgress?: (p: number | null) => void }) => {
      onProgress = opts.onProgress ?? null;
      return dl.promise;
    });
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    expect(s.auditEntries().at(-1)).toMatchObject({
      action: "update",
      rung: "terminal",
      accepted: true,
      detail: `omp → 18.13.1 (job ${ack.jobId.slice(0, 8)})`,
    });
    expect(updateStubs.downloadOmp).toHaveBeenCalledWith(
      expect.objectContaining({ version: "18.13.1", targetPath: "/managed/omp", shouldCommit: expect.any(Function) }),
    );
    onProgress!(null);
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 0 })).toMatchObject({
      status: "accepted",
      state: "running",
      progress: { percent: null, phase: "downloading" },
    });
    onProgress!(42);
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 0 })).toMatchObject({
      state: "running",
      progress: { percent: 42, phase: "downloading" },
    });
    dl.resolve();
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 5_000 })).toMatchObject({
      status: "accepted",
      state: "succeeded",
      detail: "omp 18.12.0 → 18.13.1 at /managed/omp",
    });
    expect(onOmpApplied).toHaveBeenCalledWith("18.13.1");
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "update", accepted: true, detail: `omp succeeded: omp 18.12.0 → 18.13.1 at /managed/omp` });
  });

  it("installs an explicitly requested omp version without consulting npm", async () => {
    openFull(A.instanceId);
    updateStubs.downloadOmp.mockResolvedValue(undefined);
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage", version: "18.13.1" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    expect(updateStubs.fetchLatestOmpVersion).not.toHaveBeenCalled();
    expect(updateStubs.downloadOmp).toHaveBeenCalledWith(expect.objectContaining({ version: "18.13.1" }));
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 5_000 })).toMatchObject({ state: "succeeded" });
    expect(onOmpApplied).toHaveBeenCalledWith("18.13.1");
  });

  it.each(["foreign", "invalid", "unreadable"] as const)(
    "reports the installed binary and refreshes it despite a %s manifest",
    async (manifestKind) => {
      openFull(A.instanceId);
      const targetPath = path.join(base, "bin", "omp");
      const manifestPath = path.join(base, "manager.json");
      const manifest = manifestKind === "foreign" ? '{"manager":"other"}\n' : "{broken";
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, "previous binary");
      if (manifestKind === "unreadable") {
        fs.mkdirSync(manifestPath);
        fs.writeFileSync(path.join(manifestPath, "keep"), "untouched");
      } else {
        fs.writeFileSync(manifestPath, manifest);
      }
      updateStubs.managedOmpPath.mockReturnValue(targetPath);
      updateStubs.readInstalledOmpVersion.mockResolvedValue("18.12.0");
      updateStubs.downloadOmp.mockImplementation(async (opts: { targetPath: string; shouldCommit?: () => void }) => {
        opts.shouldCommit?.();
        fs.writeFileSync(opts.targetPath, "updated binary");
      });
      const s = server();
      const ack = await s.updateMember(updateReq({ action: "stage", version: "18.13.1" }));
      if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
      const poll = await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 5_000 });
      expect(poll).toMatchObject({
        status: "accepted",
        state: "succeeded",
        detail: expect.stringContaining(`omp 18.12.0 → 18.13.1 at ${targetPath}; warning: could not write manager.json: `),
      });
      if (poll.status !== "accepted") throw new Error(JSON.stringify(poll));
      if (manifestKind === "foreign") expect(poll.detail).toContain("ownership conflict");
      expect(fs.readFileSync(targetPath, "utf8")).toBe("updated binary");
      expect(onOmpApplied).toHaveBeenCalledExactlyOnceWith("18.13.1");
      if (manifestKind === "unreadable") {
        expect(fs.readdirSync(manifestPath)).toEqual(["keep"]);
        expect(fs.readFileSync(path.join(manifestPath, "keep"), "utf8")).toBe("untouched");
      } else {
        expect(fs.readFileSync(manifestPath, "utf8")).toBe(manifest);
      }
    },
  );

  it("still fails an omp download without refreshing the installed binary", async () => {
    openFull(A.instanceId);
    updateStubs.downloadOmp.mockRejectedValue(new Error("download rejected"));
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage", version: "18.13.1" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 5_000 })).toMatchObject({
      status: "accepted",
      state: "failed",
      detail: "download rejected",
    });
    expect(onOmpApplied).not.toHaveBeenCalled();
  });

  it("answers app/check from the updater state without any network call", async () => {
    openFull(A.instanceId);
    appState = appStateOf({ status: "downloaded", latestVersion: "0.32.0", installOnQuit: true, format: "rpm" });
    liveSessions = 2;
    const s = server();
    expect(await s.updateMember(updateReq({ target: "app" }))).toEqual({
      status: "accepted",
      check: {
        target: "app",
        currentVersion: "0.31.0",
        latestVersion: "0.32.0",
        format: "rpm",
        staged: true,
        installOnQuit: true,
        liveSessions: 2,
      },
    });
    expect(updateStubs.checkOmpUpdate).not.toHaveBeenCalled();
    // The cheap verb stays cheap: an accepted app check writes no audit line.
    expect(s.auditEntries()).toEqual([]);
  });

  it("refuses app/stage when the updater is off or the format needs its package manager", async () => {
    openFull(A.instanceId);
    const s = server();
    appState = appStateOf({ status: "disabled" });
    expect(await s.updateMember(updateReq({ target: "app", action: "stage" }))).toEqual({
      status: "refused",
      reason: "omp-ui auto-update is off in this install (Settings → Updates)",
    });
    appState = appStateOf({ status: "available", latestVersion: "0.32.0", format: "deb" });
    expect(await s.updateMember(updateReq({ target: "app", action: "stage" }))).toEqual({
      status: "refused",
      reason: "this machine installs omp-ui as a deb package; update it with its package manager",
    });
    appState = appStateOf({ status: "available", format: "unknown" });
    expect(await s.updateMember(updateReq({ target: "app", action: "stage" }))).toEqual({
      status: "refused",
      reason: "omp-ui does not know how this machine's omp-ui was installed; update it manually",
    });
    expect(stageAppUpdate).not.toHaveBeenCalled();
    expect(s.auditEntries().map((e) => [e.action, e.accepted, e.detail])).toEqual([
      ["update", false, "app stage"],
      ["update", false, "app stage"],
      ["update", false, "app stage"],
    ]);
  });

  it("stages an app update and fails the job on a stale check instead of pretending", async () => {
    openFull(A.instanceId);
    appState = appStateOf({ status: "available", latestVersion: "0.32.0" });
    const st = deferred<"staged">();
    stageAppUpdate.mockReturnValue(st.promise);
    const s = server();
    const ack = await s.updateMember(updateReq({ target: "app", action: "stage" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 0 })).toMatchObject({
      status: "accepted",
      state: "running",
      progress: { percent: null, phase: "staging" },
    });
    st.resolve("staged");
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 5_000 })).toMatchObject({
      state: "succeeded",
      detail: "app staged 0.32.0",
    });
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "update", accepted: true, detail: "app succeeded: app staged 0.32.0" });
    expect(onOmpApplied).not.toHaveBeenCalled();

    stageAppUpdate = vi.fn(async () => "up-to-date" as const);
    const stale = await s.updateMember(updateReq({ target: "app", action: "stage" }));
    if (stale.status !== "accepted" || !("jobId" in stale)) throw new Error(JSON.stringify(stale));
    expect(await s.updatePoll({ requester: A, jobId: stale.jobId, waitMs: 5_000 })).toMatchObject({
      state: "failed",
      detail: "no omp-ui release is available for this machine's train",
    });

    stageAppUpdate = vi.fn(async () => "unavailable" as const);
    const off = await s.updateMember(updateReq({ target: "app", action: "stage" }));
    if (off.status !== "accepted" || !("jobId" in off)) throw new Error(JSON.stringify(off));
    expect(await s.updatePoll({ requester: A, jobId: off.jobId, waitMs: 5_000 })).toMatchObject({
      state: "failed",
      detail: "omp-ui auto-update is off in this install (Settings → Updates)",
    });

    stageAppUpdate = vi.fn(async () => "failed" as const);
    const bad = await s.updateMember(updateReq({ target: "app", action: "stage" }));
    if (bad.status !== "accepted" || !("jobId" in bad)) throw new Error(JSON.stringify(bad));
    expect(await s.updatePoll({ requester: A, jobId: bad.jobId, waitMs: 5_000 })).toMatchObject({
      state: "failed",
      detail: "the omp-ui update could not be staged on this machine",
    });
  });

  it("refuses app/apply on live sessions, nothing staged, and a declined arm — then arms on-quit", async () => {
    openFull(A.instanceId);
    const s = server();
    liveSessions = 3;
    appState = appStateOf({ status: "downloaded", latestVersion: "0.32.0" });
    expect(await s.updateMember(updateReq({ target: "app", action: "apply" }))).toEqual({
      status: "refused",
      reason: "3 live session(s) run on this machine; stop them or choose Install when I quit",
    });
    liveSessions = 0;
    appState = appStateOf({ status: "available", latestVersion: "0.32.0" });
    expect(await s.updateMember(updateReq({ target: "app", action: "apply" }))).toEqual({
      status: "refused",
      reason: "no omp-ui update is staged on this machine",
    });
    appState = appStateOf({ status: "downloaded", latestVersion: "0.32.0" });
    armAppUpdateOnQuit = vi.fn(() => false);
    expect(await s.updateMember(updateReq({ target: "app", action: "apply" }))).toEqual({
      status: "refused",
      reason: "this machine's updater declined to arm the install",
    });
    liveSessions = 1;
    armAppUpdateOnQuit = vi.fn(() => true);
    const ack = await s.updateMember(updateReq({ target: "app", action: "apply", allowLiveSessions: true }));
    expect(ack).toEqual({ status: "accepted", detail: "arm-on-quit" });
    expect(s.auditEntries().map((e) => [e.action, e.accepted, e.detail])).toEqual([
      ["update", false, "app apply"],
      ["update", false, "app apply"],
      ["update", false, "app apply"],
      ["update", true, "app apply arm-on-quit"],
    ]);
  });

  it("polls a job only for its starter, records first sight, and never audits a poll", async () => {
    openFull(A.instanceId);
    openFull(B.instanceId);
    updateStubs.downloadOmp.mockResolvedValue(undefined);
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage", version: "18.13.1" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    expect(await s.updatePoll({ requester: B, jobId: ack.jobId, waitMs: 0 })).toEqual({
      status: "refused",
      reason: `no Fleet update job ${ack.jobId} from lab on this machine`,
    });
    const unknown = { instanceId: "inst-c", label: "stranger", kind: "agent" as const, sourceTabId: null };
    expect(await s.updatePoll({ requester: unknown, jobId: ack.jobId, waitMs: 0 })).toMatchObject({ status: "refused" });
    expect(registry.getSetting("fleetGrants")["inst-c"]).toMatchObject({ label: "stranger" });
    expect(registry.getSetting("fleetGrants")["inst-c"].rung).toBeUndefined();
    const before = s.auditEntries().length;
    await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 100 });
    await s.updatePoll({ requester: B, jobId: ack.jobId, waitMs: 0 });
    expect(s.auditEntries().length).toBe(before);
  });

  it("revokes a running maintenance job when the peer is revoked, and never applies late", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const dl = deferred<void>();
    updateStubs.downloadOmp.mockReturnValue(dl.promise);
    const s = server(undefined, undefined, undefined, peers);
    const ack = await withRemoteAuth(peerAuth, () => s.updateMember(updateReq({ action: "stage", version: "18.13.1" })));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    peers.revoke(peer.peerId);
    s.enforceLadder();
    expect(await s.updatePoll({ requester: A, jobId: ack.jobId, waitMs: 0 })).toMatchObject({ state: "revoked" });
    dl.resolve();
    await Promise.resolve();
    expect(onOmpApplied).not.toHaveBeenCalled();
    expect(s.auditEntries().at(-1)).toMatchObject({ action: "update", accepted: true, detail: "omp revoked: revoked by this machine's owner" });
  });

  it("dispose revokes a running job without calling onOmpApplied and never installs at shutdown", async () => {
    openFull(A.instanceId);
    const dl = deferred<void>();
    updateStubs.downloadOmp.mockReturnValue(dl.promise);
    const s = server();
    const ack = await s.updateMember(updateReq({ action: "stage", version: "18.13.1" }));
    if (ack.status !== "accepted" || !("jobId" in ack)) throw new Error(JSON.stringify(ack));
    s.dispose();
    dl.resolve();
    await Promise.resolve();
    expect(onOmpApplied).not.toHaveBeenCalled();
    expect(s.auditEntries().at(-1)).toMatchObject({
      action: "update",
      detail: "omp revoked: the machine quit before the update finished",
    });
  });
});

describe("FleetServer.send (issue #959)", () => {
  const SECRET = "please rebase onto main and rerun the suite";
  const sendReq = (requester: FleetRequester): FleetSendRequest => ({
    requester,
    dispatchId: "d1234567-89ab-cdef",
    message: SECRET,
    mode: "queue",
  });

  it("refuses a revoked peer, audits it, and never delivers", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
    peers.revoke(peer.peerId);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };
    const s = server(undefined, undefined, undefined, peers);
    expect(await withRemoteAuth(peerAuth, () => s.send(sendReq(A)))).toEqual({
      status: "refused",
      reason: "peer credential revoked",
    });
    expect(deliverSend).not.toHaveBeenCalled();
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "send", rung: "dispatch", accepted: false, detail: "d1234567", dispatcherId: "inst-a" }),
    ]);
  });

  it("delivers for an authenticated peer and audits without the message text", async () => {
    const s = server();
    const req = sendReq(A);
    expect(await s.send(req)).toEqual({ status: "delivered" });
    expect(deliverSend).toHaveBeenCalledWith(req);
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "send", rung: "terminal", accepted: true, detail: "d1234567 delivered" }),
    ]);
    const log = fs.readFileSync(path.join(base, "logs", "fleet-audit.log"), "utf8");
    for (const text of [log, JSON.stringify(s.auditEntries())]) expect(text).not.toContain(SECRET);
  });

  it("skips the ladder for the own instance and audits a refused delivery as not accepted", async () => {
    registry.setSetting("instanceId", "inst-own");
    grant("inst-own", "observe");
    deliverSend.mockResolvedValue({ status: "refused", reason: "the dispatched session runs in terminal mode" });
    const s = server();
    const own: FleetRequester = { ...A, instanceId: "inst-own" };
    expect(await s.send(sendReq(own))).toEqual({ status: "refused", reason: "the dispatched session runs in terminal mode" });
    expect(deliverSend).toHaveBeenCalledTimes(1);
    expect(s.auditEntries()).toEqual([
      expect.objectContaining({ action: "send", rung: "dispatch", accepted: false, detail: "d1234567 refused" }),
    ]);
  });
});

describe("FleetServer.stop / settle (issues #1164, #1165)", () => {
  it.each(["stop", "settle"] as const)(
    "%s refuses a revoked peer and delivers for an authenticated peer",
    async (verb) => {
      const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
      const { peer, token } = peers.createPeer({ instanceId: A.instanceId, label: "studio" });
      const peerAuth = {
        kind: "peer" as const,
        peerId: peer.peerId,
        instanceId: peer.instanceId,
        label: peer.label,
        credentialDigest: credentialDigest(token),
      };
      const deliver = verb === "stop" ? deliverStop : deliverSettle;
      const req: FleetSessionRequest = { requester: A, dispatchId: "d1234567-89ab-cdef" };
      const s = server(undefined, undefined, undefined, peers);
      expect(await withRemoteAuth(peerAuth, () => s[verb](req))).toEqual({ status: verb === "stop" ? "stopped" : "settled" });
      expect(deliver).toHaveBeenCalledWith(req);

      peers.revoke(peer.peerId);
      deliver.mockClear();
      expect(await withRemoteAuth(peerAuth, () => s[verb](req))).toEqual({
        status: "refused",
        reason: "peer credential revoked",
      });
      expect(deliver).not.toHaveBeenCalled();
      expect(s.auditEntries()).toEqual([
        expect.objectContaining({ action: verb, rung: "terminal", accepted: true, detail: `d1234567 ${verb === "stop" ? "stopped" : "settled"}` }),
        expect.objectContaining({ action: verb, rung: "dispatch", accepted: false, detail: "d1234567" }),
      ]);
    },
  );
});

describe("FleetServer per-peer auth (FleetPeerStore)", () => {
  it("authorizes an active peer at terminal, returns compat grantRung, and refuses mismatched requester.instanceId", () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({
      instanceId: A.instanceId,
      label: "studio-peer",
    });
    const s = server(undefined, undefined, undefined, peers);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };

    expect(withRemoteAuth(peerAuth, () => s.grantRung(A))).toEqual({
      rung: "terminal",
      ceiling: "terminal",
      execEnabled: true,
    });
    expect(withRemoteAuth(peerAuth, () => s.check(A, "manage"))).toEqual({ ok: true, rung: "terminal" });
    expect(withRemoteAuth(peerAuth, () => s.check(A, "full"))).toEqual({ ok: true, rung: "terminal" });
    expect(withRemoteAuth(peerAuth, () => s.check(A, "terminal"))).toEqual({ ok: true, rung: "terminal" });

    // Forged requester.instanceId is refused with "peer identity mismatch".
    const forged: FleetRequester = { ...A, instanceId: "inst-forged" };
    expect(withRemoteAuth(peerAuth, () => s.check(forged, "observe"))).toEqual({
      ok: false,
      reason: "peer identity mismatch",
    });
  });

  it("refuses a revoked peer on check() and kills its detached execs and terminals on enforceLadder()", async () => {
    const peers = new FleetPeerStore(path.join(base, "fleet-peers.json"));
    const { peer, token } = peers.createPeer({
      instanceId: A.instanceId,
      label: "studio-peer",
      rung: "terminal",
    });
    registry.setSetting("fleetExecCeiling", "terminal");
    const s = server(undefined, undefined, undefined, peers);
    const peerAuth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };

    const termOutcome = withRemoteAuth(peerAuth, () =>
      s.terminalOpen({ requester: A, terminalId: "term-peer-1", cols: 80, rows: 24 }),
    );
    expect(termOutcome.status).toBe("accepted");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.killed).toBe(false);

    let execId: string | null = null;
    if (process.platform !== "win32") {
      const start = withRemoteAuth(peerAuth, () =>
        s.execDetach({ requester: A, command: "sleep 30", cwd: null, timeoutMs: null }),
      );
      if (start.status !== "accepted") throw new Error(start.reason);
      execId = start.execId;
    }

    peers.revoke(peer.peerId);
    expect(withRemoteAuth(peerAuth, () => s.check(A, "observe"))).toEqual({
      ok: false,
      reason: "peer credential revoked",
    });

    s.enforceLadder();
    expect(spawned[0]!.killed).toBe(true);

    if (execId !== null) {
      expect(await s.execPoll({ requester: A, execId, waitMs: 5_000, cancel: false })).toMatchObject({
        status: "accepted",
        state: "revoked",
        exitCode: null,
      });
    }
  });
});

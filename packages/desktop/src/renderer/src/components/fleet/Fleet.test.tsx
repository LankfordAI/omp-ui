// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FleetHostReport,
  FleetMachine,
  FleetMaintenanceRecord,
  FleetPendingDispatch,
  FleetProvenance,
  FleetUpdateAck,
} from "@omp-ui/core/fleet";
import type { FleetPullBranchResult } from "@omp-ui/core/fleet-git-sync";
import type { BranchDiff, ProjectGroup, ProviderKeysSnapshot, ProviderKeyStatus, SessionSummary } from "@omp-ui/core/types";
import { backendState, remoteInstance } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const backendMock = {
  fleetMachines: vi.fn(async (): Promise<FleetMachine[]> => []),
  fleetAudit: vi.fn(async () => []),
  fleetDispatch: vi.fn(),
  fleetDismissPending: vi.fn(async () => {}),
  getBranchDiff: vi.fn(
    async (): Promise<BranchDiff> => ({
      branch: "main",
      repoRoot: "/p",
      diff: "",
      untracked: [],
      mergeBase: null,
      baseRef: null,
    }),
  ),
  fleetSessionSummary: vi.fn(async () => "# Summary\n\n## Where it landed\n\nDone."),
  remoteInstanceRequest: vi.fn(async (_instanceId: string, channel: string, _args: unknown[]): Promise<unknown> => {
    if (channel === "branch:diff") {
      return { branch: "main", repoRoot: "/remote/p", diff: "", untracked: [], mergeBase: null, baseRef: null } satisfies BranchDiff;
    }
    if (channel === "fleet:sessionSummary") {
      return "# Remote summary\n\n## Where it landed\n\nRemote done.";
    }
    return null;
  }),
  settleSession: vi.fn(async () => true),
  spawnSession: vi.fn(async () => ({ tabId: "spawned" })),
  fleetPullBranch: vi.fn(
    async (): Promise<FleetPullBranchResult> => ({
      ok: true,
      localBranch: "fleet/box-a/feat-x",
      localCheckout: "/p",
      headSha: "1".repeat(40),
      dirtyCount: 0,
      hasSubmodules: false,
      warning: null,
    }),
  ),
  readProviderKeys: vi.fn(
    async (): Promise<ProviderKeysSnapshot> => ({
      providers: [],
      encryptionAvailable: true,
      backend: "test",
      configFileProviders: [],
    }),
  ),
  fleetUpdateMachine: vi.fn(
    async (_machineKey: string, req: { target: "omp" | "app" }): Promise<FleetUpdateAck> =>
      req.target === "omp"
        ? {
            status: "accepted",
            check: {
              target: "omp",
              installedVersion: "18.9.0",
              installPath: "/opt/omp/bin/omp",
              latestVersion: "18.13.1",
              updateAvailable: true,
              belowMinimum: true,
              pinned: true,
            },
          }
        : {
            status: "accepted",
            check: {
              target: "app",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              format: "appimage",
              staged: true,
              installOnQuit: false,
              liveSessions: 2,
            },
          },
  ),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic imports: store.ts → ./backend reads window.ompBackend at module load.
const { useStore } = await import("../../store");
const { Fleet } = await import("./Fleet");
const { FleetUpdateDialog } = await import("./FleetUpdateDialog");

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function provenance(dispatchId: string, batchId: string | null, dispatchedAt: string): FleetProvenance {
  return {
    dispatchId,
    batchId,
    dispatchedAt,
    requestedBy: { instanceId: "inst-me", label: "desk", kind: "user", sourceTabId: null },
  };
}

function session(tabId: string, title: string, fleet: FleetProvenance | null): SessionSummary {
  return {
    tabId,
    sessionId: null,
    lineageDir: `lineage-${tabId}`,
    projectCwd: "/p",
    launchedAt: "t",
    mode: "rpc-ui",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet,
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
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: 1_000,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: title,
    cachedModified: "t",
    title,
    status: "complete",
    live: "dormant",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  };
}

function group(sessions: SessionSummary[], repositoryKey: string | null = null): ProjectGroup {
  return {
    project: {
      path: "/p",
      name: "P",
      addedAt: "t",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      repositoryKey,
      icon: null,
    },
    sessions,
  };
}

function pending(dispatchId: string, title: string): FleetPendingDispatch {
  return {
    dispatchId,
    batchId: null,
    machineKey: "inst-1",
    nickname: "box-a",
    projectCwd: "/remote/p",
    title,
    since: "2026-10-20T00:00:00.000Z",
    message: "remote connection lost",
  };
}

function report(patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    instanceId: "inst",
    label: "host",
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.25,
    totalMemoryBytes: 16,
    availableMemoryBytes: 8,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: 0,
    projects: [],
    user: null,
    projectRoots: null,
    os: null,
    packageManagers: null,
    // ADR-0066: a member predating remote updates reports every fact null.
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

function machine(patch: Partial<FleetMachine> & { key: string }): FleetMachine {
  return {
    nickname: null,
    status: "ready",
    error: null,
    preference: "normal",
    report: report(),
    receivedAt: 0,
    grantRung: null,
    grantCeiling: null,
    memberExecEnabled: null,
    address: null,
    sshReachable: null,
    maintenance: null,
    ...patch,
  };
}

function keyRow(patch: Partial<ProviderKeyStatus> & { activeEnv: string }): ProviderKeyStatus {
  return {
    id: patch.activeEnv.toLowerCase(),
    label: patch.activeEnv,
    group: "models",
    env: patch.activeEnv,
    source: "stored",
    masked: "••••abcd",
    hint: null,
    sunsetAt: null,
    shadowsEnvironment: false,
    unreadableStoredEnvs: [],
    ...patch,
  };
}

const MACHINES: FleetMachine[] = [
  machine({
    key: "local",
    report: report({
      os: { name: "Fedora Linux 44 (Workstation Edition)", version: "44" },
      packageManagers: [
        { name: "dnf", path: "/usr/bin/dnf", onPath: true },
        { name: "brew", path: "/home/linuxbrew/.linuxbrew/bin/brew", onPath: false },
      ],
    }),
  }),
  machine({
    key: "inst-full",
    nickname: "studio",
    grantRung: "full",
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({ os: { name: "macOS", version: "15.1" }, packageManagers: [] }),
  }),
  // Predates #905: no os, no package managers, no version facts.
  machine({ key: "inst-dispatch", nickname: "box-a", grantRung: "dispatch" }),
  // ADR-0066: omp below the harness floor, and an omp-ui release it could take.
  machine({
    key: "inst-below",
    nickname: "old-box",
    grantRung: "manage",
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({
      version: "1.0.0",
      ompVersion: "18.9.0",
      ompPath: "/opt/omp/bin/omp",
      ompBelowMinimum: true,
      appLatestVersion: "1.1.0",
    }),
  }),
  // ADR-0066: an update is downloaded and waits for this member's next quit.
  machine({
    key: "inst-staged",
    nickname: "stage-box",
    grantRung: "full",
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({
      version: "1.0.0",
      ompVersion: "18.13.1",
      ompPath: "/home/me/.local/bin/omp",
      appLatestVersion: "1.1.0",
      appUpdateStaged: true,
    }),
  }),
  machine({ key: "inst-down", nickname: "dark", status: "unreachable", report: null }),
];

function maintenance(patch: Partial<FleetMaintenanceRecord> & { state: FleetMaintenanceRecord["state"] }): FleetMaintenanceRecord {
  return {
    jobId: "job-1",
    target: "omp",
    progress: null,
    detail: null,
    at: 0,
    ...patch,
  };
}
function seedWith(machines: FleetMachine[]): void {
  backendMock.fleetMachines.mockResolvedValue(machines);
  useStore.setState({
    fleet: { machines, audit: null, updateAll: null, loading: false, error: null },
    fleetLastRequests: {},
    lifecycleConfirmation: null,
    rpc: {},
    state: backendState({
      remoteInstances: [
        {
          id: "inst-full",
          nickname: "studio",
          url: "https://studio.tailnet:4677",
          status: "joined",
          error: null,
          version: "1.0.0",
          projects: [],
          modelFavorites: [],
        },
      ],
    }),
  });
}

function seedMachines(): void {
  seedWith(MACHINES);
}

const row = (key: string): Element => document.body.querySelector(`[data-machine-key="${key}"]`)!;

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Fleet />));
}

const buttons = (scope: Element, text: string): HTMLButtonElement[] =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === text);

describe("Fleet view", () => {
  it("groups dispatched sessions by batch and offers Retry only for requests this renderer still holds", () => {
    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {
        "d-live": {
          req: { targets: { kind: "auto", reference: { machineKey: "local", projectCwd: "/p" }, count: 1 }, prompt: "go", title: null, workspace: "worktree", planMode: false },
          pick: { machineKey: "inst-1", projectCwd: "/remote/p" },
        },
      },
      rpc: {},
      state: backendState({
        projects: [
          group([
            { ...session("t-a", "Batch work", provenance("d-a", "b-1", "2026-10-20T00:00:01.000Z")), live: "live" },
            { ...session("t-b", "Batch work", provenance("d-b", "b-1", "2026-10-20T00:00:02.000Z")), live: "live" },
            { ...session("t-solo", "Solo work", provenance("d-solo", null, "2026-10-20T00:00:03.000Z")), live: "live" },
            session("t-plain", "Not dispatched", null),
          ]),
        ],
        fleetPending: [pending("d-live", "Still held"), pending("d-reloaded", "Lost on reload")],
      }),
    });
    render();

    const batch = document.body.querySelector('[data-batch-id="b-1"]');
    expect(batch).not.toBeNull();
    expect([...batch!.querySelectorAll("[data-tab-id]")].map((row) => row.getAttribute("data-tab-id"))).toEqual(["t-b", "t-a"]);
    expect([...document.body.querySelectorAll("[data-tab-id]")].map((row) => row.getAttribute("data-tab-id"))).toEqual([
      "t-solo", "t-b", "t-a",
    ]);
    expect(document.body.querySelector('[data-tab-id="t-plain"]')).toBeNull();

    const held = document.body.querySelector('[data-dispatch-id="d-live"]')!;
    expect(buttons(held, "Retry")).toHaveLength(1);
    expect(buttons(held, "Dismiss")).toHaveLength(1);
    const reloaded = document.body.querySelector('[data-dispatch-id="d-reloaded"]')!;
    expect(buttons(reloaded, "Retry")).toHaveLength(0);
    expect(buttons(reloaded, "Dismiss")).toHaveLength(1);
    expect(reloaded.textContent).toContain("Retry unavailable after reload");
    expect(reloaded.textContent).toContain("Outcome unknown — resolves when box-a reconnects");
  });

  it("lists only live dispatches across local and remote snapshots, keeping completed and answer-waiting sessions", () => {
    const legacyRemote = { ...session("mixed-legacy", "Older remote without provenance", null), live: "live" as const };
    Reflect.deleteProperty(legacyRemote, "fleet");
    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {},
      lifecycleConfirmation: null,
      rpc: {},
      state: backendState({
        projects: [group([
          { ...session("mixed-working", "Working dispatch", provenance("mixed-d-working", "mixed-batch", "2026-10-20T00:00:01.000Z")), live: "live", turnRunning: true },
          { ...session("mixed-idle", "Completed turn", provenance("mixed-d-idle", "mixed-batch", "2026-10-20T00:00:02.000Z")), live: "live", turnRunning: false, snoozed: true },
          { ...session("mixed-solo", "Independent dispatch", provenance("mixed-d-solo", null, "2026-10-20T00:00:04.000Z")), live: "live" },
          { ...session("mixed-plain", "Not dispatched", null), live: "live" },
          session("mixed-dormant", "Settled newer title", provenance("mixed-d-dormant", "mixed-batch", "2026-10-20T00:00:05.000Z")),
          { ...session("mixed-archived", "Archived", provenance("mixed-d-archived", null, "2026-10-20T00:00:06.000Z")), live: "archived" },
          { ...session("mixed-missing", "Missing", provenance("mixed-d-missing", null, "2026-10-20T00:00:07.000Z")), live: "missing" },
        ])],
        remoteInstances: [remoteInstance({ projects: [group([
          { ...session("mixed-remote-answer", "Remote answer needed", provenance("mixed-d-answer", "mixed-batch", "2026-10-20T00:00:03.000Z")), live: "live", turnRunning: true, awaitingHumanAnswer: true, pinnedAtMs: 1 },
          session("mixed-remote-dormant", "Remote dormant", provenance("mixed-d-remote-dormant", null, "2026-10-20T00:00:08.000Z")),
          { ...session("mixed-remote-archived", "Remote archived", provenance("mixed-d-remote-archived", null, "2026-10-20T00:00:09.000Z")), live: "archived" },
          { ...session("mixed-remote-missing", "Remote missing", provenance("mixed-d-remote-missing", null, "2026-10-20T00:00:10.000Z")), live: "missing" },
          legacyRemote,
        ])] })],
      }),
    });
    render();

    expect([...document.body.querySelectorAll("[data-tab-id]")].map((row) => row.getAttribute("data-tab-id"))).toEqual([
      "mixed-solo", "mixed-remote-answer", "mixed-idle", "mixed-working",
    ]);
    const batch = document.body.querySelector('[data-batch-id="mixed-batch"]')!;
    expect([...batch.firstElementChild!.children].map((el) => el.textContent)).toEqual([
      "Remote answer needed", "1 answer needed", "1 live", "1 working", "Compare batch",
    ]);
    expect(document.body.querySelector('[data-tab-id="mixed-remote-answer"]')!.textContent).toContain("box-a");
  });

  it("updates mounted batches only from owner liveness and restores resumed dispatches without losing unresolved outcomes", () => {
    const local: SessionSummary = {
      ...session("lifecycle-local", "Local work", provenance("lifecycle-d-local", "lifecycle-batch", "2026-10-20T00:00:01.000Z")),
      live: "live", turnRunning: true,
    };
    const remote: SessionSummary = {
      ...session("lifecycle-remote", "Remote work", provenance("lifecycle-d-remote", "lifecycle-batch", "2026-10-20T00:00:02.000Z")),
      live: "live", turnRunning: true,
    };
    const initial = backendState({
      projects: [group([local])],
      remoteInstances: [remoteInstance({ projects: [group([remote])] })],
      fleetPending: [pending("lifecycle-unknown", "Unknown outcome")],
    });
    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {
        "lifecycle-unknown": {
          req: { targets: { kind: "auto", reference: { machineKey: "local", projectCwd: "/p" }, count: 1 }, prompt: "go", title: null, workspace: "worktree", planMode: false },
          pick: { machineKey: "inst-1", projectCwd: "/remote/p" },
        },
      },
      lifecycleConfirmation: null,
      rpc: {},
      state: initial,
    });
    render();
    const batch = () => document.body.querySelector('[data-batch-id="lifecycle-batch"]');
    const ids = () => [...document.body.querySelectorAll("[data-tab-id]")].map((row) => row.getAttribute("data-tab-id"));
    const heading = () => [...batch()!.firstElementChild!.children].map((el) => el.textContent);
    const dispatches = [...document.body.querySelectorAll("section")].find((section) => section.textContent!.includes("Dispatches"))!;
    expect(ids()).toEqual(["lifecycle-remote", "lifecycle-local"]);
    expect(heading()).toEqual(["Remote work", "2 working", "Compare batch"]);

    // Canceled or failed Settle leaves the owner snapshot live.
    const stillLive = { ...initial, projects: [group([{ ...local }])] };
    act(() => useStore.setState({ state: stillLive }));
    expect(ids()).toEqual(["lifecycle-remote", "lifecycle-local"]);
    expect(heading()).toEqual(["Remote work", "2 working", "Compare batch"]);
    const partial = { ...stillLive, projects: [group([{ ...local, live: "dormant" as const }])] };
    act(() => useStore.setState({ state: partial }));
    expect(ids()).toEqual(["lifecycle-remote"]);
    expect(heading()).toEqual(["Remote work", "1 working"]);

    const disconnected = {
      ...partial,
      remoteInstances: [remoteInstance({ status: "unreachable", projects: [group([{ ...remote }])] })],
    };
    act(() => useStore.setState({ state: disconnected }));
    expect(ids()).toEqual(["lifecycle-remote"]);
    expect(heading()).toEqual(["Remote work", "1 working"]);

    const settled = {
      ...partial,
      remoteInstances: [remoteInstance({ projects: [group([{ ...remote, live: "dormant" }])] })],
    };
    act(() => useStore.setState({ state: settled }));
    expect(ids()).toEqual([]);
    expect(batch()).toBeNull();
    expect(dispatches.isConnected).toBe(true);
    expect(dispatches.querySelector("p")).not.toBeNull();
    const unresolved = document.body.querySelector('[data-dispatch-id="lifecycle-unknown"]')!;
    expect(buttons(unresolved, "Retry")).toHaveLength(1);
    expect(buttons(unresolved, "Dismiss")).toHaveLength(1);

    act(() => useStore.setState({
      state: { ...settled, remoteInstances: [remoteInstance({ projects: [group([{ ...remote }])] })] },
    }));
    expect(ids()).toEqual(["lifecycle-remote"]);
    expect(heading()).toEqual(["Remote work", "1 working"]);
    expect(dispatches.querySelector("p")).toBeNull();
    expect(unresolved.isConnected).toBe(true);
  });

  it("shows each machine's OS with its package managers on hover, and none for a member predating #905", () => {
    seedMachines();
    render();

    const local = row("local").querySelector<HTMLElement>("[data-machine-os] [data-tip]")!;
    expect(local.textContent).toBe("Fedora Linux 44 (Workstation Edition)");
    expect(local.dataset.tip).toBe("Package managers: dnf, brew (/home/linuxbrew/.linuxbrew/bin/brew)");
    const studio = row("inst-full").querySelector<HTMLElement>("[data-machine-os] [data-tip]")!;
    expect(studio.textContent).toBe("macOS 15.1");
    expect(studio.dataset.tip).toBe("No package manager found");
    expect(row("inst-dispatch").querySelector("[data-machine-os]")).toBeNull();
  });

  it("offers Request access beside the access chip on a ready member below Full control (#1398)", () => {
    seedMachines();
    render();

    // A member below Full control gets the affordance; a Full row keeps it too
    // (its Terminal button may still need Terminal); this computer does not.
    const dispatchRow = row("inst-dispatch");
    const [request] = buttons(dispatchRow, "Request access");
    expect(request).toBeDefined();
    expect(buttons(row("inst-full"), "Request access")).toHaveLength(1);
    expect(buttons(row("local"), "Request access")).toHaveLength(0);

    // Opening it stages the shared ceremony pre-filled for the rung those actions need.
    act(() => request!.click());
    expect(useStore.getState().grantCeremony).toEqual({
      instanceId: "inst-dispatch",
      machineName: "box-a",
      neededRung: "full",
    });
  });

  it("offers Request access even when a ready member's rung is unknown (#1398)", () => {
    seedWith([
      machine({ key: "local" }),
      // Probe timed out / older peer: every gate is closed and unknown.
      machine({ key: "inst-unknown", nickname: "mystery", grantRung: null }),
    ]);
    render();

    const mysteryRow = row("inst-unknown");
    expect(buttons(mysteryRow, "Terminal")).toHaveLength(1);
    const [request] = buttons(mysteryRow, "Request access");
    expect(request).toBeDefined();
    act(() => request!.click());
    expect(useStore.getState().grantCeremony).toMatchObject({
      instanceId: "inst-unknown",
      machineName: "mystery",
      neededRung: "full",
    });
  });

  it("keeps Request access on a Full-control row without Terminal, whose disabled Terminal tooltip points at it (#1398)", () => {
    seedWith([
      machine({ key: "local" }),
      machine({ key: "inst-full", nickname: "studio", grantRung: "full" }),
    ]);
    render();

    const fullRow = row("inst-full");
    const [terminal] = buttons(fullRow, "Terminal");
    expect(terminal!.disabled).toBe(true);
    expect(terminal!.dataset.tip).toContain("use Request access");
    expect(buttons(fullRow, "Request access")).toHaveLength(1);
  });

  it("hides Request access only when Terminal is already held (#1398)", () => {
    seedWith([
      machine({ key: "local" }),
      machine({ key: "inst-term", nickname: "shelly", grantRung: "terminal" }),
    ]);
    render();

    expect(buttons(row("inst-term"), "Request access")).toHaveLength(0);
    const [terminal] = buttons(row("inst-term"), "Terminal");
    expect(terminal!.disabled).toBe(false);
  });

  it("offers Roll out keys on joined members only, enabled at Full control", () => {
    seedMachines();
    render();

    expect(buttons(row("local"), "Roll out keys")).toHaveLength(0);
    const [full] = buttons(row("inst-full"), "Roll out keys");
    expect(full!.disabled).toBe(false);
    const [dispatch] = buttons(row("inst-dispatch"), "Roll out keys");
    expect(dispatch!.disabled).toBe(true);
    expect(dispatch!.dataset.tip).toBe("Needs Full control on that machine — use Request access");
  });

  it("stages the rollout confirmation with only the checked, injectable env names", async () => {
    seedMachines();
    backendMock.readProviderKeys.mockResolvedValueOnce({
      providers: [
        keyRow({ activeEnv: "ANTHROPIC_API_KEY", source: "stored" }),
        keyRow({ activeEnv: "OPENAI_API_KEY", source: "environment" }),
        keyRow({ activeEnv: "GROQ_API_KEY", source: "login-shell" }),
        keyRow({ activeEnv: "MISTRAL_API_KEY", source: "dotenv" }),
        keyRow({ activeEnv: "XAI_API_KEY", source: "none", masked: null }),
      ],
      encryptionAvailable: true,
      backend: "test",
      configFileProviders: [],
    });
    render();

    await act(async () => {
      buttons(row("inst-full"), "Roll out keys")[0]!.click();
    });
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Roll out Provider keys to studio");
    const boxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => box.dataset.env)).toEqual(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY"]);
    expect(boxes.every((box) => box.checked)).toBe(true);
    act(() => boxes[1]!.click());

    act(() => buttons(dialog, "Continue")[0]!.click());
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(useStore.getState().lifecycleConfirmation).toMatchObject({
      kind: "rollout-keys",
      instanceId: "inst-full",
      targetLabel: "studio",
      envNames: ["ANTHROPIC_API_KEY", "GROQ_API_KEY"],
      encrypted: true,
    });
  });

  it("badges version facts on the row: omp chip with its path, below-floor rose, staged over available", () => {
    seedMachines();
    render();
    const chips = (key: string): HTMLElement[] => [...row(key).querySelectorAll<HTMLElement>("span")];
    const chipText = (key: string, title: (el: HTMLElement) => boolean): HTMLElement | undefined =>
      chips(key).find((el) => el.hasAttribute("data-tip") && title(el));

    // The app chip reads as the app version; the omp chip beside it names its version.
    expect(row("inst-below").textContent).toContain("omp-ui 1.0.0");
    const omp = chipText("inst-below", (el) => el.getAttribute("data-tip") === "/opt/omp/bin/omp")!;
    expect(omp.textContent).toBe("omp 18.9.0");

    // Below the harness floor: same rose tone the ssh-closed chip uses.
    const floor = chips("inst-below").find((el) => el.textContent === "Below the floor")!;
    expect(floor.className).toContain("text-rose");

    // A newer release alone badges "available"; a downloaded one badges "staged" instead.
    const available = chips("inst-below").find((el) => el.textContent === "omp-ui update available")!;
    expect(available.getAttribute("data-tip")).toContain("1.1.0");
    const staged = chips("inst-staged").find((el) => el.textContent === "Update staged")!;
    expect(staged.getAttribute("data-tip")).toContain("stage-box");
    expect(row("inst-staged").textContent).not.toContain("omp-ui update available");

    // Both omp facts null (predates ADR-0066 or truly missing): the chip says so plainly.
    const old = row("inst-dispatch").textContent!;
    expect(old).toContain("omp not installed");
    expect(old).not.toContain("Below the floor");
    expect(old).not.toContain("update available");
    expect(old).not.toContain("Update staged");
  });

  it("hides Update versions… on this computer and members that are not ready, and gates it on Full control", () => {
    seedMachines();
    render();

    expect(buttons(row("local"), "Update versions…")).toHaveLength(0);
    expect(buttons(row("inst-down"), "Update versions…")).toHaveLength(0);
    const [full] = buttons(row("inst-full"), "Update versions…");
    expect(full!.disabled).toBe(false);
    const [manage] = buttons(row("inst-below"), "Update versions…");
    expect(manage!.disabled).toBe(true);
    expect(manage!.dataset.tip).toBe("Needs Full control on that machine — use Request access");
  });

  it("shows the last maintenance we started as a status chip", () => {
    seedWith([
      machine({
        key: "inst-run",
        nickname: "runner",
        grantRung: "full",
        grantCeiling: null,
        memberExecEnabled: null,
        maintenance: maintenance({ state: "running", progress: 42 }),
      }),
      machine({
        key: "inst-ok",
        maintenance: maintenance({ state: "succeeded", detail: "omp 18.12.0 → 18.13.1 at /home/me/.local/bin/omp" }),
      }),
      machine({ key: "inst-bad", maintenance: maintenance({ state: "failed", detail: "timed out after 600 s" }) }),
    ]);
    render();

    const running = row("inst-run").querySelector("[data-maintenance]")!;
    expect(running.textContent).toBe("Updating omp… 42%");
    const ok = row("inst-ok").querySelector("[data-maintenance]")!;
    expect(ok.textContent).toBe("omp → 18.13.1 at /home/me/.local/bin/omp");
    expect(ok.querySelector<HTMLElement>("[data-tip]")!.getAttribute("data-tip")).toBe(
      "omp 18.12.0 → 18.13.1 at /home/me/.local/bin/omp",
    );
    const bad = row("inst-bad").querySelector("[data-maintenance]")!;
    expect(bad.textContent).toContain("Failed: timed out after 600 s");
    expect(bad.querySelector('[class*="text-rose"]')).not.toBeNull();
  });

  it("opens Update versions… answered by both member checks and asks through the callback", async () => {
    seedMachines();
    backendMock.fleetUpdateMachine.mockClear();
    render();

    await act(async () => {
      buttons(row("inst-full"), "Update versions…")[0]!.click();
    });
    expect(backendMock.fleetUpdateMachine.mock.calls.map(([key, req]) => [key, JSON.stringify(req)])).toEqual([
      ["inst-full", JSON.stringify({ target: "omp", action: "check", version: null, allowLiveSessions: false })],
      ["inst-full", JSON.stringify({ target: "app", action: "check", version: null, allowLiveSessions: false })],
    ]);
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Update versions on studio");

    const ompSection = dialog.querySelector('[data-update-section="omp"]')!;
    expect(ompSection.textContent).toContain("18.9.0 → 18.13.1");
    expect(ompSection.textContent).toContain("Below the minimum omp-ui requires on this machine.");
    expect(ompSection.textContent).toContain("pinned by OMP_UI_OMP_PATH");

    const appSection = dialog.querySelector('[data-update-section="app"]')!;
    expect(appSection.textContent).toContain("1.0.0 → 1.1.0");
    expect(appSection.textContent).toContain("appimage");
    expect(appSection.textContent).toContain("An update is staged and waits for this machine's next quit.");
    // Apply names the live sessions before arming them.
    expect(appSection.textContent).toContain("2 live session(s) run there; arm the install anyway.");

    // The dialog only asks: Update omp closes it; the confirmation gate owns the run.
    act(() => buttons(dialog, "Update omp")[0]!.click());
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("renders a member's refusal inline where its section would answer", async () => {
    seedMachines();
    backendMock.fleetUpdateMachine.mockImplementationOnce(async () => ({
      status: "refused" as const,
      reason: "studio runs an omp-ui without fleet updates; update omp-ui there",
    }));
    render();

    await act(async () => {
      buttons(row("inst-full"), "Update versions…")[0]!.click();
    });
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    expect(dialog.querySelector('[data-update-section="omp"]')!.textContent).toContain(
      "studio runs an omp-ui without fleet updates; update omp-ui there",
    );
    expect(buttons(dialog, "Update omp")).toHaveLength(0);
    // The app leg answered normally: its section still renders.
    expect(dialog.querySelector('[data-update-section="app"]')!.textContent).toContain("1.0.0 → 1.1.0");
  });

  it("stages the Update all gate with the eligible count, and disables it with no Full-control member (#990)", () => {
    seedMachines();
    render();
    // inst-full and inst-staged are ready with Full control; three other members are not.
    act(() => buttons(document.body, "Update all")[0]!.click());
    expect(useStore.getState().lifecycleConfirmation).toMatchObject({ kind: "fleet-update-all", eligible: 2, skipped: 3 });

    act(() => useStore.setState({ lifecycleConfirmation: null }));
    act(() => seedWith([machine({ key: "local" }), machine({ key: "inst-dispatch", nickname: "box-a", grantRung: "dispatch" })]));
    expect(buttons(document.body, "Update all")[0]!.disabled).toBe(true);
  });

  it("shows one progress row per member of the run with each step's outcome (#990)", () => {
    seedMachines();
    act(() =>
      useStore.setState((s) => ({
        fleet: {
          ...s.fleet!,
          updateAll: {
            runId: "run-1",
            startedAt: 0,
            finishedAt: null,
            members: [
              {
                machineKey: "inst-full",
                nickname: "studio",
                state: "running",
                step: "app",
                progress: 40,
                omp: { kind: "updated", version: "18.14.0", detail: "omp 18.12.0 → 18.14.0 at /x" },
                app: null,
                reason: null,
              },
              {
                machineKey: "inst-staged",
                nickname: "stage-box",
                state: "failed",
                step: null,
                progress: null,
                omp: { kind: "current", version: "18.14.0" },
                app: { kind: "failed", reason: "timed out after 600 s" },
                reason: null,
              },
              {
                machineKey: "inst-dispatch",
                nickname: "box-a",
                state: "skipped",
                step: null,
                progress: null,
                omp: null,
                app: null,
                reason: 'this app holds fleet access "dispatch" there; Update all needs Full control',
              },
            ],
          },
        },
      })),
    );
    render();
    const member = (key: string) => document.body.querySelector(`[data-update-all-member="${key}"]`)!;
    expect(member("inst-full").textContent).toContain("Updating omp-ui… 40%");
    expect(member("inst-full").textContent).toContain("omp → 18.14.0");
    expect(member("inst-staged").getAttribute("data-update-all-state")).toBe("failed");
    expect(member("inst-staged").querySelector('[data-update-all-step="omp-ui"] [data-tip]')!.getAttribute("data-tip")).toBe(
      "timed out after 600 s",
    );
    expect(member("inst-dispatch").textContent).toContain("needs Full control");
    // A run in progress blocks a second one.
    expect(buttons(document.body, "Update all")[0]!.disabled).toBe(true);
  });

  it("shows a container chip, disables Update versions…, and excludes containerized members from Update all (#1372)", () => {
    seedWith([
      machine({ key: "local" }),
      machine({
        key: "inst-container",
        nickname: "docker-lite",
        grantRung: "full",
        grantCeiling: null,
        memberExecEnabled: null,
        report: report({ version: "0.40.0", packageFormat: "container", ompVersion: "19.2.1", ompPinned: true }),
      }),
    ]);
    render();
    const containerRow = row("inst-container");
    expect(containerRow.textContent).toContain("Container");
    const updateBtn = buttons(containerRow, "Update versions…")[0]!;
    expect(updateBtn.disabled).toBe(true);
    expect(updateBtn.getAttribute("data-tip")).toMatch(/redeploy the container image/i);
    expect(buttons(document.body, "Update all")[0]!.disabled).toBe(true);
  });

  it("renders FleetUpdateDialog in container mode without mutating controls (#1372)", async () => {
    backendMock.fleetUpdateMachine.mockImplementation(
      async (_key: string, req: { target: "omp" | "app" }): Promise<FleetUpdateAck> =>
        req.target === "omp"
          ? {
              status: "accepted",
              check: {
                target: "omp",
                installedVersion: "19.2.1",
                installPath: "/opt/omp-ui-lite/omp/bin/omp",
                latestVersion: null,
                updateAvailable: false,
                belowMinimum: false,
                pinned: true,
              },
            }
          : {
              status: "accepted",
              check: {
                target: "app",
                currentVersion: "0.40.0",
                latestVersion: null,
                format: "container",
                staged: false,
                installOnQuit: false,
                liveSessions: 0,
              },
            },
    );
    const containerMachine = machine({
      key: "inst-container",
      nickname: "docker-lite",
      grantRung: "full",
      grantCeiling: null,
      memberExecEnabled: null,
      report: report({ version: "0.40.0", packageFormat: "container", ompVersion: "19.2.1", ompPinned: true }),
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <FleetUpdateDialog machine={containerMachine} onClose={() => {}} onRequestConfirmation={() => {}} />,
      );
    });
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    const ompSection = dialog.querySelector('[data-update-section="omp"]')!;
    expect(ompSection.textContent).toContain("19.2.1");
    expect(ompSection.textContent).toContain("omp is baked into this container image");
    expect(ompSection.textContent).not.toContain("clear the pin");
    expect(buttons(dialog, "Update omp")).toHaveLength(0);

    const appSection = dialog.querySelector('[data-update-section="app"]')!;
    expect(appSection.textContent).toContain("0.40.0");
    expect(appSection.textContent).toContain("container");
    expect(appSection.textContent).toContain("immutable container image");
    expect(buttons(dialog, "Stage update")).toHaveLength(0);
  });

  it("renders GPU and user tag chips on MachineRow when capabilities are reported", () => {
    seedWith([
      machine({
        key: "local",
        report: report({
          capabilities: {
            platform: "linux",
            arch: "x64",
            gpus: [
              { name: "NVIDIA GeForce RTX 4090", vramMb: 24576, vendor: "nvidia" },
              { name: "NVIDIA GeForce RTX 4090", vramMb: 24576, vendor: "nvidia" },
            ],
            toolchains: ["docker", "cuda"],
            tags: ["gpu-box", "build"],
          },
        }),
      }),
      machine({
        key: "inst-1",
        nickname: "studio-mac",
        report: report({
          capabilities: {
            platform: "darwin",
            arch: "arm64",
            gpus: [{ name: "Apple M3 Max", vramMb: null, vendor: "apple" }],
            toolchains: ["bun"],
            tags: ["mac-ci"],
          },
        }),
      }),
    ]);
    render();

    const localRow = row("local");
    const localGpu = localRow.querySelector("[data-machine-gpu]");
    expect(localGpu?.textContent).toBe("NVIDIA GeForce RTX 4090 (24 GB) +1");
    expect(localRow.querySelector('[data-machine-tag="gpu-box"]')?.textContent).toBe("#gpu-box");
    expect(localRow.querySelector('[data-machine-tag="build"]')?.textContent).toBe("#build");

    const macRow = row("inst-1");
    expect(macRow.querySelector("[data-machine-gpu]")?.textContent).toBe("Apple M3 Max");
    expect(macRow.querySelector('[data-machine-tag="mac-ci"]')?.textContent).toBe("#mac-ci");
  });

  it("shows Pull branch on remote dispatch rows matching a local repositoryKey and calls fleetPullBranch", async () => {
    backendMock.fleetPullBranch.mockClear();
    backendMock.fleetPullBranch.mockResolvedValueOnce({
      ok: true,
      localBranch: "fleet/box-a/feat-sync",
      localCheckout: "/p",
      headSha: "a".repeat(40),
      dirtyCount: 0,
      hasSubmodules: false,
      warning: null,
    });
    const localDispatch: SessionSummary = {
      ...session("pull-local", "Local task", provenance("d-local", null, "2026-10-20T00:00:01.000Z")),
      live: "live",
      worktree: { path: "/wt/local", branch: "omp/local", base: "main" },
    };
    const matchingRemote: SessionSummary = {
      ...session("pull-remote-match", "Remote synced task", provenance("d-rm", null, "2026-10-20T00:00:03.000Z")),
      live: "live",
      worktree: { path: "/remote/wt/feat-sync", branch: "omp/feat-sync", base: "main" },
    };
    const unmatchedRemote: SessionSummary = {
      ...session("pull-remote-other", "Remote other repo", provenance("d-ro", null, "2026-10-20T00:00:02.000Z")),
      live: "live",
      worktree: { path: "/remote/wt/other", branch: "omp/other", base: "main" },
    };
    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {},
      rpc: {},
      infoNotices: [],
      errorNotices: [],
      state: backendState({
        projects: [group([localDispatch], "github.com/org/repo")],
        remoteInstances: [
          remoteInstance({
            nickname: "box-a",
            projects: [
              group([matchingRemote], "github.com/org/repo"),
              group([unmatchedRemote], "github.com/org/other"),
            ],
          }),
        ],
      }),
    });
    render();

    const localRow = document.body.querySelector('[data-tab-id="pull-local"]')!;
    const matchRow = document.body.querySelector('[data-tab-id="pull-remote-match"]')!;
    const otherRow = document.body.querySelector('[data-tab-id="pull-remote-other"]')!;

    expect(buttons(localRow, "Pull branch")).toHaveLength(0);
    expect(buttons(otherRow, "Pull branch")).toHaveLength(0);
    const pullButtons = buttons(matchRow, "Pull branch");
    expect(pullButtons).toHaveLength(1);

    await act(async () => {
      pullButtons[0]!.click();
      await Promise.resolve();
    });

    expect(backendMock.fleetPullBranch).toHaveBeenCalledTimes(1);
    expect(backendMock.fleetPullBranch).toHaveBeenCalledWith("pull-remote-match", null, undefined);
    expect(matchRow.querySelector("[data-pull-feedback]")?.textContent).toBe("Pulled fleet/box-a/feat-sync");
  });

  it("shows Compare batch only for multi-copy batches and lazily loads diff + summary on expand", async () => {
    backendMock.getBranchDiff.mockClear();
    backendMock.fleetSessionSummary.mockClear();
    backendMock.remoteInstanceRequest.mockClear();
    backendMock.fleetPullBranch.mockClear();

    const localDiff: BranchDiff = {
      branch: "omp/local-copy",
      repoRoot: "/wt/local",
      diff: [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,2 +1,3 @@",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
        "+const c = 4;",
      ].join("\n"),
      untracked: [],
      mergeBase: "abc1234",
      baseRef: "main",
    };
    const remoteDiff: BranchDiff = {
      branch: "omp/remote-copy",
      repoRoot: "/remote/wt",
      diff: [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,1 +1,2 @@",
        " const a = 1;",
        "+const d = 5;",
      ].join("\n"),
      untracked: [{ path: "src/new.ts", text: "export const x = 1;\nexport const y = 2;\n", binary: false }],
      mergeBase: "abc1234",
      baseRef: "main",
    };
    backendMock.getBranchDiff.mockResolvedValueOnce(localDiff);
    backendMock.fleetSessionSummary.mockResolvedValueOnce(
      "# Batch task · P · Native\n\n## Where it landed\n\nRefactored parser and added tests.",
    );
    backendMock.remoteInstanceRequest.mockImplementation(async (_id: string, channel: string) => {
      if (channel === "branch:diff") return remoteDiff;
      if (channel === "fleet:sessionSummary") {
        return "# Batch task · P · Native\n\n## Where it landed\n\nKept existing parser and added helper.";
      }
      return null;
    });

    const spendTotals = (cost: number) => ({
      cost,
      input: 100,
      output: 50,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      premiumRequests: 0,
      aiuNano: 0,
      aiuUnknownCalls: 0,
      requests: 1,
    });

    const localCopy: SessionSummary = {
      ...session("cmp-local", "Batch task", provenance("d-cmp-1", "batch-cmp", "2026-10-20T00:00:00.000Z")),
      live: "live",
      model: "anthropic/claude-sonnet-4",
      thinkingLevel: "high",
      worktree: { path: "/wt/local", branch: "omp/local-copy", base: "main" },
      cachedModified: "2026-10-20T00:02:14.000Z",
      spend: spendTotals(0.425),
    };
    const remoteCopy: SessionSummary = {
      ...session("cmp-remote", "Batch task", provenance("d-cmp-2", "batch-cmp", "2026-10-20T00:01:00.000Z")),
      live: "live",
      turnRunning: true,
      model: "openai/gpt-5",
      thinkingLevel: "medium",
      worktree: { path: "/remote/wt", branch: "omp/remote-copy", base: "main" },
      cachedModified: "2026-10-20T00:03:00.000Z",
      spend: spendTotals(1.12),
    };
    const solo: SessionSummary = {
      ...session("cmp-solo", "Solo task", provenance("d-cmp-solo", null, "2026-10-20T00:05:00.000Z")),
      live: "live",
    };

    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {},
      rpc: {},
      infoNotices: [],
      errorNotices: [],
      state: backendState({
        projects: [group([localCopy, solo], "github.com/org/repo")],
        remoteInstances: [
          remoteInstance({
            id: "inst-cmp",
            nickname: "box-a",
            status: "joined",
            projects: [group([remoteCopy], "github.com/org/repo")],
          }),
        ],
      }),
    });
    render();

    // Lone dispatch has no Compare batch toggle; multi-copy batch does.
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-compare-batch="batch-cmp"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.querySelectorAll("[data-compare-batch]")).toHaveLength(1);
    expect(document.body.querySelector("[data-batch-compare-grid]")).toBeNull();
    // Lazy: nothing fetched while collapsed.
    expect(backendMock.getBranchDiff).not.toHaveBeenCalled();
    expect(backendMock.fleetSessionSummary).not.toHaveBeenCalled();
    expect(backendMock.remoteInstanceRequest).not.toHaveBeenCalled();

    await act(async () => {
      toggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(backendMock.getBranchDiff).toHaveBeenCalledWith("/wt/local", "main");
    expect(backendMock.fleetSessionSummary).toHaveBeenCalledWith("cmp-local");
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith("inst-cmp", "branch:diff", ["/remote/wt", "main"]);
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith("inst-cmp", "fleet:sessionSummary", ["cmp-remote"]);

    const localCard = document.body.querySelector('[data-batch-card="cmp-local"]')!;
    expect(localCard.textContent).toContain("This computer");
    expect(localCard.querySelector("[data-batch-model]")?.textContent).toBe("claude-sonnet-4 · high");
    expect(localCard.querySelector("[data-batch-spend]")?.textContent).toBe("$0.4250");
    expect(localCard.querySelector("[data-batch-elapsed]")?.textContent).toBe("2m 14s");
    expect(localCard.querySelector("[data-batch-diff]")?.textContent).toBe("1 file · +2 / -1");
    expect(localCard.querySelector("[data-batch-summary]")?.textContent).toBe("Refactored parser and added tests.");
    expect(buttons(localCard, "Pull branch locally")).toHaveLength(0);

    const remoteCard = document.body.querySelector('[data-batch-card="cmp-remote"]')!;
    expect(remoteCard.textContent).toContain("box-a");
    expect(remoteCard.querySelector("[data-batch-model]")?.textContent).toBe("gpt-5 · medium");
    expect(remoteCard.querySelector("[data-batch-spend]")?.textContent).toBe("$1.1200");
    expect(remoteCard.querySelector("[data-batch-elapsed]")?.textContent).toBe("2m 00s");
    expect(remoteCard.querySelector("[data-batch-diff]")?.textContent).toBe("2 files · +3 / -0");
    expect(remoteCard.querySelector("[data-batch-summary]")?.textContent).toBe("Kept existing parser and added helper.");
    expect(buttons(remoteCard, "Pull branch locally")).toHaveLength(1);
  });

  it("shows offline for disconnected batch members and Keep winner skips them with one notice, settles reachable siblings, and opens the winner", async () => {
    backendMock.getBranchDiff.mockClear();
    backendMock.fleetSessionSummary.mockClear();
    backendMock.remoteInstanceRequest.mockClear();
    backendMock.settleSession.mockClear();
    backendMock.spawnSession.mockClear();

    const winner: SessionSummary = {
      ...session("win-local", "Batch race", provenance("d-w1", "batch-win", "2026-10-20T00:00:01.000Z")),
      live: "live",
    };
    const reachableSibling: SessionSummary = {
      ...session("win-online", "Batch race", provenance("d-w2", "batch-win", "2026-10-20T00:00:02.000Z")),
      live: "live",
    };
    const offlineSibling: SessionSummary = {
      ...session("win-offline", "Batch race", provenance("d-w3", "batch-win", "2026-10-20T00:00:03.000Z")),
      live: "live",
    };

    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {},
      lifecycleConfirmation: null,
      tabs: [],
      activeTabId: null,
      rpc: {},
      infoNotices: [],
      errorNotices: [],
      state: backendState({
        projects: [group([winner], "github.com/org/repo")],
        remoteInstances: [
          remoteInstance({
            id: "inst-online",
            nickname: "box-online",
            status: "joined",
            projects: [group([reachableSibling], "github.com/org/repo")],
          }),
          remoteInstance({
            id: "inst-offline",
            nickname: "box-offline",
            status: "unreachable",
            projects: [group([offlineSibling], "github.com/org/repo")],
          }),
        ],
      }),
    });
    render();

    const toggle = document.body.querySelector<HTMLButtonElement>('[data-compare-batch="batch-win"]')!;
    await act(async () => {
      toggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Offline member renders offline without invoking remoteInstanceRequest for it.
    const offlineCard = document.body.querySelector('[data-batch-card="win-offline"]')!;
    expect(offlineCard.querySelector("[data-batch-diff]")?.textContent).toBe("offline");
    expect(offlineCard.querySelector("[data-batch-summary]")?.textContent).toBe("offline");
    expect(buttons(offlineCard, "Pull branch locally")).toHaveLength(0);
    const calledInstances = backendMock.remoteInstanceRequest.mock.calls.map((c) => c[0]);
    expect(calledInstances).toContain("inst-online");
    expect(calledInstances).not.toContain("inst-offline");

    // Keep winner on local card: reports skipped offline member in one notice, settles online sibling, opens winner.
    const winnerCard = document.body.querySelector('[data-batch-card="win-local"]')!;
    const [keepBtn] = buttons(winnerCard, "Keep winner & settle others");
    expect(keepBtn).toBeDefined();

    await act(async () => {
      keepBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useStore.getState().infoNotices).toHaveLength(1);
    expect(useStore.getState().infoNotices[0]!.message).toContain("box-offline");
    expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
    expect(backendMock.settleSession).toHaveBeenCalledWith("win-online");
    expect(backendMock.spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "resume", resumeTabId: "win-local" }),
    );
    expect(useStore.getState().activeTabId).toBe("win-local");
  });

  it("stages the settle-running confirmation when Keep winner encounters a mid-turn sibling", async () => {
    backendMock.settleSession.mockClear();
    backendMock.spawnSession.mockClear();
    const winner: SessionSummary = {
      ...session("run-win", "Batch race", provenance("d-rw1", "batch-run", "2026-10-20T00:00:01.000Z")),
      live: "live",
    };
    const busySibling: SessionSummary = {
      ...session("run-busy", "Busy sibling", provenance("d-rw2", "batch-run", "2026-10-20T00:00:02.000Z")),
      live: "live",
      turnRunning: true,
    };

    useStore.setState({
      fleet: { machines: [], audit: null, updateAll: null, loading: false, error: null },
      fleetLastRequests: {},
      lifecycleConfirmation: null,
      tabs: [],
      activeTabId: null,
      rpc: {},
      infoNotices: [],
      errorNotices: [],
      state: backendState({
        projects: [group([winner, busySibling], "github.com/org/repo")],
      }),
    });
    render();

    const toggle = document.body.querySelector<HTMLButtonElement>('[data-compare-batch="batch-run"]')!;
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });

    const winnerCard = document.body.querySelector('[data-batch-card="run-win"]')!;
    const [keepBtn] = buttons(winnerCard, "Keep winner & settle others");
    await act(async () => {
      keepBtn!.click();
      await Promise.resolve();
    });

    expect(useStore.getState().lifecycleConfirmation).toMatchObject({
      kind: "settle-running",
      tabIds: ["run-busy"],
      runningTitles: ["Busy sibling"],
    });
    expect(backendMock.settleSession).not.toHaveBeenCalled();
    expect(useStore.getState().activeTabId).toBe("run-win");
  });
});

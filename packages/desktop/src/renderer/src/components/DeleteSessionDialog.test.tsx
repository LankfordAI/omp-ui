// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BackendState,
  BranchList,
  MergeBackStatus,
  OmpSettingsSnapshot,
  OmpUpdateState,
  SessionSummary,
} from "@omp-ui/core/types";
import type { DeleteConfirmation, RpcTabState } from "../store";
import { backendState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const idleOmpUpdate: OmpUpdateState = {
  status: "idle",
  installPath: null,
  installedVersion: null,
  latestVersion: null,
  belowMinimum: false,
  progress: null,
  error: null,
};

const emptyOmpSettings: OmpSettingsSnapshot = {
  entries: [],
  agentDir: null,
  projectConfigPath: null,
  error: null,
};

const backendMock = {
  getState: vi.fn(),
  addProject: vi.fn(),
  browseDirectories: vi.fn(),
  removeProject: vi.fn(),
  setDefaultMode: vi.fn(),
  setSkipDeleteConfirmation: vi.fn(),
  setSkipTerminateConfirmation: vi.fn(),
  spawnSession: vi.fn(),
  switchMode: vi.fn(),
  deleteSession: vi.fn(async (tabId: string) => ({ deleted: [tabId], failed: [] })),
  deleteSessionPreview: vi.fn(async () => ({ descendants: [] })),
  forkSession: vi.fn(),
  setSessionAdvisor: vi.fn(),
  getAdvisorDefaults: vi.fn(),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setSessionModel: vi.fn(),
  readPlanFile: vi.fn(),
  getBranchDiff: vi.fn(),
  getMergeBackStatus: vi.fn(),
  resolveMergeDestination: vi.fn(async () => ({ destination: "main", reason: null })),
  mergeWorktreeBranch: vi.fn(),
  ptyPasteImage: vi.fn(),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  rpcSend: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
  onStateChanged: vi.fn(),
  toggleFavorite: vi.fn(),
  getOmpUpdateState: vi.fn(async () => idleOmpUpdate),
  checkOmpUpdate: vi.fn(),
  downloadOmpUpdate: vi.fn(),
  dismissOmpUpdate: vi.fn(),
  onOmpUpdateState: vi.fn(),
  getAppUpdateState: vi.fn(),
  checkAppUpdate: vi.fn(),
  downloadAppUpdate: vi.fn(),
  openAppUpdateReleaseNotes: vi.fn(),
  showAppUpdateDownload: vi.fn(),
  restartForAppUpdate: vi.fn(),
  setAppUpdateInstallOnQuit: vi.fn(),
  dismissAppUpdate: vi.fn(),
  onAppUpdateState: vi.fn(),
  // The GPU-process notice subscription (performance plan Phase 4).
  onGpuProcessCrashed: vi.fn(() => () => {}),
  setThemeId: vi.fn(async () => {}),
  setFontFamilyId: vi.fn(async () => {}),
  setTranscriptWidth: vi.fn(async () => {}),
  setTranscriptStyle: vi.fn(async () => {}),
  setGlassChrome: vi.fn(async () => {}),
  setBackdropMotion: vi.fn(async () => {}),
  readThemeBackdrop: vi.fn(async () => null),
  setAppUpdateCheckOnLaunch: vi.fn(async () => {}),
  setAppUpdateTrain: vi.fn(async () => {}),
  setOmpUpdateCheckOnLaunch: vi.fn(async () => {}),
  setVaultNoteVoice: vi.fn(async () => {}),
  clearDismissedAppUpdate: vi.fn(async () => {}),
  clearDismissedOmpUpdate: vi.fn(async () => {}),
  setWindowChrome: vi.fn(async () => {}),
  readOmpSettings: vi.fn(async () => emptyOmpSettings),
  writeOmpSetting: vi.fn(async () => {}),
  getProjectMaxConcurrency: vi.fn(async () => ({ value: undefined, layer: { shape: "absent" as const } })),
  setProjectMaxConcurrency: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic imports are required because store.ts captures the mocked preload bridge at module load.

const { useStore } = await import("../store");
const { DeleteSessionDialog } = await import("./DeleteSessionDialog");

let root: Root | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

/** A minimal registry state holding one project and the session under test. */
const stateWith = (
  session: SessionSummary,
  skipDeleteConfirmation: boolean,
): BackendState =>
  backendState({
    projects: [
      {
        project: {
          path: "/repo",
          name: "repo",
          addedAt: "2026-01-01T00:00:00.000Z",
          lastModel: null,
          lastThinkingLevel: null,
          lastAdvisor: null,
          lastAdvisorModel: null,
          defaultModel: null,
          defaultAdvisorModel: null,
          browserClock: false,
          councilRoster: null,
          knowledgeHome: null,
          repositoryKey: null,
          icon: null,
        },
        sessions: [session],
      },
    ],
    defaultAgentMode: "build",
    planFormat: "md",
    advisorAutoReply: false,
    skipDeleteConfirmation,
    themeId: "default",
  });

const summary = (overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  tabId: "tab-1",
  sessionId: null,
  lineageDir: "lineage-1",
  projectCwd: "/repo",
  launchedAt: "2026-01-01T00:00:00.000Z",
  mode: "rpc-ui",
  worktree: null,
  planImplementationSource: null, experiment: null, fleet: null,
  agentMode: "build",
  compactionMethod: null,
  approvalMode: null,
  serviceTier: null,
  model: null,
  thinkingLevel: null,
  advisor: false,
  advisorModel: null, subagentModels: null,
 proposedPlans: [],
 autoTitled: false,
 snoozed: false,
 snoozedUntilMs: null,
 reminderAtMs: null,
 pinnedAtMs: null,
 settledAtMs: null,
 heldPrompt: null,
 scheduledPrompt: null,
 routine: null,
 pullRequests: [],
 autoSettleOnMerge: null,
 capabilityOverrides: null,
 private: false,
 chat: false,
 askSource: null,
  cachedTitle: null,
  cachedModified: null,
  title: "Production repair",
  status: null,
  live: "live",
  pendingPlan: null,
  planSettle: null,
  streamStalled: false,
  ...overrides,
});
/** The merge-feasibility snapshot the merge cases start from: the destination branch, checked out in the project. */
const mergeableStatus: MergeBackStatus = {
  destination: "main",
  destinationExists: true,
  destinationCheckout: "project",
  branchExists: true,
  mergeInProgress: false,
  alreadyMerged: false,
  ahead: 3,
  behind: 0,
  worktreeDirty: false,
  // The destination checkout's working tree holds nothing the merge needs (#1050).
  destinationDirtyFiles: [],
  // The destination tracks origin/main and sits one commit beyond it (#414).
  destinationUpstream: "origin/main",
  destinationAhead: 1,
  preview: { kind: "clean" },
};

/** The worktree session the merge cases delete: a branch cut from "main". */
const worktreeSession = { path: "/worktrees/repo--1234/omp-ui-deadbeef", branch: "omp-ui/deadbeef", base: "main" };

/** The branch listing the no-recorded-base case falls back to (its defaultBranch). */
const branchListing: BranchList = {
  repoRoot: "/repo",
  current: "main",
  branches: ["main", "feature/x"],
  defaultBranch: "main",
  upstreamRef: null,
  upstreamRemote: null,
  hasUpstream: false,
  ahead: 0,
  behind: 0,
  mergeInProgress: false,
  upstreamFetchedAt: null,
  upstreamRefreshError: null,
  defaultRemote: "origin",
};

const worktreeConfirmation: DeleteConfirmation = {
  tabId: "tab-1",
  title: "Worktree repair",
  running: false,
  hasFiles: true,
  worktreeBranch: "omp-ui/deadbeef",
  worktreeBase: "main",
  worktreePath: "/worktrees/repo--1234/omp-ui-deadbeef",
  cascade: [],
};

function renderDialog(confirmation: DeleteConfirmation): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<DeleteSessionDialog confirmation={confirmation} />));
}

function unmountDialog(): void {
  act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
}

const buttonByText = (text: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );
  expect(found).toBeDefined();
  return found!;
};

/** Flushes the dialog's status-fetch microtask after mount. */
const flush = async (): Promise<void> => {
  await act(async () => {});
};

describe("DeleteSessionDialog", () => {
  it("shows every destructive effect and submits the checked opt-out", () => {
    const confirmDeleteSession = vi.fn(async () => {});
    const cancelDeleteSession = vi.fn();
    useStore.setState({ confirmDeleteSession, cancelDeleteSession });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <DeleteSessionDialog
          confirmation={{
            tabId: "tab-1",
            title: "Production repair",
            running: true,
            hasFiles: true,
            worktreeBranch: null,
            worktreeBase: null,
            worktreePath: null,
            cascade: [],
          }}
        />,
      ),
    );

    const dialogs = document.body.querySelectorAll<HTMLElement>('[role="alertdialog"]');
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0];
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).not.toBeNull();
    expect(document.getElementById(labelledBy!)?.textContent).toContain("Production repair");
    expect(dialog.textContent).toContain("Production repair");
    expect(dialog.textContent).toContain("running agent will be stopped");
    expect(dialog.textContent).toContain("transcript and artifacts will be erased");
    expect(dialog.textContent).not.toContain("worktree checkout will be removed");

    const checkbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    act(() => checkbox!.click());
    expect(checkbox!.checked).toBe(true);

    const deleteButton = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Delete session",
    );
    expect(deleteButton).toBeDefined();
    act(() => deleteButton!.click());
    expect(confirmDeleteSession).toHaveBeenCalledWith(true);
  });

  it("names the worktree checkout when the session has one", () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <DeleteSessionDialog
          confirmation={{
            tabId: "tab-1",
            title: "Worktree repair",
            running: false,
            hasFiles: true,
            worktreeBranch: "omp-ui/deadbeef",
            worktreeBase: null,
            worktreePath: "/worktrees/repo--1234/omp-ui-deadbeef",
            cascade: [],
          }}
        />,
      ),
    );

    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(
      "Its worktree checkout will be removed. Commits survive on omp-ui/deadbeef.",
    );
    // The loss is named by the dirty check (issue #388), never in the base sentence.
    expect(dialog!.textContent).not.toContain("ncommitted changes");
    expect(dialog!.textContent).not.toContain("Do not show this warning again");
  });

  it("stages a confirmation for a worktree session even with the skip flag set", async () => {
    backendMock.deleteSession.mockReset();
    useStore.setState({
      deleteConfirmation: null,
      state: stateWith(
        summary({
          worktree: { path: "/worktrees/repo--1234/omp-ui-deadbeef", branch: "omp-ui/deadbeef", base: null },
        }),
        true,
      ),
    });

    await act(async () => {
      await useStore.getState().deleteSession("tab-1");
    });

    expect(useStore.getState().deleteConfirmation).toMatchObject({
      tabId: "tab-1",
      worktreeBranch: "omp-ui/deadbeef",
    });
    expect(backendMock.deleteSession).not.toHaveBeenCalled();
  });

  it("erases immediately when the skip flag is set and the session has no worktree", async () => {
    backendMock.deleteSession.mockReset().mockResolvedValue({
      deleted: ["tab-1"],
      failed: [],
    });
    useStore.setState({
      deleteConfirmation: null,
      state: stateWith(summary({ worktree: null }), true),
    });

    await act(async () => {
      await useStore.getState().deleteSession("tab-1");
    });

    expect(useStore.getState().deleteConfirmation).toBeNull();
    expect(backendMock.deleteSession).toHaveBeenCalledWith("tab-1", false);
  });
  it("offers the merge row by resolving the base or the listing's default branch", async () => {
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.resolveMergeDestination.mockClear();
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
      branches: {},
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    // The recorded base resolves to a destination, and the status read names
    // the checkout being discarded (issue #388).
    renderDialog(worktreeConfirmation);
    await flush();
    expect(document.body.textContent).toContain("Merge omp-ui/deadbeef into main first");
    expect(backendMock.resolveMergeDestination).toHaveBeenCalledWith("/repo", "main");
    expect(backendMock.getMergeBackStatus).toHaveBeenCalledWith(
      "/repo",
      "omp-ui/deadbeef",
      "main",
      "/worktrees/repo--1234/omp-ui-deadbeef",
    );
    unmountDialog();

    // No recorded base: the destination is the listing's default branch.
    useStore.setState({ branches: { "/repo": branchListing } });
    backendMock.getMergeBackStatus.mockClear();
    renderDialog({ ...worktreeConfirmation, worktreeBase: null });
    await flush();
    expect(document.body.textContent).toContain("Merge omp-ui/deadbeef into main first");
    expect(backendMock.getMergeBackStatus).toHaveBeenCalledWith(
      "/repo",
      "omp-ui/deadbeef",
      "main",
      "/worktrees/repo--1234/omp-ui-deadbeef",
    );
    unmountDialog();

    // No worktree branch: nothing to merge.
    renderDialog({ ...worktreeConfirmation, worktreeBranch: null });
    await flush();
    expect(document.body.textContent).not.toContain("merge omp-ui/deadbeef into");
    unmountDialog();

    // No record for the tab: no project to merge into.
    useStore.setState({ state: stateWith(summary({ tabId: "other" }), false) });
    renderDialog(worktreeConfirmation);
    await flush();
    expect(document.body.textContent).not.toContain("merge omp-ui/deadbeef into");
    unmountDialog();
  });

  it("disables the merge row in each unmergeable state", async () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    const cases: Array<{ status: MergeBackStatus; title: string }> = [
      // Branch missing: disabled with the branch-gone tooltip.
      { status: { ...mergeableStatus, branchExists: false }, title: "The worktree branch no longer exists — nothing to merge" },
      { status: { ...mergeableStatus, destinationExists: false }, title: "The recorded base no longer resolves" },
      {
        status: { ...mergeableStatus, destinationCheckout: "other" },
        title: "main is checked out in another worktree",
      },
      {
        status: { ...mergeableStatus, mergeInProgress: true },
        title: "A merge is already in progress in the project",
      },
      { status: { ...mergeableStatus, alreadyMerged: true }, title: "Already in main" },
      {
        // Uncommitted project-checkout edits on files the merge would
        // overwrite: git refuses over them (#1050).
        status: { ...mergeableStatus, destinationDirtyFiles: ["src/a.ts"] },
        title:
          "The project checkout has uncommitted changes to files this merge would overwrite — commit or stash them first",
      },
    ];
    for (const { status, title } of cases) {
      backendMock.getMergeBackStatus.mockReset().mockResolvedValue(status);
      renderDialog(worktreeConfirmation);
      await flush();
      const checkbox = document.body.querySelector<HTMLInputElement>("input[type='checkbox']");
      expect(checkbox).not.toBeNull();
      expect(checkbox!.disabled).toBe(true);
      expect((checkbox!.closest("label") as HTMLLabelElement).title).toBe(title);
      unmountDialog();
    }
  });

  it("disables the merge row while a session is mid-turn in the project", async () => {
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    const state = stateWith(summary({ worktree: { ...worktreeSession } }), false);
    state.projects[0].sessions.push(summary({ tabId: "tab-2", title: "Busy" }));
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
      tabs: [
        { tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
        { tabId: "tab-2", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
      ],
      rpc: { "tab-2": { status: "running" } as unknown as RpcTabState },
      state,
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const checkbox = document.body.querySelector<HTMLInputElement>("input[type='checkbox']");
    expect(checkbox).not.toBeNull();
    expect(checkbox!.disabled).toBe(true);
    expect((checkbox!.closest("label") as HTMLLabelElement).title).toBe(
      "Session “Busy” is mid-turn",
    );
    unmountDialog();
  });

  it("merges first and deletes when the merge succeeds", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.mergeWorktreeBranch
      .mockReset()
      .mockResolvedValue({ kind: "merged", destination: "main", commits: 3, files: [], conflictsLeftIn: null });
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    expect(mergeCheckbox.checked).toBe(false);
    act(() => mergeCheckbox.click());
    // The checked merge names the branch deletion in the copy (issue #323).
    const checked = document.body.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(checked.textContent).toContain(
      "Its worktree checkout will be removed and the branch omp-ui/deadbeef deleted.",
    );
    expect(checked.textContent).not.toContain("ncommitted changes");
    await act(async () => {
      buttonByText("Merge & delete").click();
    });

    expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/repo", "omp-ui/deadbeef", "main");
    expect(confirmDeleteSession).toHaveBeenCalledTimes(1);
    expect(confirmDeleteSession).toHaveBeenCalledWith(false);
  });

  it("names the already-merged branch in the delete copy", async () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue({
      ...mergeableStatus,
      alreadyMerged: true,
    });

    renderDialog(worktreeConfirmation);
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(
      "Its worktree checkout will be removed. The branch omp-ui/deadbeef (already in main) is deleted.",
    );
    expect(dialog!.textContent).not.toContain("ncommitted changes");
    unmountDialog();
  });

  it("keeps the dialog open on conflicts and deletes after unchecking", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.mergeWorktreeBranch
      .mockReset()
      .mockResolvedValue({
        kind: "conflicts",
        destination: "main",
        commits: 0,
        files: ["src/a.ts", "src/b.ts"],
        conflictsLeftIn: "project",
      });
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    act(() => mergeCheckbox.click());
    await act(async () => {
      buttonByText("Merge & delete").click();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(
      "the merge stopped on 2 file(s) — resolve them in /repo, then delete without merging",
    );
    expect(confirmDeleteSession).not.toHaveBeenCalled();

    // Uncheck and delete plainly.
    act(() => mergeCheckbox.click());
    await act(async () => {
      buttonByText("Delete session").click();
    });
    expect(confirmDeleteSession).toHaveBeenCalledTimes(1);
    expect(confirmDeleteSession).toHaveBeenCalledWith(false);
  });

  it("enables the merge on the scratch path when the destination is checked out nowhere", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue({
      ...mergeableStatus,
      destinationCheckout: "none",
    });
    backendMock.mergeWorktreeBranch
      .mockReset()
      .mockResolvedValue({ kind: "merged", destination: "main", commits: 3, files: [], conflictsLeftIn: null });
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    expect(mergeCheckbox.disabled).toBe(false);
    act(() => mergeCheckbox.click());
    await act(async () => {
      buttonByText("Merge & delete").click();
    });

    expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/repo", "omp-ui/deadbeef", "main");
    expect(confirmDeleteSession).toHaveBeenCalledTimes(1);
    expect(confirmDeleteSession).toHaveBeenCalledWith(false);
    unmountDialog();
  });

  it("names an aborted conflict merge without touching the repo and deletes nothing", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue({
      ...mergeableStatus,
      destinationCheckout: "none",
    });
    backendMock.mergeWorktreeBranch
      .mockReset()
      .mockResolvedValue({
        kind: "conflicts",
        destination: "main",
        commits: 0,
        files: ["src/a.ts", "src/b.ts"],
        conflictsLeftIn: null,
      });
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    act(() => mergeCheckbox.click());
    await act(async () => {
      buttonByText("Merge & delete").click();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(
      "the merge would conflict on 2 file(s) and was not applied",
    );
    expect(confirmDeleteSession).not.toHaveBeenCalled();
    unmountDialog();
  });

  it("names lost uncommitted changes only when the checkout is dirty (issue #388)", async () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    backendMock.getMergeBackStatus.mockReset().mockResolvedValue({
      ...mergeableStatus,
      worktreeDirty: true,
    });
    renderDialog(worktreeConfirmation);
    await flush();
    expect(document.body.textContent).toContain(
      "Its worktree checkout will be removed. Commits survive on omp-ui/deadbeef. " +
        "Uncommitted changes in its checkout are lost. This cannot be undone.",
    );
    unmountDialog();

    backendMock.getMergeBackStatus.mockReset().mockResolvedValue({
      ...mergeableStatus,
      worktreeDirty: false,
    });
    renderDialog(worktreeConfirmation);
    await flush();
    expect(document.body.textContent).toContain(
      "Its worktree checkout will be removed. Commits survive on omp-ui/deadbeef. This cannot be undone.",
    );
    expect(document.body.textContent).not.toContain("Uncommitted changes");
    unmountDialog();
  });

  it("keeps the dialog open with git's message when the merge is refused", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.mergeWorktreeBranch
      .mockReset()
      .mockRejectedValue(new Error("fatal: refusing to merge unrelated histories"));
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    act(() => mergeCheckbox.click());
    await act(async () => {
      buttonByText("Merge & delete").click();
    });

    const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("fatal: refusing to merge unrelated histories");
    expect(confirmDeleteSession).not.toHaveBeenCalled();
  });

  it("blocks merge & delete when the merge stops being possible after the checkbox is on", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.mergeWorktreeBranch.mockReset();
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    act(() => mergeCheckbox.click());
    expect(mergeCheckbox.checked).toBe(true);

    // A session in the project checkout starts a turn while the dialog is open.
    const state = stateWith(summary({ worktree: { ...worktreeSession } }), false);
    state.projects[0].sessions.push(summary({ tabId: "tab-2", title: "Busy" }));
    act(() => {
      useStore.setState({
        tabs: [
          { tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
          { tabId: "tab-2", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
        ],
        rpc: { "tab-2": { status: "running" } as unknown as RpcTabState },
        state,
      });
    });

    // The checked-but-stale merge may not silently turn into a plain delete:
    // the primary button disables with the reason instead of falling through.
    const deleteButton = buttonByText("Merge & delete");
    expect(deleteButton.disabled).toBe(true);
    expect(deleteButton.dataset.tip).toBe("Session “Busy” is mid-turn");
    expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
    expect(confirmDeleteSession).not.toHaveBeenCalled();
    unmountDialog();
  });

  it("deletes plainly when the merge row is left unchecked", async () => {
    const confirmDeleteSession = vi.fn(async () => {});
    backendMock.getMergeBackStatus.mockReset().mockResolvedValue(mergeableStatus);
    backendMock.mergeWorktreeBranch.mockReset();
    useStore.setState({
      confirmDeleteSession,
      cancelDeleteSession: vi.fn(),
      tabs: [{ tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null }],
      rpc: {},
      state: stateWith(summary({ worktree: { ...worktreeSession } }), false),
    });

    renderDialog(worktreeConfirmation);
    await flush();
    const mergeCheckbox = document.body.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[0];
    expect(mergeCheckbox.checked).toBe(false);
    expect(mergeCheckbox.disabled).toBe(false);

    await act(async () => {
      buttonByText("Delete session").click();
    });
    expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
    expect(confirmDeleteSession).toHaveBeenCalledTimes(1);
    expect(confirmDeleteSession).toHaveBeenCalledWith(false);
  });

  it("names the plan-handoff descendants and counts the total (issue #309)", async () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
    });

    renderDialog({
      tabId: "tab-1",
      title: "Source session",
      running: true,
      hasFiles: true,
      worktreeBranch: null,
      worktreeBase: null,
      worktreePath: null,
      cascade: [
        { tabId: "c1", title: "Impl one", running: false, worktree: false },
        { tabId: "c2", title: "Impl two", running: true, worktree: false },
        { tabId: "c3", title: "Impl three", running: false, worktree: true },
        { tabId: "c4", title: "Impl four", running: false, worktree: false },
        { tabId: "c5", title: "Impl five", running: false, worktree: false },
      ],
    });
    await flush();

    const text = document.body.textContent;
    expect(text).toContain("Also deletes 5 plan implementation descendants");
    expect(text).toContain("Impl one");
    expect(text).toContain("Impl two · running");
    expect(text).toContain("Impl three · worktree");
    expect(text).toContain("Impl four");
    expect(text).not.toContain("Impl five");
    expect(text).toContain("+1 more");
    expect(text).toContain("Their transcripts and artifacts are erased too");
    expect(text).not.toContain("Do not show this warning again");
    buttonByText("Delete 6 sessions");
    unmountDialog();
  });

  it("singular plan-handoff descendant and button count (issue #309)", async () => {
    useStore.setState({
      confirmDeleteSession: vi.fn(async () => {}),
      cancelDeleteSession: vi.fn(),
    });

    renderDialog({
      tabId: "tab-1",
      title: "Source session",
      running: false,
      hasFiles: true,
      worktreeBranch: null,
      worktreeBase: null,
      worktreePath: null,
      cascade: [{ tabId: "c1", title: "Impl one", running: false, worktree: false }],
    });
    await flush();

    expect(document.body.textContent).toContain("Also deletes 1 plan implementation descendant");
    expect(document.body.textContent).not.toContain("more");
    expect(document.body.textContent).toContain("Do not show this warning again");
    buttonByText("Delete 2 sessions");
    unmountDialog();
  });
});

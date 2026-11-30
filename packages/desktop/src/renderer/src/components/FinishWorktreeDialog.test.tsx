// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BackendState,
  BranchList,
  DiscardedApplyResult,
  DiscardedChange,
  MergeBackResult,
  MergeBackStatus,
  MergeDestination,
  PushResult,
  SessionSummary,
  WorktreeReleaseResult,
  WorktreeSyncResult,
} from "@omp-ui/core/types";
import { backendState, rpcTabState, tabInfo } from "../test/fixtures";
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-1";
const BRANCH = "p/deadbeef";

const listing: BranchList = {
  repoRoot: "/p",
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
  // The repo has an origin: the done row's publish target and PR host.
  defaultRemote: "origin",
};

/**
 * The clean default snapshot: main in the project checkout, 2 commits to land,
 * and a destination 2 ahead of its own upstream — the finished state the done
 * row offers to push (issue #414).
 */
const statusFixture = (overrides: Partial<MergeBackStatus> = {}): MergeBackStatus => ({
  destination: "main",
  destinationExists: true,
  destinationCheckout: "project",
  branchExists: true,
  mergeInProgress: false,
  alreadyMerged: false,
  ahead: 2,
  behind: 1,
  worktreeDirty: false,
  // The project checkout's working tree holds nothing the merge needs (#1050).
  destinationDirtyFiles: [],
  destinationUpstream: "origin/main",
  destinationAhead: 2,
  preview: { kind: "clean" },
  ...overrides,
});

const mergedResult: MergeBackResult = {
  kind: "merged",
  destination: "main",
  commits: 2,
  files: [],
  conflictsLeftIn: null,
};

const releaseResult: WorktreeReleaseResult = {
  worktreePath: "/wt/x",
  branch: BRANCH,
  projectCwd: "/p",
  checkoutKept: null,
  branchOutcome: "removed",
  checkoutSwitch: { kind: "none" },
};

const backendMock = {
  listBranches: vi.fn(async () => listing),
  resolveMergeDestination: vi.fn(async (): Promise<MergeDestination> => ({
    destination: "main",
    reason: null,
  })),
  getMergeBackStatus: vi.fn(async (): Promise<MergeBackStatus> => statusFixture()),
  createBranch: vi.fn(async () => {}),
  mergeWorktreeBranch: vi.fn(async (): Promise<MergeBackResult> => mergedResult),
  releaseWorktree: vi.fn(async (): Promise<WorktreeReleaseResult> => releaseResult),
  settleSession: vi.fn(async (): Promise<boolean> => true),
  syncWorktree: vi.fn(async (): Promise<WorktreeSyncResult> => ({
    kind: "merged",
    source: "main",
    files: [],
  })),
  listDiscardedChanges: vi.fn(async (): Promise<DiscardedChange[]> => []),
  applyDiscardedChange: vi.fn(async (): Promise<DiscardedApplyResult> => ({
    kind: "applied",
    indexRestored: true,
    files: [],
  })),
  renameWorktreeBranch: vi.fn(async () => {}),
  suggestBranchName: vi.fn(async (): Promise<string | null> => null),
  pushBranch: vi.fn(async (): Promise<PushResult> => ({
    kind: "pushed",
    remote: "origin",
    upstreamRef: "origin/main",
    commits: 2,
  })),
  pullRequestUrl: vi.fn(async (): Promise<string | null> => "https://example.run/pr/new"),
  setProjectLastFinishOutcome: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic imports are required: store.ts → ./backend reads window.ompBackend
// at module load, so the mock above must land first.
const { useStore } = await import("../store");
const { FinishWorktreeDialog } = await import("./FinishWorktreeDialog");
const originalResolution = useStore.getState().resolveWorktreeMerge;
const originalAbortAgent = useStore.getState().abortAgent;
const originalOpenSession = useStore.getState().openSession;
const resolutionMock = vi.fn<typeof originalResolution>();
const abortAgentMock = vi.fn<typeof originalAbortAgent>(async () => {});
const openSessionMock = vi.fn<typeof originalOpenSession>(async () => {});

let root: Root | null = null;

/** Deterministic event-drain for promise chains (no wall-clock waiting). */
const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const summary: SessionSummary = {
  tabId: TAB,
  sessionId: null,
  lineageDir: "lineage-1",
  projectCwd: "/p",
  launchedAt: "2026-01-01T00:00:00.000Z",
  mode: "pty",
  worktree: { path: "/wt/x", branch: BRANCH, base: "main" },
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
  title: "Finish me",
  status: null,
  live: "live",
  pendingPlan: null,
  planSettle: null,
  streamStalled: false,
};

const stateWith = (session: SessionSummary): BackendState =>
  backendState({
    projects: [
      {
        project: {
          path: "/p",
          name: "p",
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
  });

/** Mounts the dialog exactly the way App does: keyed on the open-dialog tab. */
function Harness() {
  const openTab = useStore((s) => s.finishWorktreeTab);
  return openTab === null ? null : <FinishWorktreeDialog key={openTab} tabId={openTab} />;
}

function seed(branch: string = BRANCH): void {
  useStore.setState({
    state: stateWith(
      branch === BRANCH
        ? summary
        : { ...summary, worktree: { path: "/wt/x", branch, base: "main" } },
    ),
    branches: { "/p": listing },
    branchActivity: { "/p": { refreshing: false, fetching: false, pulling: false, pushing: false } },
    tabs: [],
    activeTabId: null,
    rpc: {},
    exited: {},
    consoleOpen: {},
    // A staged settle confirmation (#1061) must never leak into the next test.
    lifecycleConfirmation: null,
    finishWorktreeTab: TAB,
  });
}

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Harness />));
}

/** Render, mount, and drain the open-time chain (list → resolve → status). */
async function openDialog(branch: string = BRANCH): Promise<void> {
  seed(branch);
  render();
  await act(async () => {
    await flushMicrotasks();
  });
}

const destinationSelect = (): HTMLSelectElement => {
  const el = document.body.querySelector<HTMLSelectElement>('select[id$="-dest"]');
  expect(el).not.toBeNull();
  return el!;
};

const newBranchNameInput = (): HTMLInputElement => {
  const el = document.body.querySelector<HTMLInputElement>('input[placeholder="release/next"]');
  expect(el).not.toBeNull();
  return el!;
};

const renameInput = (): HTMLInputElement => {
  const el = document.body.querySelector<HTMLInputElement>('input[id$="-rename"]');
  expect(el).not.toBeNull();
  return el!;
};

const returnCheckbox = (): HTMLInputElement => {
  const el = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(el).not.toBeNull();
  return el!;
};

/** The dialog's two outcome radios, in DOM order: keep (Push & PR), then merge. */
const outcomeRadios = (): HTMLInputElement[] => [
  ...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
];
const keepRadio = (): HTMLInputElement => outcomeRadios()[0]!;
const mergeRadio = (): HTMLInputElement => outcomeRadios()[1]!;
/** The dialog's solid primary button: the last one in the actions footer. */
const primaryButton = (): HTMLButtonElement => {
  const buttons = [...document.body.querySelectorAll<HTMLButtonElement>("footer button")];
  expect(buttons.length).toBe(2);
  return buttons[1]!;
};

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function selectInto(select: HTMLSelectElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function clickInput(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resolutionMock.mockReset().mockResolvedValue(true);
  abortAgentMock.mockClear();
  openSessionMock.mockClear();
  useStore.setState({
    resolveWorktreeMerge: resolutionMock,
    abortAgent: abortAgentMock,
    openSession: openSessionMock,
  });
  backendMock.listBranches.mockResolvedValue(listing);
  backendMock.resolveMergeDestination.mockResolvedValue({ destination: "main", reason: null });
  backendMock.getMergeBackStatus.mockResolvedValue(statusFixture());
  backendMock.createBranch.mockResolvedValue(undefined);
  backendMock.mergeWorktreeBranch.mockResolvedValue(mergedResult);
  backendMock.releaseWorktree.mockResolvedValue(releaseResult);
  backendMock.settleSession.mockResolvedValue(true);
  backendMock.syncWorktree.mockResolvedValue({ kind: "merged", source: "main", files: [] });
  backendMock.listDiscardedChanges.mockResolvedValue([]);
  backendMock.applyDiscardedChange.mockResolvedValue({ kind: "applied", indexRestored: true, files: [] });
  backendMock.renameWorktreeBranch.mockResolvedValue(undefined);
  backendMock.suggestBranchName.mockResolvedValue(null);
  backendMock.pushBranch.mockResolvedValue({
    kind: "pushed",
    remote: "origin",
    upstreamRef: "origin/main",
    commits: 2,
  });
  backendMock.pullRequestUrl.mockResolvedValue("https://example.run/pr/new");
});


afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
  useStore.setState({
    resolveWorktreeMerge: originalResolution,
    abortAgent: originalAbortAgent,
    openSession: originalOpenSession,
  });
});

describe("FinishWorktreeDialog", () => {
  it("defaults the destination to the resolved base and reads status against the worktree checkout", async () => {
    backendMock.resolveMergeDestination.mockResolvedValue({
      destination: "feature/x",
      reason: null,
    });
    await openDialog();

    expect(backendMock.resolveMergeDestination).toHaveBeenCalledWith("/p", "main");
    expect(destinationSelect().value).toBe("feature/x");
    expect(backendMock.getMergeBackStatus).toHaveBeenCalledWith("/p", BRANCH, "feature/x", "/wt/x");
  });

  it("refetches the status for the destination picked in the select", async () => {
    await openDialog();
    expect(destinationSelect().value).toBe("main");

    await selectInto(destinationSelect(), "feature/x");
    await act(async () => {
      await flushMicrotasks();
    });

    expect(backendMock.getMergeBackStatus).toHaveBeenLastCalledWith(
      "/p",
      BRANCH,
      "feature/x",
      "/wt/x",
    );
  });

  it("merges into a chosen new branch, releases it, and stops on the done row", async () => {
    await openDialog();

    // Regression (found over CDP): entering "new branch…" whose default
    // start point equals the selected destination changes the MODE but not
    // the effective destination name; the status fetch must re-key on the
    // mode, or the dialog strands phase=loading ("checking the repo…"
    // forever) and run() refuses to start.
    await selectInto(destinationSelect(), "__new__");
    await act(async () => {
      await flushMicrotasks();
    });
    expect(primaryButton().textContent).not.toContain("checking the repo");
    await typeInto(newBranchNameInput(), "release/next");

    act(() => primaryButton().click());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(backendMock.createBranch).toHaveBeenCalledWith("/p", "release/next", "main");
    expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/p", BRANCH, "release/next");
    expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
      keepBranch: false,
      mergedInto: "release/next",
      checkoutOnReturn: "release/next",
    });
    // A merge that moved commits no longer closes the dialog: the work is
    // landed locally, and sharing it is the done row's call (issue #414).
    expect(useStore.getState().finishWorktreeTab).toBe(TAB);
    expect(document.body.textContent).toContain("merged 2 commits into release/next");
  });

  it("prefills the destination new branch's name from the model (issue #428)", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/x");
    await openDialog();

    // The dialog asks the model once on open, so the reveal never waits on it.
    expect(backendMock.suggestBranchName).toHaveBeenCalledWith("/p", "Finish me");
    await selectInto(destinationSelect(), "__new__");
    await act(async () => {
      await flushMicrotasks();
    });
    expect(newBranchNameInput().value).toBe("feat/x");

    act(() => primaryButton().click());
    await act(async () => {
      await flushMicrotasks();
    });
    // The prefilled name is the field's real value: run cuts it and merges in.
    expect(backendMock.createBranch).toHaveBeenCalledWith("/p", "feat/x", "main");
    expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/p", BRANCH, "feat/x");
  });

  it("lands a late suggestion in an untouched revealed destination name (issue #428)", async () => {
    let resolveSuggest!: (value: string | null) => void;
    backendMock.suggestBranchName.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveSuggest = resolve;
      }),
    );
    await openDialog();
    await selectInto(destinationSelect(), "__new__");
    await act(async () => {
      await flushMicrotasks();
    });
    expect(newBranchNameInput().value).toBe("");

    await act(async () => {
      resolveSuggest("feat/x");
      await flushMicrotasks();
    });
    expect(newBranchNameInput().value).toBe("feat/x");
  });

  it("never displaces a typed destination name with a late suggestion (issue #428)", async () => {
    let resolveSuggest!: (value: string | null) => void;
    backendMock.suggestBranchName.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveSuggest = resolve;
      }),
    );
    await openDialog();
    await selectInto(destinationSelect(), "__new__");
    await act(async () => {
      await flushMicrotasks();
    });
    await typeInto(newBranchNameInput(), "release/next");

    await act(async () => {
      resolveSuggest("feat/x");
      await flushMicrotasks();
    });
    expect(newBranchNameInput().value).toBe("release/next");
  });

  it("renames the branch before releasing when keeping under a new name and lands on the kept done row", async () => {
    await openDialog();

    await clickInput(keepRadio());
    await typeInto(renameInput(), "omp-ui/renamed");

    act(() => primaryButton().click());
    await act(async () => {
      await flushMicrotasks();
    });

    // Rename precedes the release so the record carries the final name, and
    // nothing merges (issue #386).
    expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
    expect(backendMock.renameWorktreeBranch).toHaveBeenCalledWith(TAB, "omp-ui/renamed");
    expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
      keepBranch: true,
      mergedInto: null,
      checkoutOnReturn: null,
    });
    // Slice 3.1: keep transitions to the done phase with Publish/PR affordance
    // and leaves the session live on dismissal.
    expect(document.body.textContent).toContain("kept branch omp-ui/renamed");
    expect(document.body.textContent).toContain("publish omp-ui/renamed to origin");
    expect(backendMock.renameWorktreeBranch.mock.invocationCallOrder[0]!).toBeLessThan(
      backendMock.releaseWorktree.mock.invocationCallOrder[0]!,
    );
  });

  it("pre-fills the rename field from the model for this project's mint (issue #438)", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/x");
    // BRANCH is `p/deadbeef`: a mint under the fixture project's own prefix.
    await openDialog();

    await clickInput(keepRadio());
    expect(renameInput().value).toBe("feat/x");
  });

  it("leaves a hand-typed branch name alone when the suggestion lands (issue #438)", async () => {
    backendMock.suggestBranchName.mockResolvedValue("feat/x");
    await openDialog("feature/mine");

    await clickInput(keepRadio());
    expect(renameInput().value).toBe("feature/mine");
  });

  it("disables returning and offers a plain merge while the checkout is dirty", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ worktreeDirty: true }));
    await openDialog();

    expect(document.body.textContent).toContain(
      "Uncommitted changes in the checkout — commit them, or discard them, before returning",
    );
    expect(returnCheckbox().disabled).toBe(true);
    // Returning would fail in main, so the primary drops it: merge only.
    const primary = primaryButton();
    expect(primary.disabled).toBe(false);
    expect(primary.textContent).toBe("merge");
  });

  it("blocks the merge and names the overlapping files when the project checkout is dirty on them (issue #1050)", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ destinationDirtyFiles: ["packages/desktop/src/renderer/src/App.tsx", "src/b.ts"] }),
    );
    await openDialog();

    // The refusal explanation, and the exact files git would overwrite.
    expect(document.body.textContent).toContain(
      "The project checkout has uncommitted changes to files this merge would overwrite — commit or stash them in the project checkout first",
    );
    expect(document.body.textContent).toContain("packages/desktop/src/renderer/src/App.tsx");
    // The preview no longer claims the doomed merge is safe.
    expect(document.body.textContent).not.toContain("No conflicts predicted");

    const merge = mergeRadio();
    expect(merge.disabled).toBe(true);
    // Slice 3.1: falls back to Push & PR (keep branch) automatically when merge is blocked on open.
    expect(keepRadio().checked).toBe(true);
    const primary = primaryButton();
    expect(primary.disabled).toBe(false);
    expect(primary.textContent).toBe("return, keep branch");

    // The merge radio keeps its explanation as a tooltip.
    const row = merge.closest("label") as HTMLLabelElement;
    expect(row.title).toContain("uncommitted changes to files this merge would overwrite");
  });

  it("leaves keep-and-return open while the merge is blocked by the dirty destination (issue #1050)", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ destinationDirtyFiles: ["one.txt"] }),
    );
    await openDialog();

    await clickInput(keepRadio());
    const primary = primaryButton();
    expect(primary.disabled).toBe(false);
    expect(primary.textContent).toBe("return, keep branch");
  });
  it("never blocks a scratch merge on the project checkout's dirty overlap (issue #1050)", async () => {
    // The status read in new-branch mode describes the START point: main,
    // held by the dirty project checkout. The merge itself runs in a scratch
    // worktree, so it touches none of those files.
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ destinationDirtyFiles: ["one.txt"] }),
    );
    await openDialog();

    await selectInto(destinationSelect(), "__new__");
    await act(async () => {
      await flushMicrotasks();
    });
    await typeInto(newBranchNameInput(), "release/next");
    await act(async () => {
      await flushMicrotasks();
    });

    const merge = mergeRadio();
    expect(merge.disabled).toBe(false);
    await clickInput(merge);
    expect(document.body.textContent).not.toContain(
      "the project checkout has uncommitted changes to files this merge would overwrite",
    );
    const primary = primaryButton();
    expect(primary.disabled).toBe(false);
    expect(primary.textContent).toBe("merge & return");
  });

  it("presents an unreadable destination working tree as unknown, not certified clean (issue #1050)", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ destinationDirtyFiles: null }),
    );
    await openDialog();

    expect(document.body.textContent).toContain(
      "The project checkout's working tree could not be read — the merge may still stop there; commit or stash local edits to be sure",
    );
    // Unknown must never sign the doomed-merge claim.
    expect(document.body.textContent).not.toContain("No conflicts predicted");
    // It warns without blocking: refusing every merge over an unreadable tree
    // would deny valid ones, and git's own guard stays the authority.
    expect(outcomeRadios()[0]!.disabled).toBe(false);
    expect(primaryButton().disabled).toBe(false);
  });

  it("keeps unrelated project-checkout dirt invisible: clean preview, merge stays open (issue #1050)", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ destinationDirtyFiles: [] }),
    );
    await openDialog();

    expect(document.body.textContent).toContain("No conflicts predicted");
    expect(outcomeRadios()[0]!.disabled).toBe(false);
    expect(primaryButton().disabled).toBe(false);
  });

  it("strips the IPC wrapper from a merge refusal shown in the dialog (issue #1050)", async () => {
    // What ipcRenderer.invoke delivers for main throwing on branch:mergeBack.
    backendMock.mergeWorktreeBranch.mockRejectedValue(
      new Error(
        "Error invoking remote method 'branch:mergeBack': Error: error: Your local changes to the following files would be overwritten by merge:\n\tsrc/b.ts\nPlease commit your changes or stash them before you merge.\nAborting",
      ),
    );
    await openDialog();

    act(() => primaryButton().click());
    await act(async () => {
      await flushMicrotasks();
    });

    const alert = document.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toContain("Your local changes to the following files would be overwritten by merge");
    expect(alert!.textContent).not.toContain("Error invoking remote method");
  });

  it("shows the preview conflicts, and a conflicting sync closes the dialog with a warn notice", async () => {
    backendMock.getMergeBackStatus.mockResolvedValue(
      statusFixture({ preview: { kind: "conflicts", files: ["src/a.ts", "src/b.ts"] } }),
    );
    backendMock.syncWorktree.mockResolvedValue({
      kind: "conflicts",
      source: "main",
      files: ["src/a.ts", "src/b.ts"],
    });
    // A notice only lands on a tab with transcript state; openDialog's seed
    // clears rpc, so attach it after the mount chain (session stays non-running).
    await openDialog();
    useStore.setState({ rpc: { [TAB]: rpcTabState() } });

    expect(document.body.textContent).toContain("src/a.ts");
    const sync = buttonByText("sync main into the worktree");
    expect(sync).toBeDefined();

    act(() => sync!.click());
    await act(async () => {
      await flushMicrotasks();
    });

    // Conflicts move to the worktree: the dialog is done (issue #387).
    expect(backendMock.syncWorktree).toHaveBeenCalledWith(TAB, "main");
    expect(useStore.getState().finishWorktreeTab).toBeNull();
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    const items = useStore.getState().rpc[TAB]!.items;
    const notice = items.find((item) => item.kind === "notice");
    expect(notice).toBeDefined();
    expect(notice!.text).toContain("the sync of main stopped on 2 file(s) in /wt/x");
    expect(notice!.level).toBe("warn");
  });

  it("lists omp's git-guard saves and restores one into the worktree, re-reading what changed (#973)", async () => {
    const save: DiscardedChange = {
      commit: "05c606e1bdef56eceebf2417f7d84396453eacf5",
      savedAt: Date.now(),
      command: "git reset --hard",
      branch: BRANCH,
      files: ["a.txt", "b.txt"],
    };
    backendMock.listDiscardedChanges.mockResolvedValueOnce([save]).mockResolvedValue([]);
    await openDialog();
    useStore.setState({ rpc: { [TAB]: rpcTabState() } });

    expect(backendMock.listDiscardedChanges).toHaveBeenCalledWith(TAB);
    expect(document.body.textContent).toContain("discarded changes omp saved (1)");
    expect(document.body.textContent).toContain(`git reset --hard on ${BRANCH}`);
    backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ worktreeDirty: true }));
    const statusReads = backendMock.getMergeBackStatus.mock.calls.length;

    act(() => buttonByText("Restore")!.click());
    await act(async () => {
      await flushMicrotasks();
    });

    expect(backendMock.applyDiscardedChange).toHaveBeenCalledWith(TAB, save.commit);
    // The checkout is dirty again: the status re-read drops the return, and the list empties.
    expect(backendMock.getMergeBackStatus.mock.calls.length).toBeGreaterThan(statusReads);
    expect(returnCheckbox().disabled).toBe(true);
    expect(document.body.textContent).not.toContain("discarded changes omp saved");
    const notice = useStore.getState().rpc[TAB]!.items.find((item) => item.kind === "notice");
    expect(notice!.text).toContain("restored the changes omp saved as 05c606e into /wt/x");
  });

  it("refuses to restore a save while the session is mid-turn (#973)", async () => {
    backendMock.listDiscardedChanges.mockResolvedValue([
      { commit: "05c606e1bdef56eceebf2417f7d84396453eacf5", savedAt: Date.now(), command: "git reset --hard", branch: BRANCH, files: ["a.txt"] },
    ]);
    await openDialog();
    useStore.setState({ rpc: { [TAB]: { ...rpcTabState(), status: "running" } } });
    await act(async () => {
      await flushMicrotasks();
    });

    const restore = buttonByText("Restore")!;
    expect(restore.disabled).toBe(true);
    expect(restore.dataset.tip).toBe("This session is mid-turn — pause it before restoring");
    expect(backendMock.applyDiscardedChange).not.toHaveBeenCalled();
  });

  it("keeps the dialog on a conflict left in the project and releases nothing", async () => {
    backendMock.mergeWorktreeBranch.mockResolvedValue({
      kind: "conflicts",
      destination: "main",
      commits: 0,
      files: ["src/a.ts"],
      conflictsLeftIn: "project",
    });
    await openDialog();

    act(() => primaryButton().click()); // merge & return
    await act(async () => {
      await flushMicrotasks();
    });

    expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/p", BRANCH, "main");
    expect(backendMock.releaseWorktree).not.toHaveBeenCalled();
    expect(useStore.getState().finishWorktreeTab).toBe(TAB);
    expect(document.body.textContent).toContain(
      "the merge stopped on 1 file(s) in the project checkout — nothing was returned",
    );
  });

  describe("agent resolution of the existing project merge (issue #727)", () => {
    const resolutionButton = (): HTMLButtonElement | undefined => buttonByText("Resolve with agent");
    const conflictResult = (destination = "main"): MergeBackResult => ({
      kind: "conflicts", destination, commits: 0,
      files: ["src/a.ts"], conflictsLeftIn: "project",
    });
    const makeNative = (): void => {
      act(() => useStore.setState({
        state: stateWith({ ...summary, mode: "rpc-ui" }),
        tabs: [tabInfo({ tabId: TAB, projectCwd: "/p" })],
        rpc: { [TAB]: rpcTabState() },
      }));
    };
    const stopMerge = async (destination = "main"): Promise<void> => {
      backendMock.mergeWorktreeBranch.mockResolvedValue(conflictResult(destination));
      act(() => primaryButton().click());
      await act(async () => { await flushMicrotasks(); });
    };
    const expectNoFinishEffects = (): void => {
      expect(backendMock.releaseWorktree).not.toHaveBeenCalled();
      expect(backendMock.syncWorktree).not.toHaveBeenCalled();
      expect(backendMock.renameWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.pushBranch).not.toHaveBeenCalled();
      expect(backendMock.pullRequestUrl).not.toHaveBeenCalled();
    };

    it.each(["current", "fresh"] as const)("offers the %s route beside the conflict and closes only on acknowledgement", async (route) => {
      let acknowledge!: (accepted: boolean) => void;
      resolutionMock.mockReturnValue(new Promise<boolean>((resolve) => { acknowledge = resolve; }));
      await openDialog();
      if (route === "current") makeNative();
      await stopMerge();

      const action = resolutionButton()!;
      expect(action).toBeDefined();
      expect(action.closest("label")).toBeNull();
      expect(document.body.textContent).toContain(route === "current"
        ? "Send this task to this session. It will resolve the merge in /p, not its worktree."
        : "Start a new native resolution session in /p. Your original session and worktree stay unchanged.");
      expect(document.body.textContent).toContain("Nothing will be pushed or returned.");
      act(() => action.click());
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(resolutionMock).toHaveBeenCalledWith(TAB, {
        kind: "merge", cwd: "/p", branch: "main",
        finish: { sourceBranch: BRANCH, destinationBranch: "main", files: ["src/a.ts"] },
      }, route);
      await act(async () => { acknowledge(true); await flushMicrotasks(); });
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
    });

    it("does not retarget captured conflict facts when the selected or new destination changes", async () => {
      await openDialog();
      await stopMerge("captured/destination");
      await selectInto(destinationSelect(), "feature/x");
      await selectInto(destinationSelect(), "__new__");
      await typeInto(newBranchNameInput(), "release/later");
      act(() => resolutionButton()!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionMock).toHaveBeenCalledWith(TAB, {
        kind: "merge", cwd: "/p", branch: "captured/destination",
        finish: { sourceBranch: BRANCH, destinationBranch: "captured/destination", files: ["src/a.ts"] },
      }, "fresh");
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expect(backendMock.createBranch).not.toHaveBeenCalled();
      expectNoFinishEffects();
    });

    it("captures the result destination even when Finish created a new branch", async () => {
      await openDialog();
      await selectInto(destinationSelect(), "__new__");
      await typeInto(newBranchNameInput(), "release/next");
      await stopMerge("release/actual");
      await typeInto(newBranchNameInput(), "release/later");
      act(() => resolutionButton()!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionMock.mock.calls[0]![1]).toMatchObject({
        cwd: "/p", branch: "release/actual",
        finish: { destinationBranch: "release/actual", sourceBranch: BRANCH, files: ["src/a.ts"] },
      });
      expect(backendMock.createBranch).toHaveBeenCalledTimes(1);
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
    });

    it.each(["keep", "other", "new"] as const)("finds a reopened project merge independently of the %s selection", async (selection) => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ mergeInProgress: true }));
      await openDialog();
      expect(mergeRadio().closest("label")!.className).toContain("pointer-events-none");
      if (selection === "keep") await clickInput(keepRadio());
      else {
        backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({
          destination: "feature/x", destinationCheckout: "other", mergeInProgress: true,
        }));
        await selectInto(destinationSelect(), selection === "new" ? "__new__" : "feature/x");
      }
      const action = resolutionButton()!;
      expect(action.disabled).toBe(false);
      expect(action.closest("label")).toBeNull();
      expect(document.body.textContent).toContain("git merge --continue");
      act(() => action.click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionMock).toHaveBeenCalledWith(TAB, {
        kind: "merge", cwd: "/p", branch: "main",
        finish: { sourceBranch: BRANCH, destinationBranch: "main", files: [] },
      }, "fresh");
      expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.createBranch).not.toHaveBeenCalled();
      expectNoFinishEffects();
    });

    it("offers no resolution for preview-only or scratch-aborted conflicts", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({
        destinationCheckout: "none", preview: { kind: "conflicts", files: ["src/a.ts"] },
      }));
      await openDialog();
      expect(resolutionButton()).toBeUndefined();
      backendMock.mergeWorktreeBranch.mockResolvedValue({ ...conflictResult(), conflictsLeftIn: null });
      act(() => primaryButton().click());
      await act(async () => { await flushMicrotasks(); });
      expect(document.body.textContent).toContain("nothing was changed");
      expect(resolutionButton()).toBeUndefined();
      expect(resolutionMock).not.toHaveBeenCalled();
      expectNoFinishEffects();
    });

    it("still offers independent project resolution after a scratch abort", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({
        destinationCheckout: "none", mergeInProgress: true,
      }));
      await openDialog();
      backendMock.mergeWorktreeBranch.mockResolvedValue({ ...conflictResult(), conflictsLeftIn: null });
      act(() => primaryButton().click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionButton()?.disabled).toBe(false);
      act(() => resolutionButton()!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionMock.mock.calls[0]![1].finish?.files).toEqual([]);
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
    });

    it("latches double-clicks, freezes all Finish controls and dismissal, and keeps failure retryable", async () => {
      let acknowledge!: (accepted: boolean) => void;
      resolutionMock.mockReturnValueOnce(new Promise<boolean>((resolve) => { acknowledge = resolve; }));
      await openDialog();
      await stopMerge();
      const action = resolutionButton()!;
      act(() => {
        action.click();
        action.click();
        primaryButton().click();
        buttonByText("Cancel")!.click();
        const select = destinationSelect();
        select.value = "feature/x";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(resolutionMock).toHaveBeenCalledTimes(1);
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(buttonByText("Sending resolution task…")!.disabled).toBe(true);
      expect(destinationSelect().value).toBe("main");
      expect([...document.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")]
        .every((control) => control.disabled)).toBe(true);
      expect(primaryButton().disabled).toBe(true);
      expect(buttonByText("Cancel")!.disabled).toBe(true);
      act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      act(() => document.querySelector("[data-overlay-root]")!.dispatchEvent(new Event("pointerdown", { bubbles: true })));
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      await act(async () => { acknowledge(false); await flushMicrotasks(); });
      expect(document.body.textContent).toContain("the merge stopped on 1 file(s)");
      expect(document.querySelector('[role="alert"]')!.textContent).toContain("The agent did not accept");
      expect(resolutionButton()!.disabled).toBe(false);
      expect(destinationSelect().disabled).toBe(false);
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
      act(() => resolutionButton()!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(resolutionMock).toHaveBeenCalledTimes(2);
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
    });

    it("retains the conflict and action when dispatch throws", async () => {
      resolutionMock.mockRejectedValueOnce(new Error("connection lost"));
      await openDialog();
      await stopMerge();
      act(() => resolutionButton()!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.textContent).toContain("the merge stopped on 1 file(s)");
      expect(document.querySelector('[role="alert"]')!.textContent).toContain("connection lost");
      expect(resolutionButton()!.disabled).toBe(false);
      expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
      expectNoFinishEffects();
    });

    it.each(["busy", "answer"] as const)("shows the %s source blocker without dropping resolution guidance", async (blocker) => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ mergeInProgress: true }));
      await openDialog();
      makeNative();
      act(() => useStore.setState({ rpc: { [TAB]: rpcTabState(blocker === "busy"
        ? { status: "running" }
        : { extensionQueue: [{ id: "answer", method: "confirm", title: "Continue?" }] }) } }));
      expect(resolutionButton()!.disabled).toBe(true);
      expect(document.body.textContent).toContain(blocker === "busy"
        ? "This session is busy or not ready"
        : "This session is waiting for a human answer");
      expect(document.body.textContent).toContain("git merge --continue");
      // The source arms get the framed disabled button and the reason, never
      // the unblock row: the blocker is this dialog's own session.
      expect(buttonByText("Stop that turn")).toBeUndefined();
      expect(buttonByText("Open that session")).toBeUndefined();
      act(() => resolutionButton()!.click());
      expect(resolutionMock).not.toHaveBeenCalled();
      expectNoFinishEffects();
    });

    it("shows a busy project-checkout blocker outside the disabled merge row", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ mergeInProgress: true }));
      await openDialog();
      const state = stateWith(summary);
      state.projects[0]!.sessions.push({ ...summary, tabId: "busy", title: "Busy target", mode: "rpc-ui", worktree: null });
      act(() => useStore.setState({
        state, tabs: [tabInfo({ tabId: "busy", projectCwd: "/p" })],
        rpc: { busy: rpcTabState({ status: "running" }) },
      }));
      expect(resolutionButton()!.closest("label")).toBeNull();
      expect(resolutionButton()!.disabled).toBe(true);
      expect(document.body.textContent).toContain("Session “Busy target” is mid-turn in the project checkout");
      expect(document.body.textContent).toContain("git merge --continue");
      // Clicking the disabled handoff still never dispatches.
      act(() => resolutionButton()!.click());
      expect(resolutionMock).not.toHaveBeenCalled();
      expectNoFinishEffects();
      // The unblock row points at the blocking session (issue #845).
      expect(buttonByText("Stop that turn")).toBeDefined();
      expect(buttonByText("Open that session")).toBeDefined();
      act(() => buttonByText("Stop that turn")!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(abortAgentMock).toHaveBeenCalledWith("busy");
      // When the blocker's turn ends, the selectors recompute live: no
      // dialog reopening, the handoff becomes enabled, the row vanishes.
      act(() => useStore.setState({ rpc: { busy: rpcTabState({ status: "ready" }) } }));
      expect(resolutionButton()!.disabled).toBe(false);
      expect(buttonByText("Stop that turn")).toBeUndefined();
      act(() => useStore.setState({ rpc: { busy: rpcTabState({ status: "running" }) } }));
      expect(resolutionButton()!.disabled).toBe(true);
      act(() => buttonByText("Open that session")!.click());
      await act(async () => { await flushMicrotasks(); });
      expect(openSessionMock).toHaveBeenCalledWith("busy");
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expectNoFinishEffects();
    });

    describe("Resolve with agent at the predicted-conflict preview (issue #828)", () => {
      const previewStatus = (overrides: Partial<MergeBackStatus> = {}): MergeBackStatus =>
        statusFixture({ preview: { kind: "conflicts", files: ["src/a.ts"] }, ...overrides });
      const previewConflictResult = (): MergeBackResult => ({
        kind: "conflicts", destination: "main", commits: 0,
        files: ["src/a.ts", "src/b.ts"], conflictsLeftIn: "project",
      });

      it.each(["current", "fresh"] as const)("starts the real merge for the %s route and dispatches its real files", async (route) => {
        backendMock.getMergeBackStatus.mockResolvedValue(previewStatus());
        backendMock.mergeWorktreeBranch.mockResolvedValue(previewConflictResult());
        let acknowledge!: (accepted: boolean) => void;
        resolutionMock.mockReturnValue(new Promise<boolean>((resolve) => { acknowledge = resolve; }));
        await openDialog();
        if (route === "current") makeNative();

        const action = resolutionButton()!;
        expect(action).toBeDefined();
        expect(document.body.textContent).toContain(
          "This starts the merge of p/deadbeef into main in the project checkout.",
        );
        // The preview row keeps its sync affordance unchanged.
        expect(buttonByText("sync main into the worktree")).toBeDefined();

        act(() => action.click());
        await act(async () => { await flushMicrotasks(); });
        expect(useStore.getState().finishWorktreeTab).toBe(TAB);
        expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
        expect(resolutionMock).toHaveBeenCalledWith(TAB, {
          kind: "merge", cwd: "/p", branch: "main",
          finish: { sourceBranch: BRANCH, destinationBranch: "main", files: ["src/a.ts", "src/b.ts"] },
        }, route);
        await act(async () => { acknowledge(true); await flushMicrotasks(); });
        expect(useStore.getState().finishWorktreeTab).toBeNull();
        expectNoFinishEffects();
      });

      it("lands clean with no dispatch and no return when the preview was stale", async () => {
        backendMock.getMergeBackStatus.mockResolvedValue(previewStatus());
        await openDialog();

        act(() => resolutionButton()!.click());
        await act(async () => { await flushMicrotasks(); });

        expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledWith("/p", BRANCH, "main");
        expect(document.body.textContent).toContain("merged 2 commits into main");
        expect(useStore.getState().finishWorktreeTab).toBe(TAB);
        expect(resolutionMock).not.toHaveBeenCalled();
        expectNoFinishEffects();
      });

      it("renders the busy-target blocker disabled and never starts the merge on click", async () => {
        backendMock.getMergeBackStatus.mockResolvedValue(previewStatus());
        await openDialog();
        const state = stateWith(summary);
        state.projects[0]!.sessions.push({ ...summary, tabId: "busy", title: "Busy target", mode: "rpc-ui", worktree: null });
        act(() => useStore.setState({
          state, tabs: [tabInfo({ tabId: "busy", projectCwd: "/p" })],
          rpc: { busy: rpcTabState({ status: "running" }) },
        }));

        expect(resolutionButton()!.disabled).toBe(true);
        expect(document.body.textContent).toContain("Session “Busy target” is mid-turn in the project checkout");
        act(() => resolutionButton()!.click());
        expect(resolutionMock).not.toHaveBeenCalled();
        expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
        expectNoFinishEffects();
        // The preview-conflict arm shares the same unblock affordance.
        expect(buttonByText("Stop that turn")).toBeDefined();
      });

      it("reports a refused dispatch after the merge started and stays retryable", async () => {
        backendMock.getMergeBackStatus.mockResolvedValue(previewStatus());
        backendMock.mergeWorktreeBranch.mockResolvedValue(previewConflictResult());
        resolutionMock.mockResolvedValueOnce(false);
        await openDialog();

        act(() => resolutionButton()!.click());
        await act(async () => { await flushMicrotasks(); });

        expect(backendMock.mergeWorktreeBranch).toHaveBeenCalledTimes(1);
        expect(document.querySelector('[role="alert"]')!.textContent).toContain("The agent did not accept");
        expect(useStore.getState().finishWorktreeTab).toBe(TAB);
        expect(resolutionButton()!.disabled).toBe(false);
        expectNoFinishEffects();
      });

      it("offers no dispatch at the predicted-conflict preview while the project checkout overlaps dirty (issue #1050)", async () => {
        // The merge-tree probe predicts conflicts, but the project checkout
        // also holds uncommitted edits on files the branch changes: starting
        // the real merge would die in git's preflight before any conflict.
        backendMock.getMergeBackStatus.mockResolvedValue(
          previewStatus({ destinationDirtyFiles: ["src/a.ts"] }),
        );
        await openDialog();

        expect(resolutionButton()).toBeUndefined();
        expect(document.body.textContent).toContain(
          "The project checkout has uncommitted changes to files this merge would overwrite",
        );
        expect(mergeRadio().disabled).toBe(true);
        expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
        expectNoFinishEffects();
      });

      it("offers no button for the keep outcome or a destination held elsewhere", async () => {
        backendMock.getMergeBackStatus.mockResolvedValue(previewStatus());
        await openDialog();
        await clickInput(keepRadio());
        expect(resolutionButton()).toBeUndefined();

        await clickInput(mergeRadio());
        backendMock.getMergeBackStatus.mockResolvedValue(
          previewStatus({ destination: "feature/x", destinationCheckout: "other" }),
        );
        await selectInto(destinationSelect(), "feature/x");
        await act(async () => { await flushMicrotasks(); });
        expect(resolutionButton()).toBeUndefined();
      });
    });
  });

  describe("primary label matrix", () => {
    const cases: Array<{
      name: string;
      outcome: "merge" | "keep";
      returnSession: boolean;
      alreadyMerged: boolean;
      renameTo: string | null;
      expected: string | null;
    }> = [
      { name: "merge + return", outcome: "merge", returnSession: true, alreadyMerged: false, renameTo: null, expected: "merge & return" },
      { name: "merge + return, already in", outcome: "merge", returnSession: true, alreadyMerged: true, renameTo: null, expected: "return" },
      { name: "merge + stay", outcome: "merge", returnSession: false, alreadyMerged: false, renameTo: null, expected: "merge" },
      { name: "merge + stay, already in", outcome: "merge", returnSession: false, alreadyMerged: true, renameTo: null, expected: null },
      { name: "keep + return + rename", outcome: "keep", returnSession: true, alreadyMerged: false, renameTo: "feature/renamed", expected: "rename & return" },
      { name: "keep + return", outcome: "keep", returnSession: true, alreadyMerged: false, renameTo: null, expected: "return, keep branch" },
      { name: "keep + stay + rename", outcome: "keep", returnSession: false, alreadyMerged: false, renameTo: "feature/renamed", expected: "rename" },
      { name: "keep + stay", outcome: "keep", returnSession: false, alreadyMerged: false, renameTo: null, expected: null },
    ];

    it.each(cases)("$name", async ({ outcome, returnSession, alreadyMerged, renameTo, expected }) => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ alreadyMerged }));
      await openDialog();

      if (outcome === "keep") await clickInput(keepRadio());
      if (!returnSession) await clickInput(returnCheckbox());
      if (renameTo !== null) await typeInto(renameInput(), renameTo);

      const primary = primaryButton();
      if (expected === null) {
        expect(primary.disabled).toBe(true);
      } else {
        expect(primary.disabled).toBe(false);
        expect(primary.textContent).toBe(expected);
      }
    });
  });

  // The done phase (issue #414): a merged finish stops with the work landed
  // locally, and sharing it stays one explicit row.
  describe("done phase", () => {
    /** Finish with the dialog's own defaults: merge & return into `main`. */
    const finishMerged = async (): Promise<void> => {
      await openDialog();
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
    };

    /** The done phase's footer holds one button: the dialog's own dismissal. */
    const doneButton = (): HTMLButtonElement => {
      const buttons = [...document.body.querySelectorAll<HTMLButtonElement>("footer button")];
      expect(buttons.length).toBe(1);
      return buttons[0]!;
    };

    const pushRow = (): HTMLButtonElement | undefined =>
      buttonByText("push main — 2 commits to origin/main");

    it("lands without closing, and offers the destination's push", async () => {
      await finishMerged();

      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(pushRow()).toBeDefined();
      // Landing alone never reaps: the session stays live until the row is
      // dismissed (issue #1061).
      expect(backendMock.settleSession).not.toHaveBeenCalled();
      // The row is inert: the finish already ran, so the footer offers only
      // dismissal, never a second merge.
      expect(doneButton().textContent).toBe("Done");
    });

    it("closes an already-merged return with no done row to push from", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ alreadyMerged: true }));
      await openDialog();

      act(() => primaryButton().click()); // return
      await act(async () => {
        await flushMicrotasks();
      });

      // No merge ran, so nothing landed and nothing is owed to a remote.
      expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
        keepBranch: false,
        mergedInto: "main",
        checkoutOnReturn: null,
      });
      expect(useStore.getState().finishWorktreeTab).toBeNull();
    });

    it("counts the push row from the state the merge left, not the state it started from", async () => {
      // The status the dialog rendered while choosing the destination said
      // main held nothing beyond origin/main. The merge then landed two
      // commits on it, so the done row must read the AFTER state (issue #414).
      backendMock.getMergeBackStatus
        .mockResolvedValueOnce(statusFixture({ destinationAhead: 0 }))
        .mockResolvedValueOnce(statusFixture({ destinationAhead: 2 }));
      await openDialog();

      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(buttonByText("push main — 2 commits to origin/main")).toBeDefined();
    });

    it("survives its own release: main nulls the worktree mid-finish", async () => {
      // session-manager's demote() writes `worktree: null` to the registry and
      // broadcasts before releaseWorktree resolves, so the record the dialog
      // renders from loses its worktree while the done phase is being entered.
      // The row must outlive that, or a merged finish closes on the user.
      backendMock.releaseWorktree.mockImplementationOnce(async () => {
        useStore.setState({ state: stateWith({ ...summary, worktree: null }) });
        return releaseResult;
      });
      await openDialog();
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(document.body.textContent).toContain("Finish p/deadbeef?");
      expect(buttonByText("push main — 2 commits to origin/main")).toBeDefined();
    });

    it("pushes the landed destination and settles with the upstream it reached", async () => {
      await finishMerged();

      act(() => pushRow()!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.pushBranch).toHaveBeenCalledWith("/p", "main");
      expect(document.body.textContent).toContain("pushed 2 commits to origin/main");
      // The destination is the repo's own default branch: a pull request would
      // compare main against itself.
      expect(buttonByText("Open pull request")).toBeUndefined();
    });

    it("opens the host's pull request for a pushed destination that is not the default branch", async () => {
      const opened = vi.spyOn(window, "open").mockReturnValue({} as Window);
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({ destination: "feature/x", destinationUpstream: "origin/feature/x" }),
      );
      await openDialog();
      await selectInto(destinationSelect(), "feature/x");
      await act(async () => {
        await flushMicrotasks();
      });

      act(() => primaryButton().click()); // merge & return into feature/x
      await act(async () => {
        await flushMicrotasks();
      });
      expect(document.body.textContent).toContain("merged 2 commits into feature/x");

      // The settled line names the ref core actually pushed to, so the mock
      // has to answer as the real channel would for this destination.
      backendMock.pushBranch.mockResolvedValueOnce({
        kind: "pushed",
        remote: "origin",
        upstreamRef: "origin/feature/x",
        commits: 2,
      });
      act(() => buttonByText("push feature/x — 2 commits to origin/feature/x")!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.pushBranch).toHaveBeenCalledWith("/p", "feature/x");
      expect(document.body.textContent).toContain("pushed 2 commits to origin/feature/x");

      act(() => buttonByText("Open pull request")!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.pullRequestUrl).toHaveBeenCalledWith("/p", "main", "feature/x");
      expect(opened).toHaveBeenCalledWith(
        "https://example.run/pr/new",
        "_blank",
        "noopener,noreferrer",
      );
      // The handoff is evidenced: the button is replaced by a quiet line.
      expect(buttonByText("Open pull request")).toBeUndefined();
      expect(document.body.textContent).toContain(
        "compare page for feature/x opened in your browser",
      );
      opened.mockRestore();
    });

    it("shows only the confirmation line when a failed pull-request attempt is retried successfully", async () => {
      const opened = vi.spyOn(window, "open").mockReturnValue(null);
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({ destination: "feature/x", destinationUpstream: "origin/feature/x" }),
      );
      await openDialog();
      await selectInto(destinationSelect(), "feature/x");
      await act(async () => {
        await flushMicrotasks();
      });
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
      act(() => buttonByText("push feature/x — 2 commits to origin/feature/x")!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      // First attempt: a transport failure says so in place, button survives.
      backendMock.pullRequestUrl.mockRejectedValueOnce(new Error("transport"));
      act(() => buttonByText("Open pull request")!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(document.body.textContent).toContain(
        "Cannot build a pull-request URL for this remote",
      );
      expect(buttonByText("Open pull request")).toBeDefined();

      // Retry succeeds: the confirmation line replaces the button and the
      // stale failure line is gone — never two contradictory lines.
      opened.mockReturnValue({} as Window);
      act(() => buttonByText("Open pull request")!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(document.body.textContent).toContain(
        "compare page for feature/x opened in your browser",
      );
      expect(document.body.textContent).not.toContain(
        "Cannot build a pull-request URL for this remote",
      );
      expect(buttonByText("Open pull request")).toBeUndefined();
      opened.mockRestore();
    });

    it("says so in place when the remote has no pull-request page", async () => {
      const opened = vi.spyOn(window, "open").mockReturnValue(null);
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({ destination: "feature/x", destinationUpstream: "origin/feature/x" }),
      );
      backendMock.pullRequestUrl.mockResolvedValue(null);
      await openDialog();
      await selectInto(destinationSelect(), "feature/x");
      await act(async () => {
        await flushMicrotasks();
      });
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
      act(() => buttonByText("push feature/x — 2 commits to origin/feature/x")!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      act(() => buttonByText("Open pull request")!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(document.body.textContent).toContain(
        "Cannot build a pull-request URL for this remote",
      );
      expect(opened).not.toHaveBeenCalled();
      opened.mockRestore();
    });

    it("publishes a destination whose branch has no upstream", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({ destinationUpstream: null, destinationAhead: null }),
      );
      backendMock.pushBranch.mockResolvedValue({
        kind: "published",
        remote: "origin",
        upstreamRef: "origin/main",
        commits: 2,
      });
      await finishMerged();

      const publish = buttonByText("publish main to origin");
      expect(publish).toBeDefined();
      act(() => publish!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      // Publishing is the same `git push`, first-time and with `-u`.
      expect(backendMock.pushBranch).toHaveBeenCalledWith("/p", "main");
      expect(document.body.textContent).toContain("published main to origin");
    });

    it("offers nothing to share once the remote already has the destination", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ destinationAhead: 0 }));
      await finishMerged();

      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(pushRow()).toBeUndefined();
      expect(buttonByText("publish main to origin")).toBeUndefined();
    });

    it("names the ref a refusal came against, with git's answer, and pushes nothing else", async () => {
      backendMock.pushBranch.mockResolvedValue({
        kind: "rejected",
        remote: "origin",
        detail: "! [rejected] main -> main (fetch first)",
      });
      await finishMerged();

      act(() => pushRow()!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.pushBranch).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toContain(
        "origin/main has commits this branch lacks — pull first, then push",
      );
      expect(document.body.textContent).toContain("! [rejected] main -> main (fetch first)");
      expect(buttonByText("Open pull request")).toBeUndefined();
    });

    it("pushes nothing when the done row is dismissed", async () => {
      await finishMerged();
      expect(pushRow()).toBeDefined();

      act(() => doneButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
      expect(backendMock.pushBranch).not.toHaveBeenCalled();
      // Dismissing without sharing still ends the finish: one settle (#1061).
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
    });

    it("confirms before sharing a branch a mid-turn session holds, then honours the answer", async () => {
      await openDialog();
      useStore.setState({ rpc: { [TAB]: rpcTabState({ status: "running" }) } });
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      act(() => pushRow()!.click());
      expect(document.body.textContent).toContain(
        "session “Finish me” is mid-turn — the branch is shared as it stands",
      );
      expect(backendMock.pushBranch).not.toHaveBeenCalled();

      // Cancel leaves the branch unshared and the row back where it was.
      act(() => buttonByText("Cancel")!.click());
      expect(backendMock.pushBranch).not.toHaveBeenCalled();
      expect(pushRow()).toBeDefined();

      // The confirm is a gate, not a dead end: the same row pushes on the
      // second answer.
      act(() => pushRow()!.click());
      act(() => buttonByText("push anyway")!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.pushBranch).toHaveBeenCalledWith("/p", "main");
    });
  });

  // Issue #1061 re-times #924: a landed merge no longer settles the session
  // when it lands. The finish ends on the done row, and dismissing that row —
  // footer button, Escape, or backdrop — is what settles, through the shared
  // store action (settleSessions), which rides the same session:settle channel.
  describe("the done row's dismissal completes the finish (#1061)", () => {
    /** Finish with the dialog's own defaults: merge & return into `main`. */
    const finish = async (): Promise<void> => {
      await openDialog();
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
    };

    /** The done phase's footer holds one button: the dialog's own dismissal. */
    const doneButton = (): HTMLButtonElement => {
      const buttons = [...document.body.querySelectorAll<HTMLButtonElement>("footer button")];
      expect(buttons.length).toBe(1);
      return buttons[0]!;
    };

    const pushRow = (): HTMLButtonElement | undefined =>
      buttonByText("push main — 2 commits to origin/main");

    const pressEscape = (): void => {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
    };

    const pressBackdrop = (): void => {
      const overlay = document.querySelector("[data-overlay-root]");
      expect(overlay).not.toBeNull();
      act(() => {
        overlay!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
    };

    it("blocks Android Back on the done row without settling or aborting the session", async () => {
      await finish();
      const event = new Event("omp-android-back", { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(backendMock.settleSession).not.toHaveBeenCalled();
      expect(abortAgentMock).not.toHaveBeenCalled();
    });

    it("leaves the session live while the done row shows", async () => {
      await finish();

      // The work landed, but sharing is still undecided: the settle waits for
      // the row's dismissal (#1061), so nothing has reaped yet.
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.textContent).toContain("merged 2 commits into main");
      expect(backendMock.settleSession).not.toHaveBeenCalled();
    });

    it("settles once from the done button, after the release", async () => {
      await finish();

      act(() => doneButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
      // The release rode the run; the settle rides the dismissal, so it lands
      // strictly after — and only once per mount.
      expect(backendMock.releaseWorktree.mock.invocationCallOrder[0]!).toBeLessThan(
        backendMock.settleSession.mock.invocationCallOrder[0]!,
      );
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    });

    it("settles from the backdrop, and later dismissals are no-ops", async () => {
      await finish();

      pressBackdrop();
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
      expect(useStore.getState().finishWorktreeTab).toBeNull();

      // The dialog is gone with its listeners and the latch holds: a stray
      // Escape or outside pointerdown can never queue a second reap.
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
    });

    it("settles from Escape on the done row", async () => {
      await finish();

      pressEscape();
      await act(async () => {
        await flushMicrotasks();
      });

      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
    });

    it("settles an already-merged finish that skipped the merge", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(statusFixture({ alreadyMerged: true }));
      await openDialog();
      act(() => primaryButton().click()); // return
      await act(async () => {
        await flushMicrotasks();
      });

      // No merge ran, so there is no done row to dismiss: this close IS the
      // finish's completion and settles inside the run (issue #1061).
      expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    });

    it("never settles a keep finish, even with the work already merged earlier", async () => {
      await openDialog();
      await clickInput(outcomeRadios()[1]!); // keep the branch
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.releaseWorktree).toHaveBeenCalled();
      expect(backendMock.settleSession).not.toHaveBeenCalled();
    });

    it("never settles when the merge stopped on conflicts", async () => {
      backendMock.mergeWorktreeBranch.mockResolvedValue({
        kind: "conflicts",
        destination: "main",
        commits: 0,
        files: ["src/a.ts"],
        conflictsLeftIn: null,
      });
      await finish();

      expect(backendMock.settleSession).not.toHaveBeenCalled();
    });

    it("closes a conflict-stopped run without settling", async () => {
      backendMock.mergeWorktreeBranch.mockResolvedValue({
        kind: "conflicts",
        destination: "main",
        commits: 0,
        files: ["src/a.ts"],
        conflictsLeftIn: "project",
      });
      await finish();

      act(() => buttonByText("Cancel")!.click());
      await act(async () => {
        await flushMicrotasks();
      });

      // Nothing landed, so the finish's dismissal is just a cancel (#1061).
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.settleSession).not.toHaveBeenCalled();
    });

    it("never settles when the release failed (null)", async () => {
      backendMock.releaseWorktree.mockRejectedValueOnce(new Error("release failed"));
      await finish();

      expect(backendMock.settleSession).not.toHaveBeenCalled();
      // The run returns to idle as it did before; the dialog stays open.
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
    });

    it("confirms a mid-turn dismissal through the shared settle instead of reaping", async () => {
      await finish();
      // A successor started under the done row: dismissing must not interrupt
      // its turn silently — the slice stages the standard confirm (#1005).
      useStore.setState({ rpc: { [TAB]: rpcTabState({ status: "running" }) } });

      act(() => doneButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      // The dialog closed, but no reap left the backend.
      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.settleSession).not.toHaveBeenCalled();
      expect(useStore.getState().lifecycleConfirmation).toMatchObject({
        kind: "settle-running",
        tabIds: [TAB],
      });
    });

    it("refuses dismissal while the run is working", async () => {
      let finishRelease!: (value: WorktreeReleaseResult) => void;
      backendMock.releaseWorktree.mockReturnValue(
        new Promise<WorktreeReleaseResult>((resolve) => {
          finishRelease = resolve;
        }),
      );
      await openDialog();
      act(() => primaryButton().click()); // merge & return
      await act(async () => {
        await flushMicrotasks();
      });

      // Mid-release the run owns the session: dismissing would orphan it.
      pressEscape();
      pressBackdrop();
      await act(async () => {
        await flushMicrotasks();
      });
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
      expect(backendMock.settleSession).not.toHaveBeenCalled();

      await act(async () => {
        finishRelease(releaseResult);
        await flushMicrotasks();
      });
      expect(document.body.textContent).toContain("merged 2 commits into main");

      act(() => doneButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
    });

    it("refuses dismissal while a done-row push is in flight, then settles on the next", async () => {
      let finishPush!: (value: PushResult) => void;
      backendMock.pushBranch.mockReturnValue(
        new Promise<PushResult>((resolve) => {
          finishPush = resolve;
        }),
      );
      await finish();

      act(() => pushRow()!.click());
      await act(async () => {
        await flushMicrotasks();
      });
      expect(backendMock.pushBranch).toHaveBeenCalledWith("/p", "main");

      // The share is half-done: the row refuses every dismissal (R5).
      act(() => doneButton().click());
      pressBackdrop();
      await act(async () => {
        await flushMicrotasks();
      });
      expect(useStore.getState().finishWorktreeTab).toBe(TAB);
      expect(backendMock.settleSession).not.toHaveBeenCalled();

      await act(async () => {
        finishPush({ kind: "pushed", remote: "origin", upstreamRef: "origin/main", commits: 2 });
        await flushMicrotasks();
      });
      pressEscape();
      await act(async () => {
        await flushMicrotasks();
      });

      expect(useStore.getState().finishWorktreeTab).toBeNull();
      expect(backendMock.settleSession).toHaveBeenCalledTimes(1);
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
    });
  });

  describe("the return lands on the destination (issue #431)", () => {
    const notices = (): Array<{ text: string; level?: string }> => {
      const items = useStore.getState().rpc[TAB]?.items ?? [];
      return items.filter((item) => item.kind === "notice");
    };

    /** The finish run for the destination the caller chooses, to "project"
     *  (the checkout holds it) or "none" (a scratch merge moved it nowhere). */
    const finishInto = async (destination: string): Promise<void> => {
      await openDialog();
      await selectInto(destinationSelect(), destination);
      await act(async () => {
        await flushMicrotasks();
      });
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });
    };

    it("asks for no switch when the project checkout holds the destination", async () => {
      await finishInto("feature/x");

      // The merge ran in the project checkout, so HEAD is already there: the
      // default path must stay a path with no `git checkout` in it.
      expect(backendMock.releaseWorktree).toHaveBeenLastCalledWith(TAB, {
        keepBranch: false,
        mergedInto: "feature/x",
        checkoutOnReturn: null,
      });
    });

    it("asks for the switch when that same destination is held nowhere", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({ destination: "feature/x", destinationCheckout: "none" }),
      );
      await finishInto("feature/x");

      // A scratch merge leaves the project checkout on the branch it started
      // on, which is exactly the reported defect: the return has to move it.
      expect(backendMock.releaseWorktree).toHaveBeenLastCalledWith(TAB, {
        keepBranch: false,
        mergedInto: "feature/x",
        checkoutOnReturn: "feature/x",
      });
    });

    it("names the branch the session returned on", async () => {
      backendMock.releaseWorktree.mockResolvedValueOnce({
        ...releaseResult,
        checkoutSwitch: { kind: "switched", branch: "release/next" },
      });
      await openDialog();
      // A notice only lands on a tab with transcript state (openDialog seeds
      // rpc empty), so attach it before the run.
      useStore.setState({ rpc: { [TAB]: rpcTabState() } });
      await selectInto(destinationSelect(), "__new__");
      await act(async () => {
        await flushMicrotasks();
      });
      await typeInto(newBranchNameInput(), "release/next");
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(notices()[0]!.text).toContain(
        "merged p/deadbeef (2 commits) into release/next — this session now runs in /p on release/next",
      );
    });

    it("says the switch was refused when git would not move the checkout", async () => {
      backendMock.releaseWorktree.mockResolvedValueOnce({
        ...releaseResult,
        checkoutSwitch: {
          kind: "failed",
          branch: "release/next",
          error: "error: Your local changes to the following files would be overwritten by checkout",
        },
      });
      await openDialog();
      useStore.setState({ rpc: { [TAB]: rpcTabState() } });
      await selectInto(destinationSelect(), "__new__");
      await act(async () => {
        await flushMicrotasks();
      });
      await typeInto(newBranchNameInput(), "release/next");
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      const refusal = notices()[0]!;
      expect(refusal.text).toContain(
        "The switch to release/next was refused: error: Your local changes",
      );
      // The release completed; only the landing failed, so it is not info.
      expect(refusal.level).toBe("warn");
    });

    it("warns before the click and withholds the switch for a mid-turn sibling", async () => {
      await openDialog();
      const withBusy = stateWith(summary);
      withBusy.projects[0]!.sessions.push({
        ...summary,
        tabId: "tab-other",
        title: "Busy",
        worktree: null,
      });
      useStore.setState({
        state: withBusy,
        tabs: [tabInfo({ tabId: "tab-other", projectCwd: "/p", hidden: false })],
        rpc: { [TAB]: rpcTabState(), "tab-other": rpcTabState({ status: "running" }) },
      });
      await act(async () => {
        await flushMicrotasks();
      });
      await selectInto(destinationSelect(), "__new__");
      await act(async () => {
        await flushMicrotasks();
      });
      await typeInto(newBranchNameInput(), "release/next");

      expect(document.body.textContent).toContain(
        "session “Busy” is mid-turn — returning would move its checkout to release/next, so the checkout is left alone",
      );
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      // The finish still runs; only the switch is withheld — and it says so.
      expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
        keepBranch: false,
        mergedInto: "release/next",
        checkoutOnReturn: null,
      });
      const skipped = notices().find((item) => item.text.includes("was left on its own branch"));
      expect(skipped).toBeDefined();
      expect(skipped!.text).toContain(
        "the project checkout was left on its own branch — session “Busy” is mid-turn; the work is in release/next",
      );
    });

    it("never switches onto the session's own branch when keeping it", async () => {
      await openDialog();
      await clickInput(keepRadio());
      // The hint stays the plain keep-and-return promise: nothing lands anywhere.
      expect(document.body.textContent).toContain(
        "the checkout is removed; the branch p/deadbeef stays",
      );
      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.releaseWorktree).toHaveBeenLastCalledWith(TAB, {
        keepBranch: true,
        mergedInto: null,
        checkoutOnReturn: null,
      });
    });

    it("names the branch the session stays on when merging without returning (issue #723)", async () => {
      await openDialog();
      await clickInput(returnCheckbox());
      expect(document.body.textContent).toContain("the session stays in its checkout on p/deadbeef");
    });

  it("remembers lastFinishOutcome on the project and opens Push & PR with publish + PR on keep (Slice 3.1)", async () => {
    seed();
    const st = useStore.getState().state!;
    useStore.setState({
      state: {
        ...st,
        projects: st.projects.map((g) => ({
          ...g,
          project: { ...g.project, lastFinishOutcome: "keep" },
        })),
      },
    });
    render();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(keepRadio().checked).toBe(true);
    expect(document.body.querySelector('select[id$="-dest"]')).toBeNull();
    act(() => primaryButton().click());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(backendMock.setProjectLastFinishOutcome).toHaveBeenCalledWith("/p", "keep");
    expect(document.body.textContent).toContain(`kept branch ${BRANCH}`);
    // Closing a kept finish leaves the session live (never calls settleSession).
    const doneBtn = [...document.body.querySelectorAll<HTMLButtonElement>("footer button")].find(
      (b) => b.textContent?.trim() === "Done",
    )!;
    act(() => doneBtn.click());
    expect(backendMock.settleSession).not.toHaveBeenCalled();
  });
  });

  describe("worktree checked out directly on its destination branch (issue #1363)", () => {
    it("unblocks return, keeps the branch, preserves destination in the select, and settles without merging", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({
          destination: "main",
          destinationCheckout: "other",
          alreadyMerged: true,
          ahead: 0,
          behind: 0,
        }),
      );
      await openDialog("main");

      // Must not claim main is checked out in another worktree or force Push & PR.
      expect(document.body.textContent).not.toContain("checked out in another worktree");
      expect(document.body.textContent).toContain("this worktree is on main — nothing to merge");
      expect(document.body.textContent).toContain("finish on main");
      expect(document.body.textContent).toContain("the checkout is removed; the branch main stays");
      expect(mergeRadio().disabled).toBe(false);
      expect(mergeRadio().checked).toBe(true);
      expect(destinationSelect().value).toBe("main");

      const primary = primaryButton();
      expect(primary.disabled).toBe(false);
      expect(primary.textContent).toBe("return");

      act(() => primary.click());
      await act(async () => {
        await flushMicrotasks();
      });

      // Skips git merge, keeps the `main` branch ref alive, closes, and settles.
      expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
        keepBranch: true,
        mergedInto: null,
        checkoutOnReturn: null,
      });
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
      expect(useStore.getState().finishWorktreeTab).toBeNull();
    });

    it("allows returning an already-merged branch even when destination is checked out in another worktree", async () => {
      backendMock.getMergeBackStatus.mockResolvedValue(
        statusFixture({
          destination: "main",
          destinationCheckout: "other",
          alreadyMerged: true,
          ahead: 0,
          behind: 0,
        }),
      );
      await openDialog(BRANCH);

      expect(mergeRadio().disabled).toBe(false);
      expect(mergeRadio().checked).toBe(true);
      expect(document.body.textContent).not.toContain("checked out in another worktree");
      expect(primaryButton().textContent).toBe("return");

      act(() => primaryButton().click());
      await act(async () => {
        await flushMicrotasks();
      });

      expect(backendMock.mergeWorktreeBranch).not.toHaveBeenCalled();
      expect(backendMock.releaseWorktree).toHaveBeenCalledWith(TAB, {
        keepBranch: false,
        mergedInto: "main",
        checkoutOnReturn: null,
      });
      expect(backendMock.settleSession).toHaveBeenCalledWith(TAB);
    });
  });
});

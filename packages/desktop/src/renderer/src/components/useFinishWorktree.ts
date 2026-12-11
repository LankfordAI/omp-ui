import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type {
  DiscardedChange,
  MergeBackResult,
  MergeBackStatus,
  PushResult,
  SessionSummary,
} from "@omp-ui/core/types";
import { releaseNoticeLevel, releaseNoticeText } from "../lib/format";
import { IS_ELECTRON } from "../lib/platform";
import { projectKey } from "../lib/project-key";
import { displayMessage } from "../backend";
import type { GitResolutionTrigger } from "../lib/git-resolution-prompt";
import { worktreeMergeResolutionState } from "../lib/worktree-merge-resolution";
import {
  findOwner,
  findRecord,
  checkoutOccupant,
  occupantActivityPhrase,
  type CheckoutOccupant,
  useStore,
  worktreeSharers,
} from "../store";
import { isMintedWorktreeBranch, worktreeBranchPrefix } from "@omp-ui/core/worktree-branch";

/**
 * The Finish worktree dialog's state machine (issues #385–#389, #414): three
 * independent decisions — where the work goes (destination: resolved base,
 * any local branch, or a new branch cut from a chosen start point), how it
 * lands (merge commit vs keep branch, with an optional rename), and whether
 * the session returns to the project checkout — run in that order against
 * main. A merged merge-back ends on the done phase with the session still
 * live: the work is landed locally, publishing or pushing it stays an
 * explicit separate step, and dismissing that done row is what settles the
 * session — through the shared settle path (issue #1061). Presentation-free,
 * the way useMergeBack was: the dialog renders this.
 */

export type FinishOutcome = "merge" | "keep";

export type FinishStep = "creating" | "renaming" | "merging" | "syncing" | "returning" | "restoring";

export type FinishPhase =
  | { s: "idle" }
  /** The initial destination resolution / status read is in flight. */
  | { s: "loading" }
  | { s: "working"; step: FinishStep }
  | { s: "conflict"; files: string[]; leftIn: "project" | null; destination: string }
  | { s: "error"; message: string }
  /**
   * The run landed the work locally (issue #414): the merge merged, the
   * notices fired, and the dialog stays open on the done row so publishing
   * or pushing `destination` stays the user's explicit call.
   * `destinationAhead` / `destinationUpstream` are the destination against its
   * own upstream from a status re-read taken after the merge — the snapshot
   * the dialog rendered while choosing the destination predates the landing.
   * Stored refs only, never a fetch.
   */
  | {
      s: "done";
      kind: "merged" | "kept";
      branch: string;
      destination: string;
      commits: number;
      destinationAhead: number | null;
      destinationUpstream: string | null;
    };
/** The done row's push affordance (issue #414): one button, five states. */
export type FinishPushState =
  | { s: "idle" }
  /** A push of the destination is in flight. */
  | { s: "busy" }
  /** A session is mid-turn on the shared branch; the click awaits confirmation. */
  | { s: "confirm" }
  /** The push answered — `kind` names what the remote did with it. */
  | { s: "settled"; result: PushResult }
  /** The request itself failed (transport); git state never lands here. */
  | { s: "failed"; message: string };

type FinishResolution = {
  trigger: Extract<GitResolutionTrigger, { kind: "merge" }>;
  route: "current" | "fresh";
  blockedReason: string | null;
  /** The tab of another session mid-turn on the destination checkout; null unless blockedTarget. */
  blockedByTabId: string | null;
  /** True when no merge exists yet: dispatch first runs the merge into the project checkout. */
  startsMerge: boolean;
};

export interface FinishController {
  /** The worktree session; undefined once the record vanished — the dialog closes itself then. */
  record: SessionSummary | undefined;
  /** Local branches from the store, minus the worktree's own. */
  branches: string[];
  /** resolveMergeDestination(base).destination — the initial suggestion. */
  suggestedDestination: string | null;
  /** The selected destination; null while resolving. */
  destination: string | null;
  /** Non-null while "new branch…" is selected. */
  newBranch: { name: string; from: string } | null;
  outcome: FinishOutcome;
  /** Keep-branch rename field; equal to the record's branch means no rename. */
  rename: string;
  returnSession: boolean;
  /** Status for the effective destination (newBranch.from while newBranch is set). */
  status: MergeBackStatus | null;
  /**
   * Uncommitted files in the project checkout that the branch also changes —
   * exactly what `git merge` would refuse to overwrite (issue #1050). Null
   * when no merge would run in the project checkout (new branch, or the
   * destination held nowhere/elsewhere) or the working tree is unreadable;
   * [] when nothing overlaps. Non-empty blocks the merge outcome until the
   * user commits or stashes those files in the project checkout.
   */
  destinationDirtyFiles: string[] | null;
  phase: FinishPhase;
  resolution: FinishResolution | null;
  resolutionBusy: boolean;
  resolutionError: string | null;
  resolveWithAgent(): Promise<void>;
  /** Guards every dismissal path while a resolution request is pending. */
  close(): void;
  /** The done row's push affordance (issue #414); idle outside the done phase. */
  pushState: FinishPushState;
  /** The repo's push remote from the branch listing; null disables publishing. */
  defaultRemote: string | null;
  /** The repo's default branch — a pull request's base. */
  defaultBranch: string | null;
  /** The remote has no web face: `openPullRequest` said so instead of opening. */
  prUnavailable: boolean;
  /** The compare page reached a browser; the done row confirms it. */
  prOpened: boolean;
  /** A session mid-turn in the project checkout (this tab excluded); null when none. */
  busyTitle: string | null;
  occupant: CheckoutOccupant | null;
  /** The branch a return would move the project checkout onto (#431); null when
   *  the destination is where the checkout already stands. */
  checkoutTarget: string | null;
  /** True when a mid-turn session in the project checkout suppresses that switch. */
  checkoutBlockedByBusy: boolean;
  ownRunning: boolean;
  sharers: number;
  setDestination(name: string): void;
  chooseNewBranch(): void;
  setNewBranch(patch: Partial<{ name: string; from: string }>): void;
  setOutcome(outcome: FinishOutcome): void;
  setRename(name: string): void;
  setReturnSession(value: boolean): void;
  sync(): Promise<void>;
  run(): Promise<void>;
  /** Pushes (or publishes) the done phase's destination; honouring the busy confirm. */
  pushDone(): Promise<void>;
  /** Arms the busy confirm without pushing. */
  askPushConfirm(): void;
  /** Drops the busy confirm; nothing is pushed by dropping it. */
  dismissPushConfirm(): void;
  /** Opens the host's new-pull-request page for the pushed destination. */
  openPullRequest(): Promise<void>;
  /**
   * Tracked changes omp's git guard saved on `refs/omp/discarded` before a
   * git command in this checkout discarded them (omp 18.14, issue #973),
   * newest first; [] when none.
   */
  discarded: DiscardedChange[];
  /** Re-applies one save into the worktree with `git stash apply --index`. */
  restoreDiscarded(commit: string): Promise<void>;
  /** True when the merge outcome is blocked for the current destination. */
  mergeBlocked: boolean;
  /** null disables the primary button. */
  primaryLabel: string | null;
}

/** The plural helper every landed-commit line shares. */
export const commitsText = (count: number): string =>
  count === 1 ? `${count} commit` : `${count} commits`;

export function useFinishWorktree(tabId: string): FinishController {
  const record = useStore((s) => findRecord(s.state, tabId));
  // The session's owning instance (issue #416): every git step runs there.
  const instanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const projectCwd = record?.projectCwd;
  const branchKey = projectCwd === undefined ? undefined : projectKey(instanceId, projectCwd);
  const branchInfo = useStore((s) => {
    const info = branchKey === undefined ? undefined : s.branches[branchKey];
    return info ?? null;
  });
  const branchNames = branchInfo?.branches ?? null;
  // The repo's push remote and default branch (issue #414): what publishing
  // the landed destination would push to, and what a pull request compares it
  // against. Both come from the listing the dialog already refreshed.
  const defaultRemote = branchInfo?.defaultRemote ?? null;
  const defaultBranch = branchInfo?.defaultBranch ?? null;
  const occupant = useStore(
    useShallow((s) =>
      projectCwd === undefined ? null : checkoutOccupant(s, projectCwd, tabId, instanceId),
    ),
  );
  const busyTitle = occupant?.title ?? null;
  const ownRunning = useStore((s) => {
    if (s.rpc[tabId]?.status === "running") return true;
    const rec = findRecord(s.state, tabId);
    if (rec?.planReview?.role === "builder") {
      const partnerId = rec.planReview.partnerTabId;
      const partner = findRecord(s.state, partnerId);
      if (s.rpc[partnerId]?.status === "running" || partner?.turnRunning === true) return true;
    }
    return false;
  });
  const sharers = useStore((s) =>
    record?.worktree == null ? 0 : worktreeSharers(s.state, tabId, record.worktree.path).length,
  );

  const refreshBranches = useStore((s) => s.refreshBranches);
  const resolveMergeDestination = useStore((s) => s.resolveMergeDestination);
  const readMergeBackStatus = useStore((s) => s.readMergeBackStatus);
  const createBranch = useStore((s) => s.createBranch);
  const mergeWorktreeBranch = useStore((s) => s.mergeWorktreeBranch);
  const releaseWorktreeSession = useStore((s) => s.releaseWorktreeSession);
  const settleSessions = useStore((s) => s.settleSessions);
  const syncWorktreeSession = useStore((s) => s.syncWorktreeSession);
  const renameWorktreeSessionBranch = useStore((s) => s.renameWorktreeSessionBranch);
  const listDiscardedChanges = useStore((s) => s.listDiscardedChanges);
  const applyDiscardedChange = useStore((s) => s.applyDiscardedChange);
  const suggestBranchName = useStore((s) => s.suggestBranchName);
  const appendNotice = useStore((s) => s.appendNotice);
  const closeFinishWorktree = useStore((s) => s.closeFinishWorktree);
  const pushGitBranch = useStore((s) => s.pushGitBranch);
  const getPullRequestUrl = useStore((s) => s.getPullRequestUrl);
  const setProjectLastFinishOutcome = useStore((s) => s.setProjectLastFinishOutcome);
  const projectLastFinishOutcome = useStore((s) => {
    if (projectCwd === undefined || s.state === null) return null;
    const projects =
      instanceId === null
        ? s.state.projects
        : (s.state.remoteInstances.find((i) => i.id === instanceId)?.projects ?? []);
    return projects.find((p) => p.project.path === projectCwd)?.project.lastFinishOutcome ?? null;
  });
  const resolveWorktreeMerge = useStore((s) => s.resolveWorktreeMerge);
  // Primitive selectors keep the shared helper's fresh objects out of Zustand's snapshot.
  const resolutionRoute = useStore((s) => worktreeMergeResolutionState(s, tabId)?.route ?? null);
  const resolutionBlockedReason = useStore(
    (s) => worktreeMergeResolutionState(s, tabId)?.blockedReason ?? null,
  );
  const resolutionBlockedBy = useStore(
    (s) => worktreeMergeResolutionState(s, tabId)?.blockedByTabId ?? null,
  );

  const [suggestedDestination, setSuggestedDestination] = useState<string | null>(null);
  const [destination, setDestinationState] = useState<string | null>(null);
  const [newBranch, setNewBranch] = useState<{ name: string; from: string } | null>(null);
  /** True once the user edited the destination name; prefill never sets it. */
  const [newBranchNameTyped, setNewBranchNameTyped] = useState(false);
  const [outcome, setOutcomeState] = useState<FinishOutcome>(() => projectLastFinishOutcome ?? "merge");
  const [outcomeTouched, setOutcomeTouched] = useState(false);
  const [rename, setRename] = useState(record?.worktree?.branch ?? "");
  const [renameTyped, setRenameTyped] = useState(false);
  /** The model's branch-name suggestion for this session; null until it answers. */
  const [nameSuggestion, setNameSuggestion] = useState<string | null>(null);
  const [returnSession, setReturnSession] = useState(true);
  const [status, setStatus] = useState<MergeBackStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [phase, setPhase] = useState<FinishPhase>({ s: "loading" });
  const [pushState, setPushState] = useState<FinishPushState>({ s: "idle" });
  const [prUnavailable, setPrUnavailable] = useState(false);
  /** The URL reached a browser (Electron handoff or an opened tab); the done row confirms it. */
  const [prOpened, setPrOpened] = useState(false);
  const [resolutionBusy, setResolutionBusy] = useState(false);
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [discarded, setDiscarded] = useState<DiscardedChange[]>([]);
  const [resolutionAttempt, setResolutionAttempt] = useState<FinishResolution | null>(null);
  // React state cannot exclude two clicks in one event turn; this latch can.
  const resolutionPending = useRef(false);

  // Stale-reply guards: one counter for the destination resolution chain,
  // one for the status reads, so a slow reply can never overwrite a newer one.
  const resolveSeq = useRef(0);
  const statusSeq = useRef(0);
  const worktreeBranch = record?.worktree?.branch ?? null;
  const worktreePath = record?.worktree?.path ?? null;

  // The guard's saves for this checkout (issue #973): read once per open and
  // again after a restore. The sequence keeps a late answer off a newer read
  // and off an unmounted dialog.
  const discardedSeq = useRef(0);
  const fetchDiscarded = (): void => {
    const seq = ++discardedSeq.current;
    void listDiscardedChanges(tabId).then((saves) => {
      if (seq === discardedSeq.current) setDiscarded(saves);
    });
  };
  useEffect(() => {
    if (worktreePath === null) return;
    fetchDiscarded();
    return () => {
      discardedSeq.current++;
    };
  }, [worktreePath, worktreeBranch]);

  // Initialisation, in order: branch listing (local refs only), destination
  // suggestion from the recorded base, then the fallback chain
  // suggested ?? default branch ?? first branch that is not the session's.
  useEffect(() => {
    if (projectCwd === undefined || worktreeBranch === null) return;
    const seq = ++resolveSeq.current;
    void (async () => {
      await refreshBranches(projectCwd, { fetchUpstream: false }, instanceId).catch(() => {});
      if (seq !== resolveSeq.current) return;
      const resolved = await resolveMergeDestination(projectCwd, record?.worktree?.base ?? null, instanceId);
      if (seq !== resolveSeq.current) return;
      setSuggestedDestination(resolved.destination);
      const names = useStore.getState().branches[projectKey(instanceId, projectCwd)]?.branches ?? [];
      if (seq !== resolveSeq.current) return;
      const fallback =
        resolved.destination ??
        useStore.getState().branches[projectKey(instanceId, projectCwd)]?.defaultBranch ??
        names.find((name) => name !== worktreeBranch) ??
        null;
      if (!resolutionPending.current) setDestinationState((prev) => prev ?? fallback);
    })();
    // `record` is read through its scalar projections on purpose: re-running
    // on object identity would re-resolve on every broadcast.
  }, [projectCwd, worktreeBranch]);

  // One model call per dialog open (issue #428 moves generation here, off the
  // session branch): the answer seeds the destination new branch's name and,
  // below, the keep-branch rename field. `live` keeps a resolved answer from
  // landing after the dialog unmounted.
  useEffect(() => {
    if (projectCwd === undefined || worktreeBranch === null) return;
    let live = true;
    void (async () => {
      const name = await suggestBranchName(projectCwd, record?.title ?? "", instanceId);
      // An empty string would never pass the prefill gates below — treat it
      // as no suggestion so the late-arrival effect cannot spin.
      if (live) setNameSuggestion(name === null || name === "" ? null : name);
    })();
    return () => {
      live = false;
    };
  }, [projectCwd, worktreeBranch]);

  // Pre-fill the rename field from the model for placeholder branches, until
  // the user types — the current gate verbatim, now a live condition rather
  // than an early return in the async call (issue #389's dialog half).
  useEffect(() => {
    if (nameSuggestion === null || renameTyped) return;
    if (resolutionPending.current) return;
    if (worktreeBranch === null || projectCwd === undefined) return;
    if (!isMintedWorktreeBranch(worktreeBranch, worktreeBranchPrefix(projectCwd))) return;
    setRename(nameSuggestion);
  }, [nameSuggestion, renameTyped, worktreeBranch, projectCwd]);

  // A suggestion that resolves after "new branch…" was revealed lands in the
  // destination name field while it is still untouched (issue #428).
  useEffect(() => {
    if (newBranch === null || newBranchNameTyped || newBranch.name !== "") return;
    if (resolutionPending.current) return;
    if (nameSuggestion === null) return;
    setNewBranch((prev) => (prev === null ? prev : { ...prev, name: nameSuggestion }));
  }, [newBranch, newBranchNameTyped, nameSuggestion]);

  // The effective destination: the merge target is the new branch itself,
  // but its feasibility reads against the start point — merging into a fresh
  // branch at X is byte-identical to merging into X. The STATUS key must
  // change when the MODE changes too: entering "new branch…" whose start
  // point equals the old destination leaves the effective name (and the
  // merge payload — a create step is prepended) different while `effectiveDestination`
  // would not move, so keying the fetch on it alone strands the busy phase.
  const effectiveDestination = newBranch !== null ? newBranch.from : destination;
  const statusKey = newBranch === null ? `at:${destination ?? ""}` : `new:${newBranch.from}`;

  // The branch the return would move the project checkout onto (#431). A new
  // destination branch is held nowhere by construction — git branch created it
  // without a checkout — and an existing destination checked out nowhere is the
  // same case: the merge ran in a scratch worktree, so the project checkout is
  // not on it. A destination the project checkout holds needs nothing; one held
  // by another worktree never reaches this point. Note the status cannot answer
  // this in new-branch mode: its destinationCheckout describes the start point,
  // not the branch the dialog just created.
  const switchCandidate = newBranch !== null ? newBranch.name.trim() : destination;
  const checkoutTarget =
    returnSession &&
    outcome === "merge" &&
    switchCandidate !== null &&
    switchCandidate !== "" &&
    switchCandidate !== worktreeBranch &&
    (newBranch !== null || status?.destinationCheckout === "none")
      ? switchCandidate
      : null;
  // The destination-checkout overlap (issue #1050): the files git would
  // refuse to overwrite when the merge runs in the project checkout itself.
  // null means no live tree is at stake — a scratch merge (new branch, or a
  // destination held nowhere/elsewhere) never touches the project's working
  // tree, so the overlap never gates it. The list pairs with the primary
  // gate below; `git merge` stays the final word on any late edit, and core
  // refuses the same overlap before git ever sees the strategy transcript.
  const destinationDirtyFiles =
    newBranch === null && status !== null && status.destinationCheckout === "project"
      ? status.destinationDirtyFiles
      : null;
  const destinationDirty = destinationDirtyFiles !== null && destinationDirtyFiles.length > 0;

  // The project busy guard: switching moves a mid-turn session's files.
  const checkoutBlockedByBusy = checkoutTarget !== null && busyTitle !== null;

  const fetchStatus = (): void => {
    if (projectCwd === undefined || worktreeBranch === null || effectiveDestination === null)
      return;
    const seq = ++statusSeq.current;
    setStatusLoading(true);
    readMergeBackStatus(
      projectCwd,
      worktreeBranch,
      effectiveDestination,
      record?.worktree?.path ?? null,
      instanceId,
    )
      .then((next) => {
        if (seq !== statusSeq.current) return;
        setStatusLoading(false);
        setStatus(next);
        setPhase((prev) => (prev.s === "loading" ? { s: "idle" } : prev));
        // A dirty checkout cannot be returned (issue #388): both UI and main
        // refuse, so the checkbox follows the status, not the other way round.
        if (next.worktreeDirty === true && !resolutionPending.current) setReturnSession(false);
      })
      .catch((error: unknown) => {
        if (seq !== statusSeq.current) return;
        setStatusLoading(false);
        setStatus(null);
        setPhase((prev) => prev.s === "conflict" ? prev : { s: "error", message: displayMessage(error) });
      });
  };

  useEffect(() => {
    fetchStatus();
    // `fetchStatus` closes over the current record; the key changes whenever
    // anything it reads changes (mode flips included).
  }, [projectCwd, worktreeBranch, statusKey]);

  const projectConflict = phase.s === "conflict" && phase.leftIn === "project" ? phase : null;
  // The preview-conflict state (issue #828): no merge has run, the merge-tree
  // probe predicts conflicts, and the destination is checked out in the
  // project — exactly where a dispatch can start the real merge and leave a
  // stopped one for the agent. A scratch merge (new branch, or a destination
  // checked out nowhere or elsewhere) never reaches this arm: its conflicts
  // auto-abort, so the sync story there stays #387's. The dirty overlap
  // (#1050) suppresses this arm too — dispatching would start the very merge
  // git refuses to begin over uncommitted files; the overlap row above is
  // the instruction until the user commits or stashes. The arm for an
  // already-stopped merge stays open regardless: resolving a running merge is
  // never blocked by this (#727).
  const previewConflict =
    resolutionRoute !== null && projectCwd !== undefined && worktreeBranch !== null &&
    outcome === "merge" && newBranch === null &&
    phase.s !== "working" && phase.s !== "done" && projectConflict === null &&
    status !== null && !status.mergeInProgress && !status.alreadyMerged &&
    status.destinationCheckout === "project" &&
    status.preview.kind === "conflicts" &&
    !destinationDirty &&
    (branchInfo?.mergeInProgress ?? false) === false;
  const resolution: FinishResolution | null = resolutionBusy
    ? resolutionAttempt
    : resolutionRoute !== null && projectCwd !== undefined && worktreeBranch !== null &&
        phase.s !== "working" && phase.s !== "done" &&
        (projectConflict !== null || status?.mergeInProgress === true || branchInfo?.mergeInProgress === true)
      ? {
          route: resolutionRoute,
          blockedReason: resolutionBlockedReason,
          blockedByTabId: resolutionBlockedBy,
          startsMerge: false,
          trigger: {
            kind: "merge",
            cwd: projectCwd,
            // A reopened dialog knows only the project checkout's current branch,
            // not which source actually started its existing merge.
            branch: projectConflict?.destination ?? branchInfo?.current ?? null,
            finish: {
              sourceBranch: worktreeBranch,
              destinationBranch: projectConflict?.destination ?? branchInfo?.current ?? null,
              files: projectConflict?.files ?? [],
            },
          },
        }
      : previewConflict
        ? {
            route: resolutionRoute,
            blockedReason: resolutionBlockedReason,
            blockedByTabId: resolutionBlockedBy,
            startsMerge: true,
            trigger: {
              kind: "merge",
              cwd: projectCwd,
              branch: branchInfo?.current ?? null,
              finish: {
                sourceBranch: worktreeBranch,
                destinationBranch: status.destination,
                // Advisory until the merge runs; the real result replaces them.
                files: status.preview.kind === "conflicts" ? status.preview.files : [],
              },
            },
          }
        : null;

  // Internal closes must never dismiss a dialog another tab already reopened:
  // only the tab that still owns the panel may close it.
  const closeOwnDialog = (): void => {
    if (useStore.getState().finishWorktreeTab === tabId) closeFinishWorktree();
  };

  // Latched per mount: App keys the dialog by tab, so one dismissal = one settle.
  const finishSettled = useRef(false);

  const close = (): void => {
    if (resolutionPending.current) return;
    // The run owns the session while it moves refs, releases the worktree, or
    // pushes: dismissing now would orphan it mid-flight (R5).
    if (phase.s === "working" || pushState.s === "busy") return;
    // Keep-branch dismissal leaves the session live (CONTEXT.md #924); only a
    // merged finish settles on dismissal (#1061).
    const completesMergedFinish = phase.s === "done" && phase.kind === "merged";
    closeFinishWorktree();
    if (completesMergedFinish && !finishSettled.current) {
      finishSettled.current = true;
      void settleSessions([tabId]);
    }
  };

  const resolveWithAgent = async (): Promise<void> => {
    if (resolutionPending.current || resolution === null || resolution.blockedReason !== null) return;
    // Freeze both the route and advisory facts for this attempt; later selections
    // and broadcasts must never retarget an already admitted request.
    const attempt = {
      ...resolution,
      trigger: {
        ...resolution.trigger,
        finish: resolution.trigger.finish === undefined ? undefined : {
          ...resolution.trigger.finish,
          files: [...resolution.trigger.finish.files],
        },
      },
    };
    resolutionPending.current = true;
    setResolutionAttempt(attempt);
    setResolutionBusy(true);
    setResolutionError(null);
    try {
      // The preview-conflict handoff (issue #828) starts the real merge in the
      // project checkout first — the same core call the primary button makes,
      // so the merge message and merge semantics stay identical — and only a
      // merge left stopped there earns a dispatch. The playbook resolves an
      // existing merge, never one it would have to start.
      let dispatch = attempt;
      if (attempt.startsMerge && record !== undefined && worktreeBranch !== null && status !== null) {
        const cwd = record.projectCwd;
        const mergeBranch = worktreeBranch;
        const mergeTarget = status.destination;
        setPhase({ s: "working", step: "merging" });
        let result: MergeBackResult;
        try {
          result = await mergeWorktreeBranch(cwd, mergeBranch, mergeTarget, instanceId);
        } catch (error) {
          setPhase({ s: "error", message: displayMessage(error) });
          return;
        }
        if (result.kind === "conflicts" && result.conflictsLeftIn === "project") {
          // Real facts now: the merged tree's conflict list replaces the
          // preview's advisory one, and the destination is whatever the merge
          // actually merged into. The conflict phase matches what a stopped
          // merge run() leaves — it survives the status refetch and keeps the
          // affordance retryable (and the conflict row honest) if the dispatch
          // is refused.
          const finish = attempt.trigger.finish ?? {
            sourceBranch: mergeBranch,
            destinationBranch: mergeTarget,
            files: [] as string[],
          };
          dispatch = {
            ...attempt,
            startsMerge: false,
            trigger: {
              ...attempt.trigger,
              branch: result.destination,
              finish: { ...finish, destinationBranch: result.destination, files: result.files },
            },
          };
          setResolutionAttempt(dispatch);
          appendNotice(
            tabId,
            `the merge of ${result.destination} stopped on ${result.files.length} file(s) in the project checkout — resolve them there, or sync and finish again`,
            "warn",
          );
          setPhase({ s: "conflict", files: result.files, leftIn: "project", destination: result.destination });
          fetchStatus();
        } else if (result.kind === "merged") {
          // Landed clean — the preview was stale. No dispatch, no return, no
          // release: the done row reports the landing and Finish can be
          // reopened to return, exactly the #727 contract.
          appendNotice(
            tabId,
            `merged ${mergeBranch} (${commitsText(result.commits)}) into ${result.destination}`,
            "info",
          );
          const landed = await readMergeBackStatus(
            cwd,
            mergeBranch,
            mergeTarget,
            record.worktree?.path ?? null,
            instanceId,
          ).catch(() => null);
          setPushState({ s: "idle" });
          setPrUnavailable(false);
          setPrOpened(false);
          setPhase({
            s: "done",
            kind: "merged",
            branch: mergeBranch,
            destination: result.destination,
            commits: result.commits,
            destinationAhead: (landed ?? status).destinationAhead,
            destinationUpstream: (landed ?? status).destinationUpstream,
          });
          return;
        } else if (result.kind === "conflicts") {
          // The destination moved out of the project checkout between the
          // status read and the click: core merged in a scratch worktree and
          // aborted the conflicts. Nothing to resolve, nothing to dispatch.
          setPhase({ s: "conflict", files: result.files, leftIn: null, destination: result.destination });
          appendNotice(
            tabId,
            `the merge into ${result.destination} would conflict on ${result.files.length} file(s) and was aborted — sync ${result.destination} into the worktree, resolve there, then finish again`,
            "warn",
          );
          fetchStatus();
          return;
        } else {
          // already-merged: the facts line already says the work is in.
          fetchStatus();
          setPhase({ s: "idle" });
          return;
        }
      }
      const accepted = await resolveWorktreeMerge(tabId, dispatch.trigger, dispatch.route);
      if (accepted) closeOwnDialog();
      else setResolutionError("The agent did not accept the resolution request. The merge is unchanged; try again, or resolve it manually.");
    } catch (error) {
      setResolutionError(`${"The agent did not accept the resolution request. The merge is unchanged; try again, or resolve it manually."} ${displayMessage(error)}`);
    } finally {
      resolutionPending.current = false;
      setResolutionBusy(false);
      setResolutionAttempt(null);
    }
  };

  const setDestination = (name: string): void => {
    if (resolutionPending.current) return;
    setStatusLoading(true);
    setNewBranch(null);
    setDestinationState(name);
    setPhase((prev) => prev.s === "conflict" ? prev : { s: "loading" });
  };

  const chooseNewBranch = (): void => {
    if (resolutionPending.current) return;
    setStatusLoading(true);
    setNewBranch({
      name: nameSuggestion ?? "",
      from: suggestedDestination ?? branchNames?.find((name) => name !== worktreeBranch) ?? "",
    });
    setPhase((prev) => prev.s === "conflict" ? prev : { s: "loading" });
  };

  const run = async (): Promise<void> => {
    if (resolutionPending.current) return;
    if (record === undefined || record.worktree === null || status === null) return;
    if (phase.s === "working" || phase.s === "loading" || statusLoading) return;
    const cwd = record.projectCwd;
    let branch = record.worktree.branch;
    let target = effectiveDestination;
    if (target === null) return;

    // 1. A chosen new branch is cut before anything merges into it (issue #385).
    if (outcome === "merge" && newBranch !== null) {
      const name = newBranch.name.trim();
      if (name === "") return;
      setPhase({ s: "working", step: "creating" });
      try {
        await createBranch(cwd, name, newBranch.from, instanceId);
      } catch (error) {
        setPhase({ s: "error", message: displayMessage(error) });
        return;
      }
      target = name;
    }

    // 2. Rename before any merge, so the surviving branch and its record carry
    // the final name (issue #386). A slice-reported failure just returns to idle.
    const renameTo = rename.trim();
    if (outcome === "keep" && renameTo !== "" && renameTo !== branch) {
      setPhase({ s: "working", step: "renaming" });
      const renamed = await renameWorktreeSessionBranch(tabId, renameTo);
      if (!renamed) {
        setPhase({ s: "idle" });
        return;
      }
      branch = renameTo;
    }

    // 3. The merge proper, unless the work is already in (or kept). The
    // result survives the run: the done phase says what landed (issue #414).
    let mergedCommits: number | null = null;
    let mergeResult: MergeBackResult | null = null;
    /** Status re-read after the merge landed; its push facts postdate it. */
    let landed: MergeBackStatus | null = null;
    if (outcome === "merge" && !status.alreadyMerged) {
      setPhase({ s: "working", step: "merging" });
      let result: MergeBackResult;
      try {
        result = await mergeWorktreeBranch(cwd, branch, target, instanceId);
      } catch (error) {
        setPhase({ s: "error", message: displayMessage(error) });
        return;
      }
      if (result.kind === "conflicts") {
        setPhase({ s: "conflict", files: result.files, leftIn: result.conflictsLeftIn, destination: result.destination });
        appendNotice(
          tabId,
          result.conflictsLeftIn === "project"
            ? `the merge of ${result.destination} stopped on ${result.files.length} file(s) in the project checkout — resolve them there, or sync and finish again`
            : `the merge into ${result.destination} would conflict on ${result.files.length} file(s) and was aborted — sync ${result.destination} into the worktree, resolve there, then finish again`,
          "warn",
        );
        fetchStatus();
        return;
      }
      mergeResult = result;
      mergedCommits = result.kind === "merged" ? result.commits : null;
      if (result.kind === "merged") {
        // The dialog's last status was read while the destination still lacked
        // these commits, so its destinationAhead describes the BEFORE state —
        // usually 0, which would leave the done row with nothing to offer.
        // Re-read now, while the worktree path still exists: local refs only,
        // this read never fetches (issue #414).
        landed = await readMergeBackStatus(
          cwd,
          branch,
          target,
          record.worktree?.path ?? null,
          instanceId,
        ).catch(() => null);
      }
      if (!returnSession && result.kind === "merged") {
        // Staying in the worktree: the release notice that would carry this
        // never comes, so name the landing here.
        appendNotice(
          tabId,
          `merged ${branch} (${commitsText(result.commits)}) into ${target}`,
          "info",
        );
      }
    }

    // 4. The session decision. releaseWorktreeSession guards the relaunch
    // prep and reports its own failures (null).
    if (returnSession) {
      setPhase({ s: "working", step: "returning" });
      const switchTo = checkoutBlockedByBusy ? null : checkoutTarget;
      // When a worktree is checked out directly on the destination branch
      // (e.g. `main` onto `main`, #1363), nothing is merged and the branch
      // itself must survive reclamation.
      const sameBranch = outcome === "merge" && target === branch;
      const keepBranch = outcome === "keep" || sameBranch;
      const release = await releaseWorktreeSession(tabId, {
        keepBranch,
        mergedInto: outcome === "merge" && !sameBranch ? target : null,
        checkoutOnReturn: switchTo,
      });
      if (release === null) {
        setPhase({ s: "idle" });
        fetchStatus();
        return;
      }
      appendNotice(
        tabId,
        releaseNoticeText(release, outcome === "merge" ? mergedCommits : null, keepBranch),
        releaseNoticeLevel(release),
      );
      if (checkoutTarget !== null && switchTo === null) {
        appendNotice(
          tabId,
          `the project checkout was left on its own branch — session “${busyTitle ?? ""}” ${occupantActivityPhrase(occupant?.reason ?? "running")}; the work is in ${checkoutTarget}`,
          "warn",
        );
      }
    }
    // Record the project's last successful outcome so future finishes open on
    // the workflow this repo actually uses (merge vs Push & PR).
    void setProjectLastFinishOutcome(cwd, outcome, instanceId).catch(() => {});

    // 5. Landed, but not shared (issue #414 / Slice 3.1): a merge that moved
    // commits OR a keep-branch finish stops on the done row so pushing /
    // publishing / opening a PR is one deliberate click.
    if (mergeResult !== null && mergeResult.kind === "merged") {
      setPushState({ s: "idle" });
      setPrUnavailable(false);
      setPrOpened(false);
      setPhase({
        s: "done",
        kind: "merged",
        branch,
        destination: target,
        commits: mergeResult.commits,
        destinationAhead: (landed ?? status).destinationAhead,
        destinationUpstream: (landed ?? status).destinationUpstream,
      });
      return;
    }
    if (outcome === "keep") {
      setPushState({ s: "idle" });
      setPrUnavailable(false);
      setPrOpened(false);
      setPhase({
        s: "done",
        kind: "kept",
        branch,
        destination: branch,
        commits: status.ahead,
        destinationAhead: null,
        destinationUpstream: null,
      });
      return;
    }
    // Already-merged return: there is no done row, so this close IS the finish's
    // completion — settle now, on the shared path (issue #1061 re-timed).
    if (outcome === "merge") void settleSessions([tabId]);
    closeOwnDialog();
  };
  const sync = async (): Promise<void> => {
    if (resolutionPending.current) return;
    if (record === undefined || record.worktree == null || effectiveDestination === null) return;
    setPhase({ s: "working", step: "syncing" });
    const result = await syncWorktreeSession(tabId, effectiveDestination);
    if (result === null) {
      setPhase({ s: "idle" });
      return;
    }
    if (result.kind === "conflicts") {
      appendNotice(
        tabId,
        `the sync of ${result.source} stopped on ${result.files.length} file(s) in ${record.worktree.path} — resolve them in the worktree, then git merge --continue, then finish again`,
        "warn",
      );
      // The dialog has done its job; the work moves to the checkout, where
      // the session owning the change resolves it (issue #387).
      closeOwnDialog();
      return;
    }
    fetchStatus();
    setPhase({ s: "idle" });
  };

  // Re-applies a guard save (issue #973). Like sync it changes the checkout
  // under the session, so the dialog refuses while the session is mid-turn.
  // A clean apply re-reads the status (the checkout is dirty again, so the
  // return checkbox follows) and the list; conflicts are left in the worktree
  // for the session that owns them, the sync story.
  const restoreDiscarded = async (commit: string): Promise<void> => {
    if (resolutionPending.current || ownRunning) return;
    if (record === undefined || record.worktree == null) return;
    if (phase.s === "working" || phase.s === "done") return;
    const path = record.worktree.path;
    const short = commit.slice(0, 7);
    setPhase({ s: "working", step: "restoring" });
    const result = await applyDiscardedChange(tabId, commit);
    if (result === null) {
      setPhase({ s: "idle" });
      return;
    }
    if (result.kind === "conflicts") {
      appendNotice(
        tabId,
        `restoring the changes omp saved as ${short} stopped on ${result.files.length} file(s) in ${path} — resolve them in the worktree; the save stays on refs/omp/discarded`,
        "warn",
      );
      closeOwnDialog();
      return;
    }
    appendNotice(
      tabId,
      result.indexRestored ? `restored the changes omp saved as ${short} into ${path}` : `restored the changes omp saved as ${short} into ${path}, all unstaged — git could not rebuild the staged split`,
      result.indexRestored ? "info" : "warn",
    );
    fetchDiscarded();
    fetchStatus();
    setPhase({ s: "idle" });
  };

  // The done row's push (issue #414). The branch is shared state, so a
  // session mid-turn on this checkout — another tab in the project, or this
  // one still streaming — earns the same confirm the branch chip's push row
  // earns; the second call from inside that confirm pushes. `pushGitBranch`
  // refuses while a pull runs on the same repo, and the slice refreshes the
  // listing after a push that moved a ref.
  const pushDone = async (): Promise<void> => {
    if (resolutionPending.current) return;
    if (phase.s !== "done" || projectCwd === undefined) return;
    if (pushState.s === "busy") return;
    if (pushState.s !== "confirm" && (busyTitle !== null || ownRunning)) {
      setPushState({ s: "confirm" });
      return;
    }
    setPushState({ s: "busy" });
    try {
      const result = await pushGitBranch(projectCwd, phase.destination, instanceId);
      setPushState({ s: "settled", result });
    } catch (error) {
      // Only a transport failure throws here; git's refusals arrive as kinds.
      setPushState({ s: "failed", message: displayMessage(error) });
    }
  };

  const askPushConfirm = (): void => {
    if (resolutionPending.current) return;
    if (phase.s !== "done" || pushState.s === "busy") return;
    setPushState({ s: "confirm" });
  };

  const dismissPushConfirm = (): void => {
    if (resolutionPending.current) return;
    if (pushState.s !== "confirm") return;
    setPushState({ s: "idle" });
  };

  // The pull-request page is built by main from the remote's web face; a null
  // answer is an in-place line, never a half-built URL (issue #414). The one
  // way this fails outright — a transport error — reads the same, because the
  // user's next move is identical either way.
  const openPullRequest = async (): Promise<void> => {
    if (resolutionPending.current) return;
    if (phase.s !== "done" || projectCwd === undefined) return;
    // A detached HEAD has no default branch to compare against; that is the
    // same dead end as a remote with no web face, and it says so the same way.
    if (defaultBranch === null) {
      setPrUnavailable(true);
      return;
    }
    try {
      const url = await getPullRequestUrl(
        projectCwd,
        defaultBranch,
        phase.destination,
        instanceId,
      );
      if (url === null) {
        setPrUnavailable(true);
        return;
      }
      const openedWindow = window.open(url, "_blank", "noopener,noreferrer");
      // Electron's setWindowOpenHandler always denies the popup after routing to
      // openExternalSafe, so null IS the handoff there; in a plain browser or the
      // WebView shell null means a blocker refused the tab, which is not feedback.
      if (IS_ELECTRON || openedWindow !== null) {
        setPrOpened(true);
        setPrUnavailable(false);
      }
    } catch {
      setPrUnavailable(true);
    }
  };

  // The merge radio's blockers are destination-checkout-specific: a scratch
  // merge is immune to a mid-merge or busy PROJECT checkout, and the new
  // branch never lives in any checkout before the merge. The dirty overlap
  // (#1050) joins them only for a merge that runs in the project checkout:
  // enabling the button would hand git a refusal it already predicted.
  // Already-merged finishes skip `git merge` completely (#1363), so
  // destination-checkout blockers never prevent returning an already-landed
  // worktree (including a worktree checked out directly on `main`).
  const mergeBlocked =
    newBranch === null &&
    status !== null &&
    !status.alreadyMerged &&
    (status.destinationCheckout === "other" ||
      (status.destinationCheckout === "project" &&
        (status.mergeInProgress || destinationDirty)));
  // If merge is blocked on open and the user hasn't picked an outcome yet,
  // fall back to Push & PR (keep branch) automatically.
  useEffect(() => {
    if (!outcomeTouched && mergeBlocked && outcome === "merge") {
      setOutcomeState("keep");
    }
  }, [outcomeTouched, mergeBlocked, outcome]);
  const renaming = rename.trim() !== "" && rename.trim() !== (worktreeBranch ?? "");

  let primaryLabel: string | null;
  if (statusLoading || destination === null || status === null || !status.branchExists) primaryLabel = null;
  else if (outcome === "merge") {
    if (mergeBlocked) primaryLabel = null;
    else if (newBranch !== null && newBranch.name.trim() === "") primaryLabel = null;
    else if (returnSession)
      primaryLabel = (status.alreadyMerged ? "Return" : "Merge & return");
    else primaryLabel = status.alreadyMerged ? null : "Merge";
  } else {
    if (returnSession)
      primaryLabel = (renaming ? "Rename & return" : "Return, keep branch");
    else primaryLabel = renaming ? "Rename" : null;
  }

  return {
    record,
    branches: (branchNames ?? []).filter((name) => name !== worktreeBranch),
    suggestedDestination,
    destination,
    newBranch,
    outcome,
    rename,
    returnSession,
    status,
    destinationDirtyFiles,
    phase,
    resolution,
    resolutionBusy,
    resolutionError,
    resolveWithAgent,
    close,
    pushState,
    defaultRemote,
    defaultBranch,
    prUnavailable,
    prOpened,
    busyTitle,
    occupant,
    checkoutTarget,
    checkoutBlockedByBusy,
    ownRunning,
    sharers,
    setDestination,
    chooseNewBranch,
    setNewBranch: (patch) => {
      if (resolutionPending.current) return;
      if (newBranch !== null && patch.from !== undefined && patch.from !== newBranch.from)
        setStatusLoading(true);
      // A patch carrying `name` is the input typing (the `from` select writes
      // no name key); latch so no prefill ever displaces it (issue #428).
      if (patch.name !== undefined) setNewBranchNameTyped(true);
      setNewBranch((prev) => (prev === null ? prev : { ...prev, ...patch }));
    },
    setOutcome: (value) => {
      if (!resolutionPending.current) {
        setOutcomeTouched(true);
        setOutcomeState(value);
      }
    },
    setRename: (name) => {
      if (resolutionPending.current) return;
      setRenameTyped(true);
      setRename(name);
    },
    setReturnSession: (value) => {
      if (!resolutionPending.current) setReturnSession(value);
    },
    sync,
    run,
    pushDone,
    askPushConfirm,
    dismissPushConfirm,
    openPullRequest,
    discarded,
    restoreDiscarded,
    mergeBlocked,
    primaryLabel,
  };
}

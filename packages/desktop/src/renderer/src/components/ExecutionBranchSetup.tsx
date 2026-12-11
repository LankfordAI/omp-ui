import { useCallback, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { branchNameFromPlanPath } from "../lib/branch-name";
import { cn } from "../lib/cn";
import { planSeedText } from "../lib/plan-seed";
import { projectKey } from "../lib/project-key";
import { checkoutOccupant, findOwner, occupantActivityPhrase, useStore, type CheckoutOccupant } from "../store";
import { Button } from "./ui";

/**
 * The plan review's Git-branch sub-feature (issue #299): where the
 * implementation runs — the current branch, a new one created at execute
 * time, or an existing one checked out first. Switching branches moves the
 * working tree, so a checkout that a mid-turn session runs in earns a
 * confirm, and a refused checkout leaves the gate blocked.
 *
 * The hook owns the state, the prefill effects, and the checkout dance; the
 * fieldset renders it as a controlled component. The hook lives in the
 * parent (PlanReview) because the footer needs reactive values
 * (`checkingOut`, `branchInvalid`, `summary`) to disable and label the
 * execute button.
 */

export type BranchChoice = "current" | "new" | "existing";

export interface ExecutionBranch {
  isRepo: boolean;
  branchChoice: BranchChoice;
  /** Switches the choice and clears a stale error / pending confirm. */
  selectChoice: (choice: BranchChoice) => void;
  newName: string;
  onNewNameChange: (value: string) => void;
  existingName: string | null;
  selectExisting: (name: string) => void;
  branchFilter: string;
  onBranchFilterChange: (value: string) => void;
  branchError: string | null;
  confirmBusy: boolean;
  dismissConfirm: () => void;
  /** The other session occupying this checkout that earns the confirm. */
  busyTitle: string | null;
  occupant: CheckoutOccupant | null;
  checkingOut: boolean;
  /** New-name empty, or existing unchosen, in a repo. */
  branchInvalid: boolean;
  currentBranch: string | null;
  /** Exact unlocalized branch target for prompt composition. */
  targetBranch: string | null;
  branches: string[];
  /** The footer's "· <branch>" fragment; null off-repo. */
  summary: string | null;
  /** The model's branch-name suggestion for this proposal; null until it
   * resolves and whenever the model declined or was unavailable. Surfaces
   * that render their own name fields consume it instead of re-calling. */
  suggestion: string | null;
  /**
   * The checkout dance. Resolves true when the caller may fire executePlan;
   * false when the gate stays blocked (confirm pending, invalid name, or a
   * refused checkout).
   */
  resolve: () => Promise<boolean>;
}

export function useExecutionBranch({
  tabId,
  proposalKey,
  projectCwd,
  planFilePath,
  planText,
  planTitle,
}: {
  tabId: string;
  proposalKey: unknown;
  projectCwd: string | undefined;
  planFilePath: string | undefined;
  planText: string | null;
  planTitle: string | null;
}): ExecutionBranch {
  // The gate-blocked tab's owning instance (issue #416): its branch list and
  // checkout run on that host.
  const instanceId = useStore((s) => findOwner(s.state, tabId)?.instanceId ?? null);
  const branchInfo = useStore((s) => (projectCwd ? s.branches[projectKey(instanceId, projectCwd)] : undefined));
  const refreshBranches = useStore((s) => s.refreshBranches);
  const checkoutGitBranch = useStore((s) => s.checkoutGitBranch);
  const suggestBranchName = useStore((s) => s.suggestBranchName);
  // Another live session occupying this checkout (other than this gate-blocked tab):
  // a checkout or `checkout -b` moves HEAD / the working tree under it.
  const occupant = useStore(useShallow((s) => checkoutOccupant(s, projectCwd, tabId, instanceId)));
  const busyTitle = occupant?.title ?? null;

  const [seededFor, setSeededFor] = useState(proposalKey);
  const [branchChoice, setBranchChoice] = useState<BranchChoice>("current");
  const [newName, setNewName] = useState(() =>
    planFilePath === undefined ? "" : branchNameFromPlanPath(planFilePath),
  );
  const [existingName, setExistingName] = useState<string | null>(null);
  const [branchFilter, setBranchFilter] = useState("");
  const [branchError, setBranchError] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);

  if (proposalKey !== seededFor) {
    setSeededFor(proposalKey);
    setBranchChoice("current");
    setNewName(planFilePath === undefined ? "" : branchNameFromPlanPath(planFilePath));
    setExistingName(null);
    setBranchFilter("");
    setBranchError(null);
    setConfirmBusy(false);
    setCheckingOut(false);
    setSuggestion(null);
  }

  const isRepo =
    projectCwd !== undefined && branchInfo !== undefined && branchInfo.repoRoot !== null;

  // Branch list on open — another client may have switched branches.
  useEffect(() => {
    if (projectCwd !== undefined && branchInfo === undefined) void refreshBranches(projectCwd, undefined, instanceId);
  }, [projectCwd, instanceId, branchInfo, refreshBranches]);

  // Mechanical prefill as soon as the review exists.
  useEffect(() => {
    if (planFilePath !== undefined) {
      setNewName((cur) => (cur === "" ? branchNameFromPlanPath(planFilePath) : cur));
    }
  }, [planFilePath, proposalKey]);

  // The model's suggestion replaces the fallback only while the field is
  // untouched (the current value still IS the fallback) — it never overwrites
  // typing. Fires only once planText has loaded; when the plan file is
  // unreadable the fallback prefill alone carries the flow.
  useEffect(() => {
    if (!isRepo || projectCwd === undefined || planFilePath === undefined || planText == null) {
      return;
    }
    const fallback = branchNameFromPlanPath(planFilePath);
    const planContext = `${planTitle ?? planFilePath}\n\n${(planSeedText(planText) ?? "").slice(0, 2000)}`;
    let live = true;
    void suggestBranchName(projectCwd, planContext, instanceId).then((suggested) => {
      if (!live || suggested === null) return;
      setSuggestion(suggested);
      setNewName((cur) => (cur === fallback ? suggested : cur));
    });
    return () => {
      live = false;
    };
  }, [isRepo, projectCwd, instanceId, planFilePath, planText, planTitle, proposalKey, suggestBranchName]);

  const selectChoice = useCallback((choice: BranchChoice) => {
    setBranchChoice(choice);
    setBranchError(null);
    setConfirmBusy(false);
  }, []);

  const dismissConfirm = useCallback(() => setConfirmBusy(false), []);

  const branchInvalid =
    isRepo &&
    ((branchChoice === "new" && newName.trim() === "") ||
      (branchChoice === "existing" && existingName === null));

  const targetBranch =
    branchChoice === "current"
      ? branchInfo?.current ?? null
      : branchChoice === "new"
        ? newName.trim() || null
        : existingName;

  const summary = isRepo
    ? branchChoice === "current"
      ? branchInfo?.current ?? "detached HEAD"
      : branchChoice === "new"
        ? newName.trim() || "new branch"
        : existingName ?? "choose a branch"
    : null;

  const resolve = useCallback(async (): Promise<boolean> => {
    if (!isRepo || projectCwd === undefined || branchChoice === "current") return true;
    const name = branchChoice === "new" ? newName.trim() : existingName;
    if (name === null || name === "") return false; // unreachable — the button is disabled
    if (branchChoice === "existing" && name === branchInfo?.current) return true;
    // Moving HEAD (plain checkout or `checkout -b`) affects another session on
    // this checkout — both earn a confirm before proceeding.
    if ((branchChoice === "existing" || branchChoice === "new") && busyTitle !== null && !confirmBusy) {
      setConfirmBusy(true);
      return false;
    }
    setCheckingOut(true);
    setBranchError(null);
    const err = await checkoutGitBranch(
      projectCwd,
      name,
      branchChoice === "new" ? { create: true } : undefined,
      instanceId,
    );
    setCheckingOut(false);
    // A refused checkout leaves the gate blocked — the agent must not execute
    // on the wrong branch. git's stderr is the message (branches.ts contract).
    if (err !== null) {
      setBranchError(err);
      setConfirmBusy(false);
      return false;
    }
    return true;
  }, [isRepo, branchChoice, newName, existingName, branchInfo, busyTitle, confirmBusy, checkoutGitBranch, projectCwd, instanceId]);

  return {
    isRepo,
    branchChoice,
    selectChoice,
    newName,
    onNewNameChange: setNewName,
    existingName,
    selectExisting: setExistingName,
    branchFilter,
    onBranchFilterChange: setBranchFilter,
    branchError,
    confirmBusy,
    dismissConfirm,
    busyTitle,
    occupant,
    checkingOut,
    branchInvalid,
    currentBranch: branchInfo?.current ?? null,
    targetBranch,
    branches: branchInfo?.branches ?? [],
    summary,
    suggestion,
    resolve,
  };
}

export function ExecutionBranchSetup({
  branch,
  onExecute,
  className = "mt-5 border-t border-line pt-4",
}: {
  branch: ExecutionBranch;
  onExecute: () => void;
  className?: string;
}) {
  return (
    <fieldset className={className}>
      <legend className="text-xs font-medium text-ink">Git branch</legend>
      <div className="mt-2 grid grid-cols-3 rounded-lg border border-line bg-void/40 p-1">
        {(
          [
            { id: "current", label: "Current branch", shortLabel: "Current" },
            { id: "new", label: "New branch", shortLabel: "New" },
            { id: "existing", label: "Existing branch", shortLabel: "Switch" },
          ] as const
        ).map((option) => {
          const active = branch.branchChoice === option.id;
          return (
            <button
              key={option.id}
              type="button"
              aria-label={option.label}
              aria-pressed={active}
              onClick={() => branch.selectChoice(option.id)}
              className={cn(
                "rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                active ? "bg-overlay text-ink edge-lit" : "text-ink-faint hover:text-ink-mid",
              )}
            >
              {option.shortLabel}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 rounded-lg border border-line bg-raised/70 p-3">
        {branch.branchChoice === "current" && (
          <div>
            <span className="block text-xs text-ink-faint">Implement on</span>
            <span className="mt-1 block truncate font-mono text-xs text-ink" title={branch.currentBranch ?? "detached HEAD"}>
              {branch.currentBranch ?? "detached HEAD"}
            </span>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-faint">No checkout. Existing working-tree changes stay in place.</p>
          </div>
        )}

        {branch.branchChoice === "new" && (
          <div>
            <label htmlFor="plan-new-branch" className="block text-xs text-ink-faint">Create and switch to</label>
            <input
              id="plan-new-branch"
              value={branch.newName}
              placeholder="new-branch-name"
              aria-label="New branch name"
              onChange={(e) => branch.onNewNameChange(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid"
            />
            <p className="mt-1.5 text-xs leading-relaxed text-ink-faint">Uncommitted work carries into the new branch.</p>
          </div>
        )}

        {branch.branchChoice === "existing" && (
          <div>
            <input
              value={branch.branchFilter}
              placeholder="Filter branches…"
              aria-label="Filter branches"
              onChange={(e) => branch.onBranchFilterChange(e.target.value)}
              className="w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid"
            />
            <div className="mt-1.5 flex max-h-36 flex-col overflow-y-auto">
              {branch.branches
                .filter((b) => b.toLowerCase().includes(branch.branchFilter.toLowerCase()))
                .map((b) => (
                  <button
                    key={b}
                    type="button"
                    disabled={b === branch.currentBranch}
                    onClick={() => branch.selectExisting(b)}
                    className={cn(
                      "flex items-center gap-2 rounded px-1.5 py-1 text-left font-mono text-xs hover:bg-hover",
                      "disabled:pointer-events-none",
                      b === branch.currentBranch ? "text-iris" : "text-ink-mid",
                      b === branch.existingName && "bg-hover text-ink",
                    )}
                  >
                    <span className={cn("size-1 rounded-full", b === branch.existingName ? "bg-ink-mid" : "bg-line-strong")} />
                    <span className="truncate">{b}</span>
                    {b === branch.currentBranch && <span className="ml-auto font-sans text-xs text-ink-faint">Current</span>}
                  </button>
                ))}
            </div>
          </div>
        )}
      </div>

      {branch.confirmBusy && (
        <div className="mt-2 rounded-lg border border-copper-dim/50 bg-copper-wash px-3 py-2.5">
          <p className="text-xs leading-snug text-copper">
            {branch.branchChoice === "new"
              ? `“${branch.busyTitle ?? ""}” ${occupantActivityPhrase(branch.occupant?.reason ?? "running")}. Creating and switching branches moves HEAD under it.`
              : `“${branch.busyTitle ?? ""}” ${occupantActivityPhrase(branch.occupant?.reason ?? "running")}. Switching changes its working tree.`}
          </p>
          <div className="mt-2 flex gap-1.5">
            <Button size="xs" tone="copper" onClick={onExecute}>
              {branch.branchChoice === "new" ? "Create & switch anyway" : "Switch anyway"}
            </Button>
            <Button size="xs" variant="ghost" onClick={branch.dismissConfirm}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {branch.branchError !== null && <p className="mt-2 text-xs leading-snug text-rose">{branch.branchError}</p>}
    </fieldset>
  );
}

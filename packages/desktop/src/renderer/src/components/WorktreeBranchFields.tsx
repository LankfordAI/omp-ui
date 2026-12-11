import { useEffect, useState } from "react";
import { projectKey } from "../lib/project-key";
import { useStore } from "../store";
import {
  baseBranchSegment,
  remintWorktreeBranch,
  worktreeBranchPrefix,
} from "@omp-ui/core/worktree-branch";

/**
 * Where an unprompted session's first prompt will run (issues #225, #227):
 * the project checkout as-is, or a fresh worktree cut on the first send.
 * `baseTouched` lives in the selection, not in the fields, because the
 * composer's popover unmounts the fields when it closes — a hand-picked base
 * must survive that round-trip (issue #227). `baseBranch` (issue #405):
 * null = the session branch is cut from `baseRef`; "" = the new-branch mode
 * was toggled on with the name not typed yet; non-empty = create that branch
 * from `baseRef` first, cut the session branch from it, and record it as
 * the base.
 */
export type WorkspaceSelection =
  | { mode: "checkout" }
  | {
      mode: "worktree";
      branch: string;
      baseRef: string | null;
      baseBranch: string | null;
      baseTouched: boolean;
    };

/**
 * Select value meaning "create a new base branch" instead of naming an
 * existing ref. Shared with the finish dialog's destination select, which
 * uses the same reveal pattern; `__new__` is a legal refname, so the option
 * list filters it out rather than risking a duplicate value.
 */
export const NEW_BRANCH_SENTINEL = "__new__";


/**
 * The branch and base fields of a worktree session (issues #224, #225),
 * shared by the sidebar's new-worktree dialog, the composer's branch chip
 * (issue #227), and plan review (issue #313): the branch is cut from the
 * base and checked out under the app's worktrees root, so the project's own
 * working tree is never touched. The base defaults to the checkout's current
 * branch once known and follows the select until the user picks one by hand.
 * The select's trailing *new branch…* option (issue #405) creates the base
 * inside the same create operation; a surface that passes no
 * `onBaseBranchChange` renders the existing-refs select verbatim. Ids are
 * prefixed by the caller so the three surfaces can live in one document.
 */
export function WorktreeBranchFields({
  projectCwd,
  instanceId = null,
  branch,
  onBranchChange,
  baseRef,
  onBaseRefChange,
  idPrefix,
  baseTouched,
  onBaseTouchedChange,
  showBase,
  baseBranch,
  onBaseBranchChange,
  branchDisabled,
  layout = "stacked",
}: {
  projectCwd: string;
  /** The remote instance owning the checkout (issue #416); null for this host. */
  instanceId?: string | null;
  branch: string;
  onBranchChange: (value: string) => void;
  /** null = cut from the checkout's HEAD (the "current HEAD" option). */
  baseRef: string | null;
  onBaseRefChange: (value: string | null) => void;
  idPrefix: string;
  /**
   * The manual-base latch, controlled (issue #227): the composer's popover
   * unmounts the fields on close, so the latch is lifted state there.
   * undefined = uncontrolled, the internal latch the sidebar dialog uses.
   */
  baseTouched?: boolean;
  onBaseTouchedChange?: (touched: boolean) => void;
  /** false renders the branch field only — nothing is cut from a base. */
  showBase?: boolean;
  /**
   * The new base branch to create (issue #405): null = cut from `baseRef`;
   * "" = *new branch…* toggled on, name not typed yet; non-empty = create
   * that branch from `baseRef` and cut the session branch from it.
   */
  baseBranch?: string | null;
  onBaseBranchChange?: (value: string | null) => void;
  /** Disables editing the branch input (e.g. linked plan review sharing an existing worktree). */
  branchDisabled?: boolean;
  /** "stacked" (default) stacks Branch over Base; "inline" places them side-by-side when showBase is active. */
  layout?: "stacked" | "inline";
}) {
  // The base defaults to the checkout's current branch once known; a manual
  // pick must survive later refreshes of the branch list.
  // The manual-base latch. Uncontrolled (the sidebar dialog) it lives here;
  // controlled (the composer's popover) it is lifted state, because the
  // popover unmounts these fields when it closes.
  const [internalTouched, setInternalTouched] = useState(false);
  const touched = baseTouched === undefined ? internalTouched : baseTouched;
  const markTouched = (): void => {
    if (touched) return;
    setInternalTouched(true);
    onBaseTouchedChange?.(true);
  };

  const info = useStore((s) => s.branches[projectKey(instanceId, projectCwd)]);
  const refreshBranches = useStore((s) => s.refreshBranches);

  // Populate the base list once on mount; the store dedupes concurrent
  // refreshes, so a warm project is cheap.
  useEffect(() => {
    void refreshBranches(projectCwd, undefined, instanceId);
  }, [projectCwd, instanceId, refreshBranches]);

  useEffect(() => {
    if (touched) return;
    if (info === undefined) return;
    // Default to the repo's default branch when present in local branches so
    // new worktrees don't accidentally stack onto a feature branch checked out
    // in the main tree; fall back to current when defaultBranch is absent.
    const defaultUsable =
      info.defaultBranch !== null && info.branches.includes(info.defaultBranch);
    const next =
      info.branches.length > 0
        ? (defaultUsable ? info.defaultBranch : info.current)
        : null;
    if (next !== baseRef) onBaseRefChange(next);
  }, [info, baseRef, onBaseRefChange, touched]);

  const prefix = worktreeBranchPrefix(projectCwd);
  const segment = baseBranchSegment(baseBranch ?? null, baseRef, info?.current ?? null);

  // The one place a minted branch follows its base (issue #438). Every
  // surface used to recompose inside its own base setters, so the chip, the
  // hint, the tooltip, and the sent payload each had their own copy of the
  // rule; they now pass plain setters and read the recomposed value back. A
  // hand-typed name and a mint under another project's prefix are both left
  // alone by remintWorktreeBranch. showBase === false means the branch is a
  // fixed execution target (plan review reusing the planning checkout, issue
  // #316) — never recompose it. onBranchChange is intentionally out of the
  // deps: every caller passes an inline arrow, and the value guard already
  // makes a re-run a no-op.
  useEffect(() => {
    if (showBase === false) return;
    const next = remintWorktreeBranch(branch, prefix, segment);
    if (next !== branch) onBranchChange(next);
  }, [branch, prefix, segment, showBase]);

  const branchNames = info?.branches ?? [];
  // undefined = the listing has not landed yet. It must not render as the
  // HEAD-only collapse: that is what made "current HEAD" look like the only
  // base a project had (issue #439).
  const loading = info === undefined;
  // No local branches: nothing to cut from but HEAD itself.
  const headOnly = !loading && branchNames.length === 0;
  const creatingBase = (baseBranch ?? null) !== null;
  // The sentinel lives only in the top select's value space; `__new__` is a
  // legal refname, so the option rows never carry it.
  const baseOptions = branchNames.filter((name) => name !== NEW_BRANCH_SENTINEL);
  const optionRows = loading ? (
    <option value="">Reading branches…</option>
  ) : headOnly ? (
    <option value="">Current HEAD</option>
  ) : (
    <>
      {baseOptions.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
      {info?.current === null && <option value="">Current HEAD</option>}
    </>
  );

  // A prefill must land selected: the reveal autofocus puts the caret at the
  // end, and typing would otherwise append to the suggestion. Only the reveal
  // transition runs this (dep on the boolean), so it never disturbs a selection
  // mid-typing; surfaces that reveal an empty field select nothing.
  useEffect(() => {
    if (!creatingBase) return;
    const el = document.activeElement as HTMLInputElement | null;
    if (el?.id === `${idPrefix}-new-base` && el.value !== "") el.select();
  }, [creatingBase, idPrefix]);

  const branchField = (
    <div className="min-w-0">
      <label htmlFor={`${idPrefix}-branch`} className="block text-xs text-ink-faint">
        Branch
      </label>
      <input
        id={`${idPrefix}-branch`}
        value={branch}
        disabled={branchDisabled}
        onChange={(event) => onBranchChange(event.target.value)}
        className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid disabled:cursor-not-allowed disabled:opacity-60"
      />
    </div>
  );

  const baseSelect = (
    <>
      <label htmlFor={`${idPrefix}-base`} className="block text-xs text-ink-faint">
        Base
      </label>
      <select
        id={`${idPrefix}-base`}
        disabled={loading}
        value={creatingBase ? NEW_BRANCH_SENTINEL : (baseRef ?? "")}
        onChange={(event) => {
          const value = event.target.value;
          // Lift the latch before any change: the default-base effect
          // must not rewrite baseRef under the new *cut from* select.
          markTouched();
          if (value === NEW_BRANCH_SENTINEL) {
            // baseRef keeps its value and becomes the new base's start.
            onBaseBranchChange?.("");
            return;
          }
          onBaseBranchChange?.(null);
          onBaseRefChange(value === "" ? null : value);
        }}
        className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-ink-mid"
      >
        {optionRows}
        {onBaseBranchChange !== undefined && (
          <option value={NEW_BRANCH_SENTINEL}>New branch…</option>
        )}
      </select>
    </>
  );

  const creatingBasePanel = creatingBase ? (
    <div className={layout === "inline" ? "mt-2 space-y-2" : "mt-1.5 space-y-2"}>
      <div>
        <label htmlFor={`${idPrefix}-new-base`} className="block text-xs text-ink-faint">
          New base branch
        </label>
        <input
          id={`${idPrefix}-new-base`}
          autoFocus
          spellCheck={false}
          value={baseBranch ?? ""}
          onChange={(event) => onBaseBranchChange?.(event.target.value)}
          className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid"
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-new-base-from`} className="block text-xs text-ink-faint">
          Cut from
        </label>
        <select
          id={`${idPrefix}-new-base-from`}
          disabled={loading}
          value={baseRef ?? ""}
          onChange={(event) => {
            markTouched();
            onBaseRefChange(event.target.value === "" ? null : event.target.value);
          }}
          className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-ink-mid"
        >
          {optionRows}
        </select>
        <p className="mt-1 text-xs leading-snug text-ink-faint">
          {`Creates ${(baseBranch ?? "").trim() || "…"} from ${baseRef ?? "current HEAD"}, then cuts the worktree branch from it`}
        </p>
      </div>
    </div>
  ) : null;

  if (layout === "inline" && showBase !== false) {
    return (
      <>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          {branchField}
          <div className="min-w-0">{baseSelect}</div>
        </div>
        {creatingBasePanel}
      </>
    );
  }

  return (
    <>
      {branchField}
      {showBase !== false && (
        <div>
          {baseSelect}
          {creatingBasePanel}
        </div>
      )}
    </>
  );
}

import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { commitPushTarget, type CommitAction } from "../../lib/commit-prompt";
import { projectKey } from "../../lib/project-key";
import {
  checkoutOccupant,
  effectivePlanEnabled,
  findInstance,
  findOwner,
  occupantActivityPhrase,
  sessionCwd,
  useStore,
} from "../../store";
import { commitBlocker } from "../../store/slices/commit-request";
import { Button, MenuItem, tipProps } from "../ui";
import { CardMenu, CardRow } from "./CardRow";

/**
 * Commit for one session's checkout, on the session card (`row`) and in the
 * Diff pane (`button`). It asks the session's agent, so what it offers follows
 * the session as much as the checkout. `uncommittedFiles` is null while unknown.
 */
export function CommitControl({
  tabId,
  uncommittedFiles,
  variant,
}: {
  tabId: string;
  uncommittedFiles: number | null;
  variant: "row" | "button";
}) {
  const phase = useStore((s) => s.commitRequests[tabId]?.phase ?? null);
  const requestCommit = useStore((s) => s.requestCommit);
  const cancelCommit = useStore((s) => s.cancelCommit);
  const { cwd, instanceId, unreachable, planning, blocker } = useStore(
    useShallow((s) => {
      const owner = findOwner(s.state, tabId);
      const status = s.rpc[tabId]?.status;
      const instance = owner?.instanceId ?? null;
      return {
        cwd: sessionCwd(owner?.record),
        instanceId: instance,
        unreachable:
          s.exited[tabId] !== undefined ||
          (status !== "ready" && status !== "running") ||
          (instance !== null && findInstance(s.state, instance)?.status !== "joined"),
        planning: effectivePlanEnabled(s, tabId),
        blocker: commitBlocker(s, tabId),
      };
    }),
  );
  const info = useStore((s) => (cwd === undefined ? undefined : s.branches[projectKey(instanceId, cwd)]));
  const occupant = useStore(useShallow((s) => checkoutOccupant(s, cwd, tabId, instanceId)));
  /** The action waiting for the shared-checkout confirmation. */
  const [confirming, setConfirming] = useState<CommitAction | null>(null);

  if (info === undefined || info.repoRoot === null) return null;

  if (phase === "waiting") {
    return (
      <div
        data-card-row={variant === "row" ? "commit" : undefined}
        className="flex items-center justify-between gap-2 px-2 py-0.5 text-sm text-ink-mid"
      >
        <span>Commit queued</span>
        <Button size="xs" variant="ghost" onClick={() => cancelCommit(tabId)}>
          Cancel
        </Button>
      </div>
    );
  }

  const { label, refusal }: { label: string; refusal: string | null } =
    phase !== null
      ? { label: "Agent is committing…", refusal: "" }
      : unreachable
        ? { label: "Commit all", refusal: "The session is not running" }
        : planning
          ? { label: "Commit all", refusal: "Switch to Build mode to commit" }
          : info.mergeInProgress
            ? { label: "Commit all", refusal: "Resolve the merge first" }
            : info.current === null
              ? { label: "Commit all", refusal: "Check out a branch to commit" }
              : blocker === "turn"
                ? { label: "Commit after this turn", refusal: null }
                : blocker === "agents"
                  ? { label: "Commit after agents finish", refusal: null }
                  : uncommittedFiles === 0
                    ? { label: "Nothing to commit", refusal: "" }
                    : { label: "Commit all", refusal: null };
  const disabled = refusal !== null;
  const files =
    disabled || blocker !== null || uncommittedFiles === null
      ? null
      : `${uncommittedFiles} ${uncommittedFiles === 1 ? "file" : "files"}`;

  const pushRefusal =
    info.defaultRemote !== null ||
    (info.current !== null && commitPushTarget(info.current, info.upstreamRef) !== null)
      ? null
      : "This repository has no remote to push to";
  const pullRequestRefusal =
    pushRefusal ??
    (info.defaultBranch === null
      ? "This repository has no default branch"
      : info.defaultBranch === info.current
        ? "This is already the default branch"
        : null);

  const commit = (action: CommitAction): void => {
    if (occupant !== null) setConfirming(action);
    else requestCommit(tabId, action);
  };
  const menu = (
    <CardMenu label="Commit options" disabled={disabled}>
      {(pick) => (
        <>
          <MenuItem onSelect={() => pick(() => commit("commit"))}>Commit all</MenuItem>
          <MenuItem
            disabled={pushRefusal !== null}
            title={pushRefusal ?? undefined}
            onSelect={() => pick(() => commit("commit-push"))}
          >
            Commit all and push
          </MenuItem>
          <MenuItem
            disabled={pullRequestRefusal !== null}
            title={pullRequestRefusal ?? undefined}
            onSelect={() => pick(() => commit("commit-push-pr"))}
          >
            Commit all, push and open PR
          </MenuItem>
        </>
      )}
    </CardMenu>
  );

  return (
    <div className="min-w-0">
      {variant === "row" ? (
        <CardRow
          name="commit"
          icon="commit"
          label={label}
          hint={files}
          title={refusal ?? undefined}
          disabled={disabled}
          onClick={() => commit("commit")}
          trailing={menu}
        />
      ) : (
        <div className="flex items-center justify-end gap-0.5">
          {/* A disabled Button takes no pointer events, so the reason sits on its wrapper. */}
          <span {...tipProps(refusal ?? "Includes every uncommitted change, not only viewed files")}>
            <Button size="xs" disabled={disabled} onClick={() => commit("commit")}>
              {label}
              {files !== null && <span className="text-xs tabular-nums text-ink-dim">{files}</span>}
            </Button>
          </span>
          {menu}
        </div>
      )}
      {confirming !== null && occupant !== null && !disabled && (
        <div
          role="group"
          aria-label="Confirm commit"
          className="m-1 max-w-72 rounded-md border border-copper-dim/50 bg-copper-wash p-2 text-xs leading-snug text-copper"
        >
          <p className="break-words">
            {`Session “${occupant.title}” ${occupantActivityPhrase(occupant.reason)}. This commit will include its changes too.`}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Button
              size="xs"
              tone="copper"
              onClick={() => {
                setConfirming(null);
                requestCommit(tabId, confirming);
              }}
            >
              Commit anyway
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

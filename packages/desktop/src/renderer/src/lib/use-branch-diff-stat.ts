import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { BranchDiffStat } from "@omp-ui/core/types";
import { backendFor } from "../backend";
import { findOwner, sessionCwd, useStore } from "../store";
import { projectKey } from "./project-key";
import { startVisibleInterval } from "./visible-interval";

const TURN_POLL_MS = 15_000;

/**
 * Change totals and the uncommitted file count of a session's checkout. Reads
 * when `active` begins, whenever the checkout or its branch moves, and every
 * 15 s while a turn runs. Null until answered and after a failure.
 */
export function useBranchDiffStat(tabId: string, active: boolean): BranchDiffStat | null {
  const { isGuest, guestRevision, cwd, base, instanceId, branch, ahead, revision, turnRunning } =
    useStore(
      useShallow((s) => {
        const guest = s.state?.guestSession != null;
        const owner = findOwner(s.state, tabId);
        const path = owner?.record.chat ? undefined : sessionCwd(owner?.record);
        const key = path === undefined ? undefined : projectKey(owner?.instanceId ?? null, path);
        const info = key === undefined ? undefined : s.branches[key];
        return {
          isGuest: guest,
          guestRevision: s.guestDiffRevision[tabId] ?? 0,
          cwd: path,
          base: owner?.record.worktree?.base ?? null,
          instanceId: owner?.instanceId ?? null,
          branch: info?.current,
          ahead: info?.ahead,
          revision: key === undefined ? 0 : (s.branchDiffRevision[key] ?? 0),
          turnRunning: s.rpc[tabId]?.status === "running",
        };
      }),
    );
  const key = isGuest ? `guest:${tabId}` : cwd === undefined ? null : projectKey(instanceId, cwd);
  const [result, setResult] = useState<{ key: string; stat: BranchDiffStat | null } | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!active || key === null) return;
    if (!isGuest && cwd === undefined) return;
    const read = async (): Promise<void> => {
      const id = ++requestId.current;
      let stat: BranchDiffStat | null;
      try {
        if (isGuest) {
          const res = await backendFor(null).nativeShareDiffStat(tabId);
          stat = {
            repoRoot: res.isRepo ? "shared" : null,
            added: res.added,
            removed: res.removed,
            uncommittedFiles: res.uncommittedFiles,
          };
        } else {
          stat = await backendFor(instanceId).getBranchDiffStat(cwd!, base);
        }
      } catch {
        stat = null;
      }
      if (id === requestId.current) setResult({ key, stat });
    };
    void read();
    const stop = turnRunning ? startVisibleInterval(() => void read(), TURN_POLL_MS) : undefined;
    return () => {
      // Replies for the previous checkout or posture no longer count.
      requestId.current += 1;
      stop?.();
    };
  }, [active, isGuest, guestRevision, tabId, cwd, key, base, instanceId, branch, ahead, revision, turnRunning]);

  return result !== null && result.key === key ? result.stat : null;
}

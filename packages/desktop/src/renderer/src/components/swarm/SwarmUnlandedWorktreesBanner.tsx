import type { SwarmMember, SwarmStatus } from "@omp-ui/core/types";
import { findRecord, useStore } from "../../store";
import { Button, Panel } from "../ui";

export function SwarmUnlandedWorktreesBanner({
  members,
  swarmStatus,
  className = "",
  onJump,
}: {
  members: readonly SwarmMember[];
  swarmStatus: SwarmStatus | null;
  className?: string;
  onJump?: () => void;
}) {
  const state = useStore((s) => s.state);
  const openSession = useStore((s) => s.openSession);
  const openFinishWorktree = useStore((s) => s.openFinishWorktree);

  const unlanded = members.flatMap((member) => {
    if (member.role === "coordinator") return [];
    if (member.workspace !== "worktree") return [];
    if (swarmStatus !== "closed" && member.state !== "retired") return [];
    const worktree = findRecord(state, member.tabId)?.worktree ?? null;
    if (worktree === null) return [];
    return [{ member, worktree }];
  });

  if (unlanded.length === 0) return null;

  return (
    <div className={className}>
      <Panel tone="copper" className="flex flex-col gap-1.5 px-2.5 py-2">
        <div className="text-xs font-medium text-copper">
          {`${unlanded.length} unlanded worktree${unlanded.length === 1 ? "" : "s"}`}
        </div>
        <div className="flex flex-col gap-1">
          {unlanded.map(({ member, worktree }) => (
            <div
              key={member.memberId}
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="min-w-0 truncate font-mono text-ink">
                {`@${member.handle}`}
                <span className="text-ink-dim">{` · ${worktree.branch}`}</span>
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="xs"
                  onClick={() => {
                    void openSession(member.tabId);
                    onJump?.();
                  }}
                >
                  Open
                </Button>
                <Button
                  size="xs"
                  tone="copper"
                  onClick={() => openFinishWorktree(member.tabId)}
                >
                  Finish worktree…
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

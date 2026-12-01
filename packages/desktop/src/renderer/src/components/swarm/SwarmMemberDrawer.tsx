import { useMemo, useState } from "react";
import type {
  SwarmActivityEntry,
  SwarmMember,
  SwarmPost,
  SwarmStatus,
} from "@omp-ui/core/types";
import { elapsedLabel, memberPhase, type SwarmMemberPhase } from "../../lib/swarm-stage";
import { useStore } from "../../store";
import { Button, Chip, Dot, IconButton, IconClose, type Tone } from "../ui";
import { MEMBER_TONE } from "./SwarmMembersTab";
import { SwarmPostCard } from "./SwarmPostCard";

const PHASE_LABEL: Record<SwarmMemberPhase, string> = {
  "needs-you": "Waiting on you",
  working: "Working",
  "standing-by": "Standing by",
  paused: "Paused",
  retired: "Retired",
};

export function SwarmMemberDrawer({
  tabId,
  member,
  posts,
  activity,
  pendingApprovalTabIds,
  createdAtMs,
  swarmStatus,
  onClose,
  onMessage,
  onShowTranscript,
}: {
  tabId: string;
  member: SwarmMember;
  posts: readonly SwarmPost[];
  activity: readonly SwarmActivityEntry[];
  pendingApprovalTabIds: readonly string[];
  createdAtMs: number;
  swarmStatus: SwarmStatus;
  onClose: () => void;
  onMessage: (handle: string) => void;
  onShowTranscript: () => void;
}) {
  const [expandedBriefs, setExpandedBriefs] = useState<Record<number, boolean>>({});
  const openSession = useStore((s) => s.openSession);
  const focusRailPane = useStore((s) => s.focusRailPane);

  const phase = memberPhase(member, pendingApprovalTabIds);
  const dotTone: Tone = phase === "needs-you" ? "copper" : MEMBER_TONE[member.state];
  const pulse = phase === "working" || phase === "needs-you";

  const recentActivity = useMemo(
    () => activity.filter((e) => e.memberId === member.memberId).slice(-6).reverse(),
    [activity, member.memberId],
  );

  const relatedPosts = useMemo(
    () =>
      posts
        .filter(
          (p) =>
            p.fromMemberId === member.memberId ||
            p.resolvedMemberIds.includes(member.memberId),
        )
        .slice(-4)
        .reverse(),
    [posts, member.memberId],
  );

  const modelText = member.model
    ? member.thinkingLevel
      ? `${member.model}:${member.thinkingLevel}`
      : member.model
    : "Default model";

  const handleOpenTranscript = () => {
    if (member.tabId === tabId) {
      onShowTranscript();
    } else {
      void openSession(member.tabId);
    }
  };

  return (
    <aside
      aria-label={`Member details for @${member.handle}`}
      className="animate-sheet-right absolute inset-y-0 right-0 z-20 flex w-[min(340px,92%)] flex-col overflow-y-auto border-l border-line bg-raised p-3 shadow-lg"
    >
      <div className="flex items-center gap-1.5 border-b border-line pb-2">
        <Dot tone={dotTone} pulse={pulse} />
        <span className="truncate font-mono text-xs font-semibold text-ink">
          {`@${member.handle}`}
        </span>
        <Chip tone={member.role === "verifier" ? "iris" : "neutral"} className="text-[10px]">
          {member.role}
        </Chip>
        <div className="ml-auto">
          <IconButton label="Close member drawer" onClick={onClose}>
            <IconClose className="size-3.5" />
          </IconButton>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-ink-faint">State</dt>
        <dd className="text-ink">{PHASE_LABEL[phase]}</dd>
        <dt className="text-ink-faint">Model</dt>
        <dd className="truncate font-mono text-ink-mid">{modelText}</dd>
        <dt className="text-ink-faint">Workspace</dt>
        <dd className="truncate font-mono text-ink-mid">
          {member.worktreeBranch ?? "Shared checkout"}
        </dd>
        <dt className="text-ink-faint">Spend</dt>
        <dd className="font-mono tabular-nums text-ink-mid">
          {`$${(member.spendUsd ?? 0).toFixed(2)}`}
        </dd>
      </dl>

      <div className="mt-4">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
          Activity
        </h3>
        {recentActivity.length === 0 ? (
          <p className="mt-1.5 text-xs text-ink-faint">No activity recorded yet.</p>
        ) : (
          <ol className="mt-1.5 flex flex-col gap-1">
            {recentActivity.map((entry, idx) => (
              <li
                key={entry.seq}
                className={`flex items-baseline gap-2 text-xs ${
                  idx === 0 ? "text-ink" : "text-ink-dim"
                }`}
              >
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">
                  {elapsedLabel(entry.atMs - createdAtMs)}
                </span>
                <span className="min-w-0 truncate">{entry.label}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="mt-4">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
          On the board
        </h3>
        {relatedPosts.length === 0 ? (
          <p className="mt-1.5 text-xs text-ink-faint">No cached posts for this member.</p>
        ) : (
          <ol className="mt-1.5 flex flex-col gap-1.5">
            {relatedPosts.map((post) => {
              const expanded = expandedBriefs[post.seq] === true;
              return (
                <li key={post.seq}>
                  <SwarmPostCard
                    post={post}
                    expanded={expanded}
                    onToggleExpanded={() =>
                      setExpandedBriefs((prev) => ({ ...prev, [post.seq]: !expanded }))
                    }
                  />
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-line pt-3">
        <Button size="xs" onClick={handleOpenTranscript}>
          Open transcript
        </Button>
        {member.state !== "retired" && swarmStatus !== "closed" && (
          <Button size="xs" tone="signal" onClick={() => onMessage(member.handle)}>
            Message
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => focusRailPane(tabId, "swarm")}>
          Open Swarm pane
        </Button>
      </div>
    </aside>
  );
}

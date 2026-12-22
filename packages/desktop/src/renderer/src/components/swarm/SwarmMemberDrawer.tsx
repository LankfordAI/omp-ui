import { useEffect, useMemo, useState } from "react";
import type {
  SwarmActivityEntry,
  SwarmMember,
  SwarmPost,
  SwarmStatus,
} from "@omp-ui/core/types";
import { elapsedLabel, memberPhase, type SwarmMemberPhase } from "../../lib/swarm-stage";
import { findRecord, useStore } from "../../store";
import { Button, Chip, Dot, IconButton, IconClose, type Tone } from "../ui";
import { MEMBER_TONE } from "./SwarmMembersTab";
import {
  formatResetCountdown,
  SwarmMemberActions,
  SwarmMemberModelEditor,
  useSwarmModelCatalog,
} from "./SwarmMemberModelEditor";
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
  const [editingModel, setEditingModel] = useState(false);
  const openSession = useStore((s) => s.openSession);
  const openSessionCard = useStore((s) => s.openSessionCard);
  const setSwarmMemberModel = useStore((s) => s.setSwarmMemberModel);
  const { instanceId, catalog, availableModels, ensureCatalog } = useSwarmModelCatalog(tabId);
  const isEphemeral = useStore(
    (s) =>
      findRecord(s.state, tabId)?.ephemeralWorkspace != null ||
      findRecord(s.state, member.tabId)?.ephemeralWorkspace != null,
  );
  const favoritesInstanceId = isEphemeral ? null : instanceId;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);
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

  const resetCountdown = member.state === "paused" ? formatResetCountdown(member.resetsAtMs) : null;

  const handleSwap = async (
    memberId: string,
    model: string,
    thinkingLevel: string | null,
  ): Promise<boolean> => {
    const updated = await setSwarmMemberModel(tabId, memberId, model, thinkingLevel);
    return updated !== null;
  };

  return (
    <div
      data-swarm-drawer-backdrop
      onClick={onClose}
      className="absolute inset-0 z-20 flex justify-end bg-canvas/30"
    >
      <aside
        aria-label={`Member details for @${member.handle}`}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-right flex h-full w-[min(340px,92%)] flex-col overflow-y-auto border-l border-line bg-raised p-3 shadow-lg"
      >
        <div className="flex items-center gap-1.5 border-b border-line pb-2">
          <Dot tone={dotTone} pulse={pulse} />
          <span className="truncate font-mono text-xs font-semibold text-ink">
            {`@${member.handle}`}
          </span>
          <Chip tone={member.role === "verifier" ? "iris" : "neutral"} className="text-[10px]">
            {member.role}
          </Chip>
          {member.group && (
            <Chip mono className="text-[10px]">
              {`group:${member.group}`}
            </Chip>
          )}
          <div className="ml-auto">
            <IconButton label="Close member drawer" onClick={onClose}>
              <IconClose className="size-3.5" />
            </IconButton>
          </div>
        </div>

        <dl className="mt-3 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
          <dt className="text-ink-faint">State</dt>
          <dd className="text-ink">{PHASE_LABEL[phase]}</dd>
          {member.group && (
            <>
              <dt className="text-ink-faint">Group</dt>
              <dd className="truncate font-mono text-ink-mid">{`group:${member.group}`}</dd>
            </>
          )}
          {member.pauseReason && (
            <>
              <dt className="text-ink-faint">Pause reason</dt>
              <dd className="text-rose">{member.pauseReason}</dd>
            </>
          )}
          {resetCountdown && (
            <>
              <dt className="text-ink-faint">Reset</dt>
              <dd className="font-mono text-ink-mid">{resetCountdown}</dd>
            </>
          )}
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

        <div className="mt-3 border-t border-line pt-2.5">
          <SwarmMemberActions
            tabId={tabId}
            member={member}
            swarmStatus={swarmStatus}
            onEditModel={() => {
              ensureCatalog();
              setEditingModel((v) => !v);
            }}
          />
          {editingModel && member.state !== "retired" && swarmStatus !== "closed" && (
            <SwarmMemberModelEditor
              member={member}
              instanceId={instanceId}
              favoritesInstanceId={favoritesInstanceId}
              catalog={catalog}
              availableModels={availableModels}
              onEnsureCatalog={ensureCatalog}
              onSwapModel={handleSwap}
              onClose={() => setEditingModel(false)}
            />
          )}
        </div>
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
        <Button size="xs" variant="ghost" onClick={() => openSessionCard(tabId, "swarm")}>
          Open Swarm page
        </Button>
      </div>
      </aside>
    </div>
  );
}

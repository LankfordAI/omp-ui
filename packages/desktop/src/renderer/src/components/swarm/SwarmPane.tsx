import { useEffect, useState } from "react";
import { findRecord, useStore } from "../../store";
import { Chip, Empty } from "../ui";
import { SwarmBoardTab } from "./SwarmBoardTab";
import { SwarmControls } from "./SwarmControls";
import { SwarmMembersTab } from "./SwarmMembersTab";
import { SwarmUnlandedWorktreesBanner } from "./SwarmUnlandedWorktreesBanner";
type SwarmSubTab = "board" | "members";

/**
 * The session card's Swarm page (ADR-0103): follows whichever swarm member tab is
 * currently viewed (coordinator or any worker), presenting the shared append-only
 * Board and the live Members roster with inline model hot-swap and approvals jump.
 */
export function SwarmPane({ tabId, onJump }: { tabId: string; onJump?: () => void }) {
  const [subTab, setSubTab] = useState<SwarmSubTab>("board");
  const [approvalCursor, setApprovalCursor] = useState(0);
  const [selectedTargetMemberId, setSelectedTargetMemberId] = useState<string | null>(null);

  const membership = useStore((s) => findRecord(s.state, tabId)?.swarm ?? null);
  const swarmId = membership?.swarmId ?? null;
  const cache = useStore((s) => (swarmId ? s.swarmsById[swarmId] ?? null : null));
  const summaryFromState = useStore(
    (s) =>
      (swarmId
        ? s.state?.swarms.find((sw) => sw.swarmId === swarmId) ??
          s.state?.remoteInstances.flatMap((i) => i.swarms ?? []).find((sw) => sw.swarmId === swarmId)
        : undefined) ?? null,
  );
  const loadSwarm = useStore((s) => s.loadSwarm);
  const loadMoreSwarmPosts = useStore((s) => s.loadMoreSwarmPosts);
  const messageSwarmMember = useStore((s) => s.messageSwarmMember);
  const openSession = useStore((s) => s.openSession);

  useEffect(() => {
    if (swarmId) void loadSwarm(tabId);
  }, [tabId, swarmId, loadSwarm]);

  if (!membership || !swarmId) {
    return (
      <div className="p-3">
        <Empty
          title="No active swarm"
          hint="Start a swarm from a Build-mode project session with /swarm <task>."
        />
      </div>
    );
  }

  const detail = cache?.detail ?? null;
  const summary = summaryFromState ?? detail?.summary ?? null;
  const members = detail?.meta.members ?? [];
  const posts = cache?.posts ?? [];
  const viewedMember = members.find((m) => m.tabId === tabId) ?? null;
  const pendingApprovalTabIds = summary?.pendingApprovalTabIds ?? [];
  const needsYouTabIds = pendingApprovalTabIds.filter((id) => id !== tabId);
  const statusTone =
    summary?.status === "active"
      ? "signal"
      : summary?.status === "paused"
        ? "rose"
        : "neutral";

  const spendLabel =
    summary !== null
      ? summary.spendCapUsd !== null
        ? `$${summary.totalSpendUsd.toFixed(2)} / $${summary.spendCapUsd.toFixed(2)}`
        : `$${summary.totalSpendUsd.toFixed(2)}`
      : "$0.00";

  const jumpToNextApproval = () => {
    if (needsYouTabIds.length === 0) return;
    const nextTab = needsYouTabIds[approvalCursor % needsYouTabIds.length]!;
    setApprovalCursor((c) => c + 1);
    void openSession(nextTab);
    onJump?.();
  };

  return (
    <div className="flex flex-col">
      <div className="border-b border-line bg-raised/60 px-2.5 py-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-xs font-semibold text-ink">
              {summary?.title ?? "Swarm"}
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-faint">
              <Chip tone={statusTone} className="text-[10px]">
                {summary?.status ?? "loading"}
              </Chip>
              <span
                className="font-mono"
                title={
                  summary !== null && summary.spendCapUsd !== null
                    ? `Swarm total spend across all members (cap $${summary.spendCapUsd.toFixed(2)})`
                    : "Swarm total spend across all members"
                }
              >
                {spendLabel}
              </span>
              {needsYouTabIds.length > 0 && (
                <button
                  type="button"
                  onClick={jumpToNextApproval}
                  className="rounded border border-copper/40 bg-copper-wash px-1.5 py-px text-[10px] font-medium text-copper hover:bg-hover"
                >
                  {`${needsYouTabIds.length} approval${needsYouTabIds.length === 1 ? "" : "s"}`}
                </button>
              )}
            </div>
          </div>
          {summary && summary.status !== "closed" && (
            <SwarmControls
              tabId={tabId}
              summary={summary}
              pauseReason={detail?.meta.pauseReason ?? null}
            />
          )}
        </div>
        {detail?.meta.pauseReason && (
          <p className="mt-1.5 rounded border border-rose-dim/50 bg-rose-wash px-2 py-1 text-xs text-rose">
            {detail.meta.pauseReason}
          </p>
        )}
        {cache?.error && (
          <p className="mt-1.5 rounded border border-rose-dim/50 bg-rose-wash px-2 py-1 text-xs text-rose">
            {cache.error}
          </p>
        )}
      </div>
      <SwarmUnlandedWorktreesBanner
        members={members}
        swarmStatus={summary?.status ?? null}
        className="border-b border-line px-2.5 py-2"
        onJump={onJump}
      />

      <div
        role="tablist"
        aria-label="Swarm views"
        className="grid grid-cols-2 gap-1 border-b border-line px-2 py-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "board"}
          onClick={() => setSubTab("board")}
          className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
            subTab === "board"
              ? "bg-hover text-ink"
              : "text-ink-dim hover:text-ink"
          }`}
        >
          {`Board (${summary?.postCount ?? posts.length})`}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "members"}
          onClick={() => setSubTab("members")}
          className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
            subTab === "members"
              ? "bg-hover text-ink"
              : "text-ink-dim hover:text-ink"
          }`}
        >
          {`Members (${members.length})`}
        </button>
      </div>

      {subTab === "board" ? (
        <SwarmBoardTab
          tabId={tabId}
          posts={posts}
          members={members}
          viewedMember={viewedMember}
          swarmStatus={summary?.status ?? null}
          closeReason={detail?.meta.closeReason ?? summary?.closeReason ?? null}
          hasMore={cache?.hasMore === true}
          loading={cache?.loading === true}
          onLoadOlder={() => void loadMoreSwarmPosts(tabId, swarmId)}
          selectedTargetMemberId={selectedTargetMemberId}
          onSelectTargetMemberId={setSelectedTargetMemberId}
          onSendMessage={(memberId, text) => messageSwarmMember(tabId, memberId, text)}
        />
      ) : (
        <SwarmMembersTab
          tabId={tabId}
          members={members}
          swarmStatus={summary?.status ?? null}
          pendingApprovalTabIds={pendingApprovalTabIds}
          onMessageMember={(memberId) => {
            setSelectedTargetMemberId(memberId);
            setSubTab("board");
          }}
          onJump={onJump}
        />
      )}
    </div>
  );
}

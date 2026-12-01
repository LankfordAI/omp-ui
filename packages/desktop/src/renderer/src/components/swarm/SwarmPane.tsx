import { useEffect, useState } from "react";
import { findRecord, useStore } from "../../store";
import { Button, Chip, Empty } from "../ui";
import { SwarmBoardTab } from "./SwarmBoardTab";
import { SwarmMembersTab } from "./SwarmMembersTab";

type SwarmSubTab = "board" | "members";

/**
 * Inspector Rail Swarm pane (ADR-0103): follows whichever swarm member tab is
 * currently viewed (coordinator or any worker), presenting the shared append-only
 * Board and the live Members roster with inline model hot-swap and approvals jump.
 */
export function SwarmPane({ tabId, onJump }: { tabId: string; onJump?: () => void }) {
  const [subTab, setSubTab] = useState<SwarmSubTab>("board");
  const [approvalCursor, setApprovalCursor] = useState(0);
  const [confirmStop, setConfirmStop] = useState(false);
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
  const stopSwarm = useStore((s) => s.stopSwarm);
  const resumeSwarm = useStore((s) => s.resumeSwarm);
  const openSession = useStore((s) => s.openSession);

  useEffect(() => {
    if (swarmId) void loadSwarm(tabId);
  }, [tabId, swarmId, loadSwarm]);

  useEffect(() => {
    if (!confirmStop) return;
    const timer = setTimeout(() => setConfirmStop(false), 5_000);
    return () => clearTimeout(timer);
  }, [confirmStop]);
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
  const summary = detail?.summary ?? summaryFromState;
  const members = detail?.meta.members ?? [];
  const posts = cache?.posts ?? [];
  const viewedMember = members.find((m) => m.tabId === tabId) ?? null;
  const pendingApprovalTabIds = summary?.pendingApprovalTabIds ?? [];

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
    if (pendingApprovalTabIds.length === 0) return;
    const nextTab = pendingApprovalTabIds[approvalCursor % pendingApprovalTabIds.length]!;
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
              <span className="font-mono">{spendLabel}</span>
              {pendingApprovalTabIds.length > 0 && (
                <button
                  type="button"
                  onClick={jumpToNextApproval}
                  className="rounded border border-iris/40 bg-iris-wash px-1.5 py-px text-[10px] font-medium text-iris hover:bg-hover"
                >
                  {`${pendingApprovalTabIds.length} approval${pendingApprovalTabIds.length === 1 ? "" : "s"}`}
                </button>
              )}
            </div>
          </div>
          {summary && summary.status !== "closed" && (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {summary.status === "paused" &&
                ((detail?.meta.pauseReason && /spend cap/i.test(detail.meta.pauseReason)) ||
                (summary.spendCapUsd !== null && summary.totalSpendUsd >= summary.spendCapUsd) ? (
                  <Button
                    size="xs"
                    tone="signal"
                    onClick={() => void resumeSwarm(tabId, { spendCapUsd: null })}
                    title="Clear spend cap and resume swarm"
                  >
                    Clear cap &amp; resume
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    tone="signal"
                    onClick={() => void resumeSwarm(tabId)}
                    title="Resume paused swarm"
                  >
                    Resume
                  </Button>
                ))}
              {confirmStop ? (
                <>
                  <Button
                    size="xs"
                    tone="rose"
                    onClick={() => {
                      setConfirmStop(false);
                      void stopSwarm(tabId);
                    }}
                  >
                    Confirm stop
                  </Button>
                  <Button size="xs" onClick={() => setConfirmStop(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  tone="rose"
                  onClick={() => setConfirmStop(true)}
                  title="Stop swarm, abort running turns, and preserve unlanded worktrees"
                >
                  Stop
                </Button>
              )}
            </div>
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
          posts={posts}
          members={members}
          viewedMember={viewedMember}
          swarmStatus={summary?.status ?? null}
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

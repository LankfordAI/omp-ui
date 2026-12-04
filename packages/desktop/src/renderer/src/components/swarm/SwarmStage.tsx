import { useCallback, useEffect, useRef, useState } from "react";
import { isSwarmReopenable } from "@omp-ui/core/swarm";
import { useSwarmStageView } from "../../lib/swarm-stage-view";
import { useStore } from "../../store";
import { Button, Empty, Panel } from "../ui";
import { SwarmMemberDrawer } from "./SwarmMemberDrawer";
import { SwarmStageBoard } from "./SwarmStageBoard";
import { SwarmStageConstellation } from "./SwarmStageConstellation";
import { SwarmStageLanes } from "./SwarmStageLanes";
import { SwarmSteerBar } from "./SwarmSteerBar";
import { SwarmUnlandedWorktreesBanner } from "./SwarmUnlandedWorktreesBanner";
import { useSwarmStage } from "./useSwarmStage";

export function SwarmStage({
  tabId,
  active,
  onShowTranscript,
  focusSteerSignal,
  onFocusSteerHandled,
}: {
  tabId: string;
  active: boolean;
  onShowTranscript: () => void;
  focusSteerSignal?: number;
  onFocusSteerHandled?: () => void;
}) {
  const { swarmId, summary, detail, cache } = useSwarmStage(tabId);
  const view = useSwarmStageView();
  const [drawerMemberId, setDrawerMemberId] = useState<string | null>(null);
  const [steerTarget, setSteerTarget] = useState("coordinator");
  const steerInputRef = useRef<HTMLInputElement | null>(null);

  const openSession = useStore((s) => s.openSession);
  const loadSwarm = useStore((s) => s.loadSwarm);
  const loadMoreSwarmPosts = useStore((s) => s.loadMoreSwarmPosts);
  const fillSwarmPosts = useStore((s) => s.fillSwarmPosts);

  const handleFillPosts = useCallback(() => {
    if (swarmId) void fillSwarmPosts(tabId, swarmId);
  }, [tabId, swarmId, fillSwarmPosts]);
  // Fires once per pending signal, after the steer bar has mounted (the stage may still be loading
  // when the signal arrives), then reports it handled so the owner clears it and a later remount
  // cannot replay it.
  const hasStage = Boolean(cache?.detail && detail && summary && swarmId);
  useEffect(() => {
    if (focusSteerSignal === undefined || focusSteerSignal <= 0 || !hasStage) return;
    setSteerTarget("coordinator");
    steerInputRef.current?.focus();
    onFocusSteerHandled?.();
  }, [focusSteerSignal, hasStage, onFocusSteerHandled]);

  if (!cache?.detail || !detail || !summary || !swarmId) {
    if (!detail && cache?.error) {
      return (
        <div className="@container relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4">
          <Empty title="Could not load swarm" hint={cache.error} />
          <Button size="xs" onClick={() => void loadSwarm(tabId)}>
            Retry
          </Button>
        </div>
      );
    }
    return (
      <div className="@container relative flex min-h-0 flex-1 flex-col items-center justify-center p-4">
        <Empty title="Loading swarm" />
      </div>
    );
  }

  const members = detail.meta.members;
  const reopenable = isSwarmReopenable(
    summary.status,
    detail.meta.closeReason ?? summary.closeReason,
  );
  const posts = cache.posts;
  const activity = cache.activity;
  const pendingApprovalTabIds = summary.pendingApprovalTabIds;
  const needsYouTabIds = pendingApprovalTabIds.filter((id) => id !== tabId);
  const firstNeedsYouTabId = needsYouTabIds[0] ?? null;
  const firstNeedsYouMember =
    firstNeedsYouTabId !== null
      ? (members.find((m) => m.tabId === firstNeedsYouTabId) ?? null)
      : null;
  const extraNeedsYouCount = Math.max(0, needsYouTabIds.length - 1);

  const drawerMember =
    drawerMemberId !== null
      ? (members.find((m) => m.memberId === drawerMemberId) ?? null)
      : null;

  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col">
      {firstNeedsYouTabId !== null && (
        <div className="shrink-0 px-3 pt-2">
          <Panel tone="copper" className="flex items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0 truncate text-xs font-medium text-copper">
              {firstNeedsYouMember !== null
                ? `@${firstNeedsYouMember.handle} is waiting on you${extraNeedsYouCount > 0 ? ` and ${extraNeedsYouCount} more` : ""}`
                : `A member is waiting on you${extraNeedsYouCount > 0 ? ` and ${extraNeedsYouCount} more` : ""}`}
            </span>
            <Button
              size="xs"
              tone="copper"
              onClick={() => void openSession(firstNeedsYouTabId)}
            >
              {firstNeedsYouMember !== null
                ? `Open @${firstNeedsYouMember.handle}`
                : "Open member"}
            </Button>
          </Panel>
        </div>
      )}
      <SwarmUnlandedWorktreesBanner
        members={members}
        swarmStatus={summary.status}
        className="shrink-0 px-3 pt-2"
      />

      <div className="flex min-h-0 flex-1 flex-col">
        {view === "board" ? (
          <SwarmStageBoard
            tabId={tabId}
            members={members}
            posts={posts}
            postCount={summary.postCount}
            activity={activity}
            pendingApprovalTabIds={pendingApprovalTabIds}
            hasMore={cache.hasMore}
            loading={cache.loading}
            onLoadOlder={() => void loadMoreSwarmPosts(tabId, swarmId)}
            onOpenMember={setDrawerMemberId}
          />
        ) : view === "lanes" ? (
          <SwarmStageLanes
            tabId={tabId}
            active={active}
            meta={detail.meta}
            posts={posts}
            activity={activity}
            pendingApprovalTabIds={pendingApprovalTabIds}
            error={cache.error}
            onFillPosts={handleFillPosts}
            onOpenMember={setDrawerMemberId}
          />
        ) : (
          <SwarmStageConstellation
            tabId={tabId}
            active={active}
            meta={detail.meta}
            posts={posts}
            activity={activity}
            pendingApprovalTabIds={pendingApprovalTabIds}
            error={cache.error}
            onFillPosts={handleFillPosts}
            onOpenMember={setDrawerMemberId}
          />
        )}
      </div>

      {(summary.status !== "closed" || reopenable) && (
        <SwarmSteerBar
          tabId={tabId}
          members={members}
          target={steerTarget}
          onTargetChange={setSteerTarget}
          inputRef={steerInputRef}
          mode={reopenable ? "reopen" : "steer"}
        />
      )}

      {drawerMember !== null && (
        <SwarmMemberDrawer
          tabId={tabId}
          member={drawerMember}
          posts={posts}
          activity={activity}
          pendingApprovalTabIds={pendingApprovalTabIds}
          createdAtMs={detail.meta.createdAtMs}
          swarmStatus={summary.status}
          onClose={() => setDrawerMemberId(null)}
          onMessage={(handle) => {
            setSteerTarget(handle);
            setDrawerMemberId(null);
            steerInputRef.current?.focus();
          }}
          onShowTranscript={onShowTranscript}
        />
      )}
    </div>
  );
}

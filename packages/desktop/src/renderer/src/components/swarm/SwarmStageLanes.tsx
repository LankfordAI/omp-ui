import { useEffect, useMemo, useState } from "react";
import type {
  SwarmActivityEntry,
  SwarmMember,
  SwarmMeta,
  SwarmPost,
} from "@omp-ui/core/types";
import { swarmStateLabel } from "@omp-ui/core/swarm";
import {
  elapsedLabel,
  laneSegments,
  latestActivityByMember,
  memberPhase,
  type LaneKind,
  type LaneSegment,
} from "../../lib/swarm-stage";
import { useStore } from "../../store";
import { Button, Dot, Empty, tipProps, type Tone } from "../ui";
import { MEMBER_TONE } from "./SwarmMembersTab";
import { SwarmPostCard } from "./SwarmPostCard";

const ROW_HEIGHT = 50;
const AXIS_STEPS = [0, 0.25, 0.5, 0.75, 1] as const;

const SEGMENT_CLASS: Record<LaneKind, string> = {
  working: "h-4 rounded-sm border border-signal/50 bg-signal-wash",
  booting: "h-4 rounded-sm border border-dotted border-signal/70 bg-transparent",
  "standing-by": "h-px bg-line-strong",
  "needs-you": "h-4 rounded-sm border border-copper/60 bg-copper-wash",
  paused: "h-4 rounded-sm border border-rose/60 bg-rose-wash",
};

function postMarkerClass(kind: SwarmPost["kind"], selected: boolean): string {
  if (selected) return "border-signal bg-signal";
  switch (kind) {
    case "brief":
      return "border-ink bg-canvas";
    case "message":
      return "border-ink bg-ink";
    case "user-steer":
      return "border-iris bg-iris";
    case "system":
      return "border-copper bg-copper";
  }
}

export function SwarmStageLanes({
  active,
  meta,
  posts,
  activity,
  pendingApprovalTabIds,
  error,
  onFillPosts,
  onOpenMember,
}: {
  tabId: string;
  active: boolean;
  meta: SwarmMeta;
  posts: readonly SwarmPost[];
  activity: readonly SwarmActivityEntry[];
  pendingApprovalTabIds: readonly string[];
  error: string | null;
  onFillPosts: () => void;
  onOpenMember: (memberId: string) => void;
}) {
  const headSeq = useStore((s) => s.swarmsById[meta.swarmId]?.headSeq ?? meta.postCount);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  useEffect(() => {
    onFillPosts();
  }, [meta.swarmId, headSeq, onFillPosts]);

  useEffect(() => {
    if (!active || meta.status === "closed") return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [active, meta.status]);

  const orderedMembers = useMemo<SwarmMember[]>(
    () => [
      ...meta.members.filter((m) => m.role === "coordinator"),
      ...meta.members.filter((m) => m.role !== "coordinator"),
    ],
    [meta.members],
  );

  const rowByMemberId = useMemo(() => {
    const map = new Map<string, number>();
    orderedMembers.forEach((m, i) => map.set(m.memberId, i + 1));
    return map;
  }, [orderedMembers]);

  const latestActivity = useMemo(() => latestActivityByMember(activity), [activity]);

  const startMs = meta.createdAtMs;
  const endMs = meta.closedAtMs ?? nowMs;
  const span = Math.max(60_000, endMs - startMs);
  const toLeftPct = (t: number) => Math.max(0, Math.min(1, (t - startMs) / span)) * 98;

  const segmentsByMember = useMemo(() => {
    const map = new Map<string, LaneSegment[]>();
    for (const m of orderedMembers) {
      map.set(m.memberId, laneSegments(activity, m.memberId, endMs));
    }
    return map;
  }, [activity, orderedMembers, endMs]);

  const selectedExists =
    selectedSeq !== null && posts.some((p) => p.seq === selectedSeq);

  useEffect(() => {
    if (selectedSeq !== null && !selectedExists) {
      setSelectedSeq(null);
    }
  }, [selectedSeq, selectedExists]);

  const effectiveSeq = selectedExists ? selectedSeq : null;
  const selectedIndex =
    posts.length === 0
      ? -1
      : effectiveSeq === null
        ? posts.length - 1
        : posts.findIndex((p) => p.seq === effectiveSeq);
  const selectedPost = selectedIndex >= 0 ? (posts[selectedIndex] ?? null) : null;
  const playheadPct = toLeftPct(endMs);
  const totalTrackHeight = (orderedMembers.length + 1) * ROW_HEIGHT;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-2.5">
      {error !== null && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded border border-rose-dim/50 bg-rose-wash px-2.5 py-1.5 text-xs text-rose">
          <span className="min-w-0 truncate">{error}</span>
          <Button size="xs" tone="rose" onClick={onFillPosts}>
            Retry
          </Button>
        </div>
      )}

      <div className="rounded-md border border-line bg-surface">
        {/* Playhead caption row */}
        <div className="grid grid-cols-[200px_minmax(0,1fr)] border-b border-line @max-[780px]:grid-cols-[126px_minmax(0,1fr)]">
          <div className="border-r border-line px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
            Lanes
          </div>
          <div className="overflow-hidden px-2.5">
            <div className="relative h-5">
              {meta.status !== "closed" && (
                <span
                  className="absolute top-0.5 -translate-x-1/2 font-mono text-[10px] font-medium text-signal"
                  style={{ left: `${playheadPct}%` }}
                >
                  Now
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Rows + track overlay */}
        <div className="grid grid-cols-[200px_minmax(0,1fr)] @max-[780px]:grid-cols-[126px_minmax(0,1fr)]">
          {/* Left labels column */}
          <div className="border-r border-line">
            <div
              data-swarm-lane-row="you"
              className="flex h-[50px] flex-col justify-center border-b border-line/60 px-2"
            >
              <span className="truncate text-xs font-medium text-ink">You</span>
              <span className="truncate text-[10px] text-ink-faint">
                Steers and system notes
              </span>
            </div>
            {orderedMembers.map((member) => {
              const phase = memberPhase(member, pendingApprovalTabIds);
              const dotTone: Tone =
                phase === "needs-you" ? "copper" : MEMBER_TONE[member.state];
              const pulse = phase === "working" || phase === "needs-you";
              const label =
                latestActivity.get(member.memberId)?.label ??
                swarmStateLabel(member.state, member.pauseReason);
              return (
                <button
                  key={member.memberId}
                  type="button"
                  data-swarm-lane-row={member.handle}
                  onClick={() => onOpenMember(member.memberId)}
                  className="flex h-[50px] w-full flex-col justify-center border-b border-line/60 px-2 text-left transition-colors last:border-b-0 hover:bg-hover/50"
                >
                  <span className="flex w-full items-center gap-1.5">
                    <Dot tone={dotTone} pulse={pulse} />
                    <span className="truncate font-mono text-xs font-medium text-ink">
                      {`@${member.handle}`}
                    </span>
                  </span>
                  <span className="w-full truncate text-[10px] text-ink-dim">{label}</span>
                </button>
              );
            })}
          </div>

          {/* Right tracks column */}
          <div className="overflow-hidden px-2.5">
            <div
              className="relative"
              style={{ height: `${totalTrackHeight}px` }}
            >
            <div className="relative h-[50px] border-b border-line/60" />

            {/* Member row tracks with segments */}
            {orderedMembers.map((member) => {
              const segs = segmentsByMember.get(member.memberId) ?? [];
              return (
                <div
                  key={member.memberId}
                  className="relative h-[50px] border-b border-line/60 last:border-b-0"
                >
                  {segs.map((seg, idx) => {
                    const leftPct = toLeftPct(seg.startMs);
                    const rightPct = toLeftPct(seg.endMs);
                    const widthPct = Math.max(0.4, rightPct - leftPct);
                    return (
                      <div
                        key={`${seg.startMs}-${idx}`}
                        data-lane-kind={seg.kind}
                        {...tipProps(seg.label)}
                        className={`absolute top-1/2 -translate-y-1/2 ${SEGMENT_CLASS[seg.kind]}`}
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}

            {/* Playhead */}
            {meta.status !== "closed" && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 z-10 w-px bg-signal"
                style={{ left: `${playheadPct}%` }}
              />
            )}

            {/* Posts overlay: connectors, recipient dots, sender diamonds */}
            {(() => {
              const placedByRow = new Map<number, number[]>();
              return posts.map((post) => {
                const xPct = toLeftPct(post.createdAtMs);
                const senderRow =
                  post.fromMemberId === null
                    ? 0
                    : (rowByMemberId.get(post.fromMemberId) ?? 0);
                const rowXs = placedByRow.get(senderRow) ?? [];
                const nearbyCount = rowXs.filter((px) => Math.abs(px - xPct) <= 1.5).length;
                const yOffset = nearbyCount === 0 ? 0 : nearbyCount % 2 === 1 ? -5 : 5;
                rowXs.push(xPct);
                placedByRow.set(senderRow, rowXs);
              const recipientRowSet = new Set<number>();
              for (const id of post.resolvedMemberIds) {
                const row = rowByMemberId.get(id);
                if (row !== undefined) recipientRowSet.add(row);
              }
              const recipientRows = [...recipientRowSet];
              const involvedRows = [senderRow, ...recipientRows];
              const minRow = Math.min(...involvedRows);
              const maxRow = Math.max(...involvedRows);
              const isSelected = selectedPost?.seq === post.seq;

              return (
                <div key={post.seq} className="contents">
                  {maxRow > minRow && (
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute z-10 w-px -translate-x-1/2 ${
                        isSelected ? "bg-signal" : "bg-line-strong"
                      }`}
                      style={{
                        left: `${xPct}%`,
                        top: `${minRow * ROW_HEIGHT + ROW_HEIGHT / 2}px`,
                        height: `${(maxRow - minRow) * ROW_HEIGHT}px`,
                      }}
                    />
                  )}
                  {recipientRows.map((row) => (
                    <span
                      key={`${post.seq}-to-${row}`}
                      aria-hidden="true"
                      className={`pointer-events-none absolute z-10 size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full ${
                        isSelected ? "bg-signal" : "bg-ink-dim"
                      }`}
                      style={{
                        left: `${xPct}%`,
                        top: `${row * ROW_HEIGHT + ROW_HEIGHT / 2}px`,
                      }}
                    />
                  ))}
                  <button
                    type="button"
                    aria-label={`Post ${post.seq} from ${post.fromHandle}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedSeq(post.seq)}
                    className={`absolute z-20 size-[11px] -translate-x-1/2 -translate-y-1/2 rotate-45 border transition-transform hover:scale-125 focus-visible:outline-2 focus-visible:outline-signal ${postMarkerClass(
                      post.kind,
                      isSelected,
                    )}`}
                    style={{
                      left: `${xPct}%`,
                      top: `${senderRow * ROW_HEIGHT + ROW_HEIGHT / 2 + yOffset}px`,
                    }}
                  />
                </div>
              );
              });
            })()}
            </div>
          </div>
        </div>

        {/* Elapsed time axis */}
        <div className="grid grid-cols-[200px_minmax(0,1fr)] border-t border-line @max-[780px]:grid-cols-[126px_minmax(0,1fr)]">
          <div className="border-r border-line" />
          <div className="overflow-hidden px-2.5">
            <div className="relative h-6">
              {AXIS_STEPS.map((ratio) => {
                const pct = ratio * 98;
                const align =
                  ratio === 0
                    ? ""
                    : ratio === 1
                      ? "-translate-x-full"
                      : "-translate-x-1/2";
                return (
                  <span
                    key={ratio}
                    className={`absolute top-1 font-mono text-[10px] tabular-nums text-ink-faint ${align}${ratio === 0.25 || ratio === 0.75 ? " @max-[480px]:hidden" : ""}`}
                    style={{ left: `${pct}%` }}
                  >
                    {elapsedLabel(ratio * span)}
                  </span>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <p className="mt-2 text-[11px] text-ink-faint">
        Bar: working, one bar per activity. Line: standing by. Copper: waiting on you. Diamond: a
        post, joined to its recipients.
      </p>

      {/* Post detail */}
      <div className="mt-3 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex items-center gap-1">
            <Button
              size="xs"
              aria-label="Previous post"
              disabled={selectedIndex <= 0}
              onClick={() => {
                if (selectedIndex > 0) {
                  setSelectedSeq(posts[selectedIndex - 1]!.seq);
                }
              }}
            >
              ←
            </Button>
            <Button
              size="xs"
              aria-label="Next post"
              disabled={selectedIndex < 0 || selectedIndex >= posts.length - 1}
              onClick={() => {
                if (selectedIndex >= 0 && selectedIndex < posts.length - 1) {
                  setSelectedSeq(posts[selectedIndex + 1]!.seq);
                }
              }}
            >
              →
            </Button>
          </div>

          <span className="font-mono text-ink-dim tabular-nums">
            {posts.length > 0 ? `Post ${selectedIndex + 1} of ${posts.length}` : "No board posts"}
          </span>

          <div className="ml-auto">
            {effectiveSeq !== null ? (
              <Button size="xs" onClick={() => setSelectedSeq(null)}>
                Follow latest
              </Button>
            ) : (
              <span className="text-xs text-ink-faint">Following latest</span>
            )}
          </div>
        </div>

        {selectedPost !== null ? (
          <SwarmPostCard post={selectedPost} expanded collapsible={false} />
        ) : (
          <Empty title="No board posts" />
        )}
      </div>
    </div>
  );
}

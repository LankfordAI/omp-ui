import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SwarmActivityEntry, SwarmMember, SwarmPost } from "@omp-ui/core/types";
import { swarmStateLabel } from "@omp-ui/core/swarm";
import {
  isSwarmMilestone,
  latestActivityByMember,
  memberPhase,
} from "../../lib/swarm-stage";
import { Button, Chip, Dot, Empty, type Tone } from "../ui";
import { MEMBER_TONE } from "./SwarmMembersTab";
import { formatSwarmBoardForCopy, SwarmPostCard } from "./SwarmPostCard";

interface RosterSection {
  key: string;
  label: string;
  showCount: boolean;
  members: SwarmMember[];
}

export function SwarmStageBoard({
  members,
  posts,
  postCount,
  activity,
  pendingApprovalTabIds,
  hasMore,
  loading,
  onLoadOlder,
  onOpenMember,
}: {
  tabId: string;
  members: readonly SwarmMember[];
  posts: readonly SwarmPost[];
  postCount: number;
  activity: readonly SwarmActivityEntry[];
  pendingApprovalTabIds: readonly string[];
  hasMore: boolean;
  loading: boolean;
  onLoadOlder: () => void;
  onOpenMember: (memberId: string) => void;
}) {
  const [filter, setFilter] = useState<"everything" | "milestones">("everything");
  const [expandedBriefs, setExpandedBriefs] = useState<Record<number, boolean>>({});
  const [copiedBoard, setCopiedBoard] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevCountRef = useRef(0);
  const didMountRef = useRef(false);
  const prependScrollHeightRef = useRef<number | null>(null);
  const latestActivity = useMemo(() => latestActivityByMember(activity), [activity]);

  const sections = useMemo<RosterSection[]>(() => {
    const coordinators: SwarmMember[] = [];
    const needsYou: SwarmMember[] = [];
    const working: SwarmMember[] = [];
    const standingBy: SwarmMember[] = [];
    const retired: SwarmMember[] = [];

    for (const m of members) {
      if (m.role === "coordinator") {
        coordinators.push(m);
        continue;
      }
      const phase = memberPhase(m, pendingApprovalTabIds);
      if (phase === "needs-you") needsYou.push(m);
      else if (phase === "working") working.push(m);
      else if (phase === "standing-by" || phase === "paused") standingBy.push(m);
      else retired.push(m);
    }

    const all: RosterSection[] = [
      { key: "coordinator", label: "Coordinator", showCount: false, members: coordinators },
      { key: "needs-you", label: "Needs you", showCount: true, members: needsYou },
      { key: "working", label: "Working", showCount: true, members: working },
      { key: "standing-by", label: "Standing by", showCount: true, members: standingBy },
      { key: "retired", label: "Retired", showCount: true, members: retired },
    ];
    return all.filter((sec) => sec.members.length > 0);
  }, [members, pendingApprovalTabIds]);

  const filteredPosts = useMemo(
    () =>
      filter === "milestones" ? posts.filter((p) => isSwarmMilestone(p, members)) : posts,
    [filter, posts, members],
  );

  // Scroll to bottom on first mount, then follow tail when posts grow while near bottom.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!didMountRef.current) {
      didMountRef.current = true;
      prevCountRef.current = filteredPosts.length;
      if (el) el.scrollTop = el.scrollHeight;
      return;
    }
    const grew = filteredPosts.length > prevCountRef.current;
    prevCountRef.current = filteredPosts.length;
    if (grew && nearBottomRef.current && el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filteredPosts.length]);
  useLayoutEffect(() => {
    const prevHeight = prependScrollHeightRef.current;
    const el = scrollerRef.current;
    if (prevHeight !== null && el) {
      el.scrollTop += el.scrollHeight - prevHeight;
      prependScrollHeightRef.current = null;
    }
  }, [filteredPosts.length]);

  const handleLoadOlder = () => {
    if (scrollerRef.current) {
      prependScrollHeightRef.current = scrollerRef.current.scrollHeight;
    }
    nearBottomRef.current = false;
    onLoadOlder();
  };

  const handleCopyBoard = () => {
    void navigator.clipboard?.writeText(formatSwarmBoardForCopy(posts));
    setCopiedBoard(true);
    setTimeout(() => setCopiedBoard(false), 1500);
  };

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[248px_minmax(0,1fr)] @max-[780px]:grid-cols-1 @max-[780px]:grid-rows-[auto_minmax(0,1fr)]">
      <div
        aria-label="Swarm roster"
        className="flex flex-col gap-3 overflow-y-auto border-r border-line px-2.5 py-2.5 @max-[780px]:flex-row @max-[780px]:gap-2 @max-[780px]:overflow-x-auto @max-[780px]:overflow-y-hidden @max-[780px]:border-b @max-[780px]:border-r-0 @max-[780px]:py-2"
      >
        {sections.map((section) => (
          <section
            key={section.key}
            aria-label={section.label}
            className="flex flex-col gap-1.5 @max-[780px]:contents"
          >
            <h3 className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-faint @max-[780px]:hidden">
              <span>{section.label}</span>
              {section.showCount && (
                <span className="font-mono tabular-nums">{section.members.length}</span>
              )}
            </h3>
            {section.members.map((member) => {
              const phase = memberPhase(member, pendingApprovalTabIds);
              const dotTone: Tone =
                phase === "needs-you" ? "copper" : MEMBER_TONE[member.state];
              const pulse = phase === "working" || phase === "needs-you";
              const line2 =
                latestActivity.get(member.memberId)?.label ??
                swarmStateLabel(member.state, member.pauseReason);
              const modelText = member.model ?? "Default model";
              const workspaceText = member.worktreeBranch ?? "Shared checkout";

              return (
                <button
                  key={member.memberId}
                  type="button"
                  data-swarm-roster-member={member.handle}
                  onClick={() => onOpenMember(member.memberId)}
                  className={`flex w-full flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left transition-colors hover:border-line-strong @max-[780px]:w-[190px] @max-[780px]:shrink-0 ${
                    phase === "needs-you"
                      ? "border-copper/50 bg-copper-wash"
                      : "border-line bg-raised"
                  } ${phase === "retired" ? "opacity-65" : ""}`}
                >
                  <div className="flex w-full items-center gap-1.5">
                    <Dot tone={dotTone} pulse={pulse} />
                    <span className="truncate font-mono text-xs font-medium text-ink">
                      {`@${member.handle}`}
                    </span>
                    <Chip
                      tone={member.role === "verifier" ? "iris" : "neutral"}
                      className="text-[10px]"
                    >
                      {member.role}
                    </Chip>
                    {member.lastPostSeq > 0 && (
                      <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">
                        {`#${member.lastPostSeq}`}
                      </span>
                    )}
                  </div>
                  <p className="w-full truncate text-xs text-ink-dim">{line2}</p>
                  <p className="w-full truncate font-mono text-[10px] text-ink-faint">
                    {`${modelText} · ${workspaceText}`}
                  </p>
                </button>
              );
            })}
          </section>
        ))}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5 text-xs">
          <span className="font-mono text-ink-faint tabular-nums">
            {`${filteredPosts.length} of ${postCount} posts`}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              disabled={posts.length === 0}
              onClick={handleCopyBoard}
              title="Copy all loaded board posts"
            >
              {copiedBoard ? "Copied" : "Copy board"}
            </Button>
            <div
              role="group"
              aria-label="Board post filter"
              className="inline-flex items-center gap-0.5 rounded border border-line bg-sunken p-0.5"
            >
            <button
              type="button"
              aria-pressed={filter === "everything"}
              onClick={() => setFilter("everything")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                filter === "everything" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
              }`}
            >
              Everything
            </button>
            <button
              type="button"
              aria-pressed={filter === "milestones"}
              onClick={() => setFilter("milestones")}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                filter === "milestones" ? "bg-hover text-ink" : "text-ink-dim hover:text-ink"
              }`}
            >
              Milestones
            </button>
          </div>
          </div>
        </div>

        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5"
        >
          <div className="mx-auto flex w-full max-w-[780px] flex-col gap-2">
            {hasMore && (
              <Button size="xs" disabled={loading} onClick={handleLoadOlder} className="self-center">
                {loading ? "Loading..." : "Load older"}
              </Button>
            )}
            {filteredPosts.length === 0 ? (
              <Empty title="No board posts" />
            ) : (
              <ol className="flex flex-col gap-2">
                {filteredPosts.map((post) => {
                  const expanded = expandedBriefs[post.seq] === true;
                  return (
                    <li key={post.seq}>
                      <SwarmPostCard
                        post={post}
                        expanded={expanded}
                        onToggleExpanded={() =>
                          setExpandedBriefs((prev) => ({
                            ...prev,
                            [post.seq]: !expanded,
                          }))
                        }
                      />
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

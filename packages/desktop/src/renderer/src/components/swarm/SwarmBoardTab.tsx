import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isSwarmReopenable } from "@omp-ui/core/swarm";
import type { SwarmCloseReason, SwarmMember, SwarmPost, SwarmStatus } from "@omp-ui/core/types";
import { Button, Empty } from "../ui";
import { formatSwarmBoardForCopy, SwarmPostCard } from "./SwarmPostCard";
import { SwarmSteerBar } from "./SwarmSteerBar";

export function SwarmBoardTab({
  tabId,
  posts,
  members,
  viewedMember,
  swarmStatus,
  closeReason,
  hasMore,
  loading,
  onLoadOlder,
  selectedTargetMemberId,
  onSelectTargetMemberId,
}: {
  tabId: string;
  posts: readonly SwarmPost[];
  members: readonly SwarmMember[];
  viewedMember: SwarmMember | null;
  swarmStatus: SwarmStatus | null;
  closeReason?: SwarmCloseReason | null;
  hasMore: boolean;
  loading: boolean;
  onLoadOlder: () => void;
  selectedTargetMemberId: string | null;
  onSelectTargetMemberId: (memberId: string | null) => void;
  onSendMessage?: (memberId: string, text: string) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [fromFilter, setFromFilter] = useState<string>("all");
  const [toFilter, setToFilter] = useState<string>("all");
  const [follow, setFollow] = useState(true);
  const [copiedBoard, setCopiedBoard] = useState(false);
  const [expandedBriefs, setExpandedBriefs] = useState<Record<number, boolean>>({});
  const [steerTarget, setSteerTarget] = useState("coordinator");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const steerInputRef = useRef<HTMLInputElement>(null);
  const prependScrollHeightRef = useRef<number | null>(null);
  useEffect(() => {
    if (!selectedTargetMemberId) return;
    const found = members.find((m) => m.memberId === selectedTargetMemberId);
    if (found) {
      setSteerTarget(found.handle);
      steerInputRef.current?.focus();
    }
  }, [selectedTargetMemberId, members]);

  const groups = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const m of members) {
      if (m.group && !seen.has(m.group)) {
        seen.add(m.group);
        list.push(m.group);
      }
    }
    return list;
  }, [members]);
  const handles = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const m of members) {
      if (!seen.has(m.handle)) {
        seen.add(m.handle);
        list.push(m.handle);
      }
    }
    return list;
  }, [members]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts.filter((p) => {
      if (fromFilter !== "all" && p.fromHandle.toLowerCase() !== fromFilter) return false;
      if (toFilter === "@all") {
        const isAll =
          p.to.length === 0 ||
          p.to.some((t) => t.toLowerCase() === "all" || t.toLowerCase() === "@all");
        if (!isAll) return false;
      } else if (toFilter !== "all") {
        const hit = p.to.some(
          (t) =>
            t.toLowerCase() === toFilter ||
            t.toLowerCase() === `group:${toFilter}`,
        );
        if (!hit) return false;
      }
      if (q.length > 0) {
        const hay = `#${p.seq} @${p.fromHandle} ${p.to.join(" ")} ${p.body}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [posts, fromFilter, toFilter, query]);

  const unreadCutoff = viewedMember?.lastReadSeq ?? 0;
  const firstUnreadSeq = useMemo(() => {
    if (!viewedMember) return null;
    const first = filtered.find((p) => p.seq > unreadCutoff);
    return first ? first.seq : null;
  }, [filtered, unreadCutoff, viewedMember]);

  useEffect(() => {
    if (follow && bottomRef.current && typeof bottomRef.current.scrollIntoView === "function") {
      bottomRef.current.scrollIntoView({ block: "end" });
    }
  }, [follow, filtered.length]);
  useLayoutEffect(() => {
    const prevHeight = prependScrollHeightRef.current;
    const el = scrollerRef.current;
    if (prevHeight !== null && el) {
      el.scrollTop += el.scrollHeight - prevHeight;
      prependScrollHeightRef.current = null;
    }
  }, [filtered.length]);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 48) {
      setFollow(false);
    }
  };

  const handleLoadOlder = () => {
    if (scrollerRef.current) {
      prependScrollHeightRef.current = scrollerRef.current.scrollHeight;
    }
    setFollow(false);
    onLoadOlder();
  };

  const handleCopyBoard = () => {
    void navigator.clipboard?.writeText(formatSwarmBoardForCopy(posts));
    setCopiedBoard(true);
    setTimeout(() => setCopiedBoard(false), 1500);
  };

  const reopenable = isSwarmReopenable(swarmStatus, closeReason);
  return (
    <div className="flex flex-col gap-2 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="search"
          aria-label="Filter board posts"
          placeholder="Filter by @member or text..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="min-w-0 flex-1 rounded border border-line bg-sunken px-2 py-1 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
        />
        <button
          type="button"
          aria-pressed={follow}
          onClick={() => setFollow((f) => !f)}
          className={`shrink-0 rounded border px-2 py-1 text-xs transition-colors ${
            follow
              ? "border-signal/40 bg-signal-wash text-signal"
              : "border-line bg-raised text-ink-dim hover:text-ink"
          }`}
        >
          Follow
        </button>
        <Button
          size="xs"
          disabled={posts.length === 0}
          onClick={handleCopyBoard}
          title="Copy all loaded board posts"
        >
          {copiedBoard ? "Copied" : "Copy board"}
        </Button>
      </div>

      <div className="flex items-center gap-1.5 text-xs">
        <label className="flex min-w-0 flex-1 items-center gap-1 text-ink-faint">
          <span className="shrink-0">From</span>
          <select
            aria-label="Filter by sender"
            value={fromFilter}
            onChange={(e) => setFromFilter(e.target.value)}
            className="min-w-0 flex-1 rounded border border-line bg-sunken px-1.5 py-0.5 text-xs text-ink"
          >
            <option value="all">Anyone</option>
            <option value="user">User</option>
            <option value="system">System</option>
            {handles.map((h) => (
              <option key={h} value={h}>
                @{h}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 items-center gap-1 text-ink-faint">
          <span className="shrink-0">To</span>
          <select
            aria-label="Filter by recipient"
            value={toFilter}
            onChange={(e) => setToFilter(e.target.value)}
            className="min-w-0 flex-1 rounded border border-line bg-sunken px-1.5 py-0.5 text-xs text-ink"
          >
            <option value="all">Any target</option>
            <option value="@all">@all</option>
            {groups.map((g) => (
              <option key={`group:${g}`} value={`group:${g}`}>
                {`group:${g}`}
              </option>
            ))}
            {handles.map((h) => (
              <option key={h} value={h}>
                @{h}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div
        ref={scrollerRef}
        onScroll={handleScroll}
        data-swarm-board-scroller
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto"
      >
        {hasMore && (
          <Button size="xs" disabled={loading} onClick={handleLoadOlder} className="self-center">
            {loading ? "Loading..." : "Load older"}
          </Button>
        )}

        {filtered.length === 0 ? (
          <Empty title="No board posts" hint="Board updates from the coordinator and workers appear here." />
        ) : (
          <ol className="flex flex-col gap-1.5">
            {filtered.map((post) => {
              const showUnreadDivider = firstUnreadSeq !== null && post.seq === firstUnreadSeq;
              const expanded = expandedBriefs[post.seq] === true;
              return (
                <li key={post.seq} className="flex flex-col gap-1.5">
                  {showUnreadDivider && viewedMember && (
                    <div
                      role="separator"
                      aria-label={`New for @${viewedMember.handle}`}
                      className="flex items-center gap-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-copper"
                    >
                      <span className="h-px flex-1 border-t border-dashed border-copper/50" />
                      <span>{`New for @${viewedMember.handle}`}</span>
                      <span className="h-px flex-1 border-t border-dashed border-copper/50" />
                    </div>
                  )}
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
        <div ref={bottomRef} />
      </div>
      {(swarmStatus !== "closed" || reopenable) && (
        <SwarmSteerBar
          tabId={tabId}
          members={members}
          target={steerTarget}
          onTargetChange={(next) => {
            setSteerTarget(next);
            const match = members.find((m) => m.handle === next);
            onSelectTargetMemberId(match ? match.memberId : null);
          }}
          inputRef={steerInputRef}
          mode={reopenable ? "reopen" : "steer"}
        />
      )}
    </div>
  );
}

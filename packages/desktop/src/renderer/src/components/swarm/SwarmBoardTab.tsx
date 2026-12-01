import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SwarmMember, SwarmPost, SwarmStatus } from "@omp-ui/core/types";
import { relativeTime } from "../../lib/format";
import { Markdown } from "../Markdown";
import { Button, Chip, Empty, type Tone } from "../ui";

const BRIEF_COLLAPSE_CHARS = 600;
const BRIEF_COLLAPSE_LINES = 8;

function isCollapsibleBrief(post: SwarmPost): boolean {
  if (post.kind !== "brief") return false;
  return post.body.length > BRIEF_COLLAPSE_CHARS || post.body.split(/\r?\n/).length > BRIEF_COLLAPSE_LINES;
}

function briefPreview(body: string): string {
  const lines = body.split(/\r?\n/);
  let clipped = lines.slice(0, BRIEF_COLLAPSE_LINES).join("\n");
  if (clipped.length > BRIEF_COLLAPSE_CHARS) {
    clipped = clipped.slice(0, BRIEF_COLLAPSE_CHARS).trimEnd();
  }
  return `${clipped}\n\n…`;
}
const KIND_TONE: Record<SwarmPost["kind"], Tone> = {
  brief: "iris",
  message: "neutral",
  system: "copper",
  "user-steer": "signal",
};

export function SwarmBoardTab({
  posts,
  members,
  viewedMember,
  swarmStatus,
  hasMore,
  loading,
  onLoadOlder,
  selectedTargetMemberId,
  onSelectTargetMemberId,
  onSendMessage,
}: {
  posts: readonly SwarmPost[];
  members: readonly SwarmMember[];
  viewedMember: SwarmMember | null;
  swarmStatus: SwarmStatus | null;
  hasMore: boolean;
  loading: boolean;
  onLoadOlder: () => void;
  selectedTargetMemberId: string | null;
  onSelectTargetMemberId: (memberId: string | null) => void;
  onSendMessage: (memberId: string, text: string) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [fromFilter, setFromFilter] = useState<string>("all");
  const [toFilter, setToFilter] = useState<string>("all");
  const [follow, setFollow] = useState(true);
  const [expandedBriefs, setExpandedBriefs] = useState<Record<number, boolean>>({});
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLInputElement>(null);

  const targetableMembers = useMemo(
    () => members.filter((m) => m.state !== "retired"),
    [members],
  );
  const effectiveTargetId = useMemo(() => {
    if (
      selectedTargetMemberId !== null &&
      targetableMembers.some((m) => m.memberId === selectedTargetMemberId)
    ) {
      return selectedTargetMemberId;
    }
    return targetableMembers[0]?.memberId ?? "";
  }, [selectedTargetMemberId, targetableMembers]);
  const effectiveTarget = useMemo(
    () => targetableMembers.find((m) => m.memberId === effectiveTargetId) ?? null,
    [targetableMembers, effectiveTargetId],
  );

  useEffect(() => {
    if (selectedTargetMemberId !== null) {
      composerInputRef.current?.focus();
    }
  }, [selectedTargetMemberId]);

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !effectiveTargetId || sending) return;
    setSending(true);
    try {
      const ok = await onSendMessage(effectiveTargetId, text);
      if (ok) setDraft("");
    } finally {
      setSending(false);
    }
  };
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
      if (toFilter !== "all") {
        const hit = p.to.some((t) => t.toLowerCase() === toFilter || t.toLowerCase() === `group:${toFilter}`);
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
            {handles.map((h) => (
              <option key={h} value={h}>
                @{h}
              </option>
            ))}
          </select>
        </label>
      </div>

      {hasMore && (
        <Button size="xs" disabled={loading} onClick={onLoadOlder} className="self-center">
          {loading ? "Loading..." : "Load older"}
        </Button>
      )}

      {filtered.length === 0 ? (
        <Empty title="No board posts" hint="Board updates from the coordinator and workers appear here." />
      ) : (
        <ol className="flex flex-col gap-1.5">
          {filtered.map((post) => {
            const showUnreadDivider = firstUnreadSeq !== null && post.seq === firstUnreadSeq;
            const targets =
              post.to.length > 0
                ? post.to.map((t) => (t.startsWith("@") ? t : `@${t}`)).join(", ")
                : "@all";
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
                <article className="rounded-md border border-line bg-raised px-2 py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <span className="font-mono text-ink-faint">{`#${post.seq}`}</span>
                      <span className="font-mono font-medium text-ink">{`@${post.fromHandle}`}</span>
                      <span className="text-ink-faint">→</span>
                      <span className="truncate font-mono text-ink-mid">{targets}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Chip tone={KIND_TONE[post.kind]} className="text-[10px]">
                        {post.kind}
                      </Chip>
                      <span className="text-[10px] text-ink-faint">
                        {relativeTime(new Date(post.createdAtMs).toISOString())}
                      </span>
                    </div>
                  </div>
                  {(() => {
                    const collapsible = isCollapsibleBrief(post);
                    const expanded = expandedBriefs[post.seq] === true;
                    const displayBody = collapsible && !expanded ? briefPreview(post.body) : post.body;
                    return (
                      <div className="mt-1">
                        <Markdown
                          text={displayBody}
                          className="space-y-1.5 text-xs text-ink-mid"
                        />
                        {collapsible && (
                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedBriefs((prev) => ({
                                ...prev,
                                [post.seq]: !expanded,
                              }))
                            }
                            className="mt-1 text-[11px] font-medium text-signal hover:underline"
                          >
                            {expanded ? "Collapse brief" : "Show full brief"}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </article>
              </li>
            );
          })}
        </ol>
      )}
      <div ref={bottomRef} />
      {swarmStatus !== "closed" && targetableMembers.length > 0 && (
        <form
          onSubmit={(e) => void handleSend(e)}
          className="sticky bottom-0 flex flex-col gap-1.5 border-t border-line bg-canvas/95 pt-2"
        >
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Target member"
              value={effectiveTargetId}
              onChange={(e) => onSelectTargetMemberId(e.target.value)}
              className="max-w-[44%] shrink-0 rounded border border-line bg-sunken px-1.5 py-1 font-mono text-xs text-ink"
            >
              {targetableMembers.map((m) => (
                <option key={m.memberId} value={m.memberId}>
                  {`@${m.handle}`}
                </option>
              ))}
            </select>
            <input
              ref={composerInputRef}
              type="text"
              aria-label="Message member"
              placeholder={
                effectiveTarget ? `Message @${effectiveTarget.handle}...` : "Message member..."
              }
              value={draft}
              disabled={sending}
              onChange={(e) => setDraft(e.target.value)}
              className="min-w-0 flex-1 rounded border border-line bg-sunken px-2 py-1 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
            />
            <Button
              size="xs"
              type="submit"
              disabled={sending || !draft.trim() || !effectiveTargetId}
            >
              Send
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

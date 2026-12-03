import { useState } from "react";
import type { SwarmPost } from "@omp-ui/core/types";
import { relativeTime } from "../../lib/format";
import { Markdown } from "../Markdown";
import { Chip, type Tone } from "../ui";

export function formatSwarmPostTargets(post: SwarmPost): string {
  return post.to.length > 0
    ? post.to.map((t) => (t.startsWith("@") ? t : `@${t}`)).join(", ")
    : "@all";
}

export function formatSwarmPostForCopy(post: SwarmPost): string {
  return `#${post.seq} @${post.fromHandle} -> ${formatSwarmPostTargets(post)}\n\n${post.body}`;
}

export function formatSwarmBoardForCopy(posts: readonly SwarmPost[]): string {
  return [...posts]
    .sort((a, b) => a.seq - b.seq)
    .map(formatSwarmPostForCopy)
    .join("\n\n---\n\n");
}
const BRIEF_COLLAPSE_CHARS = 600;
const BRIEF_COLLAPSE_LINES = 8;

function isCollapsibleBrief(post: SwarmPost): boolean {
  if (post.kind !== "brief") return false;
  return (
    post.body.length > BRIEF_COLLAPSE_CHARS ||
    post.body.split(/\r?\n/).length > BRIEF_COLLAPSE_LINES
  );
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

export function SwarmPostCard({
  post,
  expanded,
  onToggleExpanded,
  collapsible = true,
}: {
  post: SwarmPost;
  expanded: boolean;
  onToggleExpanded?: () => void;
  collapsible?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const targets = formatSwarmPostTargets(post);
  const canCollapse = collapsible && isCollapsibleBrief(post);
  const displayBody = canCollapse && !expanded ? briefPreview(post.body) : post.body;

  const handleCopy = () => {
    void navigator.clipboard?.writeText(formatSwarmPostForCopy(post));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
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
          <button
            type="button"
            aria-label={`Copy post #${post.seq}`}
            title={copied ? "Copied" : "Copy post"}
            onClick={handleCopy}
            className="rounded px-1 py-0.5 text-[10px] text-ink-faint hover:bg-hover hover:text-ink"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <div className="mt-1">
        <Markdown text={displayBody} className="space-y-1.5 text-xs text-ink-mid" />
        {canCollapse && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
            className="mt-1 text-[11px] font-medium text-signal hover:underline"
          >
            {expanded ? "Collapse brief" : "Show full brief"}
          </button>
        )}
      </div>
    </article>
  );
}

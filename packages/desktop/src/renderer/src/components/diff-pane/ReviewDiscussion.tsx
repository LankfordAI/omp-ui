import { useRef, useState } from "react";
import type { ReviewAuthor, ReviewRange, ReviewSource, ReviewThread } from "@omp-ui/core/native-share-review";
import { canPreviewReview } from "../../lib/review-preview";
import { useStore } from "../../store";
import { reviewDraftKey, reviewOpId, type ReviewDraftTarget } from "../../store/slices/native-share-review";
import { Button, Chip, CopyButton } from "../ui";

export interface InlineReview {
  tabId: string;
  epoch: string;
  source: ReviewSource;
  revision: string;
  editable: boolean;
  threads: readonly ReviewThread[];
}

function author(person: ReviewAuthor): string {
  return `${person.name} · ${person.key.slice(0, 6)}`;
}

function location(range: ReviewRange): string {
  return `${range.side} L${range.startLine}${range.startLine === range.endLine ? "" : `–${range.endLine}`}`;
}

function useReviewAction() {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Review changed. Refresh and try again.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return { pending, run, alert: error && <p className="text-rose" role="alert">{error}</p> };
}

/** Mounted only by an explicit local action. Text belongs to the store, not the row. */
export function ReviewEditor({ tabId, target, close, addPrivate }: {
  tabId: string;
  target: ReviewDraftTarget;
  close: () => void;
  addPrivate?: (text: string) => void;
}) {
  const key = reviewDraftKey(target);
  const text = useStore((s) => s.reviewLocalByTab[tabId]?.drafts[key]?.text ?? "");
  const setDraft = useStore((s) => s.setReviewDraft);
  const { pending, run, alert } = useReviewAction();
  const reply = "threadId" in target;
  const discard = () => {
    setDraft(tabId, target, "");
    close();
  };
  const queue = () => {
    if (!addPrivate || pending || !text.trim()) return;
    addPrivate(text.trim());
    setDraft(tabId, target, "");
  };
  return (
    <div className="sticky left-0 max-w-[100cqw] border-y border-iris/35 bg-raised px-3 py-2 font-sans text-xs">
      <div className="mb-1.5 flex flex-wrap justify-between gap-1 text-ink-dim">
        <span>Draft · only you can see this</span>
        {!reply && <span>{location(target.range)} · Shift+click or Shift+Enter for a range</span>}
      </div>
      <textarea
        autoFocus
        aria-label={reply ? "Reply draft" : "Review draft"}
        rows={2}
        value={text}
        onChange={(e) => setDraft(tabId, target, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
            e.stopPropagation();
            e.preventDefault();
            if (e.key === "Escape") close();
            else queue();
          }
        }}
        className="w-full resize-y rounded-md border border-line bg-sunken px-2.5 py-1.5 text-ink focus:border-iris"
      />
      {alert}
      {text.length > 4096 && <p role="alert" className="text-rose">Shorten the post to 4,096 characters.</p>}
      <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
        <Button size="xs" variant="ghost" disabled={pending} onClick={discard}>Discard</Button>
        {addPrivate && <Button size="xs" disabled={pending || !text.trim()} onClick={queue}>Add to composer</Button>}
        <Button size="xs" variant="solid" tone="iris" disabled={pending || !text.trim() || text.length > 4096}
          onClick={() => void run(async () => {
            await useStore.getState().postReviewDraft(tabId, key);
            if (!useStore.getState().reviewLocalByTab[tabId]?.drafts[key]) close();
          })}>
          {reply ? "Post reply" : "Post to review"}
        </Button>
      </div>
    </div>
  );
}

export function ReviewDiscussion({ tabId, thread, editable, jump }: {
  tabId: string;
  thread: ReviewThread;
  editable: boolean;
  jump?: () => void;
}) {
  const { anchor, resolved, messages, id } = thread;
  const [expanded, setExpanded] = useState(!resolved);
  const [lastResolved, setLastResolved] = useState(resolved);
  const [reply, setReply] = useState(false);
  if (!editable && reply) setReply(false);
  if (lastResolved !== resolved) {
    setLastResolved(resolved);
    setExpanded(!resolved);
    setReply(false);
  }
  const selection = useStore((s) => s.reviewLocalByTab[tabId]?.messageIds);
  const { pending, run, alert } = useReviewAction();
  return (
    <article data-review-thread={id} className="sticky left-0 max-w-[100cqw] scroll-mt-14 border-y border-line-soft bg-raised px-3 py-2 font-sans text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-dim">
        <button type="button" aria-expanded={expanded} className="text-left font-medium text-ink hover:text-iris" onClick={() => setExpanded(!expanded)}>
          {resolved ? "Resolved" : "Open"} ({messages.length})
        </button>
        {anchor.status !== "current" && <Chip>{anchor.status === "outdated" ? "Outdated" : "Unavailable"}</Chip>}
        <span>{anchor.source.kind === "turn" ? "Turn" : "Branch"} · {anchor.path} · {location(anchor)}</span>
        {jump && <Button size="xs" variant="ghost" onClick={jump}>Jump to line</Button>}
        <span className="text-[11px]">{resolved ? "Resolved" : "Opened"} by {author(thread.changedBy)} · {new Date(thread.changedAtMs).toLocaleString()}</span>
        {editable && <Button size="xs" variant="ghost" disabled={pending} onClick={() => void run(async () => {
          const state = useStore.getState();
          await state.editReview(tabId, { epoch: state.reviewsByTab[tabId]!.epoch, opId: reviewOpId(),
            kind: resolved ? "reopen" : "resolve", expectedVersion: thread.version, threadId: id });
        })}>{resolved ? "Reopen" : "Resolve"}</Button>}
      </div>
      {alert}
      {expanded && <>
        {anchor.status === "current" && anchor.quote !== null && <pre className="my-1.5 max-h-40 overflow-auto whitespace-pre-wrap border-l-2 border-iris/60 bg-sunken px-2 py-1 font-mono text-ink-mid">{anchor.quote}</pre>}
        {messages.map((message) => {
          const checked = selection?.includes(message.id) === true;
          return (
            <div key={message.id} className="mt-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-dim">
                <strong className="text-ink">{author(message.author)}</strong>
                <time>{new Date(message.atMs).toLocaleString()}</time>
                {editable && <label className="inline-flex items-center gap-1">
                  <input type="checkbox" checked={checked} disabled={!checked && (selection?.length ?? 0) >= 50}
                    onChange={() => useStore.getState().toggleReviewMessage(tabId, message.id)} />
                  Include in preview
                </label>}
              </div>
              <p className="whitespace-pre-wrap">{message.text}</p>
            </div>
          );
        })}
        {editable && !resolved && (reply
          ? <ReviewEditor tabId={tabId} target={{ threadId: id }} close={() => setReply(false)} />
          : <Button size="xs" variant="ghost" onClick={() => setReply(true)}>Reply</Button>)}
      </>}
    </article>
  );
}

export function ReviewDrafts({ tabId }: { tabId: string }) {
  const drafts = useStore((s) => s.reviewLocalByTab[tabId]?.drafts);
  return Object.entries(drafts ?? {}).map(([key, draft]) => (
    <div key={key} className="border-b border-line px-3 py-2 text-ink-dim">
      Draft · only you can see this · {"range" in draft.target ? location(draft.target.range) : "Reply"}
      <textarea aria-label="Private draft" readOnly value={draft.text} className="block w-full bg-sunken p-2 text-ink" />
      <CopyButton text={draft.text} label="Copy" />
      <Button size="xs" variant="ghost" onClick={() => useStore.getState().setReviewDraft(tabId, draft.target, "")}>Discard</Button>
    </div>
  ));
}

export function PreviewSelection({ tabId, split }: { tabId: string; split: boolean }) {
  const count = useStore((s) => s.reviewLocalByTab[tabId]?.messageIds.length ?? 0);
  const available = useStore((s) => canPreviewReview(s, tabId));
  const { pending, run, alert } = useReviewAction();
  if (!count) return null;
  return <div className="text-xs">
    <Button size="xs" tone="iris" disabled={pending || !available} onClick={() => void run(async () => {
      if (!canPreviewReview(useStore.getState(), tabId)) return;
      await useStore.getState().previewReview(tabId);
      const state = useStore.getState();
      if (!canPreviewReview(state, tabId)) state.cancelReviewPreview(tabId);
      else if (!split) state.closeDiffPane(tabId);
    })}>Preview in composer ({count})</Button>
    {alert}
  </div>;
}

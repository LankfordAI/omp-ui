import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { splitAnnotationContext, type Annotation } from "@omp-ui/core/annotations";
import { REVIEW_PROSE } from "@omp-ui/core/native-share";
import { reviewBody, reviewHash, type ReviewSelection, type ReviewSnapshot } from "@omp-ui/core/native-share-review";
import { canPreviewReview } from "../lib/review-preview";
import { useStore } from "../store";
import { Button } from "./ui";

type Props = { tabId: string; onPrompt?: () => void };

function previewEntries(snapshot: ReviewSnapshot, selection: ReviewSelection) {
  const pending = new Set(selection.messageIds);
  const ids: string[] = [];
  for (const thread of snapshot.threads) {
    for (const message of thread.messages) if (pending.delete(message.id)) ids.push(message.id);
  }
  ids.push(...pending);
  let annotations: (Annotation | undefined)[];
  let error: string | null = null;
  try {
    const body = reviewBody(snapshot, selection.messageIds);
    annotations = splitAnnotationContext(body).annotations;
    if (reviewHash(body) !== selection.previewHash) error = "Feedback changed. Cancel and preview again before sending.";
  } catch {
    // Keep every removal target reachable even when the whole request is too
    // large, or the owner can no longer prove one of the selected sources.
    annotations = ids.map(id => {
      try {
        return splitAnnotationContext(reviewBody(snapshot, [id])).annotations[0];
      } catch {
        return undefined;
      }
    });
    error = annotations.includes(undefined)
      ? "Remove unavailable feedback before sending."
      : "Too much feedback for one prompt. Remove some entries before sending.";
  }
  return { ids, annotations, error };
}

export function ReviewPreview({ tabId, onPrompt }: Props) {
  const selection = useStore(s => s.reviewLocalByTab[tabId]?.preview);
  const snapshot = useStore(s => selection ? s.reviewsByTab[tabId] : undefined);
  const ready = useStore(s => !!selection && canPreviewReview(s, tabId));
  if (!ready || !selection || !snapshot || snapshot.epoch !== selection.epoch) return null;
  return <PreviewBody tabId={tabId} selection={selection} snapshot={snapshot} onPrompt={onPrompt} />;
}

function PreviewBody({ tabId, onPrompt, snapshot, selection }: Props & {
  snapshot: ReviewSnapshot;
  selection: ReviewSelection;
}) {
  const sender = useStore(s => s.state?.guestSession?.displayName ?? "Host");
  const { ids, annotations, error } = useMemo(() => previewEntries(snapshot, selection), [snapshot, selection]);
  const heading = useRef<HTMLHeadingElement>(null);
  const locked = useRef(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<ReviewSelection | null>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  const cancel = () => {
    const state = useStore.getState();
    state.cancelReviewPreview(tabId);
    if (state.rpc[tabId]?.diffPane?.open === false) state.openDiffPane(tabId);
  };
  const send = async () => {
    const state = useStore.getState();
    if (locked.current || error || !canPreviewReview(state, tabId) ||
        state.reviewsByTab[tabId] !== snapshot || state.reviewLocalByTab[tabId]?.preview !== selection) return;
    locked.current = true;
    setSending(true);
    try {
      const accepted = await state.sendPrompt(tabId, REVIEW_PROSE, "follow_up", undefined, undefined, { reviewSelection: selection });
      if (!accepted) {
        setFailed(selection);
        return;
      }
      useStore.getState().finishReview(tabId, selection);
      onPrompt?.();
    } catch {
      setFailed(selection);
    } finally {
      locked.current = false;
      setSending(false);
    }
  };

  return (
    <section aria-label="Review preview" className="mb-2 rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 ref={heading} tabIndex={-1} className="font-medium">Review feedback ({ids.length})</h3>
        <span className="break-words text-xs text-ink-3">Sending as {sender}</span>
      </div>
      <ol className="my-2 max-h-[30dvh] divide-y divide-line overflow-y-auto overscroll-contain" data-selectable>
        {ids.map((id, index) => {
          const annotation = annotations[index];
          return (
            <li key={id} className="flex items-start gap-2 py-2">
              <div className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {annotation ? <>
                  <blockquote className="mb-1 border-l-2 border-line pl-2 font-mono text-xs text-ink-3">{annotation.quote}</blockquote>
                  {annotation.comment}
                </> : "Feedback unavailable"}
              </div>
              <Button variant="ghost" size="xs" aria-label={`Remove feedback ${index + 1}`} disabled={sending}
                onClick={() => useStore.getState().toggleReviewMessage(tabId, id)}>
                Remove
              </Button>
            </li>
          );
        })}
      </ol>
      <p>{REVIEW_PROSE}</p>
      {error && <p role="alert" className="mt-1">{error}</p>}
      {failed === selection && <p role="alert" className="mt-1">Send not confirmed. Check the transcript before sending again. Cancel and preview again to retry.</p>}
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={sending} onClick={cancel}>Cancel</Button>
        <Button variant="solid" disabled={sending || !!error || failed === selection} onClick={send}>Send to agent</Button>
      </div>
    </section>
  );
}

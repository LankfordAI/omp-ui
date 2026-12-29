import { useEffect, useId, useMemo, useRef, useState } from "react";
import { GUEST_MAX_ATTACHMENT_BYTES } from "@omp-ui/core/native-share";
import { SHARED_SKETCH_MAX_POINTS, type SharedSketchId } from "@omp-ui/core/native-share-sketches";
import type { ImageAttachment } from "@omp-ui/core/types";
import { backend, displayMessage } from "../backend";
import { useAndroidBack } from "../lib/android-back";
import { cn } from "../lib/cn";
import { useCompactShell } from "../lib/responsive";
import { exportSketch, loadSketchBase } from "../lib/sketch-image";
import { createLiveSender } from "../lib/sketch-live";
import { useStore } from "../store";
import { SketchSurface, type SketchSurfaceHandle } from "./SketchSurface";
import { Button } from "./ui";

/** One shared sheet beside the conversation (ADR-0117). Everyone in the session sees the same drawing. */
export function SharedSketchPane({ tabId, canDraw }: { tabId: string; canDraw: boolean }) {
  const sketchId = useStore((s) => s.sharedSketchOpenByTab[tabId]);
  // Keyed, so a tool, an open text box and the picture never move to another sheet.
  return sketchId === undefined ? null : (
    <OpenSheet key={sketchId} tabId={tabId} sketchId={sketchId} canDraw={canDraw} />
  );
}

function OpenSheet({ tabId, sketchId, canDraw }: { tabId: string; sketchId: SharedSketchId; canDraw: boolean }) {
  const headingId = useId();
  const list = useStore((s) => s.sharedSketchesByTab[tabId]);
  const view = useStore((s) => s.sharedSketchViews[sketchId]);
  const editError = useStore((s) => s.sharedSketchErrors[sketchId]);
  const pointers = useStore((s) => s.sharedSketchPointers[sketchId]);
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const load = useStore((s) => s.loadSharedSketch);
  const show = useStore((s) => s.showSharedSketch);
  const edit = useStore((s) => s.editSharedSketch);
  const queueComposerAttachment = useStore((s) => s.queueComposerAttachment);
  const [picture, setPicture] = useState<{ base: ImageAttachment; element: HTMLImageElement } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [actual, setActual] = useState(false);
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLElement>(null);
  const surface = useRef<SketchSurfaceHandle>(null);
  const compact = useCompactShell();
  const others = useMemo(() => Object.values(pointers ?? {}), [pointers]);
  const [live] = useState(() => createLiveSender((update) => backend.sharedSketchPointer(tabId, sketchId, update)));

  const close = (): void => {
    surface.current?.finish();
    show(tabId, null);
  };
  useAndroidBack({ open: compact, refs: root, kind: "overlay", onBack: close });
  useEffect(() => live.stop, [live]);
  useEffect(() => {
    void load(tabId, sketchId);
  }, [load, tabId, sketchId, tries]);

  const hasBase = view?.hasBase === true;
  useEffect(() => {
    if (!hasBase) return;
    let current = true;
    const read = async (): Promise<void> => {
      const base = await backend.sharedSketchBase(tabId, sketchId);
      if (base === null) throw new Error("The picture is missing.");
      const element = await loadSketchBase(base);
      if (current) setPicture({ base, element });
    };
    read().catch((error: unknown) => {
      if (current) setFailure(displayMessage(error));
    });
    return () => {
      current = false;
    };
  }, [hasBase, tabId, sketchId, tries]);

  const doc = view !== undefined && (!hasBase || picture !== null) ? view.session.doc : null;
  const problem = failure ?? editError;

  const addToPrompt = async (): Promise<void> => {
    surface.current?.finish();
    const drawing = useStore.getState().sharedSketchViews[sketchId]?.session.doc;
    if (drawing === undefined) return;
    setAdding(true);
    setFailure(null);
    try {
      const image = await exportSketch(
        { base: picture?.base ?? null, doc: drawing },
        picture?.element ?? null,
        isGuest ? GUEST_MAX_ATTACHMENT_BYTES : undefined,
      );
      queueComposerAttachment(tabId, image, "");
      if (compact) show(tabId, null);
    } catch (error) {
      setFailure(displayMessage(error));
    } finally {
      setAdding(false);
    }
  };

  return (
    <aside
      ref={root}
      aria-labelledby={headingId}
      className={cn(
        "flex min-h-0 flex-col bg-surface text-ink",
        compact ? "absolute inset-0 z-30" : "h-full w-[48rem] max-w-[60%] shrink-0 border-l border-line",
      )}
    >
      <SketchSurface
        ref={surface}
        doc={doc}
        current={() => useStore.getState().sharedSketchViews[sketchId]?.session.doc ?? null}
        image={picture?.element ?? null}
        blank={!hasBase}
        actual={actual}
        tools={canDraw}
        disabled={doc === null}
        canUndo={view !== undefined && view.session.undo.length > 0}
        canRedo={view !== undefined && view.session.redo.length > 0}
        onEdit={(change) => edit(sketchId, change)}
        others={others}
        onLive={live.update}
        maxPoints={SHARED_SKETCH_MAX_POINTS}
        placeholder={
          problem === undefined ? (
            <p role="status" className="text-sm text-ink-dim">
              Opening canvas…
            </p>
          ) : (
            <Button
              onClick={() => {
                setFailure(null);
                setTries(tries + 1);
              }}
            >
              Try again
            </Button>
          )
        }
        header={
          <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <h2 id={headingId} className="text-xs font-semibold text-ink">
              Shared canvas
            </h2>
            <select
              aria-label="Canvas"
              value={sketchId}
              onChange={(event) => {
                surface.current?.finish();
                show(tabId, event.target.value);
              }}
              className="rounded border border-line bg-surface px-1.5 py-1 text-xs text-ink max-[899px]:min-h-11"
            >
              {(list ?? []).map((sheet) => (
                <option key={sheet.sketchId} value={sheet.sketchId}>
                  Canvas {sheet.number}
                </option>
              ))}
            </select>
            <span className="min-w-0 flex-1 text-xs text-ink-faint">{!canDraw && "View only"}</span>
            <Button disabled={doc === null} onClick={() => setActual(!actual)} className="max-[899px]:min-h-11">
              {actual ? "Fit to window" : "Actual size"}
            </Button>
            {canDraw && (
              <Button
                disabled={doc === null || adding}
                onClick={() => void addToPrompt()}
                className="max-[899px]:min-h-11"
              >
                Add to prompt
              </Button>
            )}
            <Button variant="ghost" aria-label="Close shared canvas" onClick={close} className="max-[899px]:min-h-11">
              Close
            </Button>
          </header>
        }
        footer={
          problem !== undefined && (
            <p role="alert" className="shrink-0 border-t border-line px-3 py-2 text-sm text-rose">
              {problem}
            </p>
          )
        }
      />
    </aside>
  );
}

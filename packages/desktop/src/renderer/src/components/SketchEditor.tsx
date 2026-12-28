import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  BLANK_SKETCH,
  commitSketch,
  fitSketchSize,
  redoSketch,
  startSketch,
  undoSketch,
  type SketchDoc,
  type SketchOp,
  type SketchSession,
} from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { exportSketch, loadSketchBase, sketchSourceOf } from "../lib/sketch-image";
import { SketchSurface, type SketchSurfaceHandle } from "./SketchSurface";
import { Button, IconButton, IconClose, Modal } from "./ui";

const BLANK_DOC: SketchDoc = { ...BLANK_SKETCH, items: [] };

/** What the editor opened with. */
interface Sheet {
  readonly image: HTMLImageElement | null;
  readonly doc: SketchDoc;
}

/**
 * Draws over an image, or on a blank sheet, and returns one flattened image.
 * `base` is read once: every open mounts a new editor.
 */
export function SketchEditor({
  base,
  doneLabel,
  onDone,
  onClose,
}: {
  /** Null opens a blank sheet. */
  base: ImageAttachment | null;
  doneLabel: "Save markup" | "Add to prompt";
  onDone: (image: ImageAttachment) => void;
  onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const questionId = useId();
  const [source] = useState(() => (base === null ? { base: null, doc: BLANK_DOC } : sketchSourceOf(base)));
  /** The picture under the marks. A saved markup reopens on its original, which can be a blank sheet. */
  const original = source === undefined ? base : source.base;
  const blank = original === null;

  const [sheet, setSheet] = useState<Sheet | null>(() =>
    source !== undefined && blank ? { image: null, doc: source.doc } : null,
  );
  const [failed, setFailed] = useState(false);
  const [session, setSession] = useState<SketchSession | null>(() => (sheet === null ? null : startSketch(sheet.doc)));
  const [actual, setActual] = useState(false);
  const [typing, setTyping] = useState(false);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One event can commit twice and then finish, so the newest drawing lives in
  // a ref. State only mirrors it for paint.
  const latest = useRef(session);
  const busy = useRef(false);
  const finished = useRef(false);
  const mounted = useRef(false);
  const surface = useRef<SketchSurfaceHandle>(null);
  const footer = useRef<HTMLElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (original === null) return;
    let live = true;
    loadSketchBase(original).then(
      (image) => {
        if (!live) return;
        const doc = source?.doc ?? { ...fitSketchSize(image.naturalWidth, image.naturalHeight), items: [] };
        latest.current = startSketch(doc);
        setSession(latest.current);
        setSheet({ image, doc });
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (asking) footer.current?.querySelector("button")?.focus();
  }, [asking]);

  const edit = (change: SketchOp | "undo" | "redo"): void => {
    const now = latest.current;
    if (now === null || busy.current) return;
    const next = change === "undo" ? undoSketch(now) : change === "redo" ? redoSketch(now) : commitSketch(now, change);
    if (next === now) return;
    latest.current = next;
    setSession(next);
    setAsking(false);
    setError(null);
  };

  const isChanged = (): boolean => {
    if (latest.current === null || sheet === null) return false;
    // Undo and redo put the same item objects back, so identity is enough.
    const now = latest.current.doc.items;
    const before = sheet.doc.items;
    return now.length !== before.length || now.some((item, i) => item !== before[i]);
  };

  const finish = async (): Promise<void> => {
    if (busy.current) return;
    surface.current?.finish();
    if (latest.current === null || sheet === null) return;
    const drawing = latest.current.doc;
    const empty = drawing.items.length === 0;
    if (empty && original === null) return;
    busy.current = true;
    if (base !== null && !isChanged()) {
      finished.current = true;
      onDone(base);
      return;
    }
    if (empty && original !== null) {
      finished.current = true;
      onDone(original);
      return;
    }
    setSaving(true);
    setAsking(false);
    setError(null);
    try {
      const image = await exportSketch({ base: original, doc: drawing }, sheet.image);
      if (!mounted.current) return;
      finished.current = true;
      onDone(image);
    } catch (cause) {
      if (!mounted.current) return;
      busy.current = false;
      finished.current = false;
      setSaving(false);
      setError(cause instanceof Error ? cause.message : "The drawing could not be saved.");
    }
  };

  const requestClose = (): void => {
    if (busy.current) return;
    if (!surface.current?.cancel()) {
      if (asking) setAsking(false);
      else if (isChanged()) setAsking(true);
      else {
        onClose();
        return;
      }
    }
    // Modal's own close button sits outside the surface's key handler.
    surface.current?.focus();
  };

  const doc = session?.doc ?? null;
  const locked = saving || session === null;
  const nothingToAdd = blank && doc?.items.length === 0 && !typing;

  return (
    <Modal
      onClose={requestClose}
      restoreFocusTo={() =>
        finished.current
          ? ([
              ...document.querySelectorAll<HTMLElement>(
                '[data-composer-input]:not([disabled]):not([aria-disabled="true"])',
              ),
            ].find((input) => input.closest<HTMLElement>("[data-tab-id]")?.style.display !== "none") ?? null)
          : null
      }
      labelledBy={titleId}
      width="w-[min(1400px,96vw)]"
      mobile="fullscreen"
      className="flex h-[min(92dvh,var(--app-viewport-height,92dvh))] max-h-[min(92dvh,var(--app-viewport-height,92dvh))] flex-col max-[899px]:[&>.compact-modal-close]:size-11"
    >
      <SketchSurface
        ref={surface}
        doc={doc}
        current={() => latest.current?.doc ?? null}
        image={sheet?.image ?? null}
        blank={blank}
        actual={actual}
        tools={!failed}
        disabled={locked}
        canUndo={session !== null && session.undo.length > 0}
        canRedo={session !== null && session.redo.length > 0}
        onEdit={edit}
        onTyping={setTyping}
        onSubmit={() => void finish()}
        modal
        placeholder={
          failed ? (
            <p role="alert" className="text-sm text-ink-mid">
              This image can't be opened for markup.
            </p>
          ) : (
            <p role="status" className="text-sm text-ink-dim">
              Opening image…
            </p>
          )
        }
        header={
          <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 max-[899px]:min-h-15 max-[899px]:pr-15">
            <h2 id={titleId} className="shrink-0 text-xs font-semibold text-ink">
              {blank ? "Draw a sketch" : "Mark up image"}
            </h2>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-faint">
              {doc !== null && `${doc.width} × ${doc.height} px`}
            </span>
            {!failed && (
              <Button disabled={locked} onClick={() => setActual(!actual)} className="max-[899px]:min-h-11">
                {actual ? "Fit to window" : "Actual size"}
              </Button>
            )}
            {/* Modal shows its own close button under the compact shell's 899px rule. */}
            <IconButton label="Close dialog" disabled={saving} onClick={requestClose} className="max-[899px]:hidden">
              <IconClose />
            </IconButton>
          </header>
        }
        footer={
          <footer
            ref={footer}
            className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2"
          >
            {failed ? (
              <Button onClick={requestClose} className="max-[899px]:min-h-11">
                Close
              </Button>
            ) : asking ? (
              <div role="group" aria-labelledby={questionId} className="flex flex-wrap items-center justify-end gap-2">
                <p id={questionId} className="mr-1 text-sm text-ink">
                  Discard this drawing?
                </p>
                <Button onClick={() => setAsking(false)} className="max-[899px]:min-h-11">
                  Keep drawing
                </Button>
                <Button variant="solid" tone="rose" onClick={onClose} className="max-[899px]:min-h-11">
                  Discard
                </Button>
              </div>
            ) : (
              <>
                {error !== null && (
                  <p role="alert" className="min-w-0 flex-1 text-sm text-rose">
                    {error}
                  </p>
                )}
                <Button disabled={saving} onClick={requestClose} className="max-[899px]:min-h-11">
                  Cancel
                </Button>
                <Button
                  variant="solid"
                  disabled={locked || nothingToAdd}
                  onClick={() => void finish()}
                  className="max-[899px]:min-h-11"
                >
                  {doneLabel}
                </Button>
              </>
            )}
          </footer>
        }
      />
    </Modal>
  );
}

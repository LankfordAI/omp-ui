import type { ImageAttachment } from "@omp-ui/core/types";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { attachmentFromDataUri } from "../lib/sketch-image";
import { Button, Chevron, IconClose, IconButton, Modal } from "./ui";

/** The event every thumbnail dispatches; mirrors PALETTE_EVENT in CommandPalette.tsx. */
const VIEWER_EVENT = "omp-ui:image-viewer";

declare global {
  interface WindowEventMap {
    "omp-ui:image-viewer": CustomEvent<ViewerOpenDetail | undefined>;
  }
}

/** One displayable image. `src` is the data: URI the thumbnail already renders.
 *  model/quality: generate_image provenance (issue #672); optional so every
 *  existing dispatcher (user attachments, eval screenshots) stays unchanged. */
export interface ViewerImage {
  src: string;
  mimeType: string;
  label: string;
  model?: string;
  quality?: string;
}

interface ViewerOpenDetail {
  images: ViewerImage[];
  index: number;
}

/** Opens the viewer from anywhere; a detail with no images is ignored. */
export function openImageViewer(images: ViewerImage[], index: number): void {
  if (images.length === 0) return;
  window.dispatchEvent(
    new CustomEvent(VIEWER_EVENT, { detail: { images, index } }),
  );
}

/** Listens once and renders the viewer. Mount exactly one, in App. Without
 *  `onMarkUp` markup is not offered. */
export function ImageViewerHost({
  onMarkUp,
  onShare,
}: {
  /** Opens a private canvas over the image for the active tab. */
  onMarkUp?: (image: ImageAttachment) => void;
  /** Starts a shared canvas over the image. Only for the host of a session that can be shared. */
  onShare?: (image: ImageAttachment) => void;
}) {
  const latestMarkUp = useRef(onMarkUp);
  const latestShare = useRef(onShare);
  latestMarkUp.current = onMarkUp;
  latestShare.current = onShare;

  const [open, setOpen] = useState<{
    detail: ViewerOpenDetail;
    markUp?: (image: ImageAttachment) => void;
    share?: (image: ImageAttachment) => void;
  } | null>(null);
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const d = (e as CustomEvent<ViewerOpenDetail | undefined>).detail;
      if (d !== undefined && d.images.length > 0) {
        // Capture callbacks when opened so a tab switch while viewing cannot route markup/share to another tab.
        setOpen({ detail: d, markUp: latestMarkUp.current, share: latestShare.current });
      }
    };
    window.addEventListener(VIEWER_EVENT, onOpen);
    return () => window.removeEventListener(VIEWER_EVENT, onOpen);
  }, []);
  if (open === null) return null;
  return (
    <ImageViewer
      images={open.detail.images}
      start={open.detail.index}
      onClose={() => setOpen(null)}
      onMarkUp={
        open.markUp &&
        ((base) => {
          const run = open.markUp!;
          setOpen(null);
          run(base);
        })
      }
      onShare={
        open.share &&
        ((base) => {
          const run = open.share!;
          setOpen(null);
          run(base);
        })
      }
    />
  );
}

/**
 * The large-image viewer. Escape and a backdrop click close it (useOverlay via
 * Modal); ArrowLeft/ArrowRight step a group; the canvas scrolls at actual size.
 * `start` is read once: nothing else can open the viewer while this is mounted,
 * because useOverlay makes #root inert, so a re-open always remounts.
 */
export function ImageViewer({
  images,
  start,
  onClose,
  onMarkUp,
  onShare,
}: {
  images: ViewerImage[];
  start: number;
  onClose: () => void;
  onMarkUp?: (base: ImageAttachment, index: number) => void;
  onShare?: (base: ImageAttachment) => void;
}) {
  const titleId = useId();
  const [index, setIndex] = useState(
    Math.min(Math.max(0, start), images.length - 1),
  );
  const [actual, setActual] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const image = images[index]!;
  const many = images.length > 1;
  const canMarkUp = (onMarkUp ?? onShare) !== undefined && size !== null && !failed;
  // The data URI can be 20 MB, so it is split once per image, not per render.
  const markable = useMemo(
    () => (canMarkUp ? attachmentFromDataUri(image.src) : null),
    [canMarkUp, image],
  );

  const step = (delta: number): void => {
    const next = Math.min(images.length - 1, Math.max(0, index + delta));
    if (next === index) return;
    setIndex(next);
    setSize(null);
    setFailed(false);
  };

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      width="w-[min(1400px,96vw)]"
      mobile="fullscreen"
      className="flex max-h-[min(92dvh,var(--app-viewport-height,92dvh))] flex-col"
    >
      {/* The compact shell's right padding clears Modal's own close button,
          which touch input grows to 44px. */}
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 max-[899px]:pr-14">
        <h2 id={titleId} className="text-xs font-semibold text-ink">
          {`Image ${index + 1} of ${images.length}`}
        </h2>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-faint">
          {[
            failed
              ? "This image could not be decoded"
              : size === null
                ? image.mimeType
                : `${image.mimeType} · ${size.width} × ${size.height} px`,
            !failed && image.model,
            !failed && image.quality,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {!failed && (image.model ?? image.quality) && (
          <span className="sr-only">
            {[image.model, image.quality].filter(Boolean).join(" · ")}
          </span>
        )}
        {onMarkUp !== undefined && markable !== null && (
          <Button size="xs" onClick={() => onMarkUp(markable, index)}>
            Mark up
          </Button>
        )}
        {onShare !== undefined && markable !== null && (
          <Button size="xs" onClick={() => onShare(markable)}>
            Mark up together
          </Button>
        )}
        {many && (
          <>
            <IconButton
              label="Previous image"
              disabled={index === 0}
              onClick={() => step(-1)}
            >
              <Chevron open={false} className="rotate-180" />
            </IconButton>
            <IconButton
              label="Next image"
              disabled={index === images.length - 1}
              onClick={() => step(1)}
            >
              <Chevron open={false} />
            </IconButton>
          </>
        )}
        <IconButton
          label={actual ? "Fit to window" : "Actual size"}
          onClick={() => setActual((v) => !v)}
        >
          <span className="font-mono text-xs">{actual ? "1:1" : "fit"}</span>
        </IconButton>
        {/* Modal's own close button appears only under the compact shell's
            899px rule, so this one stands down there or the two would overlap. */}
        <IconButton
          label="Close dialog"
          onClick={onClose}
          className="max-[899px]:hidden"
        >
          <IconClose />
        </IconButton>
      </header>
      <div
        tabIndex={-1}
        data-modal-initial-focus
        className="min-h-0 flex-1 overflow-auto bg-sunken p-3 outline-none"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" && many) step(-1);
          else if (e.key === "ArrowRight" && many) step(1);
          else return;
          e.preventDefault();
        }}
      >
        {/* min-h/min-w + centering: the image sits centred when it fits and the
            wrapper grows so overflow scrolling reaches every edge — plain
            flex-centering on the scroller would clip the top of a tall image. */}
        <div
          className={
            actual
              ? "w-max min-h-full min-w-full"
              : "flex min-h-full min-w-full items-center justify-center"
          }
        >
          {/* Keyed so a step always loads afresh: two images in a group can
              share a src, which would otherwise never fire load again. */}
          <img
            key={index}
            src={image.src}
            alt={image.label}
            onLoad={(e) =>
              setSize({
                width: e.currentTarget.naturalWidth,
                height: e.currentTarget.naturalHeight,
              })
            }
            onError={() => setFailed(true)}
            onClick={() => setActual((v) => !v)}
            className={cn(
              "rounded border border-line-strong",
              actual
                ? "block cursor-zoom-out"
                : "block max-h-full max-w-full cursor-zoom-in object-contain",
            )}
          />
        </div>
      </div>
    </Modal>
  );
}

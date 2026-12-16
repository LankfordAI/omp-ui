import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { resolveCitation, type ResolvedCitation } from "../lib/citations";
import type { CitationKind } from "../lib/markdown";
import { openImageViewer } from "./ImageViewer";
import { useMarkdownCitations } from "./MarkdownCitationContext";

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 100;
const POPOVER_GAP_PX = 6;
const VIEWPORT_PAD_PX = 8;

function basenameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

function CitationIcon({ kind }: { kind: CitationKind }) {
  switch (kind) {
    case "IMG":
      return (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3 shrink-0">
          <rect
            x="2"
            y="3"
            width="12"
            height="10"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <circle cx="5.7" cy="6.5" r="1.1" fill="currentColor" />
          <path
            d="M3.2 11.4 6.5 8.2l2.3 2.1 1.7-1.6 2.3 2.7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "VID":
      return (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3 shrink-0">
          <rect
            x="2"
            y="3.5"
            width="9"
            height="9"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <path
            d="M11 6.7 14 5v6l-3-1.7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "ATT":
      return (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3 shrink-0">
          <path
            d="M10.8 4.4 6.1 9.1a1.7 1.7 0 1 0 2.4 2.4l5-5a3 3 0 0 0-4.2-4.2L4.2 7.4a4.2 4.2 0 1 0 6 6l4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "MDL":
      return (
        <svg viewBox="0 0 16 16" aria-hidden className="size-3 shrink-0">
          <path
            d="M8 2.2 9.4 6.1 13.3 7.5 9.4 8.9 8 12.8 6.6 8.9 2.7 7.5 6.6 6.1Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

function chipToneClasses(kind: CitationKind, interactive: boolean): string {
  switch (kind) {
    case "IMG":
      return cn(
        "border-iris-dim/50 bg-iris-wash text-iris hover:border-iris",
        interactive && "cursor-pointer",
      );
    case "VID":
      return "border-copper-dim/50 bg-copper-wash text-copper hover:border-copper";
    case "ATT":
      return "border-line-strong bg-raised text-ink-mid hover:border-iris-dim hover:text-ink";
    case "MDL":
      return "border-signal-dim/50 bg-signal-wash text-signal hover:border-signal";
  }
}

function canHover(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(hover: hover)").matches
    : true;
}

function CitationPreviewCard({
  anchorEl,
  resolved,
  interactiveImg,
}: {
  anchorEl: HTMLElement;
  resolved: ResolvedCitation;
  interactiveImg: boolean;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const rect = anchorEl.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;

    let left = rect.left + rect.width / 2 - cardRect.width / 2;
    left = Math.max(VIEWPORT_PAD_PX, Math.min(left, vw - cardRect.width - VIEWPORT_PAD_PX));

    let top = rect.top - cardRect.height - POPOVER_GAP_PX;
    if (top < VIEWPORT_PAD_PX) {
      top = Math.min(vh - cardRect.height - VIEWPORT_PAD_PX, rect.bottom + POPOVER_GAP_PX);
    }
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [anchorEl, resolved]);

  const dimsText = resolved.dims ? `${resolved.dims.w}×${resolved.dims.h}` : undefined;
  const baseName = resolved.path ? basenameOf(resolved.path) : undefined;
  const imgMeta = [dimsText, baseName].filter(Boolean).join(" · ");

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      data-citation-preview={resolved.kind}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="edge-lit pointer-events-none fixed z-[70] max-w-xs rounded-md border border-line bg-overlay p-2 text-xs text-ink shadow-lg"
    >
      {resolved.kind === "IMG" && resolved.image ? (
        <div className="flex flex-col gap-1.5">
          <img
            src={resolved.image.src}
            alt={resolved.label}
            className="max-h-48 max-w-64 rounded bg-sunken object-contain"
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-faint">
            <span className="truncate">{imgMeta || resolved.label}</span>
            {interactiveImg && <span className="shrink-0">Click to enlarge</span>}
          </div>
        </div>
      ) : resolved.kind === "VID" ? (
        <div className="flex flex-col gap-1.5">
          {resolved.image && (
            <img
              src={resolved.image.src}
              alt={resolved.label}
              className="max-h-40 max-w-64 rounded bg-sunken object-contain"
            />
          )}
          <div className="text-[11px] text-ink-faint">
            {["Video preview", dimsText, baseName ?? resolved.path].filter(Boolean).join(" · ")}
          </div>
        </div>
      ) : resolved.kind === "ATT" ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2 text-[11px] text-ink-mid">
            <span className="truncate font-medium">{resolved.label}</span>
            {resolved.lineCount !== undefined && (
              <span className="shrink-0 text-ink-faint">
                {resolved.lineCount} {resolved.lineCount === 1 ? "line" : "lines"}
              </span>
            )}
          </div>
          {resolved.path && (
            <div className="truncate font-mono text-[10px] text-ink-faint">{resolved.path}</div>
          )}
          {resolved.previewText !== undefined && (
            <pre className="max-h-44 overflow-hidden whitespace-pre-wrap break-words rounded bg-sunken p-1.5 font-mono text-[11px] leading-4 text-ink">
              {resolved.previewText}
            </pre>
          )}
        </div>
      ) : resolved.kind === "MDL" ? (
        <div className="flex flex-col gap-0.5">
          <div className="font-medium text-ink">{resolved.label}</div>
          {(resolved.agent || resolved.selector) && (
            <div className="font-mono text-[11px] text-ink-faint">
              {[resolved.agent ? `agent ${resolved.agent}` : null, resolved.selector]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
        </div>
      ) : (
        <div className="text-[11px] text-ink-faint">
          {[resolved.label, dimsText, baseName].filter(Boolean).join(" · ")}
        </div>
      )}
    </div>,
    document.body,
  );
}

export function CitationChip({
  span,
  inLink = false,
  fresh = false,
}: {
  span: { kind: "citation"; tag: CitationKind; n: number; raw: string };
  inLink?: boolean;
  fresh?: boolean;
}) {
  const ctx = useMarkdownCitations();
  const resolved = resolveCitation(ctx, span.tag, span.n);
  const anchorRef = useRef<HTMLElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);

  const clearTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => clearTimers, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearTimers();
        setOpen(false);
      }
    };
    const onScroll = () => {
      clearTimers();
      setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  if (resolved === null) {
    return <span className={fresh ? "animate-stream-chunk" : undefined}>{span.raw}</span>;
  }

  const scheduleOpen = (fromHover: boolean) => {
    if (fromHover && !canHover()) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    if (openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!open) return;
    if (closeTimerRef.current !== null) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  const interactiveImg = resolved.kind === "IMG" && resolved.image !== undefined && !inLink;
  const baseClasses = cn(
    "inline-flex items-center gap-1 rounded border px-1.5 py-px align-baseline font-mono text-[0.82em] leading-4 transition-colors",
    chipToneClasses(resolved.kind, interactiveImg),
    fresh && "animate-stream-chunk",
  );

  const handleImageClick = () => {
    clearTimers();
    setOpen(false);
    if (!ctx || !resolved.image) return;
    const viewerIdx = ctx.viewerIndexByKey.get(`${resolved.kind}:${resolved.n}`);
    if (viewerIdx !== undefined) {
      openImageViewer([...ctx.viewerImages], viewerIdx);
    } else {
      openImageViewer(
        [{ src: resolved.image.src, mimeType: resolved.image.mimeType, label: resolved.label }],
        0,
      );
    }
  };

  const sharedEvents = {
    onMouseEnter: () => scheduleOpen(true),
    onMouseLeave: scheduleClose,
    onFocus: () => scheduleOpen(false),
    onBlur: scheduleClose,
  };

  return (
    <>
      {interactiveImg ? (
        <button
          ref={(el) => {
            anchorRef.current = el;
          }}
          type="button"
          data-citation-chip={resolved.kind}
          data-citation-ref={resolved.n}
          data-md-raw={span.raw}
          onClick={handleImageClick}
          className={baseClasses}
          {...sharedEvents}
        >
          <CitationIcon kind={resolved.kind} />
          <span>{resolved.label}</span>
        </button>
      ) : (
        <span
          ref={(el) => {
            anchorRef.current = el;
          }}
          tabIndex={inLink ? undefined : 0}
          data-citation-chip={resolved.kind}
          data-citation-ref={resolved.n}
          data-md-raw={span.raw}
          className={baseClasses}
          {...sharedEvents}
        >
          <CitationIcon kind={resolved.kind} />
          <span>{resolved.label}</span>
        </span>
      )}
      {open && anchorRef.current && (
        <CitationPreviewCard
          anchorEl={anchorRef.current}
          resolved={resolved}
          interactiveImg={interactiveImg}
        />
      )}
    </>
  );
}

import { useLayoutEffect, useRef, type RefObject } from "react";
import { canAnimateTransitions } from "../components/ui/controls";

/** Duration (ms) for a moved sidebar row to glide into its new slot (#1427). */
export const SIDEBAR_FLIP_DURATION_MS = 240;
/** Duration (ms) for a newly inserted sidebar row to settle in (#1427). */
export const SIDEBAR_ENTER_DURATION_MS = 220;
/** Clamp extreme off-screen flight distances so rows never streak across long lists. */
const MAX_FLIP_DELTA_PX = 560;
/** Skip FLIP animations when more than this many rows move in one commit (bulk sort/group flush). */
export const SIDEBAR_FLIP_BULK_THRESHOLD = 12;
const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

interface CapturedRow {
  topRel: number;
  leftRel: number;
  scroller: HTMLElement | null;
  scrollTop: number;
}

function clampDelta(value: number): number {
  return Math.max(-MAX_FLIP_DELTA_PX, Math.min(MAX_FLIP_DELTA_PX, value));
}

/**
 * Scroll-aware WAAPI FLIP animation for sidebar session rows and Attention
 * stack cards (#1427). Runs only when `layoutKey` changes (row ordering,
 * section membership, or section open/close) — never on scroll or streaming
 * ticks. Compensates for `scrollTop` changes so scrolling never triggers
 * spurious flight, and respects `prefers-reduced-motion: reduce`.
 */
export function useSidebarRowFlip(
  containerRef: RefObject<HTMLElement | null>,
  layoutKey: string,
  /** When this token changes between commits (e.g. sort/groupBy changed), FLIP
   *  refreshes measured rects without animating. Compared inside useLayoutEffect
   *  so it stays StrictMode-safe with zero render-phase ref mutations. */
  suppressToken?: string | boolean,
): void {
  const prevRef = useRef<Map<string, CapturedRow> | null>(null);
  const prevSuppressTokenRef = useRef<string | boolean | undefined>(suppressToken);
  const activeAnimsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      prevRef.current = null;
      prevSuppressTokenRef.current = suppressToken;
      return;
    }

    const tokenChanged =
      typeof suppressToken === "string" && suppressToken !== prevSuppressTokenRef.current;
    prevSuppressTokenRef.current = suppressToken;
    const suppressFlip = suppressToken === true || tokenChanged;

    const animate = canAnimateTransitions();
    const rows = container.querySelectorAll<HTMLElement>("[data-sidebar-row-key]");

    // Cancel any in-flight FLIP animations before measuring so
    // getBoundingClientRect() reports the true post-commit resting layout.
    const activeAnims = activeAnimsRef.current;
    for (const el of rows) {
      const running = activeAnims.get(el);
      if (running !== undefined) {
        running.cancel();
        activeAnims.delete(el);
      }
    }

    const containerRect = container.getBoundingClientRect();
    const nextMap = new Map<string, CapturedRow>();
    const elements = new Map<string, HTMLElement>();

    for (const el of rows) {
      const key = el.getAttribute("data-sidebar-row-key");
      if (!key) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const scroller = el.closest<HTMLElement>("[data-sidebar-scroller]");
      nextMap.set(key, {
        topRel: rect.top - containerRect.top,
        leftRel: rect.left - containerRect.left,
        scroller,
        scrollTop: scroller !== null ? scroller.scrollTop : 0,
      });
      elements.set(key, el);
    }

    const prevMap = prevRef.current;
    prevRef.current = nextMap;

    if (!animate || suppressFlip || prevMap === null) return;

    const moves: Array<{ el: HTMLElement; dx: number; dy: number }> = [];
    const enters: HTMLElement[] = [];

    for (const [key, next] of nextMap) {
      const el = elements.get(key);
      if (el === undefined || typeof el.animate !== "function") continue;
      const prev = prevMap.get(key);

      if (prev !== undefined) {
        const scrollDelta =
          prev.scroller !== null && prev.scroller.isConnected
            ? prev.scroller.scrollTop - prev.scrollTop
            : 0;
        const prevVisualTop = prev.topRel - scrollDelta;
        const dx = clampDelta(prev.leftRel - next.leftRel);
        const dy = clampDelta(prevVisualTop - next.topRel);
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        moves.push({ el, dx, dy });
      } else {
        enters.push(el);
      }
    }

    // Bulk reorder safeguard (#1807): flushing a deferred sort or broad filter
    // shift never launches dozens of simultaneous WAAPI flights.
    if (moves.length > SIDEBAR_FLIP_BULK_THRESHOLD) return;

    for (const { el, dx, dy } of moves) {
      const anim = el.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        { duration: SIDEBAR_FLIP_DURATION_MS, easing: FLIP_EASING },
      );
      activeAnims.set(el, anim);
      const clear = () => {
        if (activeAnims.get(el) === anim) activeAnims.delete(el);
      };
      anim.addEventListener("finish", clear, { once: true });
      anim.addEventListener("cancel", clear, { once: true });
    }
    for (const el of enters) {
      const anim = el.animate(
        [
          { opacity: 0, transform: "translate3d(0, -6px, 0)" },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        { duration: SIDEBAR_ENTER_DURATION_MS, easing: FLIP_EASING },
      );
      activeAnims.set(el, anim);
      const clear = () => {
        if (activeAnims.get(el) === anim) activeAnims.delete(el);
      };
      anim.addEventListener("finish", clear, { once: true });
      anim.addEventListener("cancel", clear, { once: true });
    }
  }, [containerRef, layoutKey, suppressToken]);
}

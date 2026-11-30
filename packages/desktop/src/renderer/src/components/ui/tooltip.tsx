import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Kbd } from "./controls";

/**
 * The one tooltip (ADR-0102). Primitives never emit `title`: they emit
 * `data-tip` (and `data-tip-keys` for a shortcut) through `tipProps`, and one
 * delegated `TooltipLayer`, mounted once in App, shows a single portaled
 * tooltip for whichever element the pointer rests on or keyboard focus
 * reaches. No per-trigger component, no per-trigger listener.
 */

const SHOW_DELAY_MS = 500;
/** After a tooltip hides, the next one shows at once for this long. */
const WARM_WINDOW_MS = 300;
const GAP_PX = 6;
const EDGE_PX = 8;
const TOOLTIP_ID = "omp-tooltip";

/** Attributes that give an element a tooltip. `keys` is an already formatted
 *  chord (formatHotkey / useKeybindingLabel). Empty text yields no attributes. */
export function tipProps(text: string | undefined, keys?: string): { "data-tip"?: string; "data-tip-keys"?: string } {
  if (text === undefined || text === "") return {};
  return keys === undefined || keys === "" ? { "data-tip": text } : { "data-tip": text, "data-tip-keys": keys };
}

interface Shown {
  trigger: HTMLElement;
  text: string;
  keys: string;
}

/** Mounted once in App. Renders nothing on devices without hover. */
export function TooltipLayer(): ReactNode {
  const [enabled] = useState(() => typeof window.matchMedia === "function" && window.matchMedia("(hover: hover)").matches);
  const [shown, setShown] = useState<Shown | null>(null);
  const shownRef = useRef<Shown | null>(null);
  const pendingRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const warmUntilRef = useRef(0);
  const keyboardRef = useRef(false);
  const tipRef = useRef<HTMLDivElement>(null);
  const describedByRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const clearTimer = (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      pendingRef.current = null;
    };
    const show = (trigger: HTMLElement): void => {
      clearTimer();
      const text = trigger.getAttribute("data-tip");
      if (text === null || text === "" || !trigger.isConnected) return;
      const next = { trigger, text, keys: trigger.getAttribute("data-tip-keys") ?? "" };
      shownRef.current = next;
      setShown(next);
    };
    const hide = (): void => {
      clearTimer();
      if (shownRef.current === null) return;
      warmUntilRef.current = performance.now() + WARM_WINDOW_MS;
      shownRef.current = null;
      setShown(null);
    };
    const schedule = (trigger: HTMLElement): void => {
      hide();
      const delay = performance.now() < warmUntilRef.current ? 0 : SHOW_DELAY_MS;
      pendingRef.current = trigger;
      timerRef.current = window.setTimeout(() => show(trigger), delay);
    };

    const onPointerOver = (e: PointerEvent): void => {
      const trigger = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null;
      if (trigger === null) return;
      if (trigger === shownRef.current?.trigger || trigger === pendingRef.current) return;
      schedule(trigger);
    };
    const onPointerOut = (e: PointerEvent): void => {
      const trigger = shownRef.current?.trigger ?? pendingRef.current;
      if (trigger === null || trigger === undefined) return;
      const related = e.relatedTarget;
      if (related instanceof Node && trigger.contains(related)) return;
      hide();
    };
    const onPointerDown = (): void => {
      keyboardRef.current = false;
      hide();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      keyboardRef.current = true;
      if (e.key === "Escape") hide();
    };
    const onFocusIn = (e: FocusEvent): void => {
      if (!keyboardRef.current) return;
      const trigger = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null;
      if (trigger !== null) show(trigger);
    };
    const onPointerMove = (): void => {
      const current = shownRef.current;
      if (current === null) return;
      if (!current.trigger.isConnected || current.trigger.getAttribute("data-tip") !== current.text) hide();
    };

    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("wheel", hide, { passive: true });
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("blur", hide);
    return () => {
      clearTimer();
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("wheel", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("blur", hide);
    };
  }, [enabled]);

  // Place the tooltip before paint: centred below the trigger, flipped above
  // when it would cross the bottom edge, clamped to the viewport sideways.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (shown === null || tip === null) return;
    const rect = shown.trigger.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    let top = rect.bottom + GAP_PX;
    if (top + height > window.innerHeight - EDGE_PX) top = rect.top - GAP_PX - height;
    const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, EDGE_PX), window.innerWidth - width - EDGE_PX);
    tip.style.top = `${Math.max(EDGE_PX, top)}px`;
    tip.style.left = `${Math.max(EDGE_PX, left)}px`;
  }, [shown]);

  // Describe the trigger by the tooltip while it shows, unless the trigger
  // already has a description or the tooltip only repeats its accessible name.
  useEffect(() => {
    if (shown === null) return;
    const { trigger, text } = shown;
    if (trigger.hasAttribute("aria-describedby") || trigger.getAttribute("aria-label") === text) return;
    trigger.setAttribute("aria-describedby", TOOLTIP_ID);
    describedByRef.current = trigger;
    return () => {
      if (describedByRef.current === trigger) {
        trigger.removeAttribute("aria-describedby");
        describedByRef.current = null;
      }
    };
  }, [shown]);

  if (!enabled || shown === null) return null;
  return createPortal(
    <div
      ref={tipRef}
      id={TOOLTIP_ID}
      role="tooltip"
      className="edge-lit animate-pop-down pointer-events-none fixed z-[90] flex max-w-80 items-center gap-2 whitespace-pre-line rounded-md border border-line-strong bg-overlay px-2 py-1 text-xs leading-snug text-ink shadow-float"
    >
      <span>{shown.text}</span>
      {shown.keys !== "" && <Kbd>{shown.keys}</Kbd>}
    </div>,
    document.body,
  );
}

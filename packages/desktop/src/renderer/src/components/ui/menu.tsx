import { useLayoutEffect, useRef, type ReactNode } from "react";
import type * as React from "react";
import { cn } from "../../lib/cn";
import { Label } from "./controls";
import { tipProps } from "./tooltip";

/**
 * The one menu (ADR-0102): `Menu` owns role, roving focus, type-ahead and
 * focus-on-open; `MenuItem` owns the 14px row. Positioning, portals and
 * dismissal stay with each call site.
 */

/** The menu row: 14px text, hover and roving-focus highlight, no ring. */
export const MENU_ITEM =
  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-ink-mid transition-colors duration-150 hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink disabled:text-ink-faint disabled:hover:bg-transparent disabled:hover:text-ink-faint";

const ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)';
const TYPEAHEAD_MS = 500;

/** Type-ahead buffers, one per menu element. */
const typeahead = new WeakMap<HTMLElement, { text: string; at: number }>();

/** The enabled items that belong to `menu` itself, not to a nested menu. */
function ownItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter((item) => item.closest('[role="menu"]') === menu);
}

/** Roving focus (ArrowUp/ArrowDown/Home/End) and type-ahead over the
 *  enabled [role^="menuitem"] descendants of the nearest role="menu". */
export function menuKeyDown(e: React.KeyboardEvent<HTMLElement>): void {
  const menu = e.currentTarget;
  // A nested menu handles its own keys.
  if (!(e.target instanceof Element) || e.target.closest('[role="menu"]') !== menu) return;
  const items = ownItems(menu);
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLElement);

  if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
    e.preventDefault();
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : e.key === "ArrowDown"
            ? (current + 1) % items.length
            : current <= 0
              ? items.length - 1
              : current - 1;
    items[next]?.focus();
    return;
  }

  if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
  const now = performance.now();
  const previous = typeahead.get(menu);
  const buffer = previous !== undefined && now - previous.at < TYPEAHEAD_MS ? previous.text : "";
  if (e.key === " " && buffer === "") return;
  const text = buffer + e.key.toLowerCase();
  typeahead.set(menu, { text, at: now });
  // A growing buffer may still match the current item; a fresh letter moves on.
  const start = buffer === "" ? current + 1 : Math.max(current, 0);
  for (let step = 0; step < items.length; step += 1) {
    const item = items[(start + step) % items.length]!;
    if ((item.textContent ?? "").trim().toLowerCase().startsWith(text)) {
      e.preventDefault();
      item.focus();
      return;
    }
  }
}

export function Menu({
  label,
  autoFocus = true,
  onKeyDown,
  ref,
  children,
  ...rest
}: Omit<React.ComponentPropsWithRef<"div">, "role"> & {
  /** The menu's accessible name (aria-label). */
  label?: string;
  /** Focus the first enabled item on mount (default true). */
  autoFocus?: boolean;
}): ReactNode {
  const own = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (autoFocus && own.current !== null) ownItems(own.current)[0]?.focus();
  }, [autoFocus]);
  return (
    <div
      {...rest}
      ref={(node) => {
        own.current = node;
        if (typeof ref === "function") return ref(node);
        if (ref) ref.current = node;
      }}
      role="menu"
      aria-label={label}
      onKeyDown={(e) => {
        menuKeyDown(e);
        onKeyDown?.(e);
      }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  children,
  onSelect,
  disabled,
  title,
  glyph,
  hint,
  checked,
  role,
  tone = "neutral",
  className,
  ref,
  ...rest
}: {
  children: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Tooltip; disabled rows keep pointer events so it can explain why. */
  title?: string;
  /** Leading 14px column. */
  glyph?: ReactNode;
  /** Trailing slot: keycap text, time, chevron. Always the row's last child. */
  hint?: ReactNode;
  /** Defined ⇒ role "menuitemcheckbox" with aria-checked and a ✓ column. */
  checked?: boolean;
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  tone?: "neutral" | "rose";
  className?: string;
  "aria-haspopup"?: "menu" | "dialog";
  "aria-expanded"?: boolean;
  "aria-checked"?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onMouseEnter?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  ref?: React.Ref<HTMLButtonElement>;
} & { [key: `data-${string}`]: string | undefined }): ReactNode {
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      role={role ?? (checked !== undefined ? "menuitemcheckbox" : "menuitem")}
      aria-checked={checked ?? rest["aria-checked"]}
      disabled={disabled}
      {...tipProps(title)}
      onClick={onSelect}
      className={cn(MENU_ITEM, tone === "rose" && "text-rose hover:text-rose", className)}
    >
      {glyph !== undefined && <span className="grid w-3.5 shrink-0 place-items-center">{glyph}</span>}
      {checked !== undefined && (
        <span aria-hidden className="grid w-3.5 shrink-0 place-items-center">
          {checked ? "✓" : ""}
        </span>
      )}
      <span className="min-w-0 flex-1">{children}</span>
      {hint !== undefined && hint !== null && hint !== false && (
        <span className="ml-auto shrink-0 pl-2 font-mono text-xs text-ink-faint">{hint}</span>
      )}
    </button>
  );
}

export function MenuGroup({ heading, children }: { heading: string; children: ReactNode }): ReactNode {
  return (
    <div role="group" aria-label={heading}>
      <div aria-hidden className="px-2.5 pb-1 pt-2">
        <Label>{heading}</Label>
      </div>
      {children}
    </div>
  );
}

export function MenuSeparator(): ReactNode {
  return <div role="separator" className="my-1 border-t border-line-soft" />;
}

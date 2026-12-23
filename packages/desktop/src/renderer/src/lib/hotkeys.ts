import { useEffect, useRef } from "react";
import { IS_MAC } from "./platform";

/**
 * Window-level keyboard shortcuts.
 *
 * A combo is a lowercase `+`-joined string in the fixed order
 * `mod` → `alt` → `shift` → key: `mod+k`, `mod+shift+p`, `mod+1`,
 * `alt+arrowleft`. `mod` collapses Cmd and Ctrl so one map serves every
 * platform. App actions are rebindable (issue #998): their maps come from
 * `useActionHotkeys` in keybindings.ts, never from literal chords.
 */
export type HotkeyMap = Record<string, (e: KeyboardEvent) => void>;

/**
 * Shifted punctuation reports the *shifted* glyph in `e.key` (`mod+shift+]`
 * arrives as `}`), so every combo is also probed with the unshifted base
 * character. Callers get to write the key they can actually see on the cap.
 */
const UNSHIFT: Record<string, string> = {
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

const GLYPH: Record<string, string> = {
  mod: IS_MAC ? "⌘" : "Ctrl",
  shift: IS_MAC ? "⇧" : "Shift",
  alt: IS_MAC ? "⌥" : "Alt",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  enter: "↵",
  escape: "Esc",
  backspace: "⌫",
  tab: "Tab",
  delete: "Del",
  insert: "Ins",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  " ": "Space",
};

/** `mod+k` → `⌘K` on darwin, `Ctrl+K` elsewhere; `f5` → `F5`. */
export function formatHotkey(key: string): string {
  // The key may be " " itself: split the modifiers off, never the key.
  const cut = key.lastIndexOf("+", key.length - 2);
  const parts = [...(cut === -1 ? [] : key.slice(0, cut).split("+")), cut === -1 ? key : key.slice(cut + 1)].map(
    (part) => GLYPH[part] ?? part.toUpperCase(),
  );
  return IS_MAC ? parts.join("") : parts.join("+");
}

/**
 * The base character a held Alt/Option changed: macOS reports Option+S as `ß`
 * in `e.key`, so the physical key (`KeyS`) names the chord instead.
 */
function altBase(e: KeyboardEvent): string | undefined {
  // A plain letter or digit is already the key on the cap (and on a non-US
  // layout `e.code` would name a different one).
  if (!e.altKey || /^[a-z0-9]$/i.test(e.key)) return undefined;
  const m = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code);
  return m === null ? undefined : (m[1] ?? m[2])!.toLowerCase();
}

function modifierPrefix(e: KeyboardEvent): string[] {
  const mods: string[] = [];
  if (e.metaKey || e.ctrlKey) mods.push("mod");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");
  return mods;
}

function comboCandidates(e: KeyboardEvent): string[] {
  const mods = modifierPrefix(e);
  const key = e.key.toLowerCase();
  const combos = [[...mods, key].join("+")];
  const base = UNSHIFT[key] ?? altBase(e);
  if (base !== undefined && base !== key) combos.push([...mods, base].join("+"));
  return combos;
}

const MODIFIER_KEYS: Record<string, true> = { control: true, shift: true, alt: true, meta: true, altgraph: true, os: true };

/**
 * The canonical chord a keydown spells, as the Keyboard settings recorder
 * stores it: shifted punctuation and Option glyphs folded back to the key on
 * the cap. Null for a lone modifier, which only starts a chord.
 */
export function chordFromEvent(e: KeyboardEvent): string | null {
  const key = e.key.toLowerCase();
  if (Object.hasOwn(MODIFIER_KEYS, key) || key === "dead" || key === "unidentified") return null;
  return [...modifierPrefix(e), UNSHIFT[key] ?? altBase(e) ?? key].join("+");
}

/** Mod chords and function keys fire from text fields; any other chord stays the field's. */
function firesInTextFields(combo: string): boolean {
  return (
    combo.startsWith("mod") ||
    /(^|\+)f\d{1,2}$/.test(combo) ||
    combo === "alt+s" ||
    combo === "alt+i"
  );
}

/** Bare letters belong to whatever the user is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object" || !("tagName" in target)) return false;
  const el = target as { tagName: unknown; isContentEditable?: unknown };
  if (typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable === true;
}

/** Every mounted map's latest-ref, so a focused surface can ask before it swallows a chord. */
const mounted = new Set<{ current: HotkeyMap }>();

/**
 * Whether a keydown would fire one of the app's window-level shortcuts. The
 * browser pane forwards keys to the page and calls preventDefault on them —
 * except these, which stay the app's (issue #519).
 */
export function isAppHotkey(e: KeyboardEvent): boolean {
  if (e.isComposing) return false;
  for (const combo of comboCandidates(e)) {
    for (const ref of mounted) {
      if (ref.current[combo] === undefined) continue;
      return firesInTextFields(combo) || !isTypingTarget(e.target);
    }
  }
  return false;
}

/**
 * Whether a keyboard event is exactly `combo`, matched the way `useHotkeys`
 * dispatches. A focused surface that swallows keys (xterm) uses it to hand one
 * app chord back to the window listener.
 */
export function matchesHotkey(e: KeyboardEvent, combo: string): boolean {
  return !e.isComposing && comboCandidates(e).includes(combo);
}

export function useHotkeys(map: HotkeyMap): void {
  // Latest-ref so call sites can pass a fresh object literal every render.
  const mapRef = useRef(map);
  mapRef.current = map;

  useEffect(() => {
    mounted.add(mapRef);
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return;
      for (const combo of comboCandidates(e)) {
        const handler = mapRef.current[combo];
        if (!handler) continue;
        if (!firesInTextFields(combo) && isTypingTarget(e.target)) return;
        handler(e);
        return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      mounted.delete(mapRef);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

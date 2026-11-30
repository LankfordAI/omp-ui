# One tooltip, one menu, one focus ring, sentence-case copy

> **Status:** Accepted, 2026-11-30. Amends [ADR-0004](0004-design-tokens-and-primitives.md).

The renderer had grown several ways to say the same thing. Hover help was the
browser's native `title` text — slow, unstyled, and unable to show a shortcut.
Menus followed six row conventions across fifteen surfaces, and only three of
them answered arrow keys. The keyboard focus ring was drawn in
`--color-line-strong`, which measured 1.56:1 to 2.04:1 against the surface in
the curated themes. Chrome copy mixed lowercase and sentence case. This ADR
settles one primitive for each, built on the existing overlay code: no
component library is added.

## Decision

1. **One delegated tooltip.** `components/ui/tooltip.tsx` exports
   `tipProps(text, keys?)` and `TooltipLayer`. Primitives (`Button`,
   `IconButton`, `Chip`, `Capsule`, `Switch`, `ChoiceCapsule` options,
   `MenuItem`) never emit `title`; they emit `data-tip` and, for a shortcut,
   `data-tip-keys`. `TooltipLayer`, mounted once in `App`, listens on
   `document` and renders one portaled `role="tooltip"`: 500 ms hover delay, a
   300 ms warm window in which the next tooltip shows at once, immediate on
   keyboard focus, hidden on pointerdown, scroll, wheel, Escape and window
   blur, and absent on devices without hover. The shortcut renders as `Kbd`,
   the one keycap idiom. Named raw-DOM triggers on the main window (the
   Options pill, the title menu, the composer `+` menu, the branch, machine,
   worktree, goal and pull-request chips, project tools) use `tipProps` too.
   Every other raw `title=` stays a native tooltip; that is a known limit, not
   a second convention to extend.

2. **One menu primitive.** `components/ui/menu.tsx` exports `Menu`,
   `MenuItem`, `MenuGroup`, `MenuSeparator`, `MENU_ITEM` and `menuKeyDown`.
   `Menu` owns `role="menu"`, roving focus (ArrowUp/ArrowDown/Home/End),
   type-ahead and focus on open; a nested menu handles its own keys.
   `MenuItem` is a 14px row with a glyph column, a `✓` column for checkable
   rows, and a trailing hint that is always the row's last child. Disabled
   rows keep pointer events so their tooltip can explain why. Positioning,
   portals and dismissal stay with each call site.

3. **One focus ring.** Every keyboard-focused control shows a 2px ring in
   `--focus-ring` (= `--color-ink-mid`), offset 2px. The rule in `style.css` is
   unlayered on purpose, so it beats every outline utility in
   `@layer utilities` and no component can restyle or drop it. Three
   exemptions: text-entry fields show focus on their frame (in `ink-mid`),
   menu items show the roving highlight, and `data-focus-ring="none"` marks a
   control that draws its own indicator (the resize handle). The ring spends
   none of the four accents. `--focus-ring` is a CSS custom property, not a
   theme token: adding a token changes `THEME_TOKEN_NAMES`, and `isStoredTheme`
   would then drop every stored theme a user has saved; adding a pair to
   `themeContrastFailures` would drop the stored themes that fail it. A unit
   test holds `ink-mid` at 3:1 or better against all six planes of every
   curated theme instead.

4. **Sentence case.** Display copy — button text, status words, placeholders,
   tooltips, `aria-label`s, sheet and dialog labels, notices — starts with a
   capital letter. Identifiers shown as such (`omp`, slash commands, branch
   names, model ids, paths, chords), text rendered uppercase, transcript
   marker keys, mono tag chips naming a mode or record kind, value fragments
   and units, and the speaker labels stay as they are.
   `npm run copy:check` (`scripts/scan-visible-strings.py --lowercase`) gates
   it in CI; deliberate exceptions live in
   `scripts/visible-strings-lowercase.allow`, grouped by the class they belong
   to.

## Considered options

- **A headless component library** for tooltip and menu. Two of three council
  members favoured a narrow adoption. Rejected: it reopens ADR-0004's
  rejection of a component library and would have to be taught Android Back
  and the modal focus contract (`ui/overlays.tsx`), both of which the
  hand-rolled primitives already respect.
- **A codemod of every `title=`** to the tooltip layer. Rejected: many are
  truncation reveals and data hovers where the native tooltip is adequate,
  and the sweep would touch hundreds of call sites for little gain.
- **A theme token for the ring.** Rejected for the stored-theme reason above.

## Consequences

- Tests select primitive tooltips by `data-tip`, not `title`.
- A new menu is a `Menu` of `MenuItem`s; a new hover hint is `tipProps` or a
  primitive's `title` prop. Hand-rolled row classes, local roving-focus
  handlers and focus-on-open effects are not reintroduced.
- `focus-visible:outline-*` utilities are dead code and are not written.
- New chrome copy is written in sentence case or allowlisted with its class.

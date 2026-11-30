# Design tokens and UI primitives

Every renderer surface draws from semantic tokens sourced in
`packages/core/src/theme-sources.json` (moved from the renderer when main
needed to resolve theme ids; `@omp-ui/core/theme-sources` exports it typed).
The committed
`theme-default.css` projects the graphite tokens into Tailwind v4 `@theme`
declarations for first paint (there is no `tailwind.config`), and surfaces
compose one primitive vocabulary in
`components/ui.tsx`. Feature components never name a raw colour, and never
re-decide a radius, a duration, or what "the agent is working" looks like.

The aesthetic is **precision instrument**: five cool graphite planes
(`void → sunken → surface → raised → overlay → hover`), hairline borders
(`line-soft / line / line-strong`), four ink weights, and exactly four accents,
each with a fixed meaning:

- `signal` (mint) — agent liveness and success. Reserved; not decoration.
- `copper` — running, attention, advisor `concern`.
- `rose` — error, advisor `blocker`, destructive.
- `iris` — the user's own voice (their messages, their model choices).

Because the accents are semantic, a glance at the window answers "is it
working?" without reading a word. That property only holds while the reservation
holds, which is why `signal` is called out above.

One hue exists outside the four accents: the *project identity colour* in
`lib/project-colors.ts`, painted only on a project's own monogram box
(quick-open rows, sidebar session rows, Needs attention cards), the
quick-open header chip, and the Session HUD's project chip (issue #1159). It
encodes *which repository*, never a state — it is
identity, not decoration, and it carries none of the four accents' meanings.
Its generation lives in that one module; no component mixes its own project
hue. When a project has an icon (issue #1000), the monogram box paints the
icon instead of initials and keeps the hue as a ring around it, so two
projects sharing one favicon still read as different repositories.

## Considered Options

- **Ad-hoc `neutral-*` utilities per component (rejected — this was the prior
  state)** — the app used `bg-neutral-900`/`text-neutral-200`/`border-neutral-800`
  inline in every file, plus `green-500`/`amber-400`/`red-400` chosen
  independently per component. Nothing was reusable, "running" was a different
  colour in three places, and restyling meant a global find-and-replace with no
  way to tell an intentional colour from an incidental one.
- **A component library (Radix/shadcn/MUI) (rejected)** — the surface we need is
  small (button, chip, dot, panel, modal, meter, disclosure) and unusually
  specific: a liveness dot with a reserved pulse, a meter whose tone escalates
  with its own fraction. Adopting a library would mean fighting its defaults to
  reach this aesthetic, plus dependency weight in an Electron bundle. Revisit if
  we ever need a combobox or date picker.
- **CSS-in-JS or CSS modules (rejected)** — Tailwind v4's `@theme` already emits
  the tokens as both CSS variables and utility classes, so one declaration
  serves `bg-surface` and `var(--color-surface)` (the xterm.js theme needs the
  latter). A second styling mechanism would buy nothing.

## Consequences

- **Tokens only.** `neutral-*`, `zinc-*`, `gray-*`, `green-*`, `amber-*`,
  `red-*`, and raw hex are prohibited in renderer components. Literal colours
  live in exactly one place, `packages/core/src/theme-sources.json`: each theme
  supplies complete semantic tokens, compact syntax seeds, and only the
  exceptional terminal or code overrides needed to preserve its identity.
  `@omp-ui/core/theme` derives the renderer chrome, xterm palette, and Shiki
  palette from that source. Imported VS Code themes (ADR-0078) are the one
  other colour source: they live in the registry, never in components, and
  are saved only after passing the same contrast gate. The generated `theme-default.css` projects the same
  graphite tokens into the build-time first-paint fallback.
- **Motion is CSS-only** — the named animations in `style.css` (`rise`,
  `slide-in`, `sweep`, `sweep-loop`, `caret`, and the sheet/scrim entries) and
  one easing curve (`ease-out-quint`). No animation library. `sweep` means
  "indeterminate progress" — continuous CSS motion while its host is active,
  frozen only by `animation-play-state` on a stalled stream, never stepped from
  data commits. The compositor-sleep rationale that briefly made `sweep`
  commit-stepped no longer constrains it: the running-turn `PerimeterSweep` on
  the composer already keeps the compositor on a display-rate clock for that
  whole window (#512, #796).
- **`@utility` takes no pseudo-selector.** `@utility grain::after` is invalid in
  Tailwind v4 and fails the *entire* stylesheet, silently resolving every class
  in the app to nothing. Nest the pseudo as `&::after` inside the utility body.
  This cost a real debugging cycle; it is documented here so it costs zero next
  time.
- **`Modal` portals to `document.body` and positions `fixed`.** Rendered inline
  it clips to the nearest positioned ancestor — a modal opened from a toolbar
  collapsed to that toolbar's height. Anchored dropdowns are deliberately *not*
  `Modal`; they stay absolutely-positioned `Panel`s with outside-click and
  Escape handling.
- Adding a primitive is cheap and expected; adding a *second* way to express an
  existing one is not. If two components need the same matcher or formatter, it
  moves to `lib/` (see `lib/fuzzy.ts`, `lib/cn.ts`).

**Amended 2026-11-15 (#1168):** literal colours now also come from authored
themes, which live in the registry beside imported ones and pass the same gate
plus a rule that keeps their signal accent a green. A theme's backdrop is the
one place decoration may carry hue, and a theme's scene is the one place motion
may come from outside `style.css`; neither touches the four accents' meanings
([ADR-0094](0094-themes-carry-backdrops-and-can-be-authored.md)).

**Amended 2026-11-30:** the primitive vocabulary gains one tooltip
(`tipProps` + `TooltipLayer`, primitives never emit `title`), one menu
(`Menu`/`MenuItem`), one unlayered `ink-mid` focus ring, and sentence-case
chrome copy gated by `npm run copy:check`
([ADR-0102](0102-one-tooltip-one-menu-one-focus-ring.md)). The primitives live
in `components/ui/` (a folder of modules re-exported from
`components/ui/index.ts`), not the single `components/ui.tsx` named above.

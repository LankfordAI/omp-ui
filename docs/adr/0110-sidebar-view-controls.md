# Sidebar view controls: structured filters, opt-in sort, and derived group-by

> **Status:** Accepted, 2026-12-18 ([#1807](https://github.com/LankfordAI/omp-ui/issues/1807)).

ADR-0067 flattened the sidebar into an open-order list of owned sessions, and
ADR-0068 partitioned that list into **Pinned**, the unheaded main list,
**Snoozed**, **Working**, and **Settled**. Plain substring search on title,
plan title, project name, and machine nickname works well up to a couple dozen
sessions, but once a workspace spans several repositories, joined remote
instances, worktrees, and linked pull requests, answering questions like "which
worktree sessions have failing CI?" or "which sessions touched `omp-ui` most
recently?" requires scanning every row.

## Decision

**(a) Zero-regression default.** When sort is *Open order* (`"open"`), group-by
is *None* (`"none"`), and no facets are active, the sidebar adds no chip strip,
no meta bar, and no group headers, and produces the exact section layout and row
order of ADR-0067 / ADR-0068. A single compact View trigger (`IconTune`) sits
between the search input and `+`, showing a dot badge only when view state
differs from the default. On desktop it opens a portaled `Panel` popover; in the
compact shell it opens a bottom `Sheet`.

**(b) Structured facets with explicit boolean semantics.** Facets live in
`lib/sidebar-view.ts` and evaluate inside `buildSidebarLists`
(`lib/sidebar-sessions.ts`) alongside plain substring search:

- Across facets and text query: **AND**.
- Within multi-value facets (**State**, **Kind**, **Project**, **Machine**,
  **Linked PR**): **OR**.
- Within boolean **Flags** (*Pinned*, *Private*, *Worktree*, *Fork*, *Snoozed*):
  **AND** so combinations like `worktree` + `PR: CI failing` intersect.
- **Kind** is a 3-way partition: `native` (project `rpc-ui`), `terminal`
  (project `pty`), and `chat`. **Linked PR** is its own facet (`any`, `open`,
  `draft`, `failing`, `merged`, `closed`) evaluated against `pullRequests[0]`
  (matching `PullRequestChip`).
- **Project** keys on `entry.project.seed` (`repo:<repositoryKey>` for git
  repos, `${instanceId ?? "local"}\0${projectCwd}` for keyless checkouts) with
  sentinel `"__chats__"` for Chats, so checkouts of the same repository across
  fleet machines merge rather than split.
- **State** maps live/non-live sessions to `needs-you`, `working`, `ready`, or
  `dormant` using host levels, `backgroundWorkTabIds`, and (only when the State
  facet is active) a narrow selector over renderer-local `deriveSidebarSessionState`
  so `stalled` and `error` map to `needs-you` and `archived`/`missing` map to
  `dormant`. The **Attention stack** stays unfiltered and never duplicates rows
  below (ADR-0068 / #1038); when `State: needs-you` leaves all matches in the
  Attention stack, the sidebar shows a quiet inline note instead of a false
  "Nothing matches" state.
- **Opened** is single-select (`any`, `today`, `7d`, `30d`) in local calendar
  days, refreshed across midnight rollover via a lightweight timer and
  `visibilitychange`.
- Search token syntax (mutating query text into chips) is intentionally left out
  of v1; text search remains plain substring matching combined with facets via
  AND.

**(c) Opt-in sort with hover/focus freeze.** `sort` supports `"open"` (default,
`launchedAt` desc), `"activity"` (`cachedModified ?? launchedAt` desc), and
`"title"` (`localeCompare` base + numeric, tie-broken by open order). **Pinned**
always keeps earliest-pin-first order regardless of `sort`. Manual ordering and
drag-reordering remain rejected (ADR-0067).

Under `sort === "activity"`, entering the sidebar with a mouse pointer or
keyboard focus (or opening a sidebar menu or the compact sessions sheet) freezes
within-section row order until pointer, focus, and menus leave — preventing rows
from jumping under the cursor during streaming updates while still letting live
badges, section transitions (e.g. active → Working), and newly spawned rows
appear immediately. `useSidebarRowFlip` skips WAAPI animations when `sort` or
`groupBy` changes or when more than 12 rows move in a single commit.

**(d) Opt-in derived grouping.** `groupBy` supports `"none"` (default),
`"project"` (alphabetical by label with *Chats* last, carrying project
monograms), `"machine"` (*This computer* first, reachable remotes alphabetical,
unreachable remotes last with an offline cue), `"date"` (*Today* → *Yesterday* →
*This week* → *Older* by local calendar day of `launchedAt`), and `"kind"`
(*Native* → *Terminal* → *Chats*). Grouping applies identically inside the main
active list, **Working**, and **Settled**; empty groups are omitted. **Pinned**
and **Snoozed** stay flat. User-named manual groups remain rejected (ADR-0067).

When grouped, each group has a collapsible subheader (expanded by default;
filtering auto-expands and disables toggles without altering stored collapse
state). `Shift+click` multi-selection (#988) stays scoped to the anchor's group
when grouped (never selecting inside collapsed groups) and keeps spanning
Pinned + active when ungrouped.

**(e) Persistence and signature split.** `sort` and `groupBy` persist sparsely
in per-window `localStorage` under `omp-ui.sidebarView.v1`, and collapsed group
keys (`${section}:${groupBy}:${groupKey}`, capped at 200 entries) persist under
`omp-ui.sidebarGroupCollapsed.v1` — outside `DesktopViewStateV1`, matching
`sidebar-section-open.ts` and `sidebar-row-layout.ts`. Active `query` and
`filters` stay window-session-local and reset on reload so reopening the app
never hides sessions behind a forgotten filter.

`sidebarListsSignature(state, backgroundWorkTabIds)` drops view inputs and
suppression ids so toggling filters, sort, or group-by never recomputes
`buildAttentionEntries`.

## Amends / relates

- **ADR-0067** (*The sidebar lists sessions, not projects*) — amends open-only
  sorting and flat-only presentation with opt-in Activity/Title sorts (with
  hover/focus freeze) and opt-in derived grouping; manual row order and
  user-named groups remain rejected.
- **ADR-0068** (*Sidebar Working and Snoozed sections*) — adds collapsible group
  subheaders inside the main list, Working, and Settled while keeping Pinned and
  Snoozed flat, per-window localStorage view prefs, session-local active
  filters, and group-scoped Shift+click selection.

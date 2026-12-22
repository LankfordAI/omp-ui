# The session card replaces the inspector rail

> **Status:** Accepted, 2026-12-22 ([#1883](https://github.com/LankfordAI/omp-ui/issues/1883)).

A native tab spread its session facts over the Session HUD, the composer, the
Corner tools menu, and the inspector rail. The rail always took a 60px strip,
kept its panes behind four group buttons, and showed nothing about the machine a
session runs on. Committing meant typing the request by hand.

## Decision

**(a) One surface.** Every `rpc-ui` tab has one floating **Session card** at the
top right of the transcript. Its main card shows the machine and its load, Open
in, branch, Commit, changes, and agents. Todos, Agents, Jobs, Plans, Swarm, Side
questions, and Session details open as pages inside the card. The inspector rail
is deleted, and its Diffs pane is the Diff pane's Branch scope. The page is
remembered per session in memory only. Terminal tabs and the Welcome screen keep
Corner tools.

**(b) Docking follows the column, and the card yields first.** The card docks
only when the transcript keeps 560px beside it (`resolveSessionCard`, 888px of
column at the default width). Otherwise it is a popover behind a title bar
button, and in the compact shell a right-side sheet. The column width is computed
from the panel widths, not measured, because docking changes the measurement it
would depend on. The card takes no part in `resolveDesktopPanelWidths`: the
sidebar yields before a split pane, and neither yields for the card. A subagent
view keeps the card. A plan review, a swarm stage, or a pane that owns the column
undocks it.

**(c) The agent commits.** Commit sends the session's agent a prompt; omp-ui runs
no git itself. The agent can follow the repository's commit conventions and
repair a failing hook. A request always covers every uncommitted change. It waits
in the window's memory for the running turn, queued messages, and running agents,
can be cancelled while it waits, and is sent once. The checkout is read again
before sending, so a request is dropped with a notice if the session entered Plan
mode, lost its branch, or is mid-merge. A push goes only to an upstream with the
branch's own name. A branch cut from `origin/main` can inherit that upstream, and
pushing there would land the work on the default branch.

**(d) Two change counts.** The Changes row uses the Branch scope's comparison:
everything since the branch's base, commits included. Commit needs a different
number, the files not committed yet. `branch:diffStat` returns both, without file
contents, so the card never loads a diff to show a total.

**(e) Load is read per host.** `host:stats` returns CPU, memory, and the disk that
holds the session's checkout. It is a proxied channel, so a joined instance
answers for its own machine. Readings are cached briefly on the host. The card
polls every 5 seconds, only while its main card is on screen and the window is
visible. A host that cannot answer reads "No stats from …". Bars are neutral, then
copper from 85% and rose from 95%; mint stays reserved for agent liveness
(ADR-0004).

## Rejected

- **Keep the rail and add a card beside it.** Two surfaces for the same facts, and
  less room for the transcript.
- **Commit with git from the main process.** It cannot follow a repository's
  conventions or fix what a hook reports.
- **Let the card shrink the transcript below 560px.** That is the crowding issue
  #1042 removed.

## Amends / relates

- **ADR-0004** (*Design tokens and UI primitives*): the card's stats and counts use neutral,
  copper, and rose.
- **ADR-0033** (*Proposed plans outlive their process*): the proposed plans list is now the card's Plans
  page. Ownership and persistence are unchanged.
- **ADR-0103** (*Swarm orchestration over owned rpc-ui sessions*): the rail's Swarm pane is now the card's Swarm page.

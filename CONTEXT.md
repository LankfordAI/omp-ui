# omp-ui

A cross-platform desktop GUI for the `omp` coding agent: a session sidebar and
an embedded OMP TUI (Phase 1), with optional native transcript rendering
(Phase 2) and ACP integration (Phase 3).

## Language

**Session**:
An on-disk OMP transcript: one `<timestamp>_<uuidv7>.jsonl` file plus its
optional sibling artifacts directory, identified by the UUID in its header.
omp-ui reads and resumes sessions; it never edits their contents. The one write
it performs is destructive and explicit: a user-confirmed delete that erases the
whole lineage dir from the active and archive roots. omp writes the file lazily,
on the first turn: a session restarted before its transcript materialized has
nothing to resume, so the restart seeds the successor with the renderer's
retained messages instead (issue #824) — prose only, never tool output.
_Avoid_: conversation, thread, chat (a **Chat** is the project-free subtype, never a synonym for session)

**Live session**:
An owned session with a running `omp` process owned by the omp-ui instance
(the app is single-instance; the registry lives in the one main process).
Its tab may be visible or hidden — closing a tab hides it (the process keeps
running); clicking the session resurfaces the tab. omp-ui never spawns a
second process for the same session, because omp has no cross-process session
lock (v17.1.8).
_Avoid_: open session, active session, running session

**Hibernated session**:
An owned session whose `omp` process omp-ui intentionally stopped while idle
or after an accepted plan handoff. Ordinary idle hibernation waits beyond the
*Hibernate idle sessions* window, excludes viewed and last-active sessions,
and safety-probes for remaining work (issues #246, #266, #304). An accepted
fresh or worktree implementation seed instead cancels the planning process's
remaining work after the planning turn's close-out window — the in-flight turn
ending or a bounded grace, whichever comes first — regardless of idle
preferences (issue #844 following #840's policy, superseding #283's). A
live-voice handoff stops immediately instead, and a human prompt or resume
into the source during the window cancels the stop.
A hibernated session is dormant — transcript, artifacts, and worktree on disk,
no process — and wakes through explicit human resume; the sidebar lists it under
**Settled** and its tab offers resume. The distinction from a plain dormant session
is causal: dormant lost its process because the app quit, hibernated lost it on
purpose while idle or after a plan handoff. A failed handoff reap remains live,
with source automation suppressed and a warning in the implementation tab.
The last-active exemption uses its own activity key (`cachedModified ??
launchedAt`, ties to the earlier registry record) across all of a project's
owned sessions. All idle-safety exemptions apply only to
idle hibernation, never to an accepted plan handoff.
_Avoid_: suspended session, parked session, sleeping session

**Tab**:
The renderer's view onto a live session's PTY — one xterm.js instance per
live session. Tabs hide rather than close; focus/dedupe keys on the tab,
which exists from spawn — before the session has an id or file. A session
that settles hides its tab the same way, and its sidebar **Settled** row
resurfaces it. A tab may belong to a remote instance: it renders that
host's stream, its `instanceId` names the owner, and its label carries the
nickname in front of the title.
_Avoid_: window, pane

**Project**:
A working directory the user has explicitly registered — through the
**Project quick-open**'s *Add project…* row, the command palette, or Getting
started — stored in omp-ui's own config. Owned sessions attach to the project
they were launched in. A project with zero sessions is valid (fresh repo,
nothing run yet). A **Chat** is the one owned session with no project.
_Avoid_: repo, folder, workspace

**Owned session**:
A session whose file lives in an omp-ui lineage dir (ADR-0003) — launched by
omp-ui or produced in-process by such a session (`/new`, `/branch`). The only
sessions the sidebar tracks. Sessions from terminal `omp` use are invisible
to omp-ui, even under registered projects. Its sidebar position is its open
order (`launchedAt`, newest open first): exactly one section per session —
the unheaded main list (unsettled, no running turn), **Working** (live inside a
turn), **Snoozed** (parked via the row's context menu or Selection bar), or
**Settled** (`settledAtMs !== null` or archived/missing, not snoozed). There is
no manual order. The one exception
when it does it rides the **Attention stack**.
_Avoid_: tracked session, managed session

**Fork**:
An **Owned session** made by *Fork into a new tab*: omp-ui copies the
source's whole transcript into a new lineage dir, and the copy's session
header keeps `parentSession`, the source file's path. On every state build
the owning host maps that path's lineage dir to the source's record and
publishes it as `forkSourceTabId`; nothing is stored on the record. A fork's
sidebar row and Session HUD title carry a *fork* chip naming the original,
with *Open original session*. Opening or resuming a session that is not
running while a fork of it runs on the same host asks first: *Open fork*
(default) or *Resume original*. Settle undo, startup tab restore, and
artifact navigation skip that question. The session tree's *Fork from this
prompt* continues the same tab in a new file of the same lineage dir and
does not make a Fork.
_Avoid_: branch (git branches; omp's in-place rewind), copy, clone

**Settled**:
The sidebar's collapsible bottom section holding every **Owned session** that
was settled (`settledAtMs !== null`) or whose transcript is archived or
missing, and not snoozed, newest open first (issue #1137). Unsettled dormant
sessions (e.g. after quitting `omp-ui` or rebooting the machine) remain in the
main list or **Pinned** and resume lazily when opened. Collapsed by default;
the open/closed choice persists locally, and a non-empty sidebar search shows
it expanded without changing that choice. A settling session hides its tab on
the way in and releases focus to the Welcome screen (issue #1296); clicking the
row resurfaces the tab so its exit card offers resume.
**Settle** is the explicit way in (issue #980): the row's check action, row
menu, Session HUD title menu, or palette (and the Fleet dispatch row) stops the
process the way hibernation does, stamps `settledAtMs`, kills the drawer shell,
and clears a snooze. It is the only manual way to end a session's process; a
row mid-turn asks once before its turn is interrupted (#1005). `Mod+Z` outside
a text field, or the toast's Undo, restores the most recent settle made in this
window during this run (resuming if it had a process, or clearing
`settledAtMs` via `session:unsettle` if it was dormant).
_Avoid_: archive, history, inactive list

**Linked pull request**:
A pull request whose head is a **Worktree session**'s branch, or a pull
request created by `gh pr create` inside a checkout session (`worktree === null`),
as the owning host's poll last read it from the forge with the user's `gh`
(ADR-0079, #985). The record keeps them newest first (`pullRequests`). The sidebar row
and the Session HUD show the newest as a chip: open, draft, merged, closed,
or CI failing. When every linked pull request merges, the host **Settle**s
the session with Undo, unless Settings → General or the session's title menu
turned that off. A pull request already merged when first seen never
settles its session.
_Avoid_: session PR, tracked PR, attached PR

**Selection bar**:
The sidebar footer's replacement while two or more rows are in the sidebar's
multi-selection (issue #988). `Mod+click` toggles a row, `Shift+click` extends
from the last picked row within one section, and `Escape` clears. It offers
Settle, Snooze (timed choices included), Unsnooze, Retitle, and
Delete…, each applied to the selected rows that support it and counted on its
button. Every call stays tab-routed per row, so rows on different instances
mix. Delete… confirms once for the whole selection, a Settle that interrupts
running turns confirms once, a multi-row
Settle is one undo entry, and per-row failures land in one notice. The
selection is renderer-local and never persists.
_Avoid_: bulk mode, batch bar, multi-edit

**Working**:
The sidebar's collapsible section holding every live session currently inside
a turn (`SessionSummary.turnRunning === true`) that is not blocked on the user,
newest open first. Always shown, reading Working (0) when idle, and sits
directly above **Settled**. Collapsed by default since #1037 (like
**Settled**); the open/closed choice persists locally, and a non-empty sidebar
search shows it expanded without changing that choice. A terminal (pty)
session never reports a turn latch, so it never leaves the main list for
**Working**. A session waiting on a plan review or a blocking dialog
(`pendingPlan` / `awaitingHumanAnswer`) leaves **Working** for the main list
until it is answered.
_Avoid_: busy section, running section

**Run**:
One omp agent run: from its first `agent_start` to its one terminal
`agent_end`. A model loop that stops inside a run — a continuation, queued
input, or background work (a job result, a child agent's message, a queued
peer message) will resume it — ends with an `agent_end` flagged
`isTerminal: false`, so a run can span several loops and their starts and
ends (omp 18.17+, the loop-end wire). Only the terminal end settles the run:
a pause never closes tool cards, never marks a session ready, and never runs
end-of-turn effects. A run paused whose only possible wake is background work
reads **waiting on background work** — the state between working and idle in
the sidebar row and Session HUD (`SessionSummary.turnAwaitingAsyncWork`, or
this renderer's own tab flag), with Stop still available, because omp's
`abort` ends paused runs from 18.21. A frame with no `isTerminal` field (an
older omp) is terminal. From 18.21 the raw in-process `AgentSession` stream
carries a pause as its own `agent_pause` frame (`messages`, `yielded`,
`awaiting`) and emits exactly one `agent_end` per run; the RPC wire folds the
pause back into a flagged `agent_end` on stdout, so only raw-stream consumers —
`subagent_event` payloads and in-process extension subscriptions — ever see the
pause frame itself, and they read both shapes as the same pause (issue #1193).
_Avoid_: treating a loop end as the run's end, idle pause (the run is open),
background work (the jobs themselves, not the run's state), routine run (the
session one Routine fire starts)

**Attention stack**:
The sidebar's digest above the main list of sessions holding an agent reply
the window has not seen: a boolean per-session mark, raised when an assistant
reply arrives while the session is out of view (its tab is not both the active
tab and inside a focused, visible window — the same gate the desktop
notification uses) and cleared wholesale by opening the session, activating
its tab, or refocusing the window on it. Only **ready** and answer-waiting
sessions join the stack; a mid-turn session hides its mark until its turn
ends, and a **Settled** session holds none. The stack hides entirely when
empty, lists newest reply first with the row's state band and verb, and opens
the session on click. The mark is renderer-local view state — never a count,
never on the session record, never synced across renderers (issue #1037).
A **Routine run** (local or on a joined remote instance) joins the stack only
while live and waiting on user interaction (an Approval card, a blocking
dialog, or a pending plan review); opening its row opens the session to that
gate. A finished Routine run never enters the stack — its history lives in the
Routines view's run history (#1304, #1305, #1465).
An unsettled session whose timed snooze expired (`OwnedSessionRecord.reminderAtMs
!== null`, local or on a joined remote instance, including dormant rows) also
joins the stack as a **reminder** card; clicking resumes it in one click,
right-clicking opens the row menu (re-snooze/Settle), and dismissing, viewing,
prompting, resuming, or settling clears `reminderAtMs` (#1323).
_Avoid_: inbox, unread list, needs-you

**Snoozed session**:
An owned session the user set aside through its sidebar row's context menu or
the Selection bar (*Snooze* / *Unsnooze*). The flag persists on the registry
record (`snoozed`, optional `snoozedUntilMs`). Snoozing clears `settledAtMs`
and `reminderAtMs`, outranks **Pinned** while keeping `pinnedAtMs` intact, and
hibernates idle native sessions without settling (`settledAtMs: null`) so
multi-day tickets hold no RAM/CPU; busy native sessions defer until safely
idle, and live PTY sessions keep their process untouched. A *timed* snooze
carries a deadline (`snoozedUntilMs`); the owning host's main process
(`SnoozeClock`, desktop and `host-lite`) clears `snoozed` at expiry and stamps
`reminderAtMs` so the session returns visibly in the **Attention stack** and
through a desktop notification, or at the next launch if the app was closed
(ADR-0068 addenda, #979, #1323).
_Avoid_: parked session, hidden session, waiting session

**Moved session**:
An owned session moved to another joined fleet host through its sidebar row's
context menu (**Continue on host…**, issue #1858). The source record carries a
read-only provenance marker (`movedTo`) pointing at the target host and tab;
the target record carries `movedFrom` pointing back. The source keeps its
transcript, artifacts, and worktree checkout on disk, refuses resume, clears
snooze/reminders/held/scheduled prompts, and jumps to the target on click or
**Open on &lt;label&gt;**. A worktree session carries its transcript, settings,
branch commits, uncommitted tracked edits, and untracked non-ignored files to a
new worktree on the target; a checkout session carries only transcript and
settings. Chats are host-local and never move.
_Avoid_: transferred session, relocated thread

**Pinned session**:
An owned session the user pinned through its sidebar row's context menu
(*Pin* / *Unpin*). The record keeps the pin time (`pinnedAtMs`), stamped by the
owning host. An unsettled, non-snoozed pinned session sits in the **Pinned**
group at the top of the main list, ordered by pin time, across app restarts
and reboots, and never moves to **Working**. Snoozing a pinned session moves
it to **Snoozed** with its pin intact so waking or unsnoozing restores its
slot in **Pinned**; pinning a snoozed session clears its snooze. When settled
(or archived/missing) it files to **Settled** with its pin intact and returns
to **Pinned** on resume. Pinning is a fixed rule, not manual reordering
(ADR-0068 addenda, #981, #1137, #1323).
_Avoid_: favorite session, starred session, sticky session
**Private session**:
An owned session pinned write-quiet against the memory system: its spawns
carry a per-lineage `--config` overlay (ADR-0055) pinning `autolearn.enabled:
false`, `mnemopi.autoRetain: false`, and `hindsight.autoRetain: false`, and
pin `HINDSIGHT_AUTO_RETAIN=false` in the child environment — that variable
outranks every config layer upstream, so the overlay alone would lose to an
exported true — while native sessions arm a generated bridge that removes
the memory-write tools (`memory_edit`, `retain`, `learn`, `manage_skill`)
from the live roster. Recall stays alive — private means write-quiet, not
read-quiet — and omp-ui never writes the global omp config. Memories already
queued in Hindsight's outbox before the pin belong to omp's own startup
drain; the private flag suppresses new submissions, never deletes old ones.
The flag is a property of the record, never a project default and never part
of a project's last-used spawn state; a branch of a private session is
private.
_Avoid_: incognito, anonymous, ephemeral (the transcript persists normally),
quiet session

**Untrusted session**:
An owned session started with `untrusted: true` (#1926, ADR-0118). omp launches
with `--untrusted-project` outside the project directory so project config,
instructions, extensions, and language servers are ignored, and omp-ui skips
project overlays, worktree setup, warm starts, and agent session-dispatch
tools. The mark is per session, permanent for life, inherited by forks and
linked/swarm sessions, and refused when the installed omp is older than
19.8.15 or unknown. Not a sandbox: the agent's own tools still run under the
session's approval mode.
_Avoid_: sandboxed session, safe mode

**Chat**:
An owned session with no **Project**: a native session omp-ui launches in a
fresh scratch directory under its app-data chats root, for conversation not tied
to a repo. The record keeps that directory as its working directory plus an
explicit chat marker; no project record exists and the chats root can never be
registered. Chats list in the sidebar alongside project sessions, labelled
*chat*, and a chat starts from the **Project quick-open**'s *Chat* row
or directly with `mod+shift+o`
Chats run in Build mode only, default to carrying the session scheduling and
local project tools via the Chat scope's host-tool overrides (editable in
Project settings → Chat → *omp-ui tools*, plus the remote Fleet host tools when
session tools resolve enabled and at least one remote instance is joined, so a
chat can start sessions in projects, Plan mode included), share omp's global
memory bank, seed from the last model a chat
used, and hibernate as one group — at most the freshest chat stays warm. A
branch of a chat is a chat sharing its directory; deleting the last record
that uses a directory deletes the directory. Chats are host-local: joined
remote instances never see them (ADR-0059). An *Ask chat* is a chat started
from another session's *Ask about this session* action: its title names the
source, and the source's summary rides as hidden pinned context. To go deeper,
the model reads the transcript file or calls `archive.session(path)` in eval;
neither route wakes the source (ADR-0060).
_Avoid_: thread, conversation, scratch session, desk

**Lineage**:
The sequence of sessions one spawned `omp` process produces: the initial
session plus every `/new` and `/branch` it switches into (omp replaces the
session file in-process). A lineage shares one pinned session dir.
_Avoid_: tab history

**Plan handoff**:
A persistent, one-way relation from a fresh implementation session to the
planning session whose approved plan seeded it. After the fresh or worktree
session acknowledges that seed, the renderer suppresses automatic prompts on
the source and requests a validated bounded stop of its captured process
after the planning turn's close-out window — the in-flight turn ending or a
bounded grace, whichever comes first (issue #844 following #840); a live-voice
handoff stops immediately. This explicitly abandons dialogs, queues, streams,
subagents, goals, and voice commands left past the window; idle settings and
safety probes do not delay it. A failed reap leaves the source live but still handed off, with
a warning in the implementation tab, until a human prompts or resumes it.
Saved sessions, artifacts, lineage directories, worktrees, and branches survive.
Deletion runs one way: deleting the planning session deletes the implementation
sessions it spawned, and every session descended from them, with it (issue #309).
Deleting an implementation session never deletes its planning session or siblings.
_Avoid_: lineage, parent session

**Render item**:
One entry in the native transcript, reduced from the `AgentSessionEvent`
stream by `lib/transcript.ts`: `user`, `assistant`, `tool`, `advisory`,
`notice`, `irc`, `marker`, `command`, or `shell`. Items are derived state — the session
file stays the source of truth, and an unknown event type adds nothing rather
than breaking the transcript.
_Avoid_: message, bubble, row

**Tool group**:
Two or more back-to-back read-only lookup calls (`read`, searches, web
searches, vault lookups) from one assistant message, which the native
transcript folds into one collapsed card titled by per-kind counts
("9 files read · 2 searches"). Each call stays its own render item; grouping
is presentation only. A failed, aborted, cancelled, or annotated call stays
its own card, and a group never spans assistant messages.
_Avoid_: batch, cluster, combined card

**Narration**:
The model's between-tool prose: omp 18.12 marks it on thinking blocks, and
omp-ui presents it as reply text in the transcript.
_Avoid_: treating it as thinking output

**Out reply**:
A mid-turn reply the agent writes to omp's `out://` (omp 18.14): a `write` to
`out://` or a bash `> out://`. omp-ui pins `out.enabled` on for native sessions
and presents each one as assistant prose, never as a tool card's output.
_Avoid_: out write, reply card

**Shell command**:
A composer draft prefixed `!`, dispatched as OMP's concurrent `bash` RPC and
recorded in the session without a model turn; its output is visible to the
model. Renders as a `shell` item.
_Avoid_: bang command, exec row

**Marker**:
A hairline lifecycle rule in the transcript (`agent started`, compaction,
retry). Turn boundaries deliberately emit none: one live prompt produced eight
of them, burying the actual content.
_Avoid_: divider, separator, system message

**Usage receipt**:
A dim, quiet one-line receipt under an assistant message. Collapsed (the
default), it reads the requested model (and OMP's routed upstream provider
inline), the reply's duration and its cost, plus a notable stop reason; the
rest rides its tooltip. Clicked, it opens the full line: in/out tokens, cache
reads, cost, ttft, duration, and the decode rate (generated tokens over the
post-ttft window) from `message_end.usage`, and `Less` folds it again.
Its hover detail may include the provider response ID when OMP supplies it. It
is a receipt, not telemetry.
_Avoid_: stats line, metrics, footer

**Signal accent**:
The mint token reserved for agent liveness and success (ADR-0004). Spending it
on chrome destroys the property that a glance answers "is it working?".
_Avoid_: primary colour, brand colour, green

**Session card**:
The floating card at the top right of an rpc-ui tab's transcript, one per
session. Its main card shows the machine and its load, Open in, branch, Commit,
changes, and agents. Todos, Agents, Jobs, Plans, Swarm, Side questions, and
Session details open as pages inside it, and the page is remembered per session
until the app restarts. It docks beside the transcript when 560px of reading
column is left for the prose. Otherwise the title bar's Session card button
opens it as a popover, and the compact shell shows it as a right-side sheet.
While it is hidden, the button carries a copper count of things waiting on the
user, else a dot while agents run. A chat has no branch, Commit, changes, or
Plans page (ADR-0114).
_Avoid_: right sidebar, inspector, HUD menu

**Commit request**:
The prompt the **Session card** or the Diff pane sends to a session's agent to
commit every uncommitted change in its checkout, optionally pushing and opening
a pull request. omp-ui runs no git itself. Asked for during a turn, while
messages are queued, or while subagents run, it waits and can be cancelled.
_Avoid_: auto-commit, git action

**Side question**:
An OMP `/btw` exchange asked against the live session's context without
entering the main transcript or any later turn. A native tab shows them in the
**Session card**'s _Side questions_ page (one running at a time, follow-ups on
an answered topic, history kept in the session's own `btw-history/` files so it
survives hibernation). A topic can be deleted from the page, with its
follow-ups. A terminal tab's TUI keeps OMP's own `/btw`. A file
slash command with `side: true` frontmatter is also asked as a side question.
_Avoid_: side chat, tangent, btw thread

**New session dialog**:
The one form that starts work, opened from a project page in the **Project
quick-open**, the command palette, the **Fleet** view, or `mod+o` (seeded
with the focused tab's project; a focused terminal keeps Ctrl+O). It picks a
project and a machine — **This
computer** (this app) or a fleet member — the workspace (a fresh
worktree checkout or the project checkout), Build or Plan mode, an optional
title, and a first prompt: required for a fleet dispatch, optional on this
app, where an empty one simply opens an idle session. A one-member launch is
a plain session, never a **Fleet dispatch**; the dialog's Fleet face produces
dispatches only for multi-target or auto runs, and a dispatch is always this
dialog's Fleet face producing it, never a second launcher (ADR-0061). A local
session that comes up without its first prompt sent says so; the user sends it
there by hand. **Start in background** (`mod+alt+enter`, also from the
fresh-session hero) launches a local session without moving focus to it; the
dialog stays open and cleared for the next one, and a first prompt that fails
to send also raises a toast naming the session.
_Avoid_: launch modal, dispatch window, new session window, launcher dialog

**Project quick-open**:
The popup the sidebar's New session button (or `mod+shift+n`) opens to start
work. Its root page lists one row per project — one per repository identity
(the **Unified project view**) — plus the *Chat* row, *Add project…*, and one
*Register project on {nickname}* row per joined **Remote instance**. The focused
tab's project comes first, or the *Chat* row when a chat (or nothing) is
focused, so a single Enter repeats "another one of these". Enter on a project
row starts a session there; on the *Chat* row it starts a **Chat**. → (caret at
the end of the search) or the row's actions button drills into a page;
Backspace on an empty search goes back. A merged row's subline names every
machine holding the repository, this computer first. A project page holds
every project action: New session, New terminal session, New private session,
New session… (the **New session dialog**), Open in VS Code / Files / Terminal,
Experiments and New experiment (when experiments are enabled), Project
settings…, Copy project to… (this computer's checkout, while a remote
instance is joined; see **Project copy**), and Remove project…. A new
session starts on this computer's checkout when it has one; the **Machine
chip** moves it to another before the
first prompt. The *Chat* page offers New chat and New private chat. The
open targets are omitted for a remote project and in the compact shell: a
compact shell is usually a phone talking to a remote omp-ui, where opening on
the host answers a question nobody asked. The one remote open target is
**Remote VS Code open**.
_Avoid_: project switcher, launcher, project menu

**Corner tools**:
The collapsible card at the right end of the title bar of a terminal tab and
the Welcome screen (a native tab has the **Session card** button there), just
left of the native window controls: one icon that expands on hover or click
into a compact card for the focused project — identity header, New session, the
Open in VS Code / Files / Terminal targets (or **Remote VS Code open** for a
remote checkout), and Project settings…. It surfaces the actions the **Project
quick-open** hides behind its drill-in page; the full action list stays there.
Pinned by a click, closed by Escape or a click-away; an unpinned card closes
when the pointer leaves. Absent in the compact shell, where there is no desktop to launch into.
_Avoid_: quick menu, T3 menu, HUD menu

**Remote VS Code open**:
Open in VS Code for a **Remote instance**'s project or session, opening VS
Code on *this* computer in Remote-SSH mode against that member at the
checkout the member reported (a remote session's worktree checkout when it
has one). Off until Settings → Remote instances → *Open remote projects in VS
Code over SSH*; offered on the project's **Project quick-open** page and the
session's title menu, disabled with the reason while the member's port 22
does not answer. omp-ui holds no key: VS Code's Remote-SSH extension uses the
user's own ssh config and agent (ADR-0083). Files and Terminal stay
host-local.
_Avoid_: remote open, SSH open, open on host

**Subagent view**:
The rpc-ui tab's main pane while a subagent is selected in the Agents
pane: the full transcript surface — tool cards, thinking, usage receipts —
rendered read-only from that subagent's own event stream, backfilled from
its transcript file (`get_subagent_messages`) so the whole run shows, not
just what streamed since the click. A banner names the agent, its status,
and its steer/kill controls — steer sends it a message as its user, kill
aborts and tombstones it
([ADR-0045](docs/adr/0045-subagent-control-via-native-rpc-verbs.md)) — but
there is no composer: it is not a chat surface and its transcript cannot be
appended to. It is a view
onto the same live session, never a separate session or tab.
_Avoid_: subagent tab, agent window, subagent chat

**Subagent model**:
The model one agent (`scout`, `task`, …) spawns with, chosen per agent at
three scopes where the narrowest wins (ADR-0031): Global
(`~/.omp/agent/config.yml`), Project (`<cwd>/.omp/config.yml`), and Session
(a per-lineage `--config` overlay) — all three carried by omp's own
`task.agentModelOverrides` record, which omp deep-merges per agent name. A
choice is a single selector string: `"*"` (the session's own model), a
concrete `provider/id[:level]`, or an `@role` alias; an absent key is omp's
default (the agent's frontmatter model, else the session model), never `""`.
Session choices are live — omp re-reads the overlay before every subagent
spawn — and are edited in the Agents pane; Global and Project choices live in
Settings → omp and apply to sessions started afterwards. With no session
choice at all, the **Subagents inherit the session model** preference (on by
default) expands the roster into `"*"` entries at spawn.
_Avoid_: cheap model setting, agent model pin

**Model hold**:
A live native session that started without the model it was pinned to, so
omp-ui refuses its prompts until the user picks a model from the model chip.
A pick that omp accepts lifts the hold. The record keeps the pin, so the
next spawn tries it again. There are two causes. The first is `unreachable`:
the pinned provider's endpoint did not answer, so the session booted
unpinned (#932). The second is `not-found`: omp ≥ 18.14 could not resolve
the pinned selector exactly, so it booted on a fallback it chose itself. In
that case the notice shows omp's error and its suggestions (#970). A
`--model` boot that omp rejects is not a hold: the process dies before
ready, and the tab's failure surface offers the recovery picker instead.
_Avoid_: model lock, fallback mode, stale model banner

**Credential fallback**:
A live session that ran its prompt on a `retry.fallbackChains` candidate
because the pinned model's provider had no usable credential (omp 18.15,
upstream #17559). It is not a **Model hold** — prompts run. The model chip
names the running model and stays copper until the pin serves again.
_Avoid_: fallback mode, stale model banner, silent downgrade, auto model

**Browser pane**:
A live web page inside an rpc-ui tab that the user and the agent share. The
main process owns the page (an offscreen renderer in its own partition),
streams it to every view as frames, takes the user's clicks and typing, and
lets the agent drive the same page over a host-local endpoint it learns from
a hidden message. It opens as a resizable split beside the native transcript
and can take the transcript's whole column (fullscreen) with the floating
composer kept; on compact screens it is a bottom sheet. It is a view onto the
same live session, never a **Tab**, and not one of the **Session card**'s
pages. "Attach page to prompt" hands the composer a screenshot **Attachment**
plus the page URL as ordinary text. Closing it only stops the stream; the page
lives until the session hibernates, is deleted, or switches to a terminal.
On the local desktop app, the **Browser pane** also offers a **Firefox** source
backed by **Firefox Companion** (issue #1862): an explicitly paired Firefox MV2
WebExtension (`firefox-companion@lankford.ai`) over authenticated loopback
WebSocket (`127.0.0.1` only) plus an isolated `utilityProcess` native
accessibility worker (`@crowecawcaw/xa11y`) for owner-armed toolbar add-on
popups. Unlike the embedded Chromium page, Firefox Companion is local desktop
only, attaches `omp-ui_firefox` only while an explicit per-session grant is
active, and revokes immediately on Stop, takeover, or lifecycle end.
_Avoid_: browser tab, web tab, sixth pane, webview, embedded browser

**Browser clock**:
A per-project switch (Project settings → Browser) that shows the date and
time in a strip atop the **Browser pane** and stamps it as a corner badge onto
every pane screenshot: the camera hand-back, element picks, and screenshots
the agent takes through the pane's endpoint. It exists for evidence that must
carry a timestamp. Stamps change only the image, never the page.
_Avoid_: timestamp overlay, watermark, system tray clock

**Device pane**:
A live Android emulator inside an rpc-ui tab that the user and the agent
share. The owning main process binds one existing emulator per tab or explicitly
creates a new Android Virtual Device (AVD) from a native profile and installed
system image in the owner's Android SDK. Browsing profiles never creates an
AVD; choosing an existing AVD boots and binds it without rewriting it. The
catalog covers phones, tablets, and native book, flip, and fold-out hardware;
old fixed-panel labels are screen-size references, not OEM foldable identities.
The pane streams the screen and accepts touches and keys when input is ready.
The agent shares the binding through `omp-ui_device` when Agents can use
devices is on. **Placement** is the pane's split, whole-column, or compact-sheet
layout; **physical rotation** and **posture** describe the emulator hardware,
not shell placement or the guest app's orientation policy. Supported postures
come from runtime capabilities, not the profile name. The pane occupies the
same slot as the **Browser pane**; only one is open in a tab. Closing the pane
retains its binding and emulator; Disconnect releases the binding without
stopping the emulator; confirmed Power off stops the currently bound emulator.
_Avoid_: simulator panel, device tab, emulator window, device hub

**Session HUD**:
The status bar atop an rpc-ui tab: liveness, the session title as a menu
button, status chips, and a gauge chip. Attention and identity chips (instance,
fleet provenance, usage limit, quota, spend cap, pull request, a paused or
over-budget goal) always sit in the row, first; once two or more steady chips
show, they fold behind one **Active chip**. The title menu
holds rename and retitle, the View toggles (console, browser pane, device pane), Session
actions (branch, session tree, new session, compact now), Share actions
(export HTML, encrypted snapshot, redacted copy, Multiplayer), Capabilities, queue modes and
retry, and refresh. The gauge chip shows context fill and whole-session spend;
its popover holds the context meter, compact now, the auto-compact switch, the
spend breakdown, quota windows, the advisor readout and roster, and extension
notices. While auto-compact is enabled, the context meter carries a notch at
the compaction threshold — the token count where omp auto-compacts. The main
spend is whole-session: the main agent plus every subagent transcript at any
depth, and it survives compaction (ADR-0056). Model, thinking level, and the
advisor live in the composer instead, next to the text they affect. With the
advisor enabled, the advisor readout sits in the gauge popover beside the main
usage. Its context meter and
model describe the parent advisor; its spend and token total include advisor
activity in every spawned descendant. The parent switch is a ceiling: an
advisor-off parent disables descendant advisors, while an advisor-on parent
still leaves each descendant's own opt-in authoritative. A generated `-e`
extension delivers the values (ADR-0008), never a text parse; while OMP's
autoresearch mode is on, an `autoresearch` chip sits beside the goal chip and
opens the **Lab** on that experiment (ADR-0030).
_Avoid_: toolbar, header, status bar

**Active chip**:
The Session HUD chip reading `N active` that stands in for two or more steady
chips — worktree, active goal, vibe, jobs, autoresearch, fast mode, pinned
approval mode — and opens a popover holding them, each still fully
functional. With one steady chip or none, nothing folds.
_Avoid_: overflow menu, more menu

**Spend cap**:
omp's per-session cost limits (omp 18.13): `session.warnCost` warns once and
`session.maxCost` stops model requests — subagents included — once the
session's spend reaches it. Edited on Settings → omp → Spend caps (Global or
Project layer); a stop shows as omp's `cost-gate` transcript notice plus a
Session HUD chip. Not a provider limit — those are the HUD's quota chips.
_Avoid_: budget, quota, spending limit

**Advisor roster**:
The set of advisors omp resolved from `WATCHDOG.yml` for a live session (user
and project files, merged by name); the legacy single advisor is a one-entry
roster named `default`. The composer's advisor switch stays the ceiling over
every entry, and the advisor model pin is the fallback for entries with no
`model:` of their own. Edits apply when the session relaunches.
_Avoid_: advisor list, watchdog, advisor team, multi-advisor mode

**Council**:
The 1–3 member models — or up to 4 when the trial slot is switched to a full
member — omp-ui asks for independent, read-only answers through
`/council <request>`, for a scored code review through `/council review
[target]`, or, from a plan review, for a review of the proposed plan.
Resolved from omp-ui's own app state (a per-project document, else
a global one; with nothing set anywhere, empty — `/council` then points at
Project settings → Council). The global roster is edited on Settings →
Council, which seeds a never-authored one from the user's favorite models; a
project's council overrides it. Each **council member**
names one model, or leaves its name blank to follow the end of the
model slug; a member without a model is never launched. Members run as
one batch of background subagents on omp-ui's dedicated council agent;
results return as async-result wake turns. On by default behind the
Settings → Council switch (`councilEnabled`); turning it off applies to
sessions started afterwards, and edits apply when the session relaunches.
_Avoid_: reviewer roster, review team, judge panel, code-review agent

**Trial member**:
The one optional extra model a council document can carry beside its members,
for comparing a new model against the council. By default it gets the same
assignment in its own `task` call and is not told it is on trial. In trial mode
it is not a **council member**: the session model builds the summary, the
recommendations, and every review decision from the council members alone, then
reports where the trial member stands in a separate "Trial model" section, and
it launches only when at least one council member does. Turning on the trial
slot's **Full member** switch (`trialFullMember`) promotes it into a regular
council member: it launches in the same batch, counts toward the summary,
recommendations, and review decisions, and can run on its own.
_Avoid_: fourth member, voting member, non-voting member, shadow member, candidate

**Session parameter memory**:
The five composer parameters — main model, main thinking level, advisor on/off,
advisor model, and advisor thinking level — are remembered per project and
seed the next session. A remembered main thinking level is a concrete level
word or the `auto` selector (see **Auto thinking**). Each live session also
records its own main model and thinking level, so the advisor's required
relaunch reapplies them instead of
falling back to a different model. Advisor model + level remain one omp
`model[:level]` selector; a null selector defers to `modelRoles.advisor` and is
never the empty string. The advisor state itself remains session-scoped; the
project fields are only last-used defaults for a new session. A separate app
preference, **Default advisor** (Settings → General, off by default), decides
whether a new session with no per-project memory starts with the advisor on;
it supersedes omp's own config for that one decision, while the advisor model
still falls back to omp config. The thinking analogue is a separate app
preference, **Auto thinking** default (Settings → General, on by default):
while it is on it supersedes last-used thinking memory for new sessions (see
**Auto thinking**) — every fresh session starts on the auto selector, and a
fixed level exists only where the user picks one that session; with it off,
last-used thinking memory resumes, then omp config.
A project may also pin a **Default model** and **Default advisor model** for
fresh sessions. A pin is a standing choice, not last-used memory: composer
changes continue to update the `last*` fields without moving either pin.
Clearing a pin restores the last-used chain. The advisor pin is model-only;
advisor on/off keeps its existing last-used → app default → omp config chain,
so the pinned advisor model is dormant while that chain resolves off.
Subagent models (ADR-0031) are deliberately NOT part of this memory: a
session's `subagentModels` map is a standing session-scoped choice that never
updates the project's last-used fields, and there is no project "default
subagent models" pin — the project layer for subagents is omp's own
`.omp/config.yml`, not a registry field.
_Avoid_: resetting model on advisor toggle

**Auto thinking**:
omp's automatic thinking selector: instead of one static level, omp classifies
each user prompt with its judge model and runs the turn at the level that
classification resolved, clamped into the model's effort ladder. The options
pill's thinking segment and the records show the *selector* — `auto` — while
it is on; that segment's tooltip and the Session rail's thinking row show the
turn's *resolved* level (`auto → xhigh`). Switching the model keeps the
selector. Spawning a session under it applies omp's
`defaultThinkingLevel: "auto"` settings overlay — the `model:level` selector
grammar has no `:auto` suffix.
_Avoid_: treating the resolved level as "the" thinking level while auto is on

**Fast mode**:
omp's per-session serving preference: the *setting* is what `/fast` toggles
(`fastModeEnabled`), the *active* state (`fastModeActive`) is whether priority
serving is actually live. The two can disagree — a provider can decline
`speed: "fast"`, leaving the setting on while nothing is active, and a
provider-level tier can keep serving active while the session setting is off.
omp-ui's native control shows the truth and switches the setting; terminal
tabs stay on omp's own `/fast`.
_Avoid_: turbo, priority mode as a UI label — `fast` is the wire word

**Multiplayer**:
Exposing one running **terminal session** to teammates as a live **Collab
room** through omp's `/collab`. omp hosts the room from inside the session's
TUI; omp-ui opens it, reads its state from omp's local registry, and closes it.
Terminal tabs only: the command lives in the TUI, and the RPC protocol exposes
no collab surface, so a native session's dialog reads as unavailable. It is
distinct from the HUD title menu's **Publish encrypted snapshot** item, which uploads an encrypted static
snapshot, and from **remote access**, which reaches whole-instance omp-ui users.
_Avoid_: live share, live sharing (as feature names), collab (as a verb), mirror, broadcast

**Collab room**:
The live room omp hosts for one session's current **generation**, reached from
a join link whose URL fragment carries the room key (so the relay never sees
plaintext). It follows the session, not the tab: `/new`, `/resume`, and a
branch switch end the room and rotate the key, so a stale link stops working —
the intended revocation path, alongside stop and closing the session. Full
rooms publish a **control link** (the chosen access) and a separate read-only
**view-only link**; a view-only room publishes only the read-only one. A room
omp-ui surfaces is always one of its own PTY children, matched by OS pid — a
foreign host started outside omp-ui is never shown.
_Avoid_: session link, invite, share link (that is the snapshot's), stream

**Guest**:
A teammate who joins a **Collab room** from a link — in a browser at
`my.omp.sh` or another `omp` with `omp join`. A full room's guest can prompt,
interrupt, and answer approvals (their turns land in the transcript like the
local user's); a view-only guest watches only. Everything a guest drives runs
tools on the host machine, so full access is a keyboard handoff.
_Avoid_: viewer, collaborator, remote user (that is the browser transport's)

**Subscription sign-in**:
Signing in to a model provider's subscription plan (currently ChatGPT,
provider id `openai-codex`) from Settings → Providers, under a
**Subscriptions** group separate from the API-key rows. The sign-in runs in a
short-lived, bare, session-less omp process (no tools, extensions, LSP, or
skills): omp opens the provider's browser page, receives the callback (or a
pasted redirect URL the user submits through the sign-in panel), and stores
the credential in omp's own auth broker. omp-ui never sees a token — it renders
the flow's phase, the provider's identity strings (e.g. account emails), and
the success or failure. Accounts are shared with terminal omp; sign-out runs
`omp auth-broker logout`. With no API key stored, a signed-in subscription
satisfies the fresh-session provider gate, and its models appear as
`openai-codex/…` in the composer picker of sessions started after sign-in.
_Avoid_: OAuth key, subscription key, login provider

**Attachment**:
An image on an outgoing prompt. In rpc-ui it rides the prompt frame's `images`
as bare base64, alongside an omp-ui-generated suffix that names the exact
one-based `attachment://N` handles for that prompt and the absolute path of a
scratch-file copy of each image on the machine that owns the session, so the
agent's tools have a file to save, upload, or edit (issue #993); native
transcript derivation removes the suffix while retaining the Attachment
preview. In a terminal tab it cannot ride the PTY at all, so it becomes a
scratch file whose path is handed to omp's TUI as a bracketed paste
(ADR-0006). omp re-encodes on ingest, so what returns in the transcript is
omp's mime type, not the clipboard's.
_Avoid_: upload, file, media

**Document Attachment**:
A PDF on an outgoing prompt (ADR-0044). omp's rpc protocol carries no document
field, so the bytes ship to the machine that owns the session — local or joined
remote — and materialize as a scratch file under the OS temp dir; the prompt
text then ends with an `<attached documents>` block naming each display name and
absolute path, where omp's `read` tool converts the PDF to text. Native
transcript derivation parses the block back into chips; a rewind or refine
re-attaches by path, with no byte re-upload. A terminal tab delivers the same
scratch path as a plain paste.
_Avoid_: upload, media, doc

**Annotation**:
A quoted selection plus the user's comment, carried on the next prompt (issue
#983, ADR-0077). Select text in the native transcript or the plan review's
document and choose **Comment…** from the selection menu, or press the
floating **comment** button beside the selection; the saved annotation is a
chip in the composer draft (or the refine box, for a plan). On send it leads
the prompt text as an `<annotations>` block; the user bubble shows the chips,
not the block. omp's own `/annotate` is TUI-only.
_Avoid_: citation, highlight, note (a note is a Knowledge vault note)

**Sketch** (UI label: **Canvas**, private scope **Only you · This window**):
Marks drawn over an image or a blank sheet in the Beside/Focus Canvas pane,
flattened into an Attachment snapshot when added to a prompt or saved back to a
draft thumbnail (issues #1946, #1975, ADR-0116). Domain types and wire names
retain `Sketch`; user-facing UI calls it **Canvas**. Private canvases live only
in the current window (hiding retains them; closing the window, removing the
tab, or discarding deletes them).
_Avoid_: annotation (a quoted selection), whiteboard

**Session reference**:
Another saved **Session** handed to this session's next prompt (issue #984,
ADR-0085). Drag a sidebar row onto a native composer, or pick it under the
`@`-palette's *Sessions*; it becomes a chip in the draft. On send it leads
the prompt as a `<session references>` block naming the session's title, id,
owning machine, and the absolute path of its transcript there, with a hint
to read the file or use `archive.session(path)` in eval. The seance-era line
from older prompts still parses, so those prompts still render as chips.
Same-machine only: a session owned by another instance is refused, and a draft
moved to another machine drops its references. A live session may be
referenced; the path names its file as of the prompt.
_Avoid_: link, mention (an `@path` file mention), attachment, citation

**Draft stash**:
Composer drafts parked app-wide, outside any session (issue #989).
`Mod+Alt+S` or the `+` menu moves the whole draft — text, image
Attachments, Document Attachments, Annotations, Session references, Artifact references — into it and clears the
composer; from an empty composer the same chord opens the picker, which
moves a chosen draft into that composer. It lives in the client's own
IndexedDB, and every stashed document carries its bytes (a path-only one is
read back from its scratch file on the owning host first), so applying it to
a session on another host re-materializes there at send (ADR-0044).
_Avoid_: saved prompt, template, clipboard

**Dictation**:
The composer's speech-to-text path (issue #647, ADR-0034): capture runs in
the renderer's memory (no MediaRecorder/Blob); each phrase closes at a pause and
is transcribed in the main process against the model discovered from omp's STT
catalog while capture continues, and each transcript is inserted at the caret
of the draft in spoken order — never submitted. Gated app-wide by the Voice
input setting.
_Avoid_: voice typing, speech recognition, push-to-talk

**Voice Recording Reference**:
The address of one turn's audio in a live voice session:
`v1/<sessionId>/<connectionId>/<role>/<turn>` — the owned session, the UUID one
live connection minted at connect (omp's turn numbers restart each connection,
so the connection id is what keeps two connections' turn 0 apart), the role, and
the turn number (issue #809, ADR-0049). A reference is not a promise: bytes live
in the lineage's `live-audio/` dir only if something wrote them; the assistant's
audio reaches the renderer's peer as a WebRTC track (ADR-0071) but nothing
records it yet, so a reference honestly answers `unavailable`.
_Avoid_: audio id, clip id, recording url

**Armed**:
The per-session live voice intent (issue #811): the user wants to talk in this
session. A successful call start (`live_connect`) sets it; only an explicit stop or the plan
hand-off's carry-over clears it. Parking never clears it: the microphone went
quiet because the call could not use it right now, not because the user asked.
_Avoid_: enabled, connected, on

**Parked**:
Armed with no realtime call open. The session's tab is not the viewed tab
(issue #811) — the call holds the microphone of the client that started it
(the desktop, a browser, or a joined remote tab; ADR-0072), so an unviewed tab
must not listen at all; closing is the honest mute — or the call ended on its
own while the intent stayed armed. Either way the session keeps its *voice
recap*; returning to the tab opens a fresh call that is told the recap and
then speaks any *pending voice feedback* (ADR-0071).
Not the *Hibernated session* sense its _Avoid_ list warns about: a parked
session's process runs on; only its realtime call is closed.
_Avoid_: muted, paused, suspended, backgrounded

**Hold-to-talk**:
Live voice's microphone gate (ADR-0070): every call opens with the
renderer peer's microphone track disabled (and omp's `live_mute` phase in
step), and it opens only while the user holds `R` outside a text field or
the capsule's talk button; a release closes it after a short tail. The call
itself stays open through the agent's work. While the gate is open the call's
own playback falls silent (half-duplex, ADR-0087), so the call never hears
itself.
_Avoid_: push-to-talk (that is Dictation's hold-R gesture), mute, PTT

**Pending voice feedback**:
The text of a live-delegated turn's final answer that the voice never spoke:
the turn ended while the session was *parked*, or an open call never heard the
spoken request the answer belongs to (the orphan rule, issue #811). Order is
kept — the next resume appends every entry to the open call, oldest first, as
omp's own final-message frame, so the voice speaks it unprompted (issue #967,
ADR-0071) — and the call's first final assistant transcript proves delivery
and clears them.
_Avoid_: missed message, unread reply, backlog

**Voice recap**:
The rolling per-tab text transcript of earlier spoken turns (issue #811),
appended from the snapshot's turns at every park; a turn the call closed
mid-sentence rides marked as cut off. The resume's instructions carry it
(bounded, oldest trimmed first), and because the realtime model does not read
its instructions back, the resume also appends it to the call on the silent
commentary channel (ADR-0071) so the model knows the conversation the closed
call had.
_Avoid_: history, summary, chat log

**Live transcript history**:
The session's spoken turns persisted under
`<lineageDir>/live-transcript/<connectionId>.jsonl` (issue #817): the
renderer appends each *final* `live_transcript` frame as it arrives, keyed by
the connection UUID the composer minted at connect — the same identity the
*Voice Recording Reference* carries. The composer strip renders disk history
plus the current snapshot's turns, so the exchange survives every park,
resume, clean end, and app restart. Distinct from the *Voice recap*, which is
the capped, process-local text the resume carries to the model
— the history never feeds the voice model.
_Avoid_: call log, voice log

**Auto-title**:
The name a new session gets from omp's own renamer, dispatched over the
prompt channel: when the first substantive prompt's turn admits its user
`message_start` — the frame that proves omp holds the message — omp-ui
sends the bare `/rename`, and omp's in-process generator digests the
conversation, walks the `tiny`/`commit`/`smol` role chain, and names the
session itself while the first turn is still streaming (issue #795,
matching the TUI). The prompt's ack alone never fires the shot: omp's
digest reads the session's message history, which only holds the prompt
from that frame. The first untitled `agent_end` is the safety net and
retry rung, not the trigger: it fires the shot when the turn never
admitted a user message, and otherwise drives the bounded retry ladder
(issue #791).
A live voice request reaches omp as an agent-attributed `live-delegation`
custom message, not a user prompt, and omp's digest skips it: the renderer
that started live voice arms the shot from the spoken text and fires it at the
first assistant `message_end` carrying text or thinking — the earliest frame
whose digest has something to read — with the turn end as its safety net
(issue #803).
omp-ui keeps only the gates: a session whose record already carries a title is
latched out at prompt time — a `set_session_name` write is user-sourced, and
omp refuses every later "auto" title once a "user" one exists — and a greeting
defers rather than latching the one shot. A prompt the low-signal filter
declines defers to assistant context, not to the next human message: the
renderer that sent it spends the same `/rename` once the assistant's counted
thinking/reply words cross omp's own reading-depth bar — a greeting answered
with a greeting stays unnamed (issue #1090). Because renderers reduce the same
frames independently, every first-shot route wins one atomic claim in the
owning instance's main process before dispatching, and only the winner carries
the retry ladder — shared first-title ownership across every window, so two of
them never send the rename, from whichever route claims it first. For a session
seeded from an approved plan,
the plan titles it from the record's `planTitle`, never the seed text that
carried the plan. One shot per session: a declined generation retries at later
turn ends, then leaves the row prompt-titled until a manual path names it. The
title reaches the UI through the watcher, like every other engine-side
session-file change; the engine's settlement notice is the visible signal.
Every owned session pins `title.icons: boring` through a per-lineage config
overlay, so new generated titles and `/rename` results have neither an emoji
nor a short code (issue #1114). The pin applies on launch and resume, without
editing global or project omp configuration. Existing stored titles are not
rewritten; chrome continues to hide their legacy emoji. An already-running
process keeps its prior title formatting until relaunched.
_Avoid_: session name generation, summary, label, two-phase titling

**Re-titling**:
A user-requested second look at a session's title: the HUD title menu's Retitle item or
the palette's **Regenerate session title** runs the bare `/rename` through the
normal command row, so the command row plus its settlement notice are the
feedback. It replaces Auto-title's answer, never the user's own rename; it
needs a live session — a dead process cannot title itself, and omp-ui does not
write session files.
_Avoid_: thread renaming, title regeneration, re-summary

**Build mode**:
A session state with full working-tree write access and state-changing commands
allowed; the complement of Plan mode. Selecting Build lifts omp's plan-mode
guard in-process. It grants permission to edit but does not require every
answer to edit.
_Avoid_: plan off, normal mode, write mode

**Plan mode**:
A session state in which omp explores read-only and answers in place. The
read-only guarantee is omp's own plan-mode write guard, not omp-ui's; a plan
artifact is drafted and gated on plan review only when the user's own prompt
asks for one — the mode itself mandates no plan. omp's rpc protocol cannot
express it at all, so omp-ui drives it through an extension generated into
the lineage dir and passed as `-e` at spawn (ADR-0007, ADR-0013). Switching
between Build and Plan happens in-process; it never respawns the session.
_Avoid_: planning mode, plan-first

**Default agent mode**:
The app preference that chooses whether a new native session starts in Plan or
Build. It does not change live or resumed sessions and does not apply to terminal
tabs. The default appears first in every mode selector and stays visually quiet;
the alternate receives the stronger selection accent and is the only mode named
in the Session HUD when active. It never controls plan implementation: every
execution context of an approved plan begins in Build (issue #165).
_Avoid_: default session mode, startup plan mode

**Default compaction method**:
The Settings → General preference that chooses the first compaction method omp
attempts for a fresh native session. The installed omp binary supplies the
available methods. Null defers entirely to omp. A fresh native session captures
the preference on its owned-session record and reuses it on later resumes;
terminal-origin sessions never capture or apply it. The per-lineage overlay
keeps omp's effective configured fallback order after the selected method.

**Plan review**:
The gate between drafting and implementing, rendered as a non-modal panel
docked in the session's tab so it never locks the rest of the app. The agent
submits by writing its plan's slug to `xd://propose`, which blocks it until the
user answers execute or refine. Execute lands a single verdict and the renderer
dispatches the implementation into a chosen context — the same session, the
same session after compacting its context, a freshly spawned session seeded
with the plan, or a freshly spawned worktree session seeded with the plan and
running in a dedicated checkout on its own branch — as a normal prompt.
Implementation always begins in Build mode,
whatever the Default agent mode says (issue #165). Refine sends the agent back
to revise the draft, optionally carrying the user's revision notes (text +
images). Abandoning the pane — "not now" or the pane's close button — is the
third, non-answering verdict: `deferPlanReview` dismisses it without resolving
the gate, so the agent stays paused on its proposal and the plan stays pending
in the rail's proposed plans pane until the user returns. Defer encodes
"ignore for the time being"; refine is the only verdict that revises
immediately. Both keep the working tree read-only. Declining is the fourth
outcome (issue #1012): answering the gate with *dismiss* settles the plan
without an implementation or a revision and ends the agent's turn — unlike
defer it resolves the gate, and plan mode stays armed with the tree read-only.
*Council review* is a refine with a follow-up (issue #1156). When this
session's running process can launch a council (Settings → Council on, at
least one member, bridge loaded), the review offers it. The gate is answered
with refine and the planner is steered to call `omp-ui_council` with the
plan's path. Members review the plan read-only; the planner revises it when
they report blockers or major findings, carries any change notes the user
wrote, and proposes it again either way.
The pending plan gate itself is owned by the main process —
the proposal frame is recorded as the session's `pendingPlan` on its summary,
and a verdict as `planSettle` (issue #215) — so a renderer that joins late (a
remote client) hydrates the review from the record and settles a verdict
another client already made; the gate never outlives the session process.
An HTML gate carries the `sourceHash` main's preflight validated: answering
execute re-checks the artifact's bytes before anything dispatches, and a
gate whose artifact changed settles as `invalidated` — not a user verdict,
no implementation, no advisor fold (issue #312 follow-up).
Because the advisor reviews a turn only after it ends, the
plan turn's review can outlive the gate — so on execute, a session with a
configured advisor answers the verdict first, waits (bounded) for that review
to land, then folds its concerns into the implementation prompt in every
context; refine stays immediate because the planner revises in situ, where the
advisor's notes already land. The fold is a per-review switch, default on.
Voice joins the gate without owning it: with the session's live voice call
armed, a new gate reconnects the call and hands it the complete readable plan
as silent context once the call starts — never truncated, never in the
reconnect instructions, which the realtime model does not read (issue #1001)
— and asks for one spoken overview per gate (issue #818). The overview marker records that a
briefing was *requested*, not that speech was proven. "Explain this plan"
requests a briefing explicitly; when voice is off the action reads "Start
live voice and explain". Verdicts stay human-only: no utterance executes,
refines, or defers. On execute, voice follows the implementation to the
viewed destination session — the source's call is stopped and acknowledged
before the destination starts.
_Avoid_: plan approval dialog, confirmation, plan prompt

**Plan preflight**:
The main-process validation an HTML plan must pass before a plan review can
exist at all (issue #312 follow-up, ADR-0022 amended): the proposal's
`select` request is claimed at the session's frame edge — before observers,
clients, notifications, or the pending-plan record — the artifact is read
through the confined plan reader, and the same parser, transforms, and real
layout probe every surface uses runs in a hidden, script-less Chromium
verifier. A passed proposal is delivered once with a main-authored
`sourceHash`; a failed or unavailable one answers the agent directly with
bounded, source-located diagnostics as the proposal tool result, so the
agent repairs the reported ranges of the existing artifact instead of the
user discovering a broken document in review. `unavailable` is honest: an
inconclusive verification never presents a plan, and never claims one is
fine. Application failures say "omp-ui could not verify" and stop — they
must never send the agent to rewrite valid source.
_Avoid_: plan lint, plan validation prompt, renderer check

**Review from transcript** in Session card → Plans is an explicit
exact-source adoption path (issue #1158). A picker reads original entries on
the current branch, including pre-compaction ancestors, and selects one user
or successfully completed assistant text part and a whole-document or complete
HTML-fence range. It does not use render-item identity, prepared DOM, joined
parts, or Markdown-normalized text. The owning extension verifies the source,
session, branch, hashes, idle state, and confined artifact directory, then
creates a fresh canonical HTML file and provenance sidecar without a model turn.
That ordinary editable file must pass the same preflight and acknowledged
Execute hash check; import is never approval. The live process retains a
correlated receipt, including failed diagnostics and saved-copy review, across
picker close, renderer reload, and remote reattachment. Process restart clears
the receipt, not successful proposed-plan records or their canonical files.

**Approval card**:
The transcript card that answers one of omp's tool-approval prompts — an
`extension_ui_request` whose title begins `Allow tool: ` and whose options are
Approve and Deny or, on omp ≥ 18.11.3, Approve / `Approve <subject> for this
session` / Deny (issue #681, ADR-0038 amended for issue #883). The frame
router splits it out of the generic extension dialog queue so the card renders
its tool name, origin, policy reason, and argument details directly; the main
process keeps counting the frame as an ordinary blocking dialog, so
awaiting-answer, the stall guard, and remote hydration behave unchanged.
Answering sends the chosen option label verbatim — `"Approve"`, `"Deny"`, or,
on the three-option shape, the frame's own session label: omp's runner maps
the answered label to once, deny, or a session-wide allowance that lands only
when the reply equals its composed label exactly. Closing the card or
pressing Escape answers Deny: a dropped dialog is a refusal, never a silent
approval. Under Ask and remember (`always-ask-cached`, omp ≥ 18.12.3, issue
#950) the frame can also carry grant pairs — `Approve Directory: <dir>` /
`Always Approve Directory: <dir>` and `Approve <target>` /
`Always Approve <target>` — ahead of `Approve Once`. The card shows those
grant choices above Allow once; an "in every session" switch flips each
button between omp's label and its always-label, and the reply echoes the
frame's chosen label verbatim (ADR-0038 amended for issue #950). On omp ≥
18.13.1 a prompt whose reason is `Restricted folder: <path>` names that folder
and notes that it asks in every approval mode; omp offers no session choice
for it (issue #951). An unattended **Routine run** hides the session-wide
choice and instead offers **Always deny** and **Always allow** alongside Deny
and Allow once — answering the held prompt immediately and updating the stored
Routine's `toolPolicy` for future fires without altering the live run's
fire-time snapshot — and nobody answering is not denial: the run waits until
someone answers, and after 24 hours omp-ui answers Deny for it (ADR-0100).
_Avoid_: approval dialog, permission prompt, tool gate card

**Approval mode**:
A session's pinned omp `tools.approvalMode` tier — `always-ask` (every tool
waits), `always-ask-cached` (Ask and remember: every tool waits, and the
approval card can record a Remembered approval; omp ≥ 18.12.3), `write`
(mutating tools wait), `yolo` (nothing waits except a restricted folder) — or
*inherit*,
meaning no pin and omp resolves its own global/project config (where an
absent key means yolo). omp binds the mode at process start, so the pin rides
a `--config` overlay written at spawn and changing it relaunches the session
(ADR-0005 rail, ADR-0038). The mode governs the session's own tool loop only:
subagents run under the user's `tools.approval` policy regardless, and a
terminal session's prompts appear in its own embedded TUI, never as an
approval card. Defaults live in omp's own config (ADR-0025), never in a
second store. Not a **Tool policy**: that is a Routine's per-tool
allow-and-deny set, this is one session's tier; a Routine run's mode is pinned
`always-ask` and cannot be changed.
_Avoid_: permission mode, tool policy setting, auto-approve flag

**Remembered approval**:
A file or folder grant that Ask and remember records, from the approval card,
for one session or for every session; omp keeps it in its own
`approval-cache.db`, and a later matching tool call runs without asking. omp-ui
stores none of it. `/forget-approvals` clears them, sent from Settings → omp →
Tool approval or typed in the composer.
_Avoid_: cached permission, allowlist entry, saved grant

**Restricted folder**:
A folder listed in omp's global `tools.restrictedFolders` (omp ≥ 18.13.1).
Every read, write, edit, search, or command touching it or anything under it
asks through the Approval card in every approval mode, `yolo` included; no
session approval or remembered grant covers it, and a `deny` policy still
denies. Edited on the omp settings page, Global layer only (issue #951).
_Avoid_: protected folder, blocked folder, sandboxed folder

**Computer control policy**:
The `computer.control` entry of omp's `tools.approval` record (omp ≥ 18.14.0):
`allow` or `deny` answers the computer tool's foreground-control requests
without prompting; absent, omp asks, and a session with no one to answer gets
no control. It grants no computer access — `computer.enabled` does. Edited on
Settings → omp → Computer control, Global layer only (issue #976).
_Avoid_: computer permission, desktop access setting, computer-use toggle

**Magic keyword**:
One of omp's five prose keywords — `ultrathink`, `chillax`, `orchestrate`,
`workflowz`, `jevify` — which, submitted as standalone prose, make omp append a
hidden system notice steering the turn (and, for `ultrathink` under
auto-thinking, resolve the turn to the model's highest thinking level; for
`chillax`, drop it to the model's lowest effort on models with per-message
effort, even mid-turn). Draft keyword paint
previews omp's matcher, settings, and required tools (`orchestrate`: `task`;
`workflowz`: `task`+`eval`; `jevify`: `eval`; `ultrathink` and `chillax`:
none); unknown capabilities allow all
keywords in that preview. The running composer's border instead reflects the
keywords omp actually activated for the input it consumed, persisting through
model and tool work until another input is consumed or execution ends. Inputs
consumed together share their combined keyword gradient; ordinary input uses
the copper indicator. Editing the next draft or accepting a queued input does
not change the running border. The plan review stages `ultrathink`,
`orchestrate`, and `workflowz` as switches that lead
the implementation prompt in omp's notice order, and disables any the
`magicKeywords.*` settings switch off. Prompts omp-ui builds for the user —
plan seeds, advisor notes, branch names, file blocks, one-shots — never arm
a keyword from text the user did not type.
_Avoid_: reserved word, hotword, slash command

**Slash palette**:
The inline list above the composer that completes a slash-command draft, in
two stages. While the command word is being typed it fuzzy-searches the
roster omp advertises plus omp-ui's own entries, nesting each command's
subcommands under it. Once whitespace follows the word, the word is resolved
exactly and only that command's subcommands are offered, matched by name
against everything typed after the word; with nothing to offer — no such
command, no subcommands, or an argument no name matches — the palette hides
and Enter runs the line as written. Tab and Enter accept the selected row: a
row that needs an argument completes the line, any other runs it. Escape
dismisses the palette for that exact draft only.
_Avoid_: autocomplete dropdown, command menu, suggestions

**Ghost completion**:
omp's word engine suggesting the rest of the prose word ending the native
composer's draft or its command argument, painted dim after the caret. Tab
takes it with a provisional space, → without; typing past it is reported
to omp as a rejection so the engine adapts. Native transcript only —
terminal tabs show omp's own.
_Avoid_: autocomplete, inline AI completion, suggestion chip

**Plan format**:
How the agent is asked to author a plan for review, set once in Settings →
General and carried when Plan mode is selected: `html` (default) or `md`. Under
`html` the agent writes exactly one file, `local://<slug>-plan.html` — a
self-contained document (inline CSS, no external resources, no scripts) that
the plan review renders in a `sandbox=""` iframe. The review paints the
document's canvas and ink from the active theme, discarding plan-authored
page and element colours (ADR-0014, amended by #384). That file is the plan: it is
what the propose gate resolves, what gets pinned as the session's reference,
and what the implementer executes. There is no markdown companion and nothing
is authored twice. omp's own slug→file resolution is markdown-only, but omp-ui
never reaches it under `html`: `xd://propose` dispatches straight to the
extension's proposal handler, which resolves the html artifact itself
(ADR-0014). A session that cannot carry the hidden format instruction, or that
exposes no artifacts dir, degrades to `md` with one warning; an agent that
writes markdown anyway is still reviewed, through omp's resolver.
_Avoid_: plan rendition, plan theme, plan template, rich plan, plan export

**Advisor reply**:
The follow-up prompt omp-ui dispatches into a live rpc-ui session when advisor
findings land in its transcript while the session is idle, so a review that
arrived after the turn closed is answered instead of sitting unread. Findings
are batched over a short settle window and folded into one prompt through the
same collector the plan-execute fold uses (ADR-0012). Consecutive replies are
capped, and reaching the cap posts a `notice` in the transcript saying a prompt
re-arms it; any non-reply prompt resets the count. The fold is a per-session
switch in the composer's advisor control, default on. Terminal tabs are
excluded — a PTY carries no prompt channel to inject into.
_Avoid_: advisor loop, auto-prompt, advisor echo

**Stall auto-continue**:
The follow-up prompt omp-ui dispatches into a live rpc-ui session when its
turn ends with a stall-classified stream error (stopReason "error" plus the
timeout errorId bit or the provider's stall message), or when omp-ui's own
stream-stall watchdog aborted the turn (its tagged abort notice), so a
session whose model stream died resumes instead of sitting idle. Bounded:
two consecutive auto-continues per session, after which a warn notice pauses
it until any user prompt re-arms the count. App-level switch (Settings →
General), default on; terminal tabs are excluded — a PTY carries no prompt
channel. The stall diagnostic notice (issue #100) posts at the error turn-end
whether or not the continue fires (ADR-0019).
_Avoid_: auto-resume, session revive, stream retry

**Desktop notification**:
The OS notification the main process posts (Electron `Notification`) when an
owned native session reaches an attention state while the user is not looking
at that tab in the desktop window — the window is unfocused, or it is focused
but showing a different tab (issue #271): a turn finished, a plan review is
pending, or stall auto-continue paused at its cap. One per tab, replaced
rather than stacked; the post is delayed 3 s and re-gated at fire time so a
turn that auto-resumes never blinks. A remote renderer's viewed tab never
suppresses or acknowledges the banner — it is a different screen. Clicking
focuses the window and resurfaces the session through the ordinary openSession
path. A Settings → General switch, default on. Terminal sessions are never
announced — main has no turn signal in a PTY — and remote browser clients
receive none; their story is web push and stays a separate feature.
_Avoid_: toast, system alert, reminder, popup

**Parked message**:
A queued item omp still holds while the live session is idle. omp's
`queuedMessageCount` counts all displayable queued work — user follow-ups and
steers, but also advisor cards, agent-authored custom entries, and deferred
messages — and queued follow-ups only drain at a clean turn end: after a user
interrupt they park until an explicit new prompt. The composer therefore labels
the count `parked: N` whenever the agent is not running, since nothing drains
while idle (issue #181). A parked follow-up can be *promoted* from the queue
chip, which moves it into steering and, since the session is idle, starts a
turn (issue #714). A parked or steering message can also be *restored* to the
draft — en masse by Escape or the stop control while a turn runs, or one row at
a time by the queue chip's edit action (issue #776). omp reports the count only
through get_state, so omp-ui re-reads it whenever a `queue_update` list falls
below it; withdrawing the last parked row clears the chip at once (issue #1003).
_Avoid_: stuck queue, ghost message

**Held prompt**:
A prompt omp-ui keeps for a native session until its provider's usage window
resets, then sends through the normal prompt path (issue #986, ADR-0074). The
composer offers **send at reset (Tue 14:05)** beside Send while the limits
bridge reports an exhausted window, or the last turn failed on omp's
usage-limit class with the binding window still ahead. The owning host's main
process keeps it on the session record (`heldPrompt`, so it survives a
restart and a remote session's prompt waits on its host), shows it as a card
at the transcript's tail with **cancel** (back into the draft) and **send
now**, and sends it at the reset plus a minute — resuming a session that is
not running. omp never sees it until then; it is not a Parked message.
_Avoid_: scheduled prompt (that is the **Scheduled prompt**, a clock schedule), queued prompt, deferred message

**Scheduled prompt**:
A prompt the owning host sends into a native session at a wall-clock time,
once or on a recurring schedule (daily, weekdays, weekly, or a five-field
cron expression read in the time zone of the client that set it; issue #987,
ADR-0081). Set from **Schedule…** in the Session HUD title menu or the
command palette; the record carries it (`scheduledPrompt`), the sidebar row
shows a clock and the next run, and a **Scheduled** card at the transcript's
tail offers edit, remove, and run now. Each fire goes through the normal
prompt path in Build, resuming a session that is not running; a run still in
progress skips the fire with a notice, and fires missed while omp-ui was
closed run once with a notice. A snoozed session returns to the main list
when its run starts. Text only; one schedule per session. Not a **Routine**: a
routine starts a fresh **Routine run** with its own instructions, model, and
tool policy at each fire.
_Avoid_: cron job, timer, recurring task, held prompt (that waits for a usage reset)

**Webhook**:
An authenticated HTTP endpoint, `POST /webhooks/<id>` on the remote-access
listener, that starts one fresh native session when an outside sender posts to
it (issue #997, ADR-0075). Off by default behind **Settings → Webhooks →
Accept webhooks**; each webhook names a project (on this computer or a joined
remote instance), a prompt template, a mode, a workspace, a per-webhook secret
checked as a GitHub HMAC signature or a bearer token, and an optional hourly
limit. The request body joins the prompt after the template as a fenced block
labelled untrusted. The session is a Fleet dispatch whose requester kind is
`webhook`, so it never gets the session scheduling, project, or Fleet host tools. Every delivery to a known webhook
lands in **Recent deliveries** with its outcome. The remote credential never
authenticates a delivery, and a webhook secret never opens the app.
_Avoid_: hook, trigger, inbound integration

**MCP endpoint**:
omp-ui's own MCP server, `/mcp` on the remote-access listener, through which an
outside app or agent (Claude Desktop, a chat bot, a script) lists machines,
projects, and sessions, starts a session with a prompt (optionally choosing
its model), reads a session's status and latest reply (optionally waiting for
it), and sends to, stops, settles, or finishes a session it started (issue
#996, ADR-0080; #1162–#1166). Off by default behind **Settings → Remote access → MCP endpoint →
Accept MCP clients**. Each **MCP client** has its own bearer token (shown
once, stored only as a hash) and a scope — Read only, Dispatch, or Send —
mirroring the Fleet access rungs. A session it starts is a Fleet dispatch
whose requester kind is `mcp`: Plan mode by default, never the session scheduling, project, or Fleet host tools.
Every call lands in **Recent MCP calls**. The remote credential never opens
it, and a client token never opens the app. Not the **MCP manager**, which
lists the MCP servers omp itself connects to.
_Avoid_: MCP server (ambiguous with omp's own), API, integration token

**Persistent agent**:
A named identity whose **Home host** owns its private knowledge, conversations,
explicit grants, budget and commitments. Identified by host and agent UUIDs,
not by name, Project or live session. Observe allows approved reads and
private organization. Act can also perform individually granted operations.
A **primary** agent selects the initial Briefing, never changes authority.
A session's model may stage an agent create **proposal** that prefills the
New agent form; only the human's Create writes the identity.
_Avoid_: Chat, Private session, always-running session, unrestricted assistant

**Home host**:
The Desktop or Host Lite installation that records and advances a persistent
agent’s work. Disconnecting a client doesn’t stop the owner; turning the feature
off there stops work and retains records. **Home** is the agent’s continuing
operator thread. A **topic** is a separate scoped conversation. Neither requires
keeping a native session alive. A **worker** receives only the delegated task and
a separately authorized checkout, never the operator’s general Fleet authority.

**Commitment**:
An accepted responsibility owned by a persistent agent. A suggestion isn’t one
until accepted. Its schedule, if any, is an agent-owned row, not an independent
Routine. Deleting the originating session doesn’t withdraw a commitment.
An **agent decision** is a durable, expiring request for one exact effect. It can
appear in the Attention stack, but viewing it neither answers nor dismisses it.
The **Work queue** collects these records; **Briefing** starts with the primary;
**Team** is the roster and each agent’s home, topics, activity and settings.

**Routine**:
A host-local definition of background work on a clock: instructions, a
schedule (the same daily, weekdays, weekly, or five-field cron shape a
**Scheduled prompt** uses, plus `@yearly`/`@monthly`/`@weekly`/`@daily`/`@hourly`),
a destination, a model and thinking level, a **Tool policy**, and optional
pre and post **run hooks** (host-authored shell commands that bracket each
**Routine run** outside the tool policy, #1283), which
together start one fresh **Routine run** at each fire. It lives in the
**Routines** view — a full-pane view opened from the sidebar footer, gated
behind **Settings → Routines** on desktop (or `omp-ui-lite routines enable` /
`OMP_UI_LITE_ROUTINES=1` on Host Lite, #1368), opt-in and off by default on
every host — never on a session record. Each host owns and runs its
own routines independently (never copied or coordinated across hosts), and the
**Routines** view's top-bar host dropdown (`Routines on [host ▾]`) lets you
view, edit, toggle, dry-run, test hooks, delete, and **Run now** on this
computer or any joined remote instance (#1306). While no host has the gate on,
nothing shows anywhere in the shell. **Run now** fires once immediately;
**Dry run** resolves the destination and effective **Tool policy** without
starting a session. Missed fires fold into one late fire with a notice, never a
burst (issue #1244, ADR-0100).
_Avoid_: assistant (the transcript role; this feature is Routines), automation,
bot, cron job, timer, recurring task, scheduled prompt (that sends into one
session it resumes)

**Routine run**:
The **Owned session** subtype one fire of a **Routine** starts: a fresh
background native session at the routine's destination, prompted with its
instructions and held to its **Tool policy**, started as a Fleet dispatch
whose requester kind is `routine` — never session scheduling, project, or Fleet host tools (the ADR-0075 rule) — so
its Session HUD reads "Started by the routine {name}". It lists nowhere in the
sidebar while it needs nothing from a human; while an **Approval card** or
another answer holds it, it surfaces in the **Attention stack** and the footer
button's count chip. One routine run spans several omp **Run**s: each answered
card resumes it into a new one. 60 s after its terminal Run — with its post-run
hook, when configured, running between the outcome being decided and that grace
being armed (#1283) — the run **Settle**s itself (deferring while any client
views the tab), and its history lives in the Routines view's run history rather
than the coding sidebar; resuming a settled Routine run to inspect it re-arms
the 60 s self-Settle once unviewed (#1305). Runs idle past 30 days are pruned.
Every routine run is a **Private session**.
_Avoid_: run (the omp agent run), firing, execution, job (omp's Background job)

**Scheduled refresh**:
A **Routine** whose fires are bound (human-only, in the RoutineEditor) to one
kept managed **Artifact**'s dataset set: each fire first fails or prepares an
Artifact refresh request against its own session and sends it as the run's
first prompt through the ordinary ADR-0092 grammar, so the agent repeats the
recorded Refresh recipes and stages a capture. The capture is always staged;
only a per-routine default-off `autoApply` opt-in lets the host apply it, and
only while every acceptance fence still matches. A fire whose artifact or
dataset selection no longer resolves fails with *Artifact or datasets
unavailable* (issue #1303, ADR-0101).
_Avoid_: auto-refresh job, background refresh, artifact automation

**Tool policy**:
A **Routine**'s standing per-tool decision about what its **Routine run** may
do unattended: allowed tools run without asking, denied tools are refused, and
everything else — including any tool added to a server after the policy was
last saved, flagged *Added later · not allowed* — waits on an **Approval card**
rather than running or being denied outright. It is authored as a checklist
over the built-in tools and each MCP server's tools, and compiled into the
run's per-lineage `--config` overlay (the ADR-0038 rail) as omp
`tools.approval` entries beside a pinned `always-ask` mode. Not an **Approval
mode** (one session's tier), not a **Remembered approval** (omp's own grant
cache).
_Avoid_: allow list (the checklist UI, not the policy), permission profile,
ACL, whitelist

**Proposed plans page**:
The **Session card** page that lists every plan the focus
session has proposed — the live pending plan first, with review / request
changes / dismiss / not now actions, then interrupted plans with re-present /
dismiss, then settled plans dimmed by verdict. The list is main-process owned
and persisted on the owned session record (ADR-0033), so it survives an app
restart; the gate behind a pending plan does not. The live pending plan is one
per session and is the same object the plan review shows: clicking it or the
review action restores the review in that tab, request changes answers
`refinePlan` without notes, and not now calls `deferPlanReview`. The two
dismisses differ: on the live plan it *declines* the gate with the dismiss
verdict (issue #1012); on an interrupted plan it is `plan:dismiss`, which
stops tracking it. Only the focused tab's review renders; a background
session's pending plan surfaces here (its sidebar row reads "answer needed")
instead of stacking review on review.
_Avoid_: plan inbox, plan queue, plan history

**Interrupted plan**:
A proposed plan still awaiting a verdict whose plan review gate ended with its
session process — an app restart, a crash, or a relaunch — so no agent is
blocked on it (ADR-0033). The proposed plans page offers re-present, which
raises a real plan review for the same file through the plan extension without
an agent turn (preflight runs again on the file's current bytes, and the
session enters Plan mode first if it left it), and dismiss, which stops
tracking it; the file stays on disk. It never blocks the session, raises no
notification, and does not make the sidebar row read "answer needed".
_Avoid_: orphaned plan, stale plan, lost plan, abandoned plan

**Branch scope**:
The Diff pane's view of every working-tree change on the focus session's
project git branch: the tracked diff plus new untracked files read as creates.
Its sibling is the Turn scope, the agent's own edits. It is a repo view, not a
session view: the pane asks the main process (`core/branch-diff.ts`, the
git-only `getBranchDiff` channel) and renders the parsed result, so "all changes
on the current branch" is what the user reads regardless of which session
produced them. The **Session card**'s Changes row totals the same comparison.
For a worktree session the pane diffs the working tree against
`merge-base(base, HEAD)` — the branch's cut point — so committed session work
stays visible instead of vanishing at the first commit; a "since <base>" chip
marks that reading. Sessions without a recorded base diff against the repo's
default branch — again `merge-base(default, HEAD)`, the chip naming it — when
the checkout sits on a different named branch. On the default branch itself,
or when no default resolves, the pane diffs against the branch's upstream
(`merge-base(upstream, HEAD)`, the chip reading "since origin/main"), so
unpushed commits stay visible. Committed work in a plain checkout therefore
never vanishes at the first commit. The plain `git diff HEAD` reading remains
for a detached HEAD and for a branch with neither a different default nor a
resolvable upstream.
_Avoid_: branch diff pane, per-session diff log, file edit history

**Worktree session**:
A session whose omp process runs in a dedicated git worktree of its project —
a separate checkout on its own branch, minted at spawn under omp-ui's app-data
worktrees root, sharing the repo's object store. While the session still sits
at its empty-transcript hero, the cut is offered directly: the composer's
branch chip worktree section, whose create button mints the checkout on
demand, or the first prompt does. `projectCwd` still names the
project (the row's project label, parameter memory); the worktree is the
session's effective working tree, so the Diff pane, branch chip,
@-picker, console shell and MCP manager all read it. omp resolves
project-scope config from its cwd, so the checkout carries a `.omp` symlink
to the project's own directory (issue #325) — one source of truth, no copy to
drift. The record also carries what the
branch was cut from (`base`: the picked ref, or the project checkout's
branch at creation (its HEAD commit when detached)), which the branch diff
pane and the HUD's worktree chip read; records from before this field show
plain HEAD diffs. Finishing goes through one **Finish worktree dialog**: the
HUD's worktree chip and the composer's branch chip (first row of its menu
while a worktree session is focused) open it; the delete confirmation pairs
with it from its own side, offering the merge into the resolved base first,
before deleting. The dialog carries three independent decisions (issues
#385–#389): where the work goes — the branch resolved from the recorded
base by default, any local branch, or a new branch cut from a chosen start
point; how it lands — one merge commit, whose message records the folded
commits' subjects and the issues they close, or the branch kept, optionally
renamed; and whether the session returns to the project checkout or stays
in its worktree. It previews the merge with `git merge-tree`, reads the
destination's own working tree when that holds it — uncommitted files there
that the merge would overwrite or collide with (renamed paths included) block
the merge until they are committed or stashed in the project checkout, while
dirty work the branch never touches never blocks; an unreadable tree says so
as unknown rather than certifying the merge clean (issue #1050) — runs merges
into a destination checked out nowhere in a scratch worktree under the
worktrees root, and offers to sync predicted conflicts into the worktree
for its owning session to resolve. Scratch conflicts are aborted. A stopped
merge in the project checkout instead offers **Resolve with agent**, including
when Finish is reopened: the original live native session receives the task
in Build mode, explicitly targeting the project checkout rather than its
worktree. Terminal, dormant, or exited sessions explicitly offer a fresh
native resolution session there (issue #727). Resolution verifies and completes
only that existing merge; it never publishes, returns, or removes the worktree.
A checkout with uncommitted
changes cannot be returned — main enforces it, and the delete dialog is the
one surface that offers the loss explicitly. Returning **releases the
worktree**: the record, its transcript, its tab and its lineage survive back
at the project checkout; the checkout is removed, and the branch is deleted
only once omp-ui has verified it fully merged into a candidate destination
— a kept branch is not deleted, an unmerged one is kept; returning switches
the project checkout onto a destination it does not already hold (issue #431).
Deleting the session removes the checkout; an unmerged branch and its commits
survive in the repo, while a branch already in its destination is deleted too.
Resume, restart and mode switches keep the worktree — it lives on the session
record. A
record's checkout may be shared — forking a worktree session, and a plan
handoff from a worktree planning session (issue #316), give the new record
the same `path`/`branch`/`base`, and the last record deleted removes the
checkout.
The composer's branch chip also resolves the git state it shows: a checkout
diverged from its upstream or stopped on merge conflicts offers a
resolve-with-an-agent row that spawns a session in that checkout seeded with
the resolution playbook (issue #675); the row's click is consent, and push is
never implied.
_Avoid_: sandbox session, isolated session, branch session, close the
worktree, merge & close, merge & return as the sole exit

**Finish worktree**:
The single dialog that settles a worktree session's destination, outcome
and session — where the work goes, whether it lands as a merge commit or a
kept branch, and whether the session returns to the project checkout or
stays in its worktree. Finish settles local state only in the git sense —
publishing or pushing the destination is a separate explicit step. In the
session sense a merged finish does settle: a run whose outcome is a landed
merge (already-merged included) reaps the session's process and its row moves
to Settled, regardless of the idle-hibernation setting; a keep finish leaves
the session live (#924). The session that dispatched a worktree session can
run the already-merged settle itself with `omp-ui_session_finish` (an MCP client
does the same for a session it started with `finish_session`): it
settles the session and releases its worktree only when the work is
already in its base (#978), or in the branch the finisher declares in
`landedOn` when it landed elsewhere — a declaration the owner verifies,
never trusts (#1013). A checkout already removed out-of-band still settles,
reported as gone, because containment proves the work is safe even without
the directory (#1014). It never merges or pushes.
The dialog also lists the **discarded changes** omp's git guard saved in the
worktree (omp 18.14+: in a linked worktree the guard lets discarding git
commands run after saving tracked changes on `refs/omp/discarded`), and
re-applies one with `git stash apply --index` on request (#973). Untracked
files are never saved.
An existing project-checkout merge remains actionable regardless of the chosen
future destination or outcome. Agent resolution preserves the original native
context when usable, discloses the fresh fallback otherwise, and leaves Finish
and worktree return as later user decisions; busy sessions and pending human
answers block the handoff rather than silently replacing its context (#727).
_Avoid_: closing the worktree, merge & close

**Publish**:
The first push of a local branch — `git push -u` creates the branch on the
remote and binds its upstream. The chip says *publish* for that first push and
*push* for every later one; both are explicit user actions, never part of
merge-back (issue #414).
_Avoid_: release (worktrees are released, branches published), upload, share

**MCP manager**:
The capabilities viewer's MCP tab listing every MCP server omp resolves
for one scope — a session's own working tree (from its Session HUD, the
command palette, the /mcp command, or Settings → omp; a worktree session's
checkout, else its project root) or global (user-level sources only) —
with toggles that run omp's own
enable/disable write algorithm in core. Toggles take effect on the next
session spawn; while opened from a live tab the viewer also offers `/mcp
reload`, which rebinds that session's MCP tools in place; http/sse rows in a
live native tab hand http/sse reauth to omp's own TUI. The DTO is redacted at
the core boundary (issue #17, #36, #220, #325, #327).
_Avoid_: MCP settings page, integrations panel, server browser

**Capability catalog**:
What the scope views of the capabilities viewer and project settings show for
Skills and Tools: config truth — `SKILL.md` roots and the settings layers
resolved at one **scope** (global, i.e. the user's omp config; or project,
i.e. one registered project's `.omp/config.yml` beside the global layer),
labeled "what omp *can* load". Scope is also the routing rule for writes:
a global switch flips the global layer through `omp config set`; a project
switch edits that project's config file in place; a switch never crosses
scopes (issue #383, ADR-0025). It is not what any session loaded — that is
the roster — and omp's embedded curated skills are not enumerable from it.
_Avoid_: machine-wide roster, skill list, tool browser

**Capabilities viewer**:
The modal with three tabs — MCP servers, Skills, and Tools — opened from the
Session HUD, the command palette, Settings → omp, or /mcp. Its MCP tab is the
MCP manager, contract unchanged; Skills and Tools have two sources that never
imitate each other: with a pinned live native session they are that session's
**roster** — the skills it loaded and every tool it registered, delivered by
a generated `-e` extension (ADR-0008), never by a parse or a prompt — and
without a pin (the HUD title menu and palette now always open it unpinned, at
global scope) they are the **capability catalog** for that scope. In the
pinned view the Tools tab can also change one registered tool's enabled
membership in that live session at runtime — session-local, never a config
write, never a restart, and confirmed only by the snapshot omp publishes.
Scope and session are captured at open and never retargeted by focus, and
the roster describes the main session even while a subagent view is shown.
It is a viewer, not a package manager, and not a session card page. A
catalog row states which layer its switch flips. The roster's coverage is
runtime-only: skill files the session never loaded, and tools registered
only by other sessions, are not represented, while a loaded skill hidden
from the model stays listed and marked. A registered tool is listed
even when not enabled, with its access facts (model-direct, `xd://`, the eval
bridge); enabled is omp's enablement state, not a permission grant — plan
mode and approvals still gate use, and changing membership can legitimately
re-partition those facts, which the viewer then reports as omp confirmed them.
The switch cannot disable `write` while plan mode is on: entering the mode
borrows `write` only when it was off, and exiting returns exactly that
borrowed addition, so every other choice made during plan mode survives.
_Avoid_: capabilities panel, plugin manager, tool browser

**Project settings**:
The modal the "Project settings…" row of a project page in the **Project
quick-open** opens: one dialog for the project with
nine sections behind a tab strip — one visible at a time, the active tab
dialog-local and resetting to MCP servers on each open (issue #564) — the
project's MCP servers (the same resolved list,
per-server toggles, per-source provenance, and per-file errors the MCP manager
renders, project-scoped with no pinned tab), the project's **capability
catalogs** for Skills and Tools (issue #383: the same panels the global viewer
uses, scoped to this project, their switches writing `.omp/config.yml` in
place), and the project's default-model pins (main-model and advisor-model
with their pickers and Clear actions), the project's **Knowledge home**, and
its **Project icon**.
Toggles write through core's mcp-config and capability modules; pins through
setProjectDefaultModel / setProjectDefaultAdvisorModel; all take effect on
the next session spawn. Session-scoped control keeps the capabilities
viewer's pinned tab: the palette's "Capabilities for this session", /mcp,
and Settings → omp; the Capabilities item in the Session HUD's title menu
itself opens the global catalog, badge and all.
_Avoid_: project preferences, per-project settings page, project options

**Project icon**:
The image a **Project**'s monogram box shows in place of its initials, ringed
in the project's identity colour. By default it is detected: the first
favicon or app icon found at the common locations in the project checkout,
read when the project is added and again at every launch. Project settings →
Icon can replace it with a picked image or switch it to initials; either is a
standing choice detection never overwrites. A remote project's icon is read
and stored by the instance that owns it.
_Avoid_: avatar, logo, favicon (the favicon is one source, not the term)

**Memory settings**:
The Settings → Memory surface configures omp's memory backend and recall
behavior and summarizes resolved bank locations for the focused project. It is
the only memory surface omp-ui has: there is no memory browse or edit surface
at all, only that resolved-bank summary. The session card deliberately
exposes no Memory page while omp has no narrow, typed runtime surface for the
memories injected into a session; omp-ui neither substitutes the project/global
bank view nor parses the full system prompt. The browse and edit channels were
removed in #330, leaving `memory:overview` as the sole memory channel.
_Avoid_: memory manager, knowledge base, memory browser tab

**HTML artifact**:
A self-contained interactive document (a chart, sortable table, small
simulator) the agent shows inline in the native transcript by calling the
`omp-ui_render_html` host tool. It renders flush in the transcript with no
chrome of its own, at its own measured content height: an injected guest
script reports that measurement through a reserved `#omph<px>` document
fragment, and the agent's requested height is only the initial hint and the
static fallback. A completed artifact shows directly after its run's final
reply rather than at its call position; until that reply exists, a one-line
note holds its place. Its title names it to assistive tech rather than appearing
on screen. The document is the tool call's own arguments, so it re-renders
from the transcript on reload and for joined viewers. On the desktop it runs
in a sandboxed `<webview>` guest that has no network; with scripts off, and
in browser clients, it shows static at the requested height. Separate from an
HTML plan, whose frames never run scripts.
_Avoid_: widget, embed, HTML plan (for this surface)

**Kept artifact**:
A completed **HTML artifact** explicitly retained by the human, together with
its accepted code and structured working data, independently of its source
**Session** and **Project**. Keep never rewrites the source transcript.
_Avoid_: artifact session, app, widget, saved session

**Artifacts**:
The main-pane library of **Kept artifacts** belonging to this app instance.
Project and Chat labels record origin, not ownership or deletion boundaries.
_Avoid_: artifacts tab, project artifact store, app builder

**Managed artifact**:
An **HTML artifact** with a declared structured-data contract for saved inputs
and captured datasets. Only acknowledged saves are durable; arbitrary
JavaScript closure state is not captured.
_Avoid_: automatically saved artifact, connector app

**Artifact candidate**:
A session-authored code proposal against an exact accepted artifact version.
It changes nothing accepted until the human keeps it as a compatible revision
or as an independent **Kept artifact**.
_Avoid_: next accepted version (before acceptance), in-place revision

**Artifact reference**:
A version-specific read grant for one **Kept artifact**'s code and exact data
snapshot. Its removable composer chip sends no prompt by itself, and saved-data
consent is explicit and off by default.
_Avoid_: attachment, session path, permission to publish

**Captured dataset**:
Structured artifact data with reported source, collection method, capture time
and credential-free refresh instructions, separate from manually saved inputs.
Reported provenance is not verified data lineage.
_Avoid_: live connection, verified source, manual input

**Artifact refresh**:
An explicit request in an ordinary session to repeat selected datasets'
recorded capture. New data is staged for human Apply; failure preserves the
last accepted data, capture times and manual inputs.
_Avoid_: automatic refresh, connector, background sync

**Capture draft**:
A destination-bound, unaccepted set of dataset replacements from an **Artifact
refresh**. Reporting captured data is not the same action as applying it.
_Avoid_: refreshed artifact (before Apply), migration

**Shared artifact**:
A **Kept artifact** explicitly published by the host owner into one live shared
session after reviewing its pre-publication disclosure (definition, accepted
state, and approved dataset subset) behind an opaque `art_*` handle (ADR-0115,
#1936). Collaborators hold explicit per-artifact `view` or `interact` grants;
live multi-user editing runs on Managed OpenUI artifacts via the whitelisted
React catalog with key-level conflict surfacing, while shared HTML artifacts
remain script-free static previews in guest browsers (ADR-0082) with live
read-only state updates.
_Avoid_: shared library, live HTML guest script, synced artifact session

**Solo sketch** (UI label: **You + agent** canvas):
A host-persisted editable canvas (`sa_` + 32 hex digits) stored under the owned local native tab, separate from **Only you · This window** private canvases and **Shared with session** Multiplayer canvases. Creating a You + agent canvas saves the drawing without granting permanent agent access; the owner explicitly chooses **Off / View / Edit** for all You + agent canvases in the current live session. Access is revoked on session switch, teardown, or Multiplayer audience coverage; sheets outlive pane closure and restart until the tab is deleted. Guests never see these canvases or the agent's calls on them.

**Shared sketch** (UI label: **Shared with session** canvas):
A host-saved drawing sheet that everyone in a shared session sees live (issues
#1955, #1975, ADR-0117). Domain types and wire names retain `SharedSketch`;
user-facing UI calls it **Canvas** / **Shared with session**. Only the host
creates, renames, and deletes sheets; participants draw and viewers watch.
The session agent is one more author when the host sets its access to **View** or
**Edit** (#2017). Access starts at **Off**, covers all shared sheets of the
session, and ends with the audience, the process, or a session switch.
Sharing a copy from a private canvas is one-way. **Add to prompt** flattens a
snapshot into an Attachment, like a **Sketch**.
_Avoid_: whiteboard, collaborative sketch


**Knowledge vault**:
The curated, human-readable store of decisions, lessons, and write-ups that
outlive a **Session**: one or more registered Obsidian vaults that the agent
reads whole and writes only inside each vault's **Home folder**, through
omp-ui host tools. omp-ui's surface is thin: binding, cards, hand-off.
Obsidian is the reader.
_Avoid_: knowledge base, notes vault, brain

**Vault registry**:
The global list of the Obsidian vaults omp-ui may use; one vault is the
normal case. Each entry names a folder, carries a **Home folder**, and exactly
one entry carries the **Default write vault** marker. It lives on its own
Settings page, labelled "Knowledge vault", right after Memory.
_Avoid_: vault list, vault manager

**Home folder**:
The folder inside a vault (default `omp-ui/`) where every omp-ui write lands.
The whole vault is readable; the home folder is the write boundary, so the
user's own notes are never edited.
_Avoid_: vault root, write folder

**Default write vault**:
The one registry entry a project writes to when its **Knowledge home** names
no vault.
_Avoid_: primary vault, active vault

**Knowledge home**:
A **Project**'s standing choice of where the agent files its notes: repo
`docs/`, a named vault, `both`, or not set, which applies the routing default.
It is the last tab of **Project settings**, labelled "Knowledge".
_Avoid_: knowledge routing, docs home, vault target

**Vault note**:
A markdown note inside a registered vault, whichever hand wrote it. One the
agent wrote carries a **Provenance stamp**; an edit of a note it did not
create is marked as such. The session card's Session details page lists the Vault
notes touched this session under "Vault notes".
_Avoid_: page, doc, entry

**Vault refactor**:
Merging several **Vault notes** into one note with `omp-ui_vault_refactor`:
the sources are deleted after the write, links that named them by path are
rewritten into the merged note, and links only Obsidian can resolve are
reported. Rename and delete of a single note are its siblings; all three act
only on notes with a **Provenance stamp**, never on an **Index note**.
_Avoid_: consolidation, collapse

**Provenance stamp**:
The frontmatter block omp-ui writes into every note the agent creates,
recording omp-ui, the project, the session, and the date. It is what lets a
card and the rail tell an omp-ui note from the user's.
_Avoid_: metadata, signature

**Index note**:
The one note per project that links the project's omp-ui notes and wikilinks
the relevant notes the user wrote; the project's entry point into the vault.
It carries the **Project key**.
_Avoid_: hub note, table of contents

**Project key**:
The lowercased owner/repo path of a project's git remote, recorded in its
Index note's Provenance stamp; how omp-ui finds the project's vault folder on
any machine.
_Avoid_: project id, repo id

**Day write-up**:
A cross-project note of everything worked on that day, written by the agent
from omp-ui's session records. Not an Obsidian daily note; the user's own
`YYYY-MM-DD` notes stay untouched.
_Avoid_: daily note, journal, log

**Update card**:
The small non-modal card in the lower-right corner announcing an available
update. There are two: the omp-ui release card (AppImage, NSIS, and macOS
installs — the staged ZIP applies through Squirrel.Mac — stage through
`electron-updater` before it appears, offering Restart now / Install when I quit
/ Later; unsigned NSIS is the Windows preview path) and the omp binary
install/update card (Update now / Later, or Install / Later when omp is not
installed at all). Dismissal is remembered per offered version and dropped once
the running/installed version catches up to it — a dismissal only ever
suppresses that exact offer, so a caught-up entry is dead state. Background
failures stay silent. When both show they share one corner stack, the omp-ui
card on top.
_Avoid_: toast, notification, popup, updater dialog

**Getting started checklist**:
The first-run overlay that tracks the four gates of a fresh install — the
managed omp binary, a provider credential, a registered project, and a first
owned session — reading each from live backend state and marking itself seen
(`gettingStartedSeen`) when dismissed. It auto-opens once, only on the desktop
shell, and re-opens from the command palette or the empty-state button. It is
per-renderer visibility over the one persisted flag, never a second store of
user progress.
_Avoid_: onboarding wizard, tour, coach marks

**Update train**: The user's choice of which omp-ui release line the update check follows — stable (the default: tagged GitHub releases) or nightly (whichever is newer between the rolling `nightly` prerelease, built on demand from the trunk, and the latest stable release). Set in Settings → Updates; one setting, not per-install. _Avoid_: channel, ring, track.

**Settings surface**:
The modal with twelve pages — General, Appearance, Updates, Remote access,
Remote instances, Providers, Memory, Knowledge vault, omp, Experimental,
Advanced, About — reached from the sidebar gear, the command palette, or
`mod+,`. Deliberately not a tab: preferences are not sessions, so they stay
out of the tab/lineage model entirely.
omp-ui's own preferences persist in the registry; the omp and Memory pages
are views onto omp's own config, written through `omp config set` to the
global layer only, with each value's layer shown. Memory configures omp's
memory keys and summarizes the resolved bank locations for a focused
project; it does not claim to show what was injected into a session.
_Avoid_: preferences dialog, options window, config panel

**Remote instance**:
Another omp-ui app whose embedded server this app has joined as a client,
saved with a nickname, its connection URL, and a credential. Its owned
sessions appear in the sidebar list with the nickname on each row, and its
projects appear in the **Project quick-open**; opening one of its sessions
renders that host's own stream, and every action on it runs on that host's
registry and processes — nothing is copied and no second omp process starts.
Model choice follows the owner: a remote tab's model catalog, favorites,
project model pins, and advisor defaults are that instance's — starring a
model or pinning a project default runs on that host, a rejected favorite
toggle is reported rather than written here, and the same favorites show in
every view of that instance. Provider administration stays host-local: a
remote tab with no models shows guidance naming the instance instead of
opening this app's Providers page, because its provider credentials live on
that host. The relation is directed: joining B from A gives B no view of A,
and a join never follows the remote's own joins. Quitting this app
disconnects remote instances; their sessions keep running, exactly as closing
a browser view does. The nickname is optional (defaults to the URL's host),
unique among joined instances, and is how every surface labels the host.
_Avoid_: remote server (the embedded listener this app hosts), remote host
(the `RemoteHost` seam), peer, connection

**Saved host**:
An origin the Android app saved after its first successful page load, with a
name, shown in the switch sheet and the connection panel.
_Avoid_: bookmark, profile, connection

**Saved sign-in**:
The one password or pairing token the Android app keeps encrypted for a
**Saved host**, used when that host asks for sign-in.
_Avoid_: credential cache, account

**Unified project view**:
One **Project quick-open** row per repository identity across this app and
every joined **Remote instance**: its members are the checkouts of that
repository on each machine, matched on the `host/owner/repo` repository key
(ADR-0063), never on path; the composer's **Machine chip** moves an unprompted
session to another member. A checkout with no web remote has no key and stays
its own row on its own instance; unification never merges two projects it
cannot name the same work.
_Avoid_: merged project, cross-machine project, repo rollup

**Machine chip**:
The composer control on an unprompted native session that re-homes it onto
another checkout of the same repository — another member of its **Unified
project view** row. It shows only while the session has no prompt, no
worktree, and no materialized lineage, and only when the repository has two or
more members; a remote member that is not joined is listed but disabled.
Picking a member starts a fresh session there, carries the draft and the
private and plan flags across, and erases the empty source; model and advisor
follow the target project's defaults. It is a move, not a launch: nothing
runs on two machines, and it never goes through **Fleet dispatch**.
_Avoid_: host picker, dispatch button

**Fleet**:
This app plus every joined **Remote instance**, seen as places new work can
start. A member is addressed by its machine key: `local` for this app, or the
remote instance's id. The fleet is one level deep — it never includes the
instances a remote has joined itself — and it is a view over joins that
already exist, never a second connection or a service of its own.
_Avoid_: cluster, pool, nodes, peers

**Fleet dispatch**:
Starting a fresh native owned session on one fleet member whose first prompt
the owning instance delivers itself (ADR-0061). The session is identified by
the `dispatchId` stamped on its record; the owner dedupes a repeated spawn
with the same id, so a dispatch never yields two sessions. A dispatched
session is always rpc-ui, never a chat or a terminal session, and it stays on
the instance that started it — a dispatch never moves or copies a running
session. A dispatch whose remote answer was lost has an unknown outcome
until a session with its id appears; omp-ui never retries it on its own.
Fleet lists dispatched live sessions only while their processes are live. It
omits them once settled and shows them again on resume without deleting their
dispatch provenance.
_Avoid_: job (Background job names omp's async jobs), task, run, single-machine launch

**Dispatch batch**:
The fleet dispatches one request created on several targets, sharing a
`batchId`. A batch has no record of its own: it is derived by grouping
sessions with the same `batchId`, and a single-target dispatch has none.
_Avoid_: job group, fan-out job

**Fleet result**:
The visible message omp-ui posts into the session that dispatched work when a
dispatched session finishes its first run (ADR-0069); posting it starts a turn
there. A Fleet notice is the same message for a dispatched session waiting on
the user.
_Avoid_: callback, webhook, completion event

**Dispatch tether**:
The indented list under a dispatching session's sidebar tile or attention
card naming the sessions its agent dispatched (ADR-0098). It repeats those
sessions; each still sits in its own section, and links back with a ↳ marker.
_Avoid_: subtree, sub-sessions, child list

**Project scope guidance**:
The hidden message every native session carries: keep repository changes in
its own checkout; send other repositories' work to a dispatched session, its
dispatcher, or the user; and edit files outside every repository only when
asked, never omp-ui's or omp's own data (ADR-0098). Guidance, not a fence.
_Avoid_: sandbox, write guard

**Project request**:
An agent's request to register or clone a project on this computer, held
until the user answers its card in the session; only Allow adds the project
(ADR-0099).
_Avoid_: permission prompt, approval (omp's own tool approval owns that word)

**Fleet exec**:
One bounded command a fleet member runs on its own shell at a dispatcher's
request, gated by that member's grant ladder and answered with exit code plus
capped stdout/stderr (ADR-0062). It is not a terminal: no PTY, no stdin, no
streaming, and this app refuses to exec on itself — its own tools serve that.
_Avoid_: remote shell, rsh, ssh-through-fleet

**Detached exec**:
A fleet exec the member starts and keeps running past the call, under a
30-minute owner cap, answered by polling its exec id from the dispatcher that
started it (ADR-0065). It is killed, and reads revoked, when that dispatcher
loses Full control on the member; quitting omp-ui kills it.
_Avoid_: background job, remote job, async exec

**Fleet terminal**:
An interactive login shell running on a fleet member, opened by the user from
the Fleet view and shown in this app's main pane (ADR-0084). The member keeps
it only while this app renews its lease; closing it, the member losing it, or
this app quitting ends the shell, and nothing persists on the member. It needs
the Terminal rung, above Full control, and an agent can never open one.
_Avoid_: remote shell, ssh session, fleet exec — that is one bounded command

**Fleet maintenance**:
One version change a Fleet member applies to itself at a controller's request —
its managed omp binary or its own omp-ui install (ADR-0066). The member
downloads from its own network through its own verified updater; the controller
sends only the instruction, and nothing ships through the join link.
_Avoid_: remote install, push update, fleet upgrade

**Update all**:
One Fleet maintenance run across every member this app holds Full control on:
each installs the newest omp, then stages its omp-ui update armed for its next
quit, with one progress row per member (#990). This computer is never part of
it; its own update stays on Settings → Updates.
_Avoid_: fleet upgrade, mass update, bulk install

**Maintenance job**:
The member-side record of one in-flight Fleet maintenance, polled only by the
dispatcher that started it; capped at 10 minutes, one running per machine, and
never cancelled — the download is atomic, so there is nothing useful to abort
(ADR-0066). It settles revoked, before its binary is replaced, when its starter
loses Full control on the member.
_Avoid_: detached exec — that is a shell command

**Fleet grant**:
The rung one dispatcher holds on this machine — Observe, Dispatch, Manage
projects, Full control, or Terminal — cumulative upward, with joining defaulting to
Dispatch and a host ceiling capping whatever any dispatcher may hold. Raising
it remotely re-presents the join credential; the node enforces every rung
check (ADR-0062).
_Avoid_: permission flag, ACL, execEnabled

**Member address**:
The host a fleet member is reached at — the hostname of the URL this app
joined it at — paired with the member's own login user as the SSH target an
agent's own ssh uses to provision it. omp-ui reports it and checks whether
port 22 answers; it never opens an SSH connection or holds an SSH key
(ADR-0064).
_Avoid_: node IP, ssh host, member endpoint

**Placement preference**:
The per-member weight automatic placement applies — Prefer, Normal, Less
often, or Manual only — stored per machine key in this app's registry. It
scales a member's load-based score; it is a preference, not a traffic share,
and Manual only removes the member from automatic placement without hiding
it from manual choice.
_Avoid_: priority, quota

**Provider key**:
One API credential omp-ui supplies to every omp it launches, named by the
environment variable omp reads for it (`OPENROUTER_API_KEY`, …). Resolved from
four sources in priority order — stored in-app, inherited from the environment,
captured from the user's login shell, or reported from a project `.env` that omp
loads itself — because a `.desktop`/AppImage launch inherits no shell exports and
leaves omp with no catalog at all (ADR-0010). Stored keys are encrypted by the OS
credential store; the renderer only ever sees a masked tail.
_Avoid_: secret, token, API config, credential vault

**Provider key rollout**:
Sending chosen Provider keys from this app to one fleet member, which stores
them in its own OS credential store. The user starts it from the Fleet view
behind a confirmation, the member must grant Full control, and key values
never reach a renderer or an agent (ADR-0065).
_Avoid_: key sync, credential carry, key push

**Project copy**:
Cloning one of this computer's projects onto a fleet member from the Project
quick-open: the member clones the repository's https remote into one of its
declared project roots and registers it, then optionally writes the
gitignored files the user ticked — small ones only, never a file naming a
Provider key — into the new checkout (ADR-0076). The member must grant Manage
projects; a private or SSH-only repository is provisioned by an agent over
its own ssh instead.
_Avoid_: project sync, mirror, replicate, push project

**Web search order**:
The Settings → Providers choice naming which provider OMP's native `web_search`
tool tries first. On OMP ≥ 18.2.x its value is the `web` role of `modelRoles` —
an OMP selector `web/<provider>` — and on older binaries the global
`providers.webSearchOrder` value written one provider deep; unlisted providers
keep OMP's own fallback order either way, and the provider list comes from the
installed OMP binary, never transcribed into omp-ui (ADR-0027, ADR-0035,
ADR-0036). `web_search.enabled` only gates whether the tool exists at all;
a value badged `project` belongs to that project's `.omp/config.yml`, not to
this choice.
_Avoid_: search provider picker, search backend, engine, fallback list

**Theme**:
A token set covering all three consumers of the palette at once — the
`@theme` custom properties, the xterm ITheme, and the shiki code theme —
switched at runtime by writing CSS variables on the document root. A theme is
curated (shipped in `theme-sources.json`), an **imported theme**, or an
**authored theme**, and may carry a **backdrop**. Every theme passes the same
contrast gate and keeps the signal accent a green reserved for agent liveness
(ADR-0004, ADR-0078, ADR-0094).
_Avoid_: color scheme, skin, palette

**Stored theme**:
Any theme kept in the registry (`storedThemes`) rather than shipped: an
**imported theme** (id `vscode-…`) or an **authored theme** (id `custom-…`).
The two kinds share one cap of 24 and one host save path that runs the gate
before anything is written (ADR-0094).
_Avoid_: user theme, saved theme

**Imported theme**:
A theme mapped from a VS Code colour theme file the user picked (issue #999),
stored in the registry only after it passes the curated themes' contrast gate.
Its id starts with `vscode-`, so it never shadows a curated theme (ADR-0078).
_Avoid_: user theme

**Authored theme**:
A **stored theme** made from **theme seeds**: in the Settings → Appearance
editor, from an omp-ui theme file, by duplicating another theme, by an agent
through `omp-ui_theme_save`, or installed from a **theme repository**. Its id
starts with `custom-`, and on top of the contrast gate its signal accent must
be a green (OKLab hue 100°–200°). The UI labels it with a *custom* chip; the
glossary term stays "authored theme" (ADR-0094).
_Avoid_: custom theme, user theme, skin

**Theme repository**:
A public GitHub repository added under Settings → Appearance whose root
`omp-ui-themes.json` (its **theme index**) lists themes to browse and install
(ADR-0096).
_Avoid_: theme store, marketplace, gallery, theme source

**Official theme repository**:
`lankfordai/omp-ui-themes`, listed under Show without being added while
*omp-ui themes* is on. omp-ui ships none of its themes; they install like any
**repository theme** (ADR-0097).
_Avoid_: default repository, bundled themes, theme store, marketplace

**Theme index**:
A theme repository's `omp-ui-themes.json` (v1) and optionally
`omp-ui-themes.v2.json`: each listed theme's file path, label, seeds and
backdrop kind, so Browse paints every card without downloading a theme;
Preview downloads that one theme to show its backdrop. v2, read when present,
also carries **theme tags**, author, description, added date and featured
(ADR-0096, ADR-0097).
_Avoid_: manifest, registry

**Theme tag**:
A lowercase slug a theme index lists for a theme; the official theme
repository takes its tags from a fixed vocabulary (ADR-0097).
_Avoid_: category, label, keyword

**Theme details file**:
The `<slug>.details.json` beside a theme file in a theme repository: tags,
description, optional author (ADR-0097).
_Avoid_: sidecar, metadata file, manifest

**Repository theme**:
An **authored theme** installed from a **theme repository**. It carries its
origin — repository, path, commit, blob, and its own *Animate* switch — and is
updated only when the user clicks Update. Editing it detaches it into a plain
authored theme (ADR-0096).
_Avoid_: community theme, downloaded theme

**Theme wall**:
The Themes tab of Settings → Appearance: one column of theme cards, each a
live sample of the app painted in that theme, narrowed by **Show** (all local,
built-in, stored, one theme repository, or repository management) and
by the scheme, backdrop and tag filters and search, sorted, and paged with
Show more. Clicking a card applies the theme; installing a repository theme
never does.
_Avoid_: theme gallery, theme grid, theme store

**Theme preview**:
The full-screen mockup the theme wall's **Preview** opens: the app's layout
painted in one theme, leaving the active theme unchanged. Distinct from the
editor's in-app preview (`setThemePreview`), which repaints the real app.
_Avoid_: try in app, live preview

**Theme seeds**:
The few colours an author picks — canvas, ink, the four accents, the six
syntax colours — from which every other token is derived. Only the canvas is
required; its luminance decides dark or light, and missing seeds come from the
graphite or light row (ADR-0094).
_Avoid_: base colours, palette, swatches

**Backdrop**:
The picture or loop a theme may carry behind the whole app: a still image, an
animated SVG **scene**, or a local looping **video** (MP4/WebM). It is blurred
once on its own layer and shown as authored, never dimmed; text never sits on
it directly (ADR-0094).
_Avoid_: wallpaper, background image

**Scene**:
A **backdrop** that is an SVG with CSS animation, shown only through `<img>`.
Scenes may not carry script, `foreignObject`, SMIL animation, or references to
other files (ADR-0094).
_Avoid_: animated wallpaper, live background

**Backdrop asset**:
The stored bytes of a **backdrop**, addressed by their SHA-256 in
`theme-backdrops/` beside the registry. The registry holds only the hash and
the blur; an asset no stored theme names is pruned (ADR-0094).
_Avoid_: backdrop file, theme image

**Reading card**:
The near-solid plane text sits on while a **backdrop** is showing: the
surface at the theme's reading floor, ringed by a spread shadow. It is
invisible without a backdrop, because the stage under it is then opaque
(ADR-0094).
_Avoid_: text panel, glass card, frosted card

**Backdrop motion**:
The Settings → Appearance switch (**Animate backdrops**, on by default) that
lets a **scene** or video **backdrop** move. Both still pause while the window
is hidden or the system asks for reduced motion (ADR-0094).
_Avoid_: animated themes, motion toggle

**Theme mode**:
Whether Settings → Appearance paints one theme always (**One theme**) or
follows the OS scheme between a light pick and a dark pick (**Follow
system**), switching the moment the OS does (ADR-0078).
_Avoid_: auto theme, dark mode toggle

**Font family**:
The Settings → Appearance choice between the app's own typeface (Bricolage
Grotesque for display, Instrument Sans for text, JetBrains Mono for code) and
the Ubuntu family (Ubuntu for display and text, Ubuntu Mono for code). The
choice persists in the registry like the theme id and repoints the
`--font-display`, `--font-sans`, and `--font-mono` tokens on the document
root, so every font utility, code block, and xterm surface (terminal tabs,
console drawer) follows one switch without a CSS rebuild. A fixed set of
choices, never a free-form picker.
_Avoid_: font switch, typeface theme, font skin

**Transcript width**:
The Settings → Appearance step (Comfortable 56rem / Wide 72rem / Full uncapped)
that caps the native transcript column, the composer card, and the hero column
together. Prose keeps a readable measure at each step (70/80/88ch) while tool
cards, code, and diffs take the whole column. It persists in the registry like
the theme id and repoints `--transcript-max` and `--prose-max` on the document
root.
_Avoid_: chat width, layout density, zoom

**Hanging speaker label**:
The "you"/"assistant" micro-label hung in the transcript's side gutter —
assistant left, user right — whenever the centred column leaves at least 128px
of slack per side; otherwise it stacks above its run as before. Measured, not
queried: the transcript's own resize observer decides.
_Avoid_: margin note, sidebar label, avatar

**Glass chrome**:
The Settings → Appearance step (Off / Subtle / Frosted) that lets chrome
planes — title bar, sidebar, composer card, sheets, modals —
composite at reduced opacity with a backdrop blur, over an achromatic wash
under the app or the theme's **backdrop**. Text is never filtered; the
transcript's reading plane and xterm hosts stay opaque, except that over a
backdrop the transcript becomes a **reading card** (ADR-0026, ADR-0094). The
composer is the one glass plane with live content moving behind it: the
transcript scrolls under the floating composer.
_Avoid_: transparency mode, acrylic, vibrancy, glassmorphism

**Keybinding**:
An app action's chord, rebindable in Settings → Keyboard (issue #998). The
registry stores only overrides (`keybindings`, action id → chord); the
action table and defaults live in `core/keybindings.ts`. A press action
needs Mod or a function key; hold to talk is one unmodified key. The host
refuses reserved chords and any map where two actions share a chord, so
dispatch never sees a conflict. Composer keys and the quick-open's
`Mod+1`…`Mod+9` are fixed, not keybindings.
_Avoid_: hotkey profile, keymap, accelerator

**Compact shell**:
The renderer's layout below 900 pixels wide, for phones, foldables and narrow
windows: a nav row replaces the title bar, the session card, session actions
and prompt options become sheets, and the composer sits in flow. Below 600
pixels in either dimension the sidebar is the sessions sheet; at 600 or more in
both it stays docked beside the transcript, and on a foldable in book posture it
fills the segment left of the hinge.
_Avoid_: mobile mode, phone layout, responsive mode

**Floating composer**:
The bottom-anchored stack a desktop rpc-ui tab floats over its transcript —
the pending extension dialog card and the composer card — lifted clear of the
pane's bottom edge. The native transcript runs the full height of the session
column beneath it and reserves the stack's measured height as tail clearance,
so the newest row always scrolls clear of the card while older content passes
behind its glass. Measured, never assumed: the tab publishes the reserve as a
custom property the transcript reads. In flow instead of floating in the
compact shell, at the fresh-session hero, in the subagent view, and while the
plan review owns the column.
_Avoid_: input bar, bottom panel, sticky composer, floating toolbar

**Options pill**:
The desktop composer footer's one settings control. It reads the session's mode · model ·
thinking level and opens a grouped popover: Model (model, thinking level, fast mode),
Session (Build/Plan, advisor), Workspace (machine chip on desktop; branch chip and machine
chip in the compact sheet). On desktop git projects the branch chip always joins the pill as
its own segment. It sits beside the composer's `+` menu (attachments, voice, and the `/` `@`
`!` draft triggers). The compact shell's equivalent is the prompt-options sheet.
_Avoid_: settings button, model chip, composer toolbar

**Goal**:
An objective a *live session*'s OMP runtime keeps working toward across turns,
with OMP's own token accounting and an optional budget. Its state, its
continuation turns, and its pause reasons are OMP's; omp-ui reads them over
OMP's native rpc goal command and events and never keeps a parallel goal record,
meters tokens, or asks a model to role-play one. Offered in native sessions
only — a terminal tab forwards `/goal` to OMP's own TUI.
_Avoid_: objective (for the feature; the objective is the goal's text), todo list,
long-running prompt, autonomous mode

**Goal state**:
OMP's goal-mode state as its latest goal response, `get_state`, or
`goal_updated` reported it; mirrored in main per live tab, absent when no live
process reported.
_Avoid_: goal snapshot (retired with the bridge), goal cache

**Vibe mode**:
OMP's director mode: the model of a *live session* spawns and steers worker
sessions through OMP's own `vibe_*` tools. The mode, its workers, their tiers,
and their screens are OMP's; omp-ui invokes those tools' implementations through
a per-lineage generated extension and never keeps a parallel roster of its own
or asks a model to role-play a director. Offered in native sessions only — a
terminal tab leaves `/vibe` to OMP's own TUI.
_Avoid_: agent mode, swarm (refers to `/swarm` orchestration, not Vibe mode), multi-agent mode (for the feature; the workers are
the agents), director (for the mode; the director is the root session inside it)

**Worker**:
One OMP session a *vibe mode* director spawned through `vibe_spawn`, identified
by OMP's friendly name and reported with its state, tier, and turn count. A
worker killed explicitly stays killed — the bridge tombstones the kill instead
of resurrecting it; a worker whose transcript survived a process replacement
but whose screen did not is reported `parked`.
_Avoid_: subagent (omp-ui's `task` delegation is the subagent; a worker is
spawned by the session's own model in vibe mode), background job, screen (the
screen is the runtime surface a worker lives on)

**Swarm**:
A main-process-orchestrated multi-agent run (`SwarmManager`) started from a native
Build-mode project session (the coordinator) that spawns named *swarm workers* and
verifiers over a shared durable board (`meta.json`, `posts.jsonl`, `activity.jsonl`),
with per-member approval cards, live model swapping, spend caps, and restart
durability. Default-on under Settings → Swarm (opt-out available; `host-lite`
excluded).
_Avoid_: vibe mode, subagent batch, fleet dispatch (each is a separate mechanism)

**Swarm worker**:
An owned native `rpc-ui` session spawned as a non-coordinator member (`role: "worker"`
or `"verifier"`) of a *swarm*. Mutating workers default to isolated git worktrees;
verifiers default to the shared checkout. Omitted from top-level sidebar sections
while attached to a swarm and surfaced through the *swarm tether*, the Attention
stack while awaiting human input, and the Swarm stage / Session card.
_Avoid_: subagent, vibe worker, background job

**Swarm tether**:
The sidebar subtree anchored under a swarm coordinator's row listing its *swarm
workers*, their live state, and unlanded-worktree badges. Remains visible after the
swarm closes so unlanded worker worktrees stay reachable; deleting the coordinator
cleans up empty worktrees and promotes unlanded or dirty worker worktrees into
top-level Settled sessions.
_Avoid_: dispatch tether (for fleet dispatches), worker list

**Swarm stage**:
The main-column surface of a swarm coordinator's tab (enabled by default under
Settings → Swarm; opt-out available). It replaces the transcript and composer with a
header, one view (Board, Lanes, or Constellation), and a steer bar. The coordinator's
transcript stays one switch away.
_Avoid_: swarm dashboard, mission control, swarm tab

**Swarm activity log**:
Main's append-only record of each swarm member's state and one-line activity
label over time, stored as `activity.jsonl` beside `posts.jsonl`.
_Avoid_: event log, timeline (the Lanes view is the timeline; the log is its
data)

**Steer**:
A user message posted to the swarm board as a `user-steer` post and delivered
to its recipients.
_Avoid_: broadcast, DM

**Background job**:
One entry in OMP's async job manager for a *live session*: an async `bash`
command, a background `task` subagent, an eval agent, or other work that runs
past the tool call that started it, identified by OMP's job id (`bg_N`, or the
subagent's id). omp-ui reads and cancels them through a per-lineage generated
bridge and shows them in the **Session card**'s _Jobs_ page; OMP owns them
and evicts a finished one shortly after its result is delivered. A named
`bash` service is daemon-supervised and is not a background job.
_Avoid_: process, service, task (the `task` tool is one job type), worker

**Job widget**:
OMP's live visualization of one running *background job* (omp 18.12.3+): a
title, an optional headline figure, an optional stage line, and up to four
blocks: spark, bars, meter, stat, grid, or text. OMP's `widget` model role
writes the spec once, then OMP computes every update from the job's output.
omp-ui draws only a live widget, in the _Jobs_ pane and on the HUD jobs chip,
and never authors one.
_Avoid_: chart, tile (OMP's TUI layout), progress bar

**Vibe snapshot**:
The reduced, monotonic view of one session's vibe mode that the generated
extension publishes over the existing extension-status frame: availability plus
its reason, whether the mode is on, the worker roster, and any correlated
command result. Keyed in main by the process that answered, not the tab; a
stale or malformed publish leaves the last good snapshot standing.
_Avoid_: vibe status (a field of the snapshot), worker list (a section of the
snapshot), vibe cache

**Experiment**:
One row of OMP's autoresearch `sessions` table — its goal, metric, direction,
branch, baseline, segments, notes, and runs — not an omp-ui record. It is
linked to an owned session by that session's effective working tree plus its
branch, so it keeps existing while the session is dormant and outlives the
process that wrote it. omp-ui's own record of a launch is provenance only:
what the user asked for before `init_experiment` made the row.
_Avoid_: run (a run is one benchmark execution inside an experiment), trial,
autoresearch session

**Lab**:
The main-pane surface that lists every project's **Experiments** with progress
cards, and shows one experiment's runs, notes, and controls in a detail view.
Deliberately not a **Tab** and not one of the **Session card**'s pages:
opening it hides the tab column, and activating any tab closes it. Reached from
a project page in the **Project quick-open**, the command palette, the Session HUD's
autoresearch chip, or `/autoresearch lab`.
_Avoid_: dashboard, experiments tab, research panel

**New experiment**:
The dialog whose fields are exactly `init_experiment`'s parameters (plus the
agent's optional brief, which rides the kickoff only). It spawns
an rpc-ui session in a fresh worktree checkout on a minted
`autoresearch/<slug>/<hash>` branch, arms OMP's mode with bare `/autoresearch`,
and sends one kickoff prompt — so the experiment is created by OMP's own tools,
never by an omp-ui write. Where there is no Git checkout it launches at the
project checkout with no branch isolation, and a jj-only workspace is refused.
Its fields can be proposed by the agent: an **experiment interview** in a
native session ends in the agent's `propose_experiment` call, which opens this
dialog prefilled; Launch is still the only way anything starts.
_Avoid_: experiment wizard, autoresearch setup

**Experiment proposal**:
The agent's pending `propose_experiment` call — a blocked select the New
experiment dialog answers with launch or revise. Never launched by the agent
itself. Closing the dialog is `revise`, not a deferral.
_Avoid_: experiment draft, auto-configure, wizard step

**Stats view**:
The host-local, active-profile cross-session usage surface — recorded API cost,
tokens, requests, recorded tools and outcomes, agent types, Projects, and sessions
in the selected range — opened from the command palette. It takes the main pane
in place of the tabs and is deliberately not a **Tab**: it is not a view onto a
session. It includes all activity OMP has recorded, not only owned sessions.
Opening stale Stats and Refresh request one host-owned OMP collection shared by
desktop and browser clients; overview queries remain read-only and OMP is the
sole database writer. Owned worktree and nested agent usage belongs to its
registered Project; Chats stay separate. Archive-only transcripts never indexed
by OMP are excluded. Recorded cost is not invoice or subscription spend.
_Avoid_: stats tab, usage dashboard, analytics page

**Persistent agent**:
An opt-in, owner-hosted personal assistant or specialist gated by
**Settings → Experimental → Persistent Agents** (default off). Each identity
lives in the owning host's owner-only SQLite database (`agents/state.sqlite`,
schema v2), carries a deterministic geometric **AgentMark** (with optional
128px PNG), private Home conversation, private memory/skills, private Files
outputs, and explicit read/action grants. A **Try once** trial consumes a
single execution-bound read consent without creating reusable grants or
schedules. **Manual session participation** lets an operator explicitly
consult once or invite up to three same-host active agents into a live,
non-private native session with reviewed visible prose only; unshared replies
stay operator-only until explicitly shared via attributed `omp-ui:agent-advice`
custom messages, and models/tools can never initiate invitations or widen
access. A session's model may stage an agent create **proposal** that prefills
the New agent form; only the human's Create writes the identity.
_Avoid_: bot, global copilot, ambient assistant, auto-invited agent

**Session secret**:
An ephemeral, RAM-only credential entered by the user on a confirmation card
for one interactive native session via `omp-ui_secret_exec` or
`omp-ui_secret_http` (ADR-0105, gated behind Settings → General *Agents can
request session secrets*, default off). Plaintext bytes never cross the `omp`
RPC wire, never enter LLM context or `.jsonl` transcripts, never persist to
disk, and live strictly partitioned by `tabId` inside main's
`SessionSecretStore` as zeroed `Buffer`s. A kept secret is always used without
re-confirming for the rest of the session. First-time entry is
desktop-owner-local only; held secrets survive idle hibernation and in-place
`/new`/`/switch`/`/branch` within the same tab, surface only non-sensitive
metadata in the Session HUD's secrets chip, and are zeroed immediately when the
session settles (never restored by Settle undo), is deleted, is revoked from
the HUD, or when the app quits.
_Avoid_: vault secret, keychain entry, saved credential

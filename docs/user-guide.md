# User guide

This guide covers day-to-day work in omp-ui. Start with [Getting started](getting-started.md) if the app or `omp` is not installed yet. Return to the [Documentation home](README.md) for the full guide index.

## Core concepts

A **project** is a working directory that you register in omp-ui. Registering one adds it to the [project quick-open](#start-resume-and-stop-sessions), where new sessions start; omp-ui does not scan every directory on your computer.

A **session** is an on-disk OMP transcript and its optional artifacts. A **live session** has an `omp` process owned by the running omp-ui instance. A **tab** is the renderer's view of that process. Switching tabs or hiding a tab does not stop the agent, and selecting the session in the sidebar brings its tab back.

omp-ui lists only **owned sessions**. These are sessions launched by omp-ui, including sessions produced in-process by an owned session through OMP's `/new` or `/branch`. Sessions launched by running `omp` in another terminal do not appear, even when their working directory is a registered project.

A **lineage** is the initial session plus any sessions that the same spawned process switches to in-process. They share one pinned lineage directory. This boundary matters when you delete: omp-ui removes the whole lineage directory from both the active and archive session roots, including every transcript and artifact in it.

Kept artifacts in the experimental [Artifacts library](#artifacts-experimental)
are not lineage files: deleting a source session or unregistering its project
does not delete their accepted code, saved inputs or dataset history.

A **swarm** coordinates named worker and verifier sessions from one native Build-mode coordinator over a shared durable board, with isolated worktrees and human approval cards (see [Swarm](#swarm)).

omp-ui offers two ways to use an owned session:

- **Native mode** uses the rpc-ui protocol. It has a native transcript, composer, Session HUD, Session card, Plan mode, attachments, and a session console.
- **Terminal mode** embeds OMP's TUI in a terminal tab. OMP owns the interaction and display inside that tab.

Switching a live session between native and terminal mode kills its process and resumes the same session in the other mode. The transcript stays on disk. For a dormant session, switching modes only changes the mode used on its next resume. This is different from switching between Build and Plan, which happens in-process without a restart.

## Projects and sessions

### Register projects

Use the **Add project…** row of the [project quick-open](#start-resume-and-stop-sessions) or the command palette, choose a directory, and add the resolved path. The picker's leaf segment fuzzy-matches the current directory's names: non-adjacent characters match, the best matches rank first with the matched characters emphasized, and selecting a result always browses or registers that directory's real path, never the typed text.

Tab completes the path you are typing, like a shell: with no row selected, Tab on a leaf that matches exactly one directory descends into it; when several match, Tab inserts their longest common prefix and repeated Tab cycles the candidates (Shift+Tab cycles backwards). Tab on a selected row opens that row, as before. A completed or cycled name always lands on the directory's real path and casing, never on your query text.

When the candidates' common prefix would not extend what you typed — `~/al`
matching `alpha` and `axle`, which share only `a` — Tab cycles the candidates
immediately instead of inserting a prefix: the first Tab gives `~/alpha`, the
next `~/axle`; it never rewrites your text to the shorter `a`.

### Project icons

A project row in the project quick-open shows the project's own icon when its repository has one, ringed in the project's colour, and its initials otherwise. When you add a project, and each time omp-ui starts, omp-ui looks for a favicon or app icon at the usual places: `favicon.ico`, `public/favicon.*`, `app/icon.*`, `app/favicon.ico` (also under `src/app/`), `static/favicon.*`, and `assets/icon.*`. It takes the first one it finds that is a real image, and prefers an SVG over a PNG in the same place. Large SVG, GIF, and WebP files (over 16 KB) are skipped.

To change it, open **Project settings → Icon**. **Choose image…** uses a PNG, JPEG, ICO, SVG, GIF, or WebP file of up to 1 MB, shrunk to a small icon. **Detect from repository** looks again. **Use initials** keeps the initials; omp-ui then stops detecting for that project until you pick **Detect from repository** again. A joined remote instance's project gets its icon from the machine that owns it, and changing it there changes it for everyone who joins that machine.

### The session list

The sidebar lists sessions, not projects. Its main list holds every live session — project sessions, chats, and sessions on joined [remote instances](remote-instances.md) — with the most recently opened on top. Each session is a tile. Its first line shows its project — the project's icon or initials in the project's colour, or a neutral *chat* mark — the machine for a remote session, the session's state, and how long ago it last changed. The second line is the title. A third line appears for an exit word or other details, followed by a *plan* chip in Plan mode, an *impl* chip on a plan implementation, and the private lock. The worktree branch, model, and thinking level are not on the tile by default; hover the tile to read them in its tooltip, or show them again in **Settings → Session rows**. When a session waits on you, the tile quotes the question it asks or the title of the plan ready for review. Hover a tile, or tab into it, to reveal its actions at the top-right. Rows stay in the order sessions were opened; there is no manual order. A plan-implementation session also gets a button that opens its planning session. Rows in the **Settled** section stay compact: one title line and a state-first meta line that names the project. The **Needs attention** cards above the list lead with the same project line, and the session header shows the project as a chip in its colour. When a session's agent dispatches work to other sessions, its tile (or its Needs attention card) gains a **dispatch tether**: a collapsible line counting them, then one line per unsettled session — at most four before *+N more* — with settled ones folded behind *+N settled*; click a line to open that session. Each dispatched session's project line shows a ↳ marker with its dispatcher's icon, its hover actions include *Open dispatching session*, and its session header's *↩ Dispatched by …* chip opens the dispatcher.

Every settled owned session — settled by hand, idle-hibernated, finished, archived, or missing — waits in the **Settled** section at the bottom of the sidebar, collapsed by default (while unsettled sessions stay in the main list or **Pinned** across app restarts and reboots and resume when you click them). Directly above it, the **Working** section lists sessions in the middle of a turn; it stays visible with a count of zero when nothing is running. Click a section's header to open or close it; omp-ui remembers the choice. The search box at the top filters both lists by session title, plan, project, or machine name, and shows **Settled** expanded while you type.

When you are done with a session, **Settle** it: hover its row and press the check button, or choose **Settle** from the row's right-click menu, the session title menu, or the command palette. Settling stops the session's process without an exit card and moves the row to **Settled**; a snoozed row leaves **Snoozed** too. Settling a session in the middle of a turn asks first, because it interrupts that turn; turn the question off in **Settings → General**. Changed your mind? A toast with **Undo** appears after each settle, and `Mod+Z` (with the cursor outside a text field) resumes the most recently settled session, even after the toast closes. Undo covers settles made in this window since omp-ui started. Settling a joined remote instance's session stops it on the machine that owns it.

A worktree session shows its pull request once one exists for its branch: the row and the session title bar carry a chip like **#985 open**, which also reads **draft**, **merged**, **closed**, or **CI failing** when the latest checks fail. Click the chip in the title bar, or the pull request button in the row's hover actions, to open it in your browser. omp-ui reads pull requests with your GitHub CLI (`gh`), so `gh` must be installed and logged in on the machine that owns the session; a pull request you open with `gh pr create` or on GitHub appears within a minute while omp-ui has focus, or right away with **Check pull requests now** in the session title menu. When every pull request of a session is merged, omp-ui settles the session for you and shows the usual toast with **Undo**. Turn that off for one session with **Settle when pull requests merge** in its title menu, or for every session in **Settings → General**.

To act on several sessions at once, select them. `Mod+click` a row to add it to the selection or take it out; `Shift+click` adds every row between the last row you picked and this one, within the same section. Selected rows are highlighted, and `Escape` clears the selection. With two or more rows selected, a selection bar replaces the sidebar footer with **Settle**, **Snooze** (including the timed choices), **Unsnooze**, **Retitle**, and **Delete…**. Each button shows how many of the selected rows it applies to and skips the rest: **Retitle** applies only to running native sessions, and **Snooze** and **Unsnooze** appear only while the **Snoozed** section is on. **Delete…** asks once for the whole selection, and so does a **Settle** that would interrupt running turns, and the delete confirmation lists each session. A multi-row settle is one Undo. Rows from different joined remote instances can be mixed; each acts on the machine that owns it, and any rows that fail are listed together in one notice.

### Project pages

Every project action lives on the project's page in the project quick-open. Press **New session** in the sidebar header (or `Mod+Shift+N`), highlight a project, and press `→` with the caret at the end of the search box — or click the row's arrow button. The page lists **New session**, **New terminal session**, **New private session**, **New untrusted session**, **New session…** (the [New session dialog](#start-resume-and-stop-sessions) that starts work here or on the fleet), **Open in VS Code** (when installed), **Open in Files**, **Open in Terminal** (when a launchable system terminal is found), **Experiments** and **New experiment…** (when experiments are enabled), **Project settings…**, and **Remove project…**. Type to filter the actions, press `Backspace` on an empty search to return to the project list, or press `Escape` to close. When the same repository is checked out on several machines, its row's subline names each of them, and the composer's machine chip picks which one the new session runs on.

Terminal opens the host's terminal with its shell in the project root. All three open targets start from the environment omp-ui was launched with, without the AppImage's own variables, so a terminal opened inside VS Code or the file manager behaves as a native one. They appear only for projects on this computer, and never in the [compact shell](#command-palette-and-compact-shell).

You must settle a project's live sessions before removing the project. Removal deletes the project registration and all of its session records, then attempts to force-remove the recorded omp-ui worktree checkouts. Uncommitted changes in a removed checkout are lost, but its branch and commits survive. Removal does not delete transcripts, artifacts, or files in the registered project. A failed worktree cleanup does not stop record removal.

### Chats

A **chat** is a native session with no project, for conversation not tied to a repo. omp-ui runs each chat in a fresh scratch folder under its app-data directory. Start one from the project quick-open's **Chat** row: `Enter` starts a chat, and its page (`→`) offers **New chat** and **New private chat**. The command palette offers the same two actions from anywhere. Chats list in the sidebar alongside project sessions, labelled *chat*, and chat tabs share the tab strip with every other tab.

A chat tab hides what only makes sense in a repository: the branch and worktree chips, the **Diffs** and **Plans** panes, and the Build/Plan control. A chat always runs in Build mode; `/plan` shows a notice instead of switching. Memory a chat writes goes to omp's global memory bank rather than a project's. Branching and deleting work like any session; deleting the last chat that uses a scratch folder deletes the folder. Chats are local to this computer: joined remote instances do not see them. A chat can start sessions in your projects, including read-only Plan-mode sessions, through omp-ui's fleet tools; they are always available in a chat, and each call follows your approval mode. When work needs a repository that is not a project yet, the agent can ask omp-ui to add it: a **project request** card in the session shows the folder or repository, any `.omp` extensions, hooks, tools, MCP config, or `.env` it found, and for a clone a **Choose folder…** button for where to save it. Only **Allow** adds the project; **Deny** or Escape refuses, and the agent tells you what that repository needs instead. Private sessions, Plan mode, and sessions another agent dispatched never raise one.

### Start, resume, and stop sessions

Press **New session** in the sidebar header, or `Mod+Shift+N`, to open the **project quick-open**. It lists your projects, the **Chat** row, **Add project…**, and a **Register project on** row for each joined remote instance. The focused tab's project comes first — or the **Chat** row when a chat, or nothing, is focused — so a single `Enter` starts another session like the one you are in. `Enter` starts a session in the highlighted project in the app's Default session mode, `Shift+Enter` opens the New session dialog for it, and while the search is empty `Mod+1` through `Mod+9` pick a row by position. When the sidebar is collapsed, the title bar shows the **New session** button instead. You can also start a session from a [project page](#project-pages), the command palette, or `/new` in the native composer. `/new` opens a new live session in a new tab; it does not reset the current tab in place. To skip the quick-open and start a chat directly, press `Mod+Shift+O`.

Choose **New terminal session** when you want OMP's TUI. Choose **New session…** — the **New session dialog**, the one form that starts work here or on the [fleet](remote-instances.md#dispatch-work) — when the work must run in a separate checkout: pick **New worktree** as its workspace, and the [worktree sessions](#worktree-sessions) section explains its persistence and deletion rules. An optional first prompt rides along; left empty here, the session simply starts idle. `Mod+O` opens the dialog directly, seeded with the focused tab's project, even mid-draft in the composer. A focused terminal — a terminal tab or the console drawer — keeps `Ctrl+O` for itself, because OMP's TUI expands tool output with it; click outside the terminal first.

To start several sessions without leaving the one you are in, **start them in background**. In the New session dialog, press **Start in background** or `Mod+Alt+Enter`: the session starts with your prompt, but focus stays on your current tab. The dialog stays open and clears its prompt and title, ready for the next ask. A fresh worktree launch picks a new branch name for the next one. From a fresh session's empty composer (the hero), `Mod+Alt+Enter` does the same in that session's project, machine, mode, and workspace choice, while the session you typed in stays unprompted. Each new session appears in the sidebar and moves through **Working** like any other. If its first prompt cannot be sent, the new session's transcript says so, and a toast names it with an **Open session** button.

Select a dormant or archived owned session under **Settled** to resume it. omp-ui restores an archived transcript before resuming. If an agent exits, use **Resume** in the sidebar or the session's exit screen. A session marked **missing** still has a record, but omp-ui cannot find its files, so its only available action is deletion.

**Settle** and **Delete** have different effects:

- **Settle** stops the owned process and its drawer shell. The session record, transcript, artifacts, and worktree remain, so the session is resumable.
- **Delete session** stops a live agent, removes the record, and irreversibly erases the entire lineage from the active and archive roots. For a worktree session, deletion also attempts to force-remove its checkout; a worktree branch already in its base is deleted with the session, while an unmerged branch and its commits survive. Deleting a session that is the source of plan-implementation handoffs also deletes every session descended from it; the confirmation names them and their count before you confirm. With **Skip the delete confirmation** on, that family is erased at once unless one of its sessions runs in a worktree, which always asks.

Read the confirmation before deleting. Deleting one row may erase more than one transcript when OMP switched sessions inside that lineage. This cannot be undone.

### Continue on another host

Right-click an owned project session with a saved transcript and choose **Continue on host…** to move it to another joined fleet host (issue #1858). The dialog lists that repository's existing checkouts on other joined hosts, and — when the source checkout has a web remote — a **Clone and move** option for hosts without a checkout. A live native session must be idle in a Ready state (not mid-turn, awaiting an answer, pending a plan review, stalled, or a terminal session); it is stopped before moving and resumes on the target host when the move completes. A dormant, archived, or snoozed session moves without stopping anything and arrives dormant on the target.

A worktree session carries its transcript, session settings, branch commits, uncommitted tracked edits, and untracked non-ignored files (up to 64 MiB in total) to a new worktree on the target host. Ignored files stay on the source host, submodules are not carried (run `git submodule update --init` in the new worktree if needed), Git LFS files arrive as pointers, and dirty submodule changes are refused. A checkout session carries only its transcript and session settings; commits and uncommitted edits stay on the source host. Chats are host-local and never offer the action, and **Migrate…** remains the same-host transcript copy.

The source row becomes read-only and says **Moved to &lt;host&gt;**; clicking it, or choosing **Open on &lt;host&gt;** from its menu, jumps to the target row, which says **Moved from &lt;host&gt;**. The source copy keeps its transcript, artifacts, and worktree on disk and refuses to resume. Both hosts must run the desktop app with omp 18.10.0 or later; Host Lite and older hosts refuse the move at call time.

## Native transcript workflow

The native transcript is derived from OMP's event stream. The session file remains the source of truth, and omp-ui does not rewrite it. The transcript renders user and assistant content, thinking, tool calls and results, advisor findings, notices, IRC activity, and lifecycle markers. A failed `edit` card names the reason OMP refused it — such as **stale tag** or **unseen lines** — beside its **Error** chip (OMP 18.13.0 or later). A usage receipt under a completed assistant response starts with its requested model and, when OMP supplies it, names the routed upstream provider inline. Collapsed, it shows only the model, the reply's duration, and its cost (plus a stop word such as *interrupted*); hover it for the rest, or click it for the full line: tokens, cache reads, cost, time to first token, duration, and decode tokens/s (shown when both timings are present). **Less** folds it again. Hover the expanded receipt's time for the provider response ID when OMP supplies it. For `openrouter/auto`, OMP's event does not reveal the model OpenRouter selected, and omp-ui does not infer it. Scroll away from the bottom to pause following; return to the bottom or use **Jump to latest** to follow new output again.

Lookups the agent runs together in one step — file reads, searches, web searches, and vault reads — fold into one card titled by what they did, such as **9 files read · 2 searches** ([#1186](https://github.com/LankfordAI/omp-ui/issues/1186)). Expand it for one line per call, and click a line to open that call's full card. A call that failed, was cancelled, or carries advisor notes stays its own card. Lookups from separate steps stay separate, because each step's thinking and usage receipt sit between them.

A `task` card whose subagent reads its instructions from a file (OMP 18.14 `task.file`) lists that file under **task file**, one row per file-backed item with the item's name, and adds the SHA-256 OMP recorded for the file's bytes when the subagent started (hover it for the full hash). Items given inline instructions keep the inline text as before.

A bash card shows its execution directory on a **cwd** row under the command ([#1093](https://github.com/LankfordAI/omp-ui/issues/1093)). It prefers OMP's resolved `details.cwd` (OMP 18.18.0 or later), whether from an explicit argument or a leading `cd` the executor hoisted. Without that metadata, a valid explicit `cwd` argument appears as **cwd (requested)**, including on older binaries. The command stays exactly as written. If neither source supplies a valid directory, the row is absent; the card never infers one from the project root.

On OMP 18.14 or later the agent can reply to you mid-task without ending its turn: it writes Markdown to `out://`, with the `write` tool or with `> out://` from bash. The transcript shows each reply as assistant prose. A `write` to `out://` appears as prose that streams in as the model writes it, with no tool card. Replies from bash appear under the command's card. OMP turns `out://` off outside its own TUI, so omp-ui switches it on for native sessions by setting `out.enabled` (`omp-ui-out.yml`). If your OMP config sets `out.enabled` itself, omp-ui uses your value. Terminal tabs already have it on.

### Use the Session HUD

The **Session HUD** runs across the top of a native tab. It shows liveness, the session title, and status chips. Click the title to open the title menu: rename the session or retitle it from the transcript; the View toggles for the console and the browser pane; the Session actions to fork the session into a new tab, open the session tree ([rewinding and the session tree](#rewinding-and-the-session-tree)), start a new session, and compact now; the Share actions to export the transcript as HTML, publish an encrypted snapshot, write a redacted copy, and Multiplayer, which on a native tab opens the dialog that explains hosting needs a terminal tab; the Capabilities viewer; the modes panel (title menu → Queue modes & retry…); and a refresh of runtime state and statistics. On desktop, the context meter, **Compact now**, **Auto-compact**, and whole-session spend live in **Session card → Session details** ([Session card](#session-card)); on compact screens they also appear in the session-actions sheet. When omp's spend cap (`session.maxCost`) stops a session, a rose *Spend cap reached* chip joins the status chips, and omp's stop notice in the transcript (and the cap row in the compact sheet) opens **Settings → omp → Spend caps**. The chip clears when omp admits the next turn. A goal chip shows the session's OMP goal and its token use, and opens goal controls when clicked ([goal mode](#goal-mode)). A loop chip tracks an active `/loop` run and offers **Abort & pause** ([loop mode](#loop-mode)). A worktree chip names the effective branch. When two or more steady chips show at once — the worktree chip, an active goal, loop, vibe, `jobs`, autoresearch, `fast`, or a pinned approval mode — they fold behind one **N active** chip; click it for a popover that holds them, each still working as it does in the row. Attention and identity chips (remote instance, dispatcher, usage limit, quota and metered kWh/USD windows, spend cap, pull request, and a paused or over-budget goal) never fold and come first in the row. While OMP background jobs run, a `jobs` chip counts them, shows the freshest job widget's headline figure, and opens the Session card's Jobs page when clicked ([Session card](#session-card)). A `fast` chip appears when OMP's fast mode is enabled or active; the modes panel (title menu → Queue modes & retry…) and the compact session and prompt-options sheets carry the always-available fast-mode toggle. Fast mode asks OMP's provider for priority serving: when the provider declines it, the setting stays on and the control reads `on — provider declined` — one click retries the attempt. OMP's slow mode shows no chip: it is toggled with OMP's `/slow` command (omp 18.6.3 or newer, on models that support it). When your account is past its usage limit, a stage chip names the stage — `wrap-up` for the short allowance past the limit, `low-priority` for slow-lane serving — with the local reset time and remaining allowance in its tooltip; it disappears when the window resets and state refreshes.
While auto-compact is on, a notch in the context meter on **Session card → Session details** marks the token count where OMP auto-compacts — by default the window minus the larger of 15% of the window and the reserve — and hovering shows the exact value. The threshold is tunable in **Settings → omp → Context** via `compaction.thresholdPercent`, `compaction.thresholdTokens`, and `compaction.reserveTokens`; changing one moves the notch without restarting anything. When `compaction.modelThresholdsEnabled` is on (the default), the notch also honors `compaction.modelThresholds` for the session's current model (`provider/model-id` or a `provider/*` selector): a plain number there is a base window OMP compacts at 85% of — unless `compaction.thresholdPercent` says otherwise, or the entry is the exact-trigger `f<tokens>` form, which compacts at that count regardless. Switching the session's model moves the notch.

Manual compacting summarizes the current context. The transcript records it as a pair of markers: **compacting context** when the request goes out and **context compacted** when OMP confirms the new boundary. A large context can take minutes for that summary — the Session HUD reads *compacting* the whole time, and slow completions name their duration in the marker. If the Session HUD shows its command-timeout banner first, that is a budget notice, not a failure: the banner retires itself when OMP's confirmation lands. Auto-compaction lets OMP compact when the context window fills. Export writes an HTML transcript and adds a notice with the path. **Fork into a new tab** copies the full transcript into a new lineage and opens it in a new tab; the source session and its process stay untouched. The fork's sidebar row and header carry a *fork* chip naming the original, and opening the original while the fork is running asks whether you meant the fork.

The modes panel's queue controls set separate policies for steering messages, follow-ups, and tool interruption. Steering and follow-ups can drain one at a time or all at once. Interruption can stop an in-flight tool immediately or wait for it to finish.

The modes panel's approval row also offers **Ask and remember** (`always-ask-cached`) on omp 18.12.3 or newer: every tool still asks, but the approval card can remember the answer. When omp offers a folder or file grant, the card lists those choices above **Allow once**. Turn on the **In every session** switch to make the grant permanent instead of lasting for this session only; the buttons then show omp's "Always …" labels. To forget remembered approvals, use **Forget remembered approvals** in **Settings → omp → Tool approval** while a running native session is focused, or type `/forget-approvals`.

On an approval card for a standard tool call, **Deny with reason…** opens a single-line input so you can tell the agent why you denied the call (up to 500 characters). The reason is delivered to the model without running the tool.

An **untrusted session** (started via **Untrusted project** in the New session dialog or **New untrusted session** on a project page) passes `--untrusted-project` to omp so project config, instructions, extensions, and language servers are ignored, and omp-ui skips project overlays, worktree setup commands, and agent session-dispatch tools. The mark is permanent for the session's lifetime and inherited by forks, swarm workers, and linked sessions. Note that this is not a sandbox: the agent's own tools still run under your approval mode, and downgrading to an older omp-ui build that ignores the stored mark would resume the session as trusted.

### Write in the composer

The composer controls what the next native turn receives:

- Inline code and fenced code blocks format as you type ([#1222](https://github.com/LankfordAI/omp-ui/issues/1222)). Type matching backticks around inline code, or type three backticks at the start of an empty line to open an editable code box with the caret inside. `Enter` adds a line in the box and exits on the closing fence; `Shift+Enter` always adds a line there. To exit from directly above the paired closing fence, type three backticks on their own line. You can also paste a Markdown fence with a language label. Copy and Send preserve the Markdown, including the fences and indentation. Slash commands, shell commands, and free-text answers in the composer stay literal.
- The composer uses the same **options pill** and setting groups on desktop and compact screens ([#1116](https://github.com/LankfordAI/omp-ui/issues/1116)). The pill reads mode · model · thinking, and on desktop git projects the branch chip joins it as its own branch segment ([#1468](https://github.com/LankfordAI/omp-ui/issues/1468)). It opens an anchored popover on desktop and a bottom sheet in the compact shell: model; thinking, with an always-visible level slider and an *auto* switch; fast mode; mode (Build/Plan); and advisor, with its own switch and a *Restarts session* note because changing it restarts the session ([#1138](https://github.com/LankfordAI/omp-ui/issues/1138)). The Workspace footer holds the machine control on desktop, and both the branch and machine controls (including worktree preparation and Finish worktree when applicable) in the compact sheet. Compact keeps its queue, live voice, stash, and send/abort actions. Nested menus expand inside a scrolling sheet or a height-constrained desktop popover, so short landscape screens can still reach every setting. The desktop `+` menu attaches files, starts dictation or live voice, and starts a `/` command, an `@` file mention, or a `!` shell command; compact keeps its attachment button.
- Options belong to the displayed session ([#1117](https://github.com/LankfordAI/omp-ui/issues/1117)); a hidden settled or disconnected tab cannot open another sheet or dismiss its options. A plan review hides the composer's options while it owns the view. Crossing the compact/desktop breakpoint dismisses open options and nested pickers cleanly without clearing the draft or changing the selected session.
- Pick the main model and thinking level in the options pill. The thinking slider's *Auto* switch hands the choice to OMP, which classifies each prompt with its judge model and runs the turn at the level that resolution picked. Each level has its own colour, from cool at the lowest effort to warm at the highest; under `auto` the slider shows the level the current turn resolved to as a dashed track. While `auto` is set the pill reads `Thinking: auto`, the tooltip shows what the current turn resolved to, and the Session pane's thinking row reads `auto → level`. Changing the model keeps `auto`. With **Default auto thinking** on (Settings → General), a fresh session starts on `auto` even in a project that remembers a level; the manual pick still applies to the current session and is remembered for when the setting is off. Forked sessions also start on `auto` while the setting is on.
- When the current model has a priority-serving tier — including OpenRouter rows whose slug names an OpenAI (`openai/…`) or Gemini (`google/gemini…`) model ([#710](https://github.com/LankfordAI/omp-ui/issues/710)) — or the session already carries fast-mode state, a fast-mode row joins the options pill's popover ([#689](https://github.com/LankfordAI/omp-ui/issues/689)). Anthropic fast serving on OpenRouter is a separate `-fast` model slug — a pricier model switch, not this toggle — so the row stays hidden on `anthropic/…` OpenRouter rows. In the prompt-options sheet the same toggle then sits beside model and effort; otherwise it stays in the sheet's session section as before. The Session HUD chip and modes panel are unchanged. A fast mode the provider declined still reads `on — provider declined` with one-click retry.
- Toggle the advisor, then choose its model and thinking level. Changing the advisor state, model, or thinking level restarts and resumes the session because OMP binds them at process startup. The session transcript remains intact.
- Switch between Build and Plan. This is an in-process change and keeps a half-written draft in place.
- Use the branch chip to inspect or switch local branches, pull a branch that is only behind its upstream, create a branch, or prepare a worktree before the first prompt. On desktop git projects it joins the options pill as its branch segment, showing the current branch and how far it trails its upstream; in the compact shell it sits in the prompt-options sheet's Workspace footer.
- When the repository is checked out on another machine too, use the machine chip in the options pill's footer to move the session there before the first prompt ([#936](https://github.com/LankfordAI/omp-ui/issues/936)). omp-ui starts a fresh session on that machine's checkout, carries your draft text, images, and documents (a document attached only by path is dropped with a warning, since that path does not exist there), keeps the private and Plan settings, and removes the empty session it replaced. Model and advisor follow the target project's defaults. A machine whose instance is not connected is listed but disabled. The chip disappears once you send a prompt, prepare a worktree, or the session gains a lineage.
- Comment on part of the transcript instead of quoting it by hand ([#983](https://github.com/LankfordAI/omp-ui/issues/983)). Select text in a reply, a tool card, or your own prompt, then choose **Comment…** from the right-click menu or press the **comment** button that appears beside the selection. Type your comment (optional; `Enter` saves, `Shift+Enter` adds a line) and the quote and comment become an **annotation** chip in the draft. Add as many as you like before you send; remove one with its ✕. The annotations go out ahead of your typed text, and your message in the transcript shows them as chips. They stay in the draft across tab switches, come back if the send is refused, and stay put through a `/` or `!` command. In the plan review, the same action on the plan's text adds the annotation to the revision box.
- Hand another session to this one as a reference ([#984](https://github.com/LankfordAI/omp-ui/issues/984)). Drag a session's row from the sidebar onto a native composer, or type `@` and pick it under **Sessions** above the files. The session becomes a chip in the draft; hover it for its id, machine, and transcript path, and remove it with its ✕. On send, the agent gets the session's title, id, machine, and the path of its saved transcript, with a hint to read the file or use `archive.session(path)` without resuming the session. For example, ask "what did the referenced session decide about retries?" Your message in the transcript shows the chip. Only sessions on the same machine as this one can be referenced: dropping a joined remote instance's session here, or one with nothing saved yet, says so instead. A live session can be referenced; the agent reads its transcript as it is when you send.
- Park a draft and pick it up in another session with the **draft stash** ([#989](https://github.com/LankfordAI/omp-ui/issues/989)). `Mod+Alt+S`, or **Stash draft** in the `+` menu (the prompt-options sheet in the compact shell), moves the whole draft — text, images, PDF documents, and annotation chips — into the stash and clears the composer. With the composer empty, the same shortcut or menu row opens the list of stashed drafts, newest first, each with its first line, how many attachments it carries, and how long ago you stashed it. `Enter` or a click moves the selected draft into this composer; `Delete` or a row's ✕ removes it. The stash belongs to this window or browser, not to a session, and survives restarts. A document attached only by path (after a rewind or an edited queue entry) is read back into the stash, so it attaches again on whichever machine owns the session you apply it to; if that file is already gone, the draft stays in the composer with an error.
- Add image **attachments** from the `+` menu (the paperclip in the compact shell) or by pasting an image. An image-only draft is valid. A text-only model shows a warning because OMP would drop the images.
- Draw beside the conversation with **Canvas** ([#1946](https://github.com/LankfordAI/omp-ui/issues/1946), [#1975](https://github.com/LankfordAI/omp-ui/issues/1975)). Click **Open canvas** in the composer's `+` menu / prompt options to draw beside the transcript and composer, and click **Focus canvas** (or press `Escape`) to expand and return without losing your place. Press `Ctrl+V` / `⌘V` while Canvas has focus to paste images directly onto a private canvas (reusing the selected untouched blank, or opening new private canvases in the switcher for existing work, shared canvases, or multiple images) without changing your draft until you click **Add to prompt** ([#2009](https://github.com/LankfordAI/omp-ui/issues/2009)). Drag the Canvas's left edge to resize it, or double-click the edge to reset it. Private canvases (**Only you · This window**) live only in the current window — hiding keeps them, while closing the window, removing the tab, or choosing **Discard private canvas** deletes them. Click an image thumbnail in the composer to mark it up and **Save markup** in place, or enlarge a conversation image and choose **Mark up**. The tools are pen, arrow, box, text, and eraser (`P`, `A`, `B`, `T`, `E`), in three widths and up to six colours; `Mod+Z` undoes, `Mod+Shift+Z` redoes, and `Mod+Enter` runs **Add to prompt** / **Save markup**, which captures a flattened snapshot into your draft.
- Collaborate directly with the session agent on **You + agent** canvases (between **Only you · This window** and **Shared with session** in the Canvas switcher). Creating or copying a sheet (**Copy to You + agent…** from a private sheet preserves individual marks and the base image independently) saves the drawing under the tab without granting permanent agent access. Choose **Off**, **View**, or **Edit** for *All You + agent canvases in this session*; access is live-only (Plan mode caps tools to View, switching sessions or enabling Multiplayer sharing revokes access, and closing the pane alone does not). Use **Send to agent** or `@` mentions (`[Canvas sa_…]`) to send a live reference rather than a flat snapshot; deleting the tab deletes its You + agent canvases.
- Draw together in Multiplayer with **Shared with session** canvases ([#1955](https://github.com/LankfordAI/omp-ui/issues/1955), [#1975](https://github.com/LankfordAI/omp-ui/issues/1975)). Use the Canvas pane's titled **Canvas ▾** switcher to create a new shared canvas, import a shared image, rename or delete a shared canvas (**Delete for everyone**), or use **Share a copy…** on a private canvas to publish a one-way flattened copy (your private original stays private and later edits never sync). Everyone with session access sees shared canvases and live pointers; collaborators can draw and viewers can watch. **Add to prompt** puts a flattened snapshot in your own draft. Shared canvases stay on the host's computer until the host deletes them, the session is deleted, or Multiplayer is turned off.
- Let the session agent draw on **Shared with session** canvases ([#2017](https://github.com/LankfordAI/omp-ui/issues/2017)). The host chooses **Off**, **View**, or **Edit** under **Agent access** in the Canvas pane or the **Canvas ▾** switcher; it starts at **Off** and covers all shared canvases in the session. Guests see the level and cannot change it. People and the agent can draw at the same time, and undo only takes back your own marks. The agent cannot create, rename, or delete shared canvases. The host, and collaborators who can draw, can use **Send to agent** or an `@` mention (`[Canvas sk_…]`) to point the agent at a canvas. With **Edit** on, anyone who can prompt the agent can direct what it draws. Access ends when nobody else can open the session, when the session's process stops, or when you switch sessions; Plan mode lowers it to **View**, and you raise it again yourself. With **Tool approval** set to `write`, which sharing with collaborators uses, the agent's shared canvas calls run without an Approval card because this setting is your consent; `always-ask` and `always-ask-cached` still ask. Files and commands are not affected. Sessions on joined machines are not supported yet.
- Dictate instead of typing with the microphone button (issue #647). Click, speak, click again — or wait for the 60-second cap — and the transcript lands at the caret of your draft, never sent: edit it and press Enter yourself. Escape while recording discards the take. Or hold `R` while focus is outside any text field or terminal to talk, release to transcribe; Escape or switching away discards the take (issue #707). Terminal (PTY) tabs are excluded — OMP's TUI keeps its own hold-Space. Enable the button under Settings → General → Voice input and choose the model under Dictation model; recordings are transcribed by that provider from the main process, so no key reaches the page.
- Leaving the tab of a session whose live voice you started parks the call ([#811](https://github.com/LankfordAI/omp-ui/issues/811)): the microphone closes — omp-ui never listens to a session you are not looking at — but the intent stays armed, and the sidebar row keeps a dim speaker. Coming back opens a fresh call that already knows what you talked about; if the agent finished work while you were away, it greets you with the results, and the row shows an accented speaker until it has. An explicit stop is the only thing that ends the intent.
- Live voice is hold-to-talk ([#966](https://github.com/LankfordAI/omp-ui/issues/966)) with talk-lock and client-buffered long turns ([ADR-0109](adr/0109-live-voice-turn-control.md)): the call starts with the microphone closed, and the composer reads *Hold R to talk*. Hold `R` while focus is outside any text field, or hold the capsule's mic button, to talk, and release when you are done. Press `Shift+R` or click **Lock** on the capsule to toggle **talk-lock**, which stays open across window switches until you unlock (`Shift+R`, `R`, or **Send**) — press `Escape` to cancel a buffered take without sending. When Voice input (dictation STT) is enabled, omp-ui buffers and transcribes phrases locally while keeping the realtime microphone muted so thinking pauses never cut off long prompts; without STT configured, live voice falls back to raw WebRTC audio and shows *Split mid-hold* if the realtime server closes a turn early during a pause. The call stays open while the agent works and speaks the result when it finishes.
- Running an approved plan in a **Fresh session** or **Worktree session** while live voice is on carries the voice intent along ([#808](https://github.com/LankfordAI/omp-ui/issues/808)): the planning session's live session stops and its armed intent moves to the implementation session, which starts its own call. The realtime conversation itself does not follow — the plan is what the new session knows.
- Live voice runs on the device you talk from ([#968](https://github.com/LankfordAI/omp-ui/issues/968)): a remote browser or a joined remote instance's tab opens its own microphone and speakers, and only the call's setup and controls go through the machine that owns the session. A plain `http://<lan-ip>` browser origin has no microphone, so it offers neither live voice nor dictation; use `http://localhost` or HTTPS.
- A live call that never gets past `connecting…` ends on its own after about 20 seconds with an error in the live strip — no app restart needed ([#827](https://github.com/LankfordAI/omp-ui/issues/827)); click `live` to retry. A stop whose response never arrives ends the call the same way, so a wedged call never blocks the next one.
- Type one of OMP's magic keywords — `ultrathink`, `chillax`, `orchestrate`, `workflowz`, `jevify` — as a standalone word and the composer lights it with its own gradient: OMP will attach its hidden steering notice to the turn (`chillax` asks for brief reasoning and drops thinking to the model's lowest effort on models that take per-message effort; it glows once your OMP build actually ships the keyword). The glow is honest — a word lights only when OMP will actually fire, i.e. its `magicKeywords.*` setting is on and the session has the tools it needs (`orchestrate`: `task`; `workflowz`: `task` and `eval`; `jevify`: `eval`). Toggling a tool in the Capabilities viewer updates the glow within about two seconds.
- Type `/` at the start of the draft to search OMP and omp-ui slash commands. The slash palette completes in two stages: while you type the command word it searches the whole roster; once the word is followed by a space, a command with subcommands — `/goal`, `/mcp`, `/todo`, `/compact`, `/memory`, and the rest OMP advertises — lists only those, filtered by what you type next. `Tab` or `Enter` accepts the selected row: a row that needs an argument completes the line and leaves the caret after it; any other row runs at once. Type an argument no subcommand matches and the palette steps aside so `Enter` runs the line as written. A slash-command line runs as a command, not as a prompt, and does not send attachments. omp-ui supplies `/new` and `/plan` as native actions, and runs the `/goal` family through OMP's native goal command rather than sending it as prompt text.
- While you type a word at the end of a native-session draft, omp may suggest the rest of it as dim ghost text — inside a slash command's argument too, just not the command word itself. `Tab` takes it with a space (a following space or closing punctuation replaces that space), `→` takes it without one, and typing something else ignores it. omp learns from both. The engine follows omp's `spelling.autocomplete` setting; `off` disables it, and an omp older than 18.4.9 shows no ghost text.

Start a draft with `!` to run a shell command without a model turn. Its shell row reports omp's recorded output cuts when available: elided lines and bytes, column-truncated lines, the per-line UTF-8 byte limit, and the affected artifact line range. omp-ui preserves previews omp already truncated. Otherwise its 64 Ki-character display cap reports how many characters it omitted separately. Reopened sessions show the provenance omp saved; omp 18.17 does not save the column-dropped byte count or column-truncated line count, so those facts appear only on the live result. Older output without provenance keeps the generic truncation notice.

HTML artifacts (charts, tables, small simulators the agent renders) appear directly after the agent's final reply, as the last item in the turn, not where the agent made them mid-run. While the run is still working, a one-line note holds the place; the figure appears when the reply lands. A call that failed stays where it happened and shows why ([#1141](https://github.com/LankfordAI/omp-ui/issues/1141), [#1277](https://github.com/LankfordAI/omp-ui/issues/1277)).

A new native session gets an **auto-title** as soon as you send its first substantive prompt: omp-ui hands the naming to OMP's own `/rename` the moment the prompt is admitted, so the row names itself while the first turn is still streaming, the way the terminal UI titles. A request you speak through live voice names the session a few seconds after the agent starts answering, because OMP's renamer reads the agent's reply rather than the spoken request; only the window or browser that started live voice sends the rename. The name comes from the small model OMP's config binds digesting the conversation. If the first shot declines, OMP-ui retries at later turn ends. Bare greetings and acknowledgements do not consume the title opportunity: when the first prompt is one of them, the window that sent it waits instead, and the session titles itself from the agent's first substantive answer — once its thinking and reply carry enough substance for OMP's renamer (the same reading-depth bar the terminal UI defers to), without waiting for you to type again. A greeting answered with a greeting leaves the row unnamed, and first-title ownership is shared across windows: whichever route — this answer-based rename or another window's prompt-driven early rename — claims it first is the one that dispatches, so two windows never send the rename for the same session (later retries and replan refreshes still follow, as always) ([#1090](https://github.com/LankfordAI/omp-ui/issues/1090)). When the session was seeded from an approved plan, the plan names it: the row reads the plan's title, never the implementation prompt that carried the plan. A session you already named — by hand or from a resumed listing — keeps that name.

**Re-titling** asks again what a session is about once its title has outgrown the work. Choose **Retitle from transcript** in the Session HUD's title menu (on a compact screen, hover the title in the session-actions sheet for the retitle button), or run **Regenerate session title** in the command palette; either runs OMP's bare `/rename`, whose result row in the transcript reports what the engine decided. It needs a running session — a dormant or hibernated one answers with a notice; resume it first, then re-title. A title you typed by hand is never overwritten by the automatic path. Terminal tabs keep omp's own titles and offer no retitle action.

### Steer, queue, interrupt, and abort

Outside a fenced code block, `Enter` sends a new prompt when the agent is idle and steers the current turn while it is running. Inside a code block, `Enter` edits or exits the block; use **Send** to send from there. `Mod+Enter` queues a follow-up for the next clean turn, and `Mod+Shift+Enter` aborts the current turn and sends the draft as a fresh prompt, even when the caret is in code. `Escape` aborts a running agent without sending the draft; on OMP 18.6.3 or newer it also returns every queued message — steers and follow-ups, attachments included — to the composer draft, where you can edit and re-send them. Older runtimes abort plain. On the desktop, the steer button's menu holds queue and interrupt & send with their shortcuts; the round rose button stops the turn.

OMP delivers a steer at the next tool boundary. On OMP 18.14 or newer, a GPT model on the Codex WebSocket can take a steer while its response streams, but only with **OpenAI live steering** (`providers.openaiLiveSteering`) turned on under **Settings → omp → Providers**. OMP ships it off, because some Codex turn lanes reject in-flight messages; OMP then retries the message as a turn of its own. Until the setting is on, a steer sent during a long GPT reply waits in the queue under **steering** until the model calls a tool or the turn ends. Hover that queue heading for the same note.

The queue count covers all displayable queued work, not only user follow-ups. It can include steers, advisor cards, custom entries, and deferred items. After a user interrupt, follow-ups do not drain automatically; they remain **parked** until you send an explicit new prompt. The composer and Session pane label an idle non-empty queue `parked: N`.

On omp 18.4.6 or newer, clicking the queue chip lists the queued steering and follow-up messages. **Promote** moves a follow-up into steering: while the agent runs it is delivered at the next tool boundary, and while the agent is idle (including parked after an interrupt) it starts a turn right away. On omp 18.6.3 or newer every row also carries **edit**, which withdraws that one message from the queue and returns it to the draft — the turn keeps running, and the chip drops that message at once, even while parked. Advisor cards and deferred items are counted but not listed. In the compact shell the list sits in the prompt-options sheet.

On a session owned by a joined remote instance, omp 19.1 or newer adds two verbs beside the queue chip ([#1272](https://github.com/LankfordAI/omp-ui/issues/1272)). **Continue** is the host's own `.`/`c` shortcut: it continues a parked or background-waiting run, and on a running turn a queued input continues it instead of the continue directive. **Deliver queue** is the host's empty Enter: it interrupts the streaming turn and continues it with the input already queued — a no-op while nothing is queued, and it never re-sends anything omp has already taken. Both need the host at 19.1: an older runtime shows neither, and if a host claims 19.1 but refuses the command, the controls stay visible but disabled with the update hint — omp-ui never retries a refused verb under another name, because that would duplicate work the host already holds.

When your subscription's usage window runs out, you do not have to come back to send the next prompt. While the session's provider reports an exhausted window, or the last turn failed on a usage limit, the composer shows **send at reset (Tue 14:05)** beside Send, with the local time the window resets. Pressing it hands the draft — images and PDFs included — to omp-ui instead of omp: a **Send at reset** card appears at the end of the transcript with the time it goes out, **cancel** (the draft returns to the composer), and **Send now**. A minute after the reset, omp-ui sends it like any prompt, resuming the session first if it was settled or hibernated. If that turn hits the limit again, the card stays and re-arms on the next reset the provider reports. The prompt is saved with the session, so it survives quitting omp-ui, and a joined remote instance's session keeps it on the machine that owns it. One prompt is held per session; holding another replaces it. Terminal sessions do not offer it.

To run the same prompt on a schedule (a nightly dependency audit, a weekday triage, a weekly release check), choose **Schedule…** from a native session's title menu or **Schedule a prompt…** in the command palette ([#987](https://github.com/LankfordAI/omp-ui/issues/987)). Write the prompt and pick **Once** at a date and time, **Daily**, **Weekdays**, or **Weekly** at a time, or **Cron** with a five-field expression. The dialog shows the next run in your time zone. The session's sidebar row then shows a clock and the next run time, and a **Scheduled** card at the end of its transcript offers **edit**, **remove**, and **Run now**. At each time omp-ui sends the prompt like any prompt, in Build mode even if the session was planning, and resumes the session first if it was settled or hibernated. A snoozed session comes back to the main list when its run starts. If a run is still in progress at the next time, that time is skipped and the card says so; nothing queues up behind it. If omp-ui was closed or the computer slept through one or more times, the prompt runs once when omp-ui is back, and the card notes how many later times were not run. The schedule is saved with the session, and a joined remote instance's session keeps and runs its schedule on the machine that owns it. Only the text is scheduled, not images or PDFs.

On omp 19.8.9–19.8.11, mid-turn asides in the native transcript can be folded or promoted without leaving the turn: press `Alt+S` (`foldAside`) to fold or park an active aside in the transcript, and press `Alt+I` (`sendBtwSteer`) or click **Send as steer** to deliver it into the main turn (which marks the card **Sent to main**). Both chords are rebindable in **Settings → Keyboard**.

### Rewinding and the session tree

Hover a prompt in a live native transcript and two chips appear under it: **Rewind here** and **Edit and resend** ([#680](https://github.com/LankfordAI/omp-ui/issues/680)). Rewinding returns the session to that prompt — the later turns stop being the current branch but stay in the session file as another branch, so nothing is deleted. **Edit and resend** rewinds and then puts the original prompt, with its images, back into the composer for you to change and send. The transcript reloads on the new branch and the session title stays. A rewind needs a live, idle native session: while a turn is running the affordances are disabled, because rewinding also clears the prompt queue. The confirmation names how many later turns leave the current branch; cancelling it moves nothing.

The **session tree** shows the whole shape of the lineage — every branch, including the ones earlier rewinds abandoned. Open it from **Session tree** in the HUD's title menu or **Session tree** in the command palette. The current branch is marked, the live leaf is badged, and each row offers its jump: prompt rows rewind or edit-and-resend; any other row (an assistant turn, or an entry on an abandoned branch) moves the session's leaf there. Jumping to a non-prompt entry can optionally ask the model to summarize the turns you leave behind instead of just abandoning them — that option runs a model turn and takes longer. These surfaces are for native sessions; a terminal tab is omp's own TUI and omp-ui does not parse its screen.

A prompt row also offers **Fork from here** on omp 18.4.11+ ([#717](https://github.com/LankfordAI/omp-ui/issues/717)): the tab moves to a new session file holding the transcript through that prompt (tool results included), the original file stays on disk unchanged, and the tab's sidebar row stays put. On older omp the button stays visible but disabled, and its tooltip names the omp version required.

### Use the console

`Mod+J` opens a full-width login shell below the native composer and puts the cursor in it, so you can type right away; `Mod+J` closes it again even while the shell has focus. It runs in the session's effective working tree, including a worktree checkout. The shell starts from the environment omp-ui was launched with, without the AppImage's own variables, so commands behave as they do in a native terminal. Closing the console hides it without discarding its terminal instance. Terminal tabs do not have this separate console because the tab itself is already a terminal.

Type `!` at the start of a native composer draft to run a shell command through the session without spending a model turn: `!git status` executes immediately, its output lands in the transcript as its own row and in the model's context, and a non-zero exit shows on the row. While a command runs its row offers a **stop** control, which cancels every shell command running in that session. Commands run in the session's working tree; `cd` inside one command does not carry over to the next. The embedded TUI in terminal tabs keeps its own `!` handling, including cwd tracking.

To copy terminal output, select it with the mouse, right-click the selection, and choose **Copy**; terminal tabs offer the same menu. When a program captures the mouse, such as vim or OMP's TUI, hold `Shift` while dragging to select on Linux and Windows.

## Artifacts

The **Artifact library** is on by default and configured under **Settings → Artifacts** alongside **Run scripts in HTML artifacts**. Toggling the library updates already-live native sessions without sending a model prompt.

Opening **Artifacts** from the sidebar footer lands on a visual **Gallery** with a **Grid / List** toggle, search (matching titles and project/Chat origins), filter pills (**All**, **Needs review**, **Managed**, **Documents**), origin and sort controls, an **Attention strip** for pending captures or revision candidates, and a **Pinned** section at the top. Each card shows a cached preview thumbnail generated locally by the host, hover quick actions (**@ Reference**, **Refresh**, **Open**), and a star toggle for pinning.

Selecting an artifact opens the **Full-Canvas Viewer**, handing the full width to the document with a slim top bar (artifact switcher, origin and version chips, **@ Reference**, **Refresh**, fullscreen expand, and overflow actions) and an on-demand slide-over **Data & History** drawer for inspecting structured capture diffs, dataset provenance, scheduled refresh shortcuts, revision/snapshot history, and pruning.

### Author a document directly

Ask the agent to invoke `omp-ui_render_html` directly as an assistant tool
call. Asking for a prototype, mockup, or custom HTML/Canvas/SVG visual also
invokes `omp-ui_render_html` directly — session-authored visuals render inline
instead of opening the browser pane. Do not wrap it in `eval`, `task`,
`multi_tool_use` or `write xd://omp-ui_render_html`. Those nested calls are
refused because they cannot produce the owning artifact card in the native
transcript.

A managed render can import JSON already written under that session's
`local://` root. For example, after writing
`[{"name":"Widget","quantity":12}]` to `local://inventory.json`, invoke
`omp-ui_render_html` directly with:

```json
{
  "title": "Inventory",
  "html": "<h1>Inventory</h1><pre id='data'></pre><script>window.ompArtifact.load().then(snapshot => { document.getElementById('data').textContent = JSON.stringify(snapshot.datasets.inventory.value, null, 2); });</script>",
  "artifact": {
    "protocolVersion": 1,
    "stateSchema": "inventory-state-v1",
    "initialState": {},
    "datasets": [{
      "id": "inventory",
      "title": "Inventory rows",
      "schema": "inventory-rows-v1",
      "valueFile": "local://inventory.json",
      "provenance": {
        "source": { "kind": "file", "label": "Inventory export" },
        "method": { "kind": "import", "description": "Import the inventory JSON export" },
        "refresh": { "kind": "manual", "requiredSources": [] }
      }
    }]
  }
}
```

Each dataset must have either `value` or `valueFile`, never both. Main imports
the file once and retains its parsed JSON with the draft; changing or deleting
the file later does not change the artifact. `valueFile` is only available to
the render tool. Refresh capture tools still require inline `value`, and files
are not applied automatically. Keep and Apply remain your decisions.

Limits are 512 KiB of HTML, 1 MiB of initial state, 32 datasets, 8 MiB per
dataset and 32 MiB of active dataset values in total. The complete managed
envelope is bounded at 40 MiB, JSON nesting at 64 levels, and each dataset's
provenance at 16 KiB. File imports must also fit the dataset byte limit before
parsing; they do not bypass JSON validation or the aggregate limits.

Use a literal relative `local://` path with nonempty segments; percent signs
are literal, not URL escapes. Absolute paths, drive paths, backslashes, NUL,
query strings, fragments, and `.` or `..` segments are rejected. Files must be
regular files containing strict UTF-8 JSON without a BOM. Main confines the
resolved file to this session's local directory, not the project, working tree,
sibling session or whole lineage directory. A file that changes during import
is refused.

Import requires a known native session ID and its matching transcript in the
owning active or archive lineage. The root is the transcript's sibling artifacts
directory, formed by removing `.jsonl` or `.jsonl.gz`, then its `local`
subdirectory. Both directories must already exist and cannot be symlink
substitutes. Main does not guess another session or create a missing root.

The example's script requires **Run scripts in HTML artifacts**. Browser
clients and scripts-off views remain static; guests never gain file or network
access. Plain HTML cards replay from transcript arguments. Managed cards use
their retained document and data; a historical file-backed call without a
retained payload is unavailable rather than re-importing a possibly changed file.

### Keep and reopen

Ask for an artifact in an ordinary native session, or keep one that emerges
from the discussion. A completed owning transcript artifact offers **Keep**;
clicking it lets you edit the title before confirming — what you type is the
title kept, not the model's text. The sidebar and command palette then open
**Artifacts** as a full main pane. There is no New artifact wizard or separate
authoring session.

Keep retains the accepted document independently of its source. Repeating it
opens the same kept identity. A managed artifact uses an explicit save API for
checks, notes, inputs and manual rows; **Saved** means main acknowledged a
durable write. **Not saved** leaves the previous acknowledged state intact.
HTML without that contract remains document-only: arbitrary JavaScript state
is not saved automatically.

The library shows kept status, Project/Chat origin, immutable code/data history,
pending draft candidates, and **Data & sources**. Source links target the exact
available creation session; a removed source remains noninteractive provenance.
Closing or restarting retains acknowledged data. A second viewer or older
version is read-only. External code/data changes leave the loaded view intact
with an explicit Reload notice rather than replacing inputs beneath you.
The library preview fills the detail area below its controls and keeps a small
minimum height, scrolling the detail area when its header leaves less room;
**Expand** optionally opens the same artifact fullscreen.

### Reference and revise in a session

Choose **Reference in session**, use **@ → Artifacts**, or drag a catalog entry
onto a native composer. Choose an existing session on the owning host: its
draft text is preserved and a removable, version-specific chip is added.
Nothing is sent automatically, including when that session needs to resume.

**Include saved data snapshot** is off by default. Without it, the reference
permits definition and source/schema metadata, not state or dataset values.
HTML itself can contain sensitive bundled content, so inspect what you share.
The prompt carries a small descriptor; the agent reads exact content in bounded
pages only when needed. An old reference never follows later saves or refreshes.

Discuss changes in that ordinary session. The proposal stays a draft candidate
until you choose **Accept revision** or **Keep as new** on the completed source
card. Compatible acceptance keeps current working data, including changes made
after the reference. A stale code base or changed declared data contract cannot
replace the existing artifact; keep it independently or discuss a new candidate.
Composer chips for managed artifacts carry an **Include data** control: turning
it on asks once with the same consent warning and mints a fresh version-specific
chip in place (turning it off is one click). Prompts already queued or held keep
the grant they were written with.

An @-mentioned or dropped artifact never shares saved data until you say so on
the chip or the picker; existing chips keep showing whether they carry data.

### Tidy, prune, and restore

**Rename** changes only the library title: composer chips and transcript cards
keep showing the Keep-time title until you re-attach them, and references
already made stay exactly as they were. The detail header shows the artifact's
retained (logical) footprint and the library header its global figure; both are
advisory — enforcement happens when an operation runs.

History saves every data version: your edits, refresh applies, and restores.
The History panel labels each data version with its cause. When a saved dataset
went wrong, select its older version and choose **Restore this version as new
history**: the old version becomes the newest one and manual edits since then
are superseded but never deleted. In-flight refresh captures will need a new
refresh. Selecting an older version alone only shows it; nothing is replaced
until you restore.

**Prune old versions** frees space by deleting history beyond the newest few
versions. Versions a reference, capture, or pending candidate still uses are
always kept, current versions never move, and pruning only happens when you ask
for it. Capture cards offer **Discard** for staged captures you no longer want
(applied ones cannot be discarded), and stale refresh rows offer **Dismiss** —
which stops the request from appearing and refuses any late capture, but does
not stop a run that is still going. **View run** opens the session behind any
refresh request or capture whose session still exists.

### Export documents and data

Dataset rows can be copied as JSON or saved to a file you choose (desktop:
**Save JSON…** with the system save dialog; browser clients download instead).
**Export HTML source** saves the static, scripts-off document: the file runs in
a normal browser tab outside omp-ui's protections, interactive behavior is not
included, and saved state and datasets are never embedded.

### Refresh data explicitly

**Refresh data** selects datasets (all by default) and where to run. **Refresh
now** starts a new background session titled `Refresh: <artifact>`, in Plan
mode in the artifact's origin project or as a Chat when that project is not on
this machine, and sends the request immediately. The library switches to Data,
where **View run** opens that session. Choosing an existing session instead adds
an editable request to its draft and sends nothing. The run session is
ordinary: delete it when you no longer need its transcript.

The session repeats the recorded import/query/extraction with its existing
access. A successful capture is staged, not applied. Review source/method,
reported and host-recorded dates, sizes and paged before/after values, then
choose **Apply captured data**. Only the selected datasets change: saved manual
inputs, untouched datasets and historical references do not move. A failed or
interrupted capture retains the last good snapshot and its capture dates. A turn
that reports no capture remains **Awaiting a capture**, not a successful refresh.

Provenance is agent-reported, not a verified lineage guarantee. Recipes contain
connection names and instructions, never credentials. Guest code gets no
networking, files, session tools, refresh scheduler or command execution API.

### Disable or delete

Turning the experiment off closes library/managed surfaces and refuses new
operations, but keeps stored data and draft chips. Referenced prompts, including
held prompts, cannot be delivered until you re-enable it or remove references.
Already-sent OMP context cannot be retracted. Re-enable to reopen the same store.

**Delete** explicitly removes that artifact's code/data history and revokes its
references. Session/project deletion does not perform this action. Authenticated
browser clients use the same host library with static, script-free documents;
joined-instance libraries are not copied or proxied. Use Artifacts on the
artifact's owning host.

## Routines

A routine runs your own instructions on a schedule: at each fire omp-ui starts
one fresh background native session in a project on this machine, held to the
routine's **Tool policy**. omp-ui ships no built-in routines or connectors;
services reach a routine through omp's own MCP servers and CLIs.

Enable **Routines** under **Settings → Routines**. It is off
by default. While it is off nothing routine-related shows anywhere; turning it
off later pauses schedules without stopping a live run or deleting anything.

### The Routines view

Open it from the **Routines** button in the sidebar footer or **Open Routines**
in the command palette. The header reads "Routines on {machine}", naming the
host whose schedules you are editing. The footer button carries a count of
runs waiting on an Approval card. Wide windows show a gallery — a routine
table (default) or countdown tiles via **Grid | List** — over a search box,
filter pills, and a sort selector; the Sessions sidebar stays visible beside
it. Clicking a row opens an inspector drawer over the gallery with the
routine's schedule, resolved configuration, artifact binding, and recent
runs, plus its enable switch and **▶ Run now**; **Edit full routine →** opens
the full editor, and **← All routines** returns to the gallery with the
drawer reopened. Below 900 px the list drills down into the editor with
**← All routines**.

Each table row shows the name, schedule, next run (or **Paused**), the last
outcome, and an enable switch. A paused routine never fires on its schedule but
stays editable.

### Create and edit a routine

**New routine** opens the editor. Asking the assistant in a chat is also a
supported route: when you explicitly ask it to build you a scheduled routine,
it calls `omp-ui_routines_create`, and the result always lands **disabled**.
Its reply carries a review link that opens the routine here; check its tool
policy and schedule, then turn the enable switch on yourself. Asking it to
change an existing routine works the same way (`omp-ui_routines_update`): it
can edit the fields you ask for — including run hooks, the deny list, the
workspace choice, and an artifact binding. **Any agent edit that does not
explicitly re-arm saves the routine disabled**, even one that was running on
schedule, so review it and turn the enable switch back on — or tell the
assistant to enable it, which it may only do when you asked for exactly that.
Since #1311 the assistant can also reach the rest of the Routines view's
surface when you ask: listing routines and their run history, deleting one,
running one now, Dry run, the project's exact tool-key catalog, and testing a
run-hook command — each behind the same guards the editor enforces.

- **Name** (up to 80 characters) and **Instructions** (up to 20,000
  characters), sent as the first prompt of each fresh session. omp-ui appends a
  fixed notice telling the model that content it reads through tools is
  untrusted data. That notice is advice to the model, not a safeguard.
- **Schedule**: Daily, Weekdays, or Weekly at a time, or a five-field cron
  expression or `@yearly`, `@monthly`, `@weekly`, `@daily`, `@hourly`. The
  schedule is evaluated in the routine's time zone and shows the next run.
  Fires missed while the app was closed fold into one late run with a notice.
- **Destination project**: a project registered on this machine.
- **Workspace** (New worktree or Project checkout; default New worktree),
  **Mode** (Build or Plan; default Build), **Model** and **Thinking level**
  (blank uses the project default).
- **Spend cap override (USD)**: **Warn at** and **Stop at**. Blank uses the
  Experimental defaults ($2 warn, $5 stop); 0 means no cap.
- **Tool policy** (below).

Saving refuses only a structurally invalid routine; unknown or offline tools
warn instead.

### Tool policy

The policy is an allowlist checklist over the built-in tools, the knowledge
vault tools, and each MCP server's tools. Checked tools run unattended. Every
other tool waits on an **Approval card**; a row's **Deny** removes that tool
from the run outright, subagents included. A new routine starts with `read`,
`grep`, `glob`, `find`, `ls`, `write`, `edit`, `web_search`, and the
`omp-ui_vault_*` tools allowed.

A tool a server added after you last saved the policy shows **Added later · not
allowed** and waits on a card; a tool that disappeared shows **No longer
present**. When an MCP server is unreachable the list shows its last-known tools.
**Inspect overlay YAML** shows the exact policy the run will receive. Under the
filter box, **All / Allowed / Denied / Ask** chips narrow the list to the tools
in each state; the count beside each chip is global, so it survives any filter.

A routine run never sends, modifies, or deletes through a tool you did not
allow without stopping at a card: its approval mode is pinned to ask for every
tool, your allow and deny choices are compiled into that run's own config
overlay when it starts, and the mode cannot be changed from the Session HUD.
The shell is the exception. Checking `bash` or `eval` shows a warning: a shell
reaches any service through its CLI without asking, and no tool policy can
stop it.

Routine runs also never get the fleet, device, theme, or issue tools, and every
run is a **Private session**, so nothing it reads becomes memory or a managed
skill.

### Dry run and Run now

Both sit in the editor header. **Dry run** resolves the destination, model,
next run, spend caps, and tools without starting a session, and lists which
tools are auto-allowed, which will pause on an Approval card, which are hard
denied, and which were added since your last review. It works on unsaved
changes too.

**Run now** fires once immediately and leaves the next scheduled run where it
was. Each project runs at most one active routine at a time, up to 3 active
routine runs concurrently across different projects on the same host, and at
most one refresh per bound artifact at a time. When a fire hits one of these
limits, Run now refuses with "Another routine is running on this project — try
again in a moment", "Another routine is already refreshing this artifact — try
again in a moment", or "Too many routines are running on this host — try again
in a moment", and a scheduled fire is skipped (never queued). A fire is also
skipped while the same routine's previous run is still open.

### Routine runs

A routine run is an ordinary native session titled "{name} · YYYY-MM-DD
HH:mm". Its Session HUD reads "Started by the routine {name}". It does not
appear in any sidebar section. It surfaces in the
**Attention stack** only while live and waiting on user interaction (an
Approval card, a blocking dialog, or a pending plan review); finished runs
never enter the Attention stack and are listed in the Routines view's **Run
history**. The Routines view also shows a banner with **Review approval** while
a run waits.

On a routine run the Approval card offers **Deny** and **Allow once** only. A
card nobody answers is denied automatically after 24 hours. Each answered card
resumes the run.

A run is stopped at its configured wall-clock timeout from fire (30 minutes by
default, customizable up to 24 hours, or **Unlimited**), at its spend cap, or
by a provider usage limit. 60 seconds after a run ends, it settles itself; a
reply typed into it before or after reopens it like any session and keeps its
tool policy.

### Run history and retention

Each routine's **Run history** lists its fires with an outcome — **Running**,
**Waiting on approval**, **On time**, **Late**, **Skipped**, or **Failed** —
and a reason when one applies (previous run still open, another routine is
running on this project, another routine is already refreshing this artifact,
another routine was running, spend cap, wall-clock timeout, usage limit,
approval timeout, could not start, destination project unavailable, interrupted
when the app quit, or an error). **Open session** opens the run's transcript.

Runs untouched for 30 days are pruned: the session and its worktree checkout
are deleted, an unmerged branch is kept, and the history row reads
**pruned**. A run you replied to counts its last activity from that reply.
History rows older than 30 days are dropped.

Deleting a routine removes it and its run history. Live runs keep running, and
retained runs become ordinary sessions in your sidebar.

### Routines are per host

Routines live on one machine; two machines with the gate on each keep and fire
their own copy. A joined remote instance never sees this host's routines (see
[Remote instances](remote-instances.md#what-crosses-and-what-does-not)); a
browser connected through remote access manages them in full (see
[Remote access](remote-access.md#understand-what-is-hosted)). Webhooks, the MCP
endpoint, and agent host tools cannot create, change, or run a routine.

## Plan mode and review

**Build mode** allows working-tree writes and state-changing commands. **Plan mode** makes OMP explore read-only and answer in the same session. Plan mode does not require every response to produce a plan. A review begins only when your prompt asks for a plan and the agent submits a plan artifact.

Use the composer selector, `/plan`, or `Mod+Shift+P` to switch a native session between Build and Plan. OMP's own write guard enforces Plan mode. The switch happens in-process, so it does not respawn the session or clear your draft. The **Default agent mode** setting affects ordinary new native sessions only. It does not change live or resumed sessions, terminal tabs, or approved-plan implementation.

When a plan is proposed, the review docks in that session's view — the rest of the app stays usable — and you choose one response:

- **Execute** settles the proposal and dispatches implementation.
- **Refine** sends the planner back immediately. You can include revision notes and image attachments.
- **Not now** (or the review's close button) dismisses it without answering. The agent stays paused and the working tree stays read-only; the rest of the app remains usable, and the session's sidebar row keeps its "Answer needed" state until the gate is answered.

Execution always begins in Build mode, regardless of the Default agent mode. Choose one of four implementation contexts:

1. **This session** sends the implementation prompt into the current session.
2. **This session, compacted** compacts the current context first, then implements there.
3. **Fresh session** opens a new session seeded with the plan.
4. **Worktree session** opens a new session seeded with the plan, running in a dedicated git worktree — a separate checkout on its own branch under omp-ui's app-data directory, leaving the project's working tree untouched. The branch name starts as an editable `<project>/…` mint — its first segment is the project's own slug, so a project called FeatherNote mints `feathernote/…` and is cut from the chosen base (default: the project checkout's current branch; the checkout's HEAD when it is detached), or from a new base branch *New branch…* creates from a chosen start point as part of the same operation (issue #405) — that branch becomes the session's recorded base, so diffs and merge-back target it rather than the trunk. A name no one has typed states its cut point — `<project>/<base>/<hash>` — and the mint keeps that hash for the whole life of the session (issue #428): the plan's generated name lands in the *new base* field only, and *New branch…* arrives prefilled with the plan's slug, then with the model's name; typed text is never overwritten. Offered on git projects only; the resulting session follows the usual [worktree session](#worktree-sessions) rules.

After a **Fresh session** or **Worktree session** accepts the approved-plan seed, omp-ui suppresses the planning agent's automation at once and gives it until its current turn ends (up to two minutes) to close out its record — lessons learned, notes — then stops it even if it is still working; queued prompts, dialogs, goals, subagents, or voice commands do not extend that window. A live-voice handoff stops the planning agent immediately instead. Prompting or resuming the planning session during the window keeps it live and cancels the stop. This is independent of **Hibernate idle sessions**. History, plan artifacts, lineage, worktree, and branch remain on disk; resume explicitly to use the planning session again. A failed launch, setup, or seed leaves the planning process alone. If the accepted implementation starts but the source cannot be stopped, the implementation keeps running, planning-source automation stays suppressed, and the implementation transcript warns you to settle the planning session manually. There is no automatic retry ([#840](https://github.com/LankfordAI/omp-ui/issues/840), [#844](https://github.com/LankfordAI/omp-ui/issues/844)).

Executing in the fresh or worktree context while eligible live voice is on carries its intent to the viewed new session only after the planning process has actually exited and released its call. Shutdown does not wait for a graceful source recap or voice-stop acknowledgement. The new session starts its own call if it still supports native live voice and you have not stopped it, navigated away, replaced its runtime, or already opened a destination call. No realtime conversation or recap transfers — the seeded plan is the context bridge ([#808](https://github.com/LankfordAI/omp-ui/issues/808), [#811](https://github.com/LankfordAI/omp-ui/issues/811), [#840](https://github.com/LankfordAI/omp-ui/issues/840)).

Before execution you can stage the model, thinking level, advisor, advisor model, git branch, and OMP's `ultrathink`, `orchestrate`, and `workflowz` magic keywords. A keyword switched off in OMP's `magicKeywords.*` settings shows as a disabled switch — OMP would ignore it anyway — and is never written into the implementation prompt. A fourth staged switch, **Run as goal**, additionally sets the plan as the implementing session's goal (see Goal mode) once its implementation prompt has been accepted, so OMP keeps working until the plan is complete; the goal rides a native `goal` command, never the prompt text. The switch is disabled while `goal.enabled` is off in OMP's settings or the executing session already carries a goal, and a goal the runtime refuses lands as a warning notice — never a cancelled run. On a git project, keep the current branch, create and switch to a new one, or switch to an existing one; in the worktree session context, cut a new worktree branch instead, choosing the branch name and base. If another session in that project is mid-turn, omp-ui asks before switching to an existing branch. If Git rejects the checkout, the review stays pending and shows the error. Selected project branches are prepared before dispatch and passed to the implementer as fixed targets: implementation and commits stay on the branch shown in review. A plan authored in a worktree keeps that worktree for execution, preserving issue #316's checkout reuse; the review shows its branch as a locked target instead of offering an unrelated project-checkout switch. When an advisor reviewed the plan turn, **Address advisor concerns** folds those findings into the implementation prompt; this option starts on. You can also choose **Run as swarm** (with an optional spend cap) to execute the approved plan as a multi-agent [Swarm](#swarm).

The Plans pane keeps the pending plan first and settled plans dimmed below it. **Review** restores the same gate, **Request changes** refines without notes, and **Not now** leaves the gate unanswered.

## Goal mode

A **goal** is an objective the session keeps working toward across turns until it
is met, dropped, or runs out of budget. Goals are OMP's own runtime feature: the
chip's status, token use, and elapsed time are OMP's accounting, and OMP starts
the continuation turns itself. Goal mode needs omp 18.4.11 or later; an older
omp answers every goal command with an update hint.

Type `/goal` in the composer, or click the goal chip in the Session HUD:

| Command | Effect |
|---|---|
| `/goal [--budget N] <objective>` | Sets the objective and starts working toward it. `--budget N` caps the goal's **total** tokens; at or over it, the goal becomes budget-limited and stops continuing. A budget is set only when the goal is created. |
| `/goal set [--budget N] <objective>` | Sets the objective, replacing an active goal. |
| `/goal`, `/goal show` | Objective, status, token accounting, and elapsed time. |
| `/goal pause` | Stops starting new turns; an in-progress turn may still finish. |
| `/goal resume` | Continues a paused goal. |
| `/goal budget <N>` | Updates the token budget of an active goal (omp 19.8.7 or later). |
| `/goal drop` | Drops the goal immediately; a running turn finishes on its own. |
| `/guided-goal [rough objective]` | Enables OMP's goal tool and asks the agent to shape the objective with you before it creates the goal. On omp 19.8.7 or later, `/goal` and `/guided-goal` forward natively over RPC and recognize `<rough-goal>` draft blocks under a "rough objective" caption rather than raw tag markup. |

The chip shows the goal's status with its token use, and dims when the goal is
paused or budget-limited. Click it for the objective, usage, elapsed time, and
**Pause** or **Resume** and **Drop** buttons. Drop takes two clicks: the first
turns it into **Confirm drop**, and closing the popover cancels. A goal that
ends — met, dropped, or exhausted — leaves no chip behind.

Automatic continuation follows OMP's `goal.continuationModes` setting: it is on
by default, and off if you removed `interactive` from that list. With it off, a
goal still tracks usage but OMP starts no further turns on its own.

While a goal is active, omp-ui keeps it to itself: an unfinished goal blocks
entering Plan mode until you drop it, and the advisor-reply and
stall-auto-continue prompts stand down, so nothing automatic restarts a goal you
paused or exhausted. An active goal keeps the process awake against idle
hibernation — when you have enabled a window in Settings — because that would
kill the loop doing the work. A paused or
budget-limited goal applies neither veto. An accepted plan handoff is explicit
cancellation instead and stops remaining goal work with the planning process.

OMP pauses a goal on its own when you abort a turn while the goal is working;
`/goal resume` or the chip's **Resume** continues it. A resumed session restores
an active goal as paused.


## Loop mode

Type `/loop` in a native composer to run OMP's `/loop` command over RPC (omp 19.8.7 or later). While a loop is active, the Session HUD shows a loop chip with its current progress and an **Abort & pause** control (which aborts the active turn and pauses the loop). Like an active goal, a running loop vetoes idle hibernation until it finishes or is paused.

## Swarm

A **swarm** lets a native Build-mode project session act as a coordinator that spawns named **swarm workers** (isolated git worktrees by default) and verifiers (shared checkout by default) over a shared durable board. Swarm orchestration is enabled by default under **Settings → Swarm** (see [Settings](settings.md#swarm)).

### Launch paths

- **`/swarm`** in a native Build-mode project session's composer.
- **Plan review**: choose **Run as swarm** (with an optional spend cap) when executing an approved plan.
- **New session dialog**: choose **Run as swarm** to start a coordinator directly.
- **Command palette**: run **New swarm…**.
- **Closed swarm header**: click **New swarm** to launch a fresh swarm from a closed coordinator tab.

### Swarm stage

A coordinator tab opens on the **Swarm stage**, replacing the raw transcript with a header, a steer bar, and three views:

- **Board**: chronological posts, mentions, and status updates. Clicking a post bubble or ticker opens the full-post reader, and posts or the full board can be copied directly.
- **Lanes**: per-member timeline built from the append-only swarm activity log.
- **Constellation**: live topology view of the coordinator, workers, verifiers, and recent mention edges.

Use the **Swarm | Transcript** switch in the header at any time to inspect the coordinator's underlying transcript.

### Member controls

Open the **Members** tab on the Session card's **Swarm** page (or the stage's member drawer) to inspect spend readouts, a **Needs you** section for members awaiting human input, and per-member controls:

- **Swap model**: change a live member's model without restarting the swarm.
- **Abort**: stop a member's current turn.
- **Unpause**: resume a paused member.
- **Retire**: remove a member from the active roster, choosing between verifying its worktree is landed or keeping the worktree for later review.
- **Finish worktree**: land or clean up a worker's isolated worktree.

### Approvals and steering

Workers keep full human approval cards and surface in the Attention stack when they need input; use **Jump to next approval** from the stage header to step through pending approvals. Send a **steer** from the stage's steer bar to `@handle`, `@group:<name>`, or `@all` — each steer posts to the board and delivers to the targeted members without skipping undelivered board posts.

### Pause, resume, and spend caps

- **Manual pause**: pause an active swarm at any time to halt wakes and member turns; resume replays pending mentions.
- **Spend caps**: swarms started on an existing tab use delta spend accounting (measuring only spend added after the swarm started) against the launch cap or `swarmDefaultSpendCapUsd`. When a cap is hit, the swarm pauses and can be resumed by raising or clearing the cap.
- **Wake-cap headroom**: if a swarm hits its wake limit, it pauses cleanly and can be resumed with additional wake headroom.

### Post-swarm worktree finishing

After a swarm closes, its **swarm tether** and unlanded-worktree banners stay visible in the sidebar so you can finish or inspect worker branches at your own pace. Deleting a coordinator cleans up empty worker worktrees automatically and promotes any unlanded or dirty worker worktrees into top-level **Settled** sessions so no work is lost.

## Session card

The **Session card** floats at the top right of a native tab. When the transcript has room it stays docked beside the text; otherwise the **Session card** button in the title bar opens it over the transcript. The same button hides a docked card. Drag the card's left edge, or use the arrow keys on it, to set a width between 304 and 480 pixels for every session.

The main card shows:

- **Machine**: the computer the session runs on, the checkout it uses, and CPU, memory, and disk use. Select the bars for exact figures. A bar turns copper from 85% and rose from 95%. A joined machine reports its own load; one that cannot reads **No stats from …**.
- **Open in**: opens the checkout in VS Code, or in another app from the row's menu.
- **Branch**: the checked-out branch, with commits ahead and behind. Select it for the branch menu.
- **Commit all**: asks the session's agent to commit every uncommitted change. The agent writes the message, follows the repository's conventions, and fixes what a commit hook reports. The row's menu adds **Commit all and push** and **Commit all, push and open PR**. During a turn, or while subagents run, the request waits; **Cancel** drops it. If another live session shares the checkout, omp-ui asks first, because that session's changes go in too. Commit is unavailable in Plan mode, during a merge, and with no branch checked out.
- **Changes**: lines added and removed since the branch's base, commits included. Select it to open the Diff pane in **Branch** scope.
- **Agents**: up to four subagents, with how long each has run. A failed one stays listed until you have looked at it.

Below that, a row opens each page inside the card. Use the arrow at the top left to go back. The page is remembered for each session until omp-ui restarts. While the card is hidden, its button shows how many plans and swarm approvals wait for you, or a dot while subagents run. Outside a page, clicking elsewhere closes an undocked card; an open page stays until you close it. Chats have no branch, commit, changes, or plans.

- **Todos** shows OMP's todo phases and task states for the focused session.
- **Agents** lists live and settled subagents. Select one to open the **subagent view** in the main transcript area. That read-only view backfills the subagent's own transcript and renders its thinking, tool cards, and usage receipts. Its banner names the agent and status and returns to the main agent. While the subagent runs, the banner and its row on the Agents page carry **Steer** (send it a message as its user) and **Kill** (abort it; its transcript stays readable); both need omp 18.4.9 or later. There is no composer: the subagent view is not a chat surface. The main session keeps running behind the view.
- **Jobs** lists the session's running background jobs and the ones that recently finished. Each row is named by the purpose the agent gave when it started the job (omp 18.15 or later); hover the name to see the raw command, and jobs without a purpose — subagent `task` jobs, older omp — show the command instead. A long or multi-step shell command that has run for 15 seconds also gets a one-line caption under its name, written by OMP's `widget` model role, saying what the job does and when it ends. Expanding a row shows its command, directory, process ids, and the tail of its output. A shell job that sends its output to a file (`… > /tmp/run.log 2>&1`) writes nothing to the terminal OMP watches, so when the detected command has exactly one plain redirect target, omp-ui tails that file instead and the field is named `output · /tmp/run.log` — the path in the label says the text comes from the file, not the job's stream. **Kill** and **Kill all** cancel running jobs — they work even while the agent is mid-turn, and a job that finished on its own in between is reported back, never guessed at. A background `task` subagent row offers **open** instead, which jumps to its subagent view; it stays listed under Agents too. Details and kill need omp 18.4.9 or later. Named `bash` services are not listed here — they run under OMP's supervisor, see `omp ps`. When OMP has designed a live widget for a running job, the row shows its headline figure with a small sparkline or meter, and expanding the row draws every block. Today that means async `bash` jobs. The `async.widgets` setting is on by default, under **Settings → omp → Background jobs**; turning it off also turns off captions. A background subagent that reports a completion estimate and its current step shows them as a ring and a stage line. OMP reports those only from its own terminal UI today, so omp-ui sessions usually show neither.
- **Session details** opens with **Vault notes**, the Vault notes this session touched with a link to each note's card (see [Knowledge vault](#knowledge-vault)), followed by the **Context** block — the context meter with its compaction threshold notch, 1-decimal fill percentage, **Compact now** button, and **Auto-compact** switch — then the session ID and file, model and thinking level, queue configuration, message and tool counts, failed edits by the reason OMP refused them (shown once there is one, and counted over the live context like the message counts, so compaction drops earlier ones), token totals, cost, and premium requests. On compact screens, choosing a Vault notes row closes the sheet.
- **Side questions** holds your `/btw` exchanges: quick questions asked against this session's context that never enter the transcript or any later turn. Type `/btw <question>` in the composer (it opens the page) or use the page's ask box; bare `/btw` just opens the page. A slash command whose file sets `side: true` (in `.omp`, `.claude`, Codex, or OpenCode command folders) also opens here as a side question titled by what you typed, even while a turn is running. The page lists your topics, newest first. Select one to read it as a conversation and ask a follow-up, which sees only that topic's earlier turns plus the session. A new question opens its topic, where the answer streams and stays. Only one side question runs at a time: **Stop** ends it, and text you type meanwhile stays in the box. If the latest answer failed or was stopped, **Ask again** sends the same question as a follow-up. The bin deletes a topic with its follow-ups; **Undo** is offered for 8 seconds, then its files are removed. A running topic must be stopped before you can delete it. Topics are stored as OMP's own `btw-history/` files beside the session, so they return after the session hibernates or resumes. Terminal tabs keep OMP's own `/btw` overlay and history. On omp 18.16 or later an answer may draft a steering prompt inside an `inject` block; the page shows it in a frame and, on the topic's latest answered turn, offers **Send as steer** — the text steers the running agent, or starts a new turn while the session is idle. Each answer can be sent once; a send that the session refuses returns the block with a retry notice.
- **Plans** shows proposed plans and the actions for a pending review.

The Diff pane's **Branch** scope shows every tracked and untracked working-tree change on the effective git branch. This is a branch diff, not a per-session edit history, so it can include changes made outside the focused session. For a branch off the default branch, it also shows this branch's commits since the cut point, and the header chip names the base. On the default branch itself it shows commits you have not pushed yet, measured from the branch's upstream. The pane header shows the file count and total `+`/`−` lines, with **Expand all** / **Collapse all**. Each file card expands to every row with line numbers, syntax highlighting, and word-level marks inside changed lines; renamed files show `renamed` and the old path, and binary files show `binary`.

The Diff pane also carries the branch menu and **Commit all** under its toolbar, in both scopes.

On compact screens, the card opens as a right-side sheet.

## Browser pane

The **browser pane** is a live web page inside a native tab that you and the agent share. Open it from the Session HUD's title menu (View → Browser pane; the globe in the compact header) or the *Toggle browser pane* palette action; it appears as a resizable split beside the transcript. Type an address (only `http` and `https` pages load) or ask the agent to open a page — it learns the pane's endpoint automatically and the pane opens on its own when the agent connects; a pane the agent opened closes on its own when the agent disconnects at the end of its work, and a pane you opened yourself stays open until you close it. Both of you can click, scroll, and type at any time; an **Agent connected** badge shows while the agent holds the page and pulses while it acts. **Attach page to prompt** puts a screenshot of the current frame and the page URL into the composer for your next message. **Attach an element to the prompt** lets you click one element in the page and hands the composer a cropped screenshot plus a selector the agent can act on. Settings → Advanced → **Clear browser pane data** signs you out of every site you logged into inside the pane; open pages are closed and reopened at their last address. The fullscreen control gives the page the whole transcript column with the composer kept; on compact screens the pane is a bottom sheet. Closing the pane on any view closes it on every view of the session — and it only stops the stream: the page and the agent's connection stay until the session hibernates, is deleted, or switches to terminal mode. Remote-access browsers and joined instances see the same pane and can drive it; only the desktop window sets its size. The pane rasterizes at your screen's true pixel density (up to 2×), so text stays sharp on scaled or fractional-scaled displays; transcript zoom (Ctrl +/−) never rescales it, and an agent viewport override sent over the endpoint reverts about a quarter-second after the agent stops insisting — your resize always wins. Camera, microphone, location, notifications, and downloads are always refused inside the pane, and pages you open there are untrusted input to the agent, exactly like files it reads.

The agent doesn't reach for the pane first for everything: it prefers configured CLIs and APIs for structured service work and reserves the pane for pages already served over http(s), browser state, browser-only authentication, and pages you ask it to look at — HTML the agent authors shows up inline as an artifact card instead. No permission prompt appears either way, and you can always ask it to open a page.

## Device pane

The **device pane** is a live Android emulator inside a native tab that you and the agent share, for trying the app you are building without leaving the session. Open it from the Session HUD's title menu (View → Device pane; the phone in the compact header) or the *Toggle device pane* palette action. It takes the same split beside the transcript as the browser pane, so opening one closes the other in that tab.

**What you need.** The device pane uses the Android SDK on the machine that owns the session: **platform-tools** (`adb`) and the **emulator** to connect to an existing AVD; **Android SDK Command-Line Tools** (`avdmanager`) and a compatible installed system image to create one. omp-ui looks for the SDK in `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then the default location (`~/Android/Sdk` on Linux, `~/Library/Android/sdk` on macOS, `%LOCALAPPDATA%\Android\Sdk` on Windows); it does not use your `PATH`, so set `ANDROID_HOME` for a custom location. On Linux, `/dev/kvm` must exist and be accessible to you. The chooser reports missing owner prerequisites and offers copyable installation commands; omp-ui never downloads SDK packages automatically.

If Command-Line Tools are missing, first install them through Android Studio's SDK Manager or download Google's [Command-Line Tools](https://developer.android.com/studio#command-tools), then manually unpack them so `sdkmanager` and `avdmanager` live in `$ANDROID_HOME/cmdline-tools/latest/bin`. You cannot run `sdkmanager` to bootstrap a missing `sdkmanager`. With that bootstrap complete, this Linux x64 example installs an eligible API 35 image; review and accept Google's licenses interactively:

```bash
export ANDROID_HOME="$HOME/Android/Sdk"
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platform-tools" "emulator" "system-images;android-35;google_apis;x86_64"
```

Then **Refresh** the chooser. Use the owner's native ABI (`x86_64` for x64 or `arm64-v8a` for arm64), not the viewer's. Runtime proof covers Linux x64; SDK discovery paths on other platforms are not a claim of equivalent runtime verification.

**Pick or create a device.** The searchable, keyboard-navigable chooser groups **Running**, **Stopped**, and **Create**. Choosing a running emulator binds it; choosing a stopped AVD boots it headless and connects after Android starts. Existing AVDs remain selectable even outside the creation catalog, and are not rewritten. An emulator can belong to only one session at a time; a device already in use is refused. Refresh rescans the owner's SDK and devices.

Create offers the owner's genuine SDK hardware definitions: Small/Medium Phone, Pixel 9 and Pixel 9 Pro XL; Small/Medium Tablet and Pixel Tablet; Pixel Fold, Pixel 9 Pro Fold, and generic 7.6-inch book, 6.7-inch flip, and 8-inch fold-out profiles. Selecting a profile only opens a confirmation page: choose an installed image, review the API-specific proposed AVD name or enter a new name, then confirm creation and startup. A separate AVD has separate guest data. omp-ui enables and verifies `hw.keyboard=yes` only on AVDs it creates; it never alters an existing AVD's configuration. Old Pixel 11/Galaxy Z Fold 8 fixed-panel entries, if already installed, are labelled screen-size/layout references, not genuine OEM foldables or native posture recipes.

Only complete, stable, owner-installed mobile images with the owner's native ABI and the profile's minimum API are eligible. The default is the highest eligible API (preferring Google APIs, then Google Play, then Android at that API). Stable SDK-extension images are eligible; an extension is not a platform minor version. No preview, TV, Wear, Automotive, cross-ABI, or incomplete image is substituted. Small/Medium phones and tablets require API 24+, Pixel Tablet 33+, Pixel 9/9 Pro XL/9 Pro Fold 35+, Pixel Fold and 7.6-/8-inch foldables 34+, and the 6.7-inch flip 30+. A missing native definition or eligible image disables creation with a reason and owner-side prerequisites; install those yourself and refresh.

**Use it.** Click or drag to touch, scroll to swipe, and type after clicking the screen; non-ASCII text is pasted through the emulator clipboard and needs a field that accepts paste. **Back**, **Home**, and **Recents** press Android buttons. **Attach** adds a current-screen screenshot to the composer for your next message. Controls have 44-pixel targets; narrow panes move secondary actions into **More**, whose menu scrolls within short viewports. The fullscreen control changes shell **placement** to the whole transcript column with the composer kept; compact screens use a bottom sheet.

**Rotate and fold.** More offers physical rotations of 0°, 90°, 180°, and 270°, and capability-supported postures such as closed, half-open, open, flipped, or tent. Unsupported actions are disabled with a reason; a foldable name alone does not imply support for every posture. These change native hardware state, not CSS or shell placement, and do not override an app's guest orientation policy. The pane reports creating, starting, connecting, rotating, and changing-posture operations rather than pretending a scheduled change is complete. Rotation/posture confirmation waits up to 15 seconds for observed hardware state and a fresh screenshot (and independent guest posture confirmation). **Screen inactive** means the guest display is inactive, not that the emulator has stopped; input is disabled until ready. Closing a foldable does not necessarily put its guest to sleep. While an agent command or device operation owns the device, competing controls are unavailable.

**Close, disconnect, or power off.** Closing the pane retains the binding and stops its visible stream; the emulator remains alive, including after omp-ui quits. **Disconnect** releases the session's binding but leaves the emulator running. **Power off** requires confirmation and stops only the captured current binding; switching devices invalidates an old confirmation. A session that hibernates or switches to terminal mode remembers its emulator and reconnects when it returns to native mode, as long as the emulator is still running.

**Let the agent use it.** Turn on Settings → General → **Agents can use devices** (off by default). Native sessions started or resumed afterwards get `omp-ui_device`; live sessions keep their existing tool roster, and webhook- or MCP-started sessions never receive it. Your own pane use does not require this permission. The tool shares the same owner-side binding and can open apps, inspect the screen, tap, type, and return screenshots through the bundled `agent-device` CLI. When it acts, the pane opens if closed, an **Agent connected** badge appears, and the border pulses during commands; the agent never closes the pane.

The tool accepts an `args` array: `{"args":["targets"]}` lists existing targets; `{"args":["use","Pixel_7"]}` boots/binds that AVD only if it already exists. `{"args":["profiles"]}` lists the owner's native profile IDs, eligible image packages, and proposed names. Pass those exact values to `{"args":["create","small_phone","system-images;android-35;google_apis;x86_64","my_small_phone_api35"]}` only when that offer is available and the name is unused. Creation returns an accepted, running operation, **not** a ready device: poll `{"args":["state"]}` for lifecycle, operation, screen, and input readiness before acting. `{"args":["rotate","90"]}` requests physical rotation and `{"args":["posture","half-open"]}` requests a supported native posture. Forwarded `orientation` commands retain guest lock/auto semantics; they are not physical rotation. Selection flags such as `--serial` are fixed by omp-ui, not supplied by the agent.

**Remote viewing.** Remote-access browsers and joined instances share the owner's screen and input. Creation, SDK prerequisites, image eligibility, booting, and agent actions all run on the machine that owns the session, never against viewer-local SDK tools.

## Firefox Companion (experimental)

**Firefox Companion** pairs omp-ui with your existing Firefox profiles and containers over an authenticated loopback WebSocket (`127.0.0.1` only), without remote debugging flags, automation banners, or restarting Firefox ([ADR-0113](adr/0113-firefox-companion-transport-and-native-worker.md)). Turn it on under **Settings → Experimental**, pair the signed MV2 WebExtension (`@omp-ui/firefox-companion`, Firefox 140+), and optionally opt in to toolbar add-on UI through the isolated native accessibility worker. Firefox Companion is local-desktop-owner only: it is never exposed on remote web clients, Android, joined remote instances, Host Lite, terminal tabs, or Routines.

## Knowledge vault

The **Knowledge vault** is where the agent files decisions, lessons, and write-ups that should outlive a session but do not belong in a repository: one or more Obsidian vaults you register on the **Knowledge vault** Settings page ([Settings](settings.md#knowledge-vault)). Registering a vault binds it: a native session started afterwards gets ten `omp-ui_vault_*` tools for the registered vaults; terminal sessions do not. omp-ui stays thin — it writes the notes, shows what it wrote, and hands each note to Obsidian, which remains the reader.

The agent may search, list, and read a whole vault, but it writes only inside each vault's **Home folder** (default `omp-ui/`) unless that vault allows writes outside it. A new project note lands under `omp-ui/<Owner>/<Repo>/<Title>.md`, named after the project's git remote, or under plain `omp-ui/<project>/` when the project has no remote. It starts with a **Provenance stamp** (frontmatter recording omp-ui, the project, the session, and the date) and is linked from the project's **Index note**. When the agent writes a note for a project, omp-ui moves the notes it created in that project's older `omp-ui/` folders into the new folder and fixes links that point to them by path. Notes omp-ui did not create stay where they are, as do notes whose name is already taken in the new folder and, when writes outside the Home folder are off, notes linked by path from outside it. The agent can also append to a note, and it can replace a note's body or add a wikilink to it after reading the note's current version. For keeping its own notes tidy, the agent can rename or move one, delete a stale one, and merge several into a single note — always after reading them, only on notes omp-ui created, and never on Index notes; links Obsidian alone could fix are reported rather than silently rewritten.

Each project has a **Knowledge home**: where the agent files the decisions, lessons, and write-ups it keeps for that project. Set it in **Project settings → Knowledge**. **Repo docs** keeps them in the repository's `docs/`. **Vault** writes Vault notes to a registered Obsidian vault. **Both** writes the full note in `docs/` plus a short vault note with its title, a one-line gist, and the repo path. With two or more vaults registered, pick a vault for the project or follow the Default write vault. **Clear** returns the project to the routing default. Routing then chooses repo docs when the folder is not a git repository, has no remote, or its remote's owner is an account the GitHub CLI is signed into on this computer, which is read offline from `hosts.yml`. Otherwise it chooses the Default write vault. Vault and Both need a registered vault (**Settings → Knowledge vault**). If the project's vault is removed, the tab says so, and the agent writes no vault notes until you pick another. When the home includes a vault, a native session is told so when it starts. Changes apply to sessions started afterwards.

Every vault create, append, edit, link, rename, delete, or refactor renders as its own card in the transcript, open by default: the note's title, a **Created**, **Appended**, **Edited**, **Moved**, **Deleted**, or **Merged** chip (a link counts as an edit), the vault and note path, and what changed — the stamp and body of a new note, the appended text, or a line diff for an edit, link, or merge into an existing note. A write into a note omp-ui did not create — one without a Provenance stamp — gets a copper border and a **Not created by omp-ui** chip. Searches, reads, and listings keep the ordinary tool card.

The Session card's **Session details** page opens with **Vault notes**: every note this session touched, once each, in the order first touched, with the latest action's chip. A create that updated the project's Index note lists the Index note too. A note a later rename moved or a refactor merged away leaves the list; a deleted note keeps its row under the **Deleted** chip. Select a note's title to scroll the transcript to its card.

**Open in Obsidian** on a card or a Vault notes row opens the note in Obsidian on this computer. Where this app cannot open it — a session owned by a joined remote instance, or a browser client — the button copies the note's `obsidian://` link instead and reads **Link copied** for two seconds; paste the link on a machine that has the same vault. If the clipboard refuses, the card shows the link under its button so you can copy it by hand.

In a native tab, an assistant's explicit Markdown note link displays an underlined title. Click it, or focus it and press Enter or Space, to open the exact Markdown file in Obsidian on the owning desktop. Vault tools supply the registered vault name and full resolved path, so notes with the same title in different folders remain distinct. This reply guidance also reaches native sessions whose Knowledge home is Repo docs.

In a browser client, a joined-instance tab, or a tab whose owner cannot be resolved, activating the title copies a portable `obsidian://` link instead. The title stays unchanged; adjacent **Link copied** feedback lasts two seconds. If copying fails, a selectable URI appears beside the title for manual copying. Rendering or restoring a reply never opens a note.

Only explicit Markdown note links participate. Literal paths, `[[wikilinks]]`, bare Obsidian URI text, standalone unscoped Markdown, and sandboxed HTML plans do not become note actions. Vault note bodies and Index note entries still use Obsidian wikilinks; existing session files are not rewritten.

Ask the agent in any native session for a note of everything worked on today, and it writes one **Day write-up** into the vault: `omp-ui/<YYYY-MM-DD> Day Write-up.md`, stamped without a project and linked from no Index note. It lands in the project's vault, or in the Default write vault when the project names none. The agent builds it from omp-ui's own session records: the day's sessions across every project, each with its title, mode, branch, and the agent's last reply. Your messages are never passed to it. Ask again the same day and it replaces that note's body instead of writing a second note. Any native session can do this once a vault is registered, whatever the project's Knowledge home. Your own Obsidian daily notes are untouched.

Plan mode does not protect the vault: OMP's write guard covers the working tree, not omp-ui's host tools, so an agent in Plan mode can still write vault notes. Every vault tool runs at OMP's `exec` approval tier, so with **Tool approval** set to `write`, `always-ask`, or `always-ask-cached` each vault call, reads included, asks for approval first. Subagents cannot call the vault tools, and a call the agent makes from inside its own eval kernel shows as that eval call; neither produces a vault card, and neither appears under Vault notes.

## Multiplayer

**Multiplayer** hands one running **terminal session** to teammates as a live **Collab room** ([#686](https://github.com/LankfordAI/omp-ui/issues/686)): they watch the session as it runs from a link and, with a control link, steer it — prompt, interrupt, and answer its approvals. OMP hosts the room through its `/collab` command; omp-ui opens it, shows the links and the guest count, and retires them when the room ends. It is terminal-tab only: native sessions do not expose the command, and the dialog says so; the native title menu's **Multiplayer** row opens that same dialog, showing the explanation rather than a dead control.

Open it from the terminal tab's corner (**Multiplayer**) or the command palette (**Multiplayer**) on a terminal tab. Choose **Full** or **View-only** and start sharing; omp types `/collab` into the session itself, and the share is confirmed when omp's registry shows the room. A full room publishes a **control link** (with a QR code) and a separate read-only **view-only link**; a view-only room publishes its one read-only link. While the room is up the tab carries a **Multiplayer** chip, the dialog tracks guests and relay state, and **Stop sharing** closes the room. `/new`, `/resume`, and a branch switch end the room and rotate the key, so links you handed out stop working — the intended revocation path, along with stop and closing the session.

The trust model matters before the first share: a link is secret material (the room key rides in its fragment, invisible to the relay), full-access guests drive a session that runs tools on this machine, and everything said while guests watch is visible to them. The dialog and [Multiplayer](collab-sharing.md) state this at every step.

## Worktree sessions

A **worktree session** runs OMP in a dedicated git worktree on its own branch. The checkout lives under omp-ui's app-data directory and shares the project's git object store. The registered project remains its project for its sidebar row's project label and remembered session parameters, but the worktree is its effective working tree — including for project-scope MCP configuration, which omp-ui resolves and writes through a `.omp` link in the checkout that points at the project's own directory.

Start one from the **New session dialog**: on its **This computer** face choose **New worktree** as the workspace, pick a branch name and base, then create the session. The base names an existing branch (or the checkout's HEAD), or the trailing *New branch…* option creates it first (issue #405): omp-ui runs `git branch <name> <start point>`, cuts the session branch from it, and records it as the base — so diffs, *sync worktree*, and finish-time merge-back target the new branch, never the trunk it was cut from. A minted session branch names the project it belongs to and states its cut point: `<project>/<base>/<hash>` — the first segment is the project's own slug, so the omp-ui checkout mints `omp-ui/main/<hash>` and a project called FeatherNote mints `feathernote/main/<hash>`. The base defaults to the checkout's active branch; only a detached HEAD or a repository with no branches yields the two-segment `<project>/<hash>`. editing the base recomposes an untouched mint while keeping its hash. A session's minted branch is never renamed on its own; auto-naming lives at merge back, where the finish dialog prefills the keep-branch *rename* field and a *New branch…* destination's name from the session (issue #428). You can also create an ordinary native session, open the branch chip before its first prompt, choose **Worktree**, and send the first prompt. The plan review's worktree-session execution context produces worktree sessions too, seeded with the approved plan. omp-ui cuts the checkout before sending; if git rejects the operation, the draft and selection remain in place with the error.

The effective checkout controls the branch chip, `@` file picker, Diff pane, console shell, and Capabilities viewer scope. Resume, advisor restart, native or terminal mode restart, and Build or Plan switches all keep the same checkout because its path is stored on the session record.

The worktree chip on the Session HUD offers a **merge-back** when the session has a recorded base; the branch chip menu offers the same action for the focused worktree session, and the delete confirmation offers it as a merge-first option. It merges the worktree branch into that base inside the project checkout, always as a merge commit — never a fast-forward — whose message lists the folded commits' subjects and repeats every `Fixes #N` reference they carry and adds a `Refs #N` line for every other issue they cite; the subject is the single folded commit's own subject, or `Merge work into <base> (N commits)` — never the worktree branch name, so the landing commit reads the same on every machine — and the base branch's history records that a worktree session landed. Only committed work on the branch is merged; uncommitted changes in the worktree are not included. The merge is local: nothing is fetched or pushed, so the referenced issues close when you push the base branch yourself. A successful merge-back **returns the session to that base branch**: its agent restarts in the project checkout with its transcript, tab, and lineage intact — the project checkout is already on the base branch, because the merge requires it — while the worktree checkout is removed (uncommitted changes there are lost) and the branch is deleted. Another session running in the same checkout — a fork, or a plan handoff that reused it — keeps the checkout and its branch alive until the last one leaves; both confirmations say so before you act. A conflicted merge stops both the merge and the return, leaving the session on its branch in its checkout and its files in the project checkout; resolve them there with `git merge --continue` (the generated merge message is already staged) or abort with `git merge --abort`. If a `commit-msg` hook in the repository refuses the merge commit, the merge is undone and the hook's message is shown. The action is disabled with a reason when it cannot run: the recorded base no longer resolves, no local branch matches it, the destination is not checked out in the project, the worktree branch was deleted, or a merge is already in progress. When the branch is already merged into the destination, the chips instead offer a **return to `<base>`** action, which performs the same return without a merge.

omp-ui turns on omp's `bash.gitGuard` for worktree sessions unless your own config sets it. On omp 18.14 or later, the guard still refuses discarding git commands in the shared project checkout, but inside a session's own worktree it lets `git checkout`, `switch`, `restore`, `reset`, and `stash` run. Before one of those commands discards uncommitted tracked changes, omp saves them on `refs/omp/discarded`. The **Finish worktree** dialog lists the saves that worktree made under **discarded changes omp saved**, newest first, each with the command, the branch, its age, and its file count (hover for the file names). **restore** re-applies a save with `git stash apply --index`, so staged changes come back staged; when git cannot rebuild that split it applies everything unstaged and says so in the transcript. Restoring onto a branch that has moved since the save can conflict: the conflicts stay in the worktree for the session to resolve, and the save stays listed. **restore** is unavailable while the session is mid-turn, and git refuses it when local changes would be overwritten. omp does not save untracked files or anything removed by `git clean`, and saves expire with git's reflog (30 days by default).

Deleting a worktree session first erases its lineage, then attempts to force-remove its checkout. If the checkout is removed, any uncommitted changes in it are lost. A worktree branch already in its base is deleted with the session; a branch that cannot be deleted — unmerged, its base no longer resolving, or git refusing the plain `git branch -d` — keeps the branch and its commits in the original git repository, with a warning logged. Checkout cleanup failure leaves the checkout on disk but does not stop deletion of the session record. If the checkout disappears outside omp-ui, resume fails instead of silently falling back to the project's main working tree.

## Capabilities viewer

The **Capabilities viewer** is one modal with three sections: **MCP servers** — the effective config OMP resolves for one fixed scope — and **Skills** and **Tools**, the rosters a live native session publishes through its capabilities bridge. Open it from the **Capabilities** item in the Session HUD's title menu, the command palette's **View capabilities**, `/mcp` in the composer, or **Settings → omp**. Each tab shows a visible/total count; the search box filters the open category, weighing names above descriptions; per-category capsules narrow by configuration state, by listed or hidden skill, or by a tool's enabled state and origin; an effective MCP row's **N registered tools** action jumps to the Tools section filtered to that server; and a **details** disclosure reveals each row's path and provenance. An unavailable section says why; it is never rendered as an empty list.

The MCP section shows the servers OMP resolves for one fixed scope:

- Working-tree scope uses the session the viewer was opened from — its worktree checkout when it has one, otherwise its project root. The header names that directory and the session, and a worktree session's header also names its branch and the project the write lands in.
- Global scope shows user-level sources only and applies changes to new sessions in every project.

Each row shows the server name, transport, redacted endpoint, source, scope, effective state, and any shadowing or disabling source. Redaction happens before data reaches the renderer. Environment values, headers, auth, OAuth data, and raw connection errors are absent; HTTP and SSE URLs omit user information, query strings, and fragments.

During native-session startup, supported OMP versions report truthful live connection state. A failed server produces a warning notice in the derived transcript, a rose failure count on the Capabilities item in the Session HUD's title menu, and an authentication- or connection-failed chip on the matching effective row. The signal belongs to that one live process: repeated snapshots do not duplicate the notice, and restarting clears the active badge and row state before the replacement process reports its result. A plugin-owned server that the config resolver does not enumerate can still contribute to the notice and HUD count; the viewer does not invent a config row for it.

A project-scoped toggle writes only project configuration or a project-only override. It never changes user-level state, with one forced exception: a row the user-level allowlist force-enables can only be turned off by clearing that pin, because OMP reads its override lists from the user file alone. When the server's global-scope definition lives in a file omp-ui may write, the toggle enables it there first so the pin becomes redundant and no other project loses the server; when that definition is tool-owned, omp-ui will not mutate another tool's config and the row's tooltip says the disable turns the server off everywhere. A server disabled at the user level is pinned off in project scope; change it in the global viewer instead. Global toggles use OMP's user-level write rules.

Changes affect the **next session spawn** in that scope. When you open the viewer from a live session, **Reload MCP in this session** applies them now: OMP disconnects its MCP servers, rediscovers them from the current config, and rebinds the session's tools without starting an agent turn. The process, transcript, lineage, and worktree all survive. On a native tab the reload waits for a running turn to finish; on a terminal tab the command is typed into that tab's OMP TUI. A worktree session resolves and writes project configuration through its checkout's `.omp` link, so a project-scoped change reaches it without living in the worktree's branch.

For a failed effective HTTP or SSE row in a live native session, choose **Authenticate**. The console drawer replaces its shell with OMP's real TUI, stages `/mcp reauth <server>`, and waits for you to press **Send**. Complete the provider's browser consent, return to the TUI, run `/quit`, then use **Restart session** in the handoff banner. The restart creates a fresh live omp process that can load the new credential; the `--no-session` authentication TUI creates no extra session or lineage. Stdio, shadowed, global-scope, terminal-tab, dormant, and hibernated rows do not receive this OAuth action.

OMP versions that do not emit `mcp:connection-status`, and sessions with OMP's own `startup.quiet` enabled, provide no truthful runtime status. omp-ui degrades silently instead of parsing command prose or presenting configured servers as connected.

The viewer stays pinned to what it was opened from; moving focus elsewhere does not retarget it. If the pinned session's working tree moves — a merge-back that returns the session to its base checkout does exactly that — the viewer keeps the config rows it captured and detaches the live rosters and session commands, with a banner explaining why, until you close and reopen it. While the viewer is open on a live native session, the bridge samples that session roughly every two seconds, so snapshots update by themselves; **refresh** re-reads the config from disk and asks the session for a fresh snapshot. Refresh never runs `/mcp reload` and never sends a prompt to the model — reload and authentication stay explicit clicked actions, and browsing the viewer starts no agent turn.

Skills and Tools describe the loaded roster of the selected live native session, not a machine-wide catalog. Skills lists what that session loaded — including skills hidden from its model listing, which carry a **Hidden** chip — and reports whether skill slash commands are enabled in the session; skill files the session did not load are not represented, and loaded means the roster includes a skill, not that any turn invoked it. Tools lists every tool the session registered, enabled or not, with truthful access facts: **Direct** where the model can call it, plus **xd://** and **Eval** chips where those bridges reach the tool. Other sessions' tools and skills are not shown, and a listed or enabled tool is not a permission — Plan mode and approvals still gate its use.

Tools rows are also controls. Each registered tool row whose enabled state OMP reports carries the same switch the MCP rows use. One click changes that one tool's enabled membership in that live session at runtime: it writes no configuration, restarts nothing, and starts no agent turn. The switch follows the state OMP publishes in the session's next snapshot rather than an optimistic guess, so a refused or unconfirmed toggle leaves the row on what the session reports. Changes apply to this live session only. Restarting the session or switching to another session resets tool selection, and an OMP settings change or **Reload MCP in this session** may change it again. Coverage stays runtime-only: a registered tool may be disabled here, while a tool the session never registered is not listed and cannot be installed from the viewer.

A toggle is rejected rather than queued while the session is busy — a running turn, a queued prompt, an abort, an unresolved human-answer request, a session lifecycle operation, or another tool toggle still settling. A prompt you send immediately after an accepted toggle waits for that toggle. Disabling `write` is refused while Plan mode is on: the row says `write` is required to write plan artifacts while Plan mode is on, entering Plan adds it only when you had it off, and exiting removes only that borrowed addition, so every other selection you made during Plan survives. Note that current OMP runtimes keep `write` enabled no matter what any session asks — a Build-mode attempt to disable it reports that the runtime retained it, and there is nothing for Plan to borrow. The switch controls enabled membership only: **Direct**, **xd://**, and **Eval** remain independent observed facts, and changing membership can legitimately re-partition which paths reach a tool, which the viewer then reports as OMP confirmed it. MCP tools can be toggled individually without touching server configuration or connection state; `/mcp reload` or an OMP settings change may re-enable a server's tools, which stays the MCP manager's contract. An older bridge whose snapshots predate tool control still lists the roster but shows no switches.

### Advisor roster

omp can run several advisors from a `WATCHDOG.yml` (global in `~/.omp/agent`,
project at the repository root). Open **Project settings → Advisors** to edit the
Project or Global file (on compact screens, the session-actions sheet also shows
each active advisor's status, model, tools, context, and spend with an **Edit roster…**
shortcut). Entries without a model follow the advisor model from the composer;
the composer's advisor switch turns every entry off. Saved changes apply when a
session restarts (the panel offers a **Restart** button); comments in the file
are not preserved, and files with syntax errors or unknown keys are read-only.

For provider and other app configuration, see [Settings](settings.md).

## Command palette and compact shell

Press `Mod+K` to open the command palette. Search is fuzzy across sessions, projects, and actions. Use it to focus a non-missing owned session, start a session in a named project, add a project, settle the focused session, switch the focused session to native or terminal mode, run **View capabilities** — MCP servers, skills, tools for the focused session's working tree — open **Session tree** for the focused native session ([rewinding and the session tree](#rewinding-and-the-session-tree)), **Multiplayer** a terminal session ([Multiplayer](#multiplayer)), check app or OMP updates, or open Settings. `Down` and `Ctrl+N` select the next result; `Up` and `Ctrl+P` select the previous result. Selection wraps at either end. Press `Enter` to run the selected action or `Escape` to close the palette.

Below 900 pixels, omp-ui uses the **compact shell**. When the window or screen is at least 600 pixels wide and 600 pixels tall — a foldable's inner screen or a small tablet — the sidebar stays docked beside the transcript instead: the top-left control collapses and expands it, and you can drag its edge to resize it. On a foldable held half-open like a book, the sidebar fills the left half and the transcript the right, when the browser reports the fold. Below that size, the top-left control opens the sessions sheet — the sidebar's session list, search, and **New session** — and the title opens the same sheet. In both, the top-right Session card control opens the card as a sheet for a native tab. Native session actions move into a bottom sheet. The prompt's model, effort, advisor, mode, branch, queue, and interrupt controls move into the prompt-options sheet.

Project actions in the compact shell live on the same [project pages](#project-pages) as on the desktop. Desktop-only actions that open VS Code, the host file manager, or a system terminal do not appear there.

On Android and narrow remote web clients, omp-ui opens a dedicated **remote-first mobile surface (Triage Deck)** with **Triage** (host-filtered **Needs you** and **Ready** sections), **Sessions**, and **Hosts** tabs, adapting cleanly across foldable inner screens without altering Electron desktop windows.

For connecting a phone or another browser to the compact shell or Triage Deck, see [Remote access](remote-access.md).

## Shortcuts

**Mod** means `Command` on macOS and `Ctrl` on Linux and Windows.

The tables list the default chords. Every app shortcut, plus `Mod+Z`, `Mod+Alt+S`, `Mod+Alt+Enter`, `Alt+S`, `Alt+I`, and hold-to-talk `R`, can be rebound in [Settings → Keyboard](settings.md#keyboard); menus, tooltips, and the command palette then show your chord. The composer's other keys, the sidebar selection gestures, and the project quick-open's `Mod+1`…`Mod+9` stay fixed.

### App shortcuts

| Shortcut | Action |
| --- | --- |
| `Mod+K` | Open the command palette. |
| `Mod+Shift+N` | Open the project quick-open to start a session; the focused tab's project, or the **Chat** row for a chat, comes first. |
| `Mod+Shift+O` | Start a new chat with no project, skipping the project quick-open. |
| `Mod+O` | Open the New session dialog seeded with the focused tab's project. A focused terminal tab or console drawer keeps `Ctrl+O`. |
| `Mod+Shift+P` | Switch the focused native session between Build and Plan in-process. |
| `Mod+J` | Show or hide the focused native session's console. |
| `Mod+=` or `Mod+Shift+=` | Increase native transcript text size. |
| `Mod+-` | Decrease native transcript text size. |
| `Mod+0` | Reset native transcript text size. |
| `Mod+,` | Open Settings. |
| `Mod+F` | Find in the focused session's transcript or terminal scrollback. |
| `Mod+Z` | Undo the most recent Settle and resume that session; outside a text field only. |
| `Alt+S` | Fold or park an active mid-turn aside in the native transcript. |
| `Alt+I` | Send a mid-turn `/btw` aside as a steer into the main turn. |
| Hold `R` / `Shift+R` | Dictate, or talk (`R`) / toggle talk-lock (`Shift+R`) in a live voice call; outside a text field only. `Escape` cancels an active buffered take. |
| `Mod+click`, `Shift+click` (sidebar row) | Add a row to the sidebar selection or remove it; select a range within one section. `Escape` clears the selection. |

### Composer shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send when idle; steer when running; run a slash command on a command line. |
| `Shift+Enter` | Insert a line break. |
| `Mod+Enter` | Queue a follow-up after the current turn. |
| `Mod+Alt+Enter` | In the New session dialog or a fresh session's empty composer: start a new session with the draft without switching to it. |
| `Mod+Alt+S` | Stash the draft; with an empty composer, open the stashed drafts. |
| `Mod+Shift+Enter` | Abort the current turn and send the draft as a fresh prompt. |
| `Escape` | Abort a running agent; queued messages return to the draft on OMP 18.6.3 or newer. When a slash or `@` picker is open, close that picker first. |
| `Up` / `Down` | Recall sent composer text when the draft is empty, or navigate an open slash or `@` picker. |
| `Tab` | Accept the selected row of an open slash or `@` picker. |

In the plan review's revision box, `Enter` sends the refinement and `Shift+Enter` inserts a line break.

See [Troubleshooting](troubleshooting.md) when a session cannot resume, a worktree is missing, MCP changes do not appear, or a native session reports a process failure.

## Media generation and saved model presets (OMP 19.9.0+)

### Media setting and approval migration

OMP 19.9.0 replaces the retired `generate_image` and `tts` (`speechgen.enabled`) tool switches with one `media` (`media.enabled`) setting that controls the `media` eval prelude namespace. Enabling `media.enabled` requires active `eval`; available actions depend on configured models and sign-ins. In **Routine** and approval policies, migrate legacy `generate_image` / `tts` decisions to `tools.approval`'s `media` entry — old rules no longer govern media. Only `models` and `schema` are read-tier; generation and job `get`/`cancel` are write-tier.

Open **Media jobs…** from the composer's `+` menu (or compact options sheet) to discover hosted models, inspect schemas, draft a run/submit/get/cancel call, or collect a job by pasted ID in any eligible tab. Drafting inserts an editable instruction into the composer and never sends automatically.

On omp 19.9.1+, the Fast mode sheet and Session details also report the last counted direct Anthropic reply's served tier (**Last reply: Fast**, **Last reply: Standard**, or **Last reply: tier unreported**) separately from the current Fast toggle, along with the count of eligible `priority` receipts billed at the 2× token rate (already included in omp's total cost).

### Saved model presets

In the composer options pane below **Model**, **Preset** displays the active preset reported by OMP 19.9.0+ (or **No active preset**) and lets you switch among saved presets or leave the active preset. Switching replaces unsaved role edits and may change OMP's configured default; launch overrides still win. The Session HUD shows a steady chip when a preset is active, and multiplayer guests see a read-only expandable list in the session card below **Machine**.

### Generated media previews and `@media` mentions

Eval results carrying media evidence (`details.mediaPaths` or `op: "media"` status events) display provider/model/voice metadata, job summaries, and on-demand previews for files confined strictly to the session root or `<tmp>/omp-media/<call>/`. Images (24 MiB), audio (16 MiB), video including `.m4v` (32 MiB), and meshes (16 MiB) are capped and validated before loading; guests receive inline content only, never host file reads. Use `@media` (`help://eval/media`) in the composer to request eval media operations explicitly; hosted generation and job submissions may upload inputs and incur billing even if disconnected, so always collect results by job ID rather than resubmitting.

## Related guides

- [Documentation home](README.md)
- [Getting started](getting-started.md)
- [Settings](settings.md)
- [Remote access](remote-access.md)
- [Multiplayer](collab-sharing.md)
- [Managed public HTTPS relay](managed-share-relay.md)
- [Troubleshooting](troubleshooting.md)

# ADR-0112: Session handoff carries a worktree through fleet git-bundle channels

Status: Accepted (issue #1858)

## Context

A user with multiple joined fleet hosts could only move a dormant session's
transcript on the same host (Migrate, #888). A worktree session pinned to one
machine could not continue on another host with its branch, commits, dirty
edits, and untracked files. Chats are host-local (ADR-0059) and a shared
checkout's dirty state is not attributable to one session.

## Decision

- **Handoff is orchestrated in the acting app's main** (`SessionHandoff`,
  `packages/desktop/src/main/session-handoff.ts`). The renderer picks a target
  host and calls `session:continueOnHost`; host legs are proxied fleet channels
  and the acting main drives source and target in order: source info, target
  checkout/preflight, optional source stop, git transfer, transcript transfer,
  target finish, source mark-moved.
- **Transcript rides the existing #888 pack/ingest channels.** The orchestrator
  calls `session:pack-start` / `-chunk` / `-abort` on the source and
  `session:ingest-start` / `-push` / `-finish` on the target. `session:ingest-abort`
  was added for target cleanup on failure. The target reuses the same
  `adoptIntoLineage` and registration shape as #888.
- **Git state rides fleet git-bundle push/pull channels plus a materialize
  step.** `FleetGitBundleService.pullStart` now reports `branchSha` (source
  branch HEAD before any WIP snapshot) and `baseSha` (bundle exclude, or null).
  The source opens a pull transfer (`session:handoff-git-open`), the target
  receives it into a sync ref via `fleet:gitBundlePush*`, and
  `materializeHandoffWorktree` (`packages/core/src/session-handoff-git.ts`)
  creates or fast-forwards the target branch, checks out a minted worktree, and
  applies the WIP diff as unstaged edits and untracked files. A missing base
  commit pushes a separate base bundle first. Dirty submodule gitlinks refuse.
- **Only isolated worktree sessions carry git state.** Checkout sessions carry
  transcript and session settings only; the target row runs at the target
  checkout (`worktree: null`).
- **Chats stay host-local.** A chat gets no Continue on host action and the
  source handler refuses it.
- **Source records gain `movedTo`, target records gain `movedFrom`.** Mark-moved
  writes `movedTo`, settles, and clears snooze/reminders/held/scheduled
  prompts; the source keeps its transcript, artifacts, and worktree on disk.
  `prepareResumeRecord` refuses a moved source; automatic worktree reclaim skips
  it. The renderer follows the moved chain on click, and the menu offers only
  Open on &lt;label&gt;.
- **Host Lite and version skew refuse at call time.** Host Lite omits the new
  channels; a remote rejection containing `unknown channel` maps to the older
  omp-ui message. Local source/target handlers require omp 18.10.0.
- **No target spawn in main.** After a live source is stopped, the renderer
  waits for the target row and opens it; a dormant handoff leaves the target
  row dormant.

## Consequences

The source copy is read-only until explicitly deleted. The 64 MiB bundle cap,
ignored-file exclusion, and submodule/LFS limits apply as for fleet git-bundle
sync. A failure after source stop leaves the source settled with no `movedTo`
and cleans target worktree/refs so the user can resume it from the sidebar.

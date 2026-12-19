# Pull request links ride the user's gh

> **Status:** Accepted, 2026-10-30 ([#985](https://github.com/LankfordAI/omp-ui/issues/985)).

A worktree session usually ends in a pull request, but until this change
omp-ui never learned which PR a session produced. The branch chip and the
Finish worktree dialog could only *open* the host's compare page (#414).
This ADR records how a session learns its pull requests, how their state
reaches every client, and when a merge settles the session.

## Decision

**The user's `gh` is the only forge client.** omp-ui still holds no token
(the #414 rule). `listBranchPullRequests` (`packages/core/src/pull-requests.ts`)
runs `gh api graphql` in the project checkout with `-F owner={owner} -F
name={repo}`, so gh picks the base repository and host exactly as it does for
`gh pr create`: github.com or any GitHub Enterprise host the user logged
into, the `gh repo set-default` choice, the upstream of a fork. Prompts and
update notices are disabled. A non-GitHub remote (GitLab, a bare path, an
unknown host) is not supported; gh says so and the repository is skipped.

**One call per repository.** Every worktree branch of one project is a
`pullRequests(headRefName:)` alias in one GraphQL query (40 per call), so
the cost does not grow with the number of sessions in a project. A PR whose
head repository is not the branch's own push repository is a same-named
branch in someone else's fork and is dropped.

**The owning host polls; the record carries the links.** The main process's
`PullRequestPoller` reads worktree records, writes `pullRequests:
{number, url, state, checks, headRefOid?}[]` onto each `OwnedSessionRecord`, and
broadcasts. Clients — the desktop renderer, browser clients, and joined
instances — render what the host published; none of them run gh for a
session they do not own. It polls every 60 s while an omp-ui window has
focus, every 5 min otherwise, and at once when focus returns after 30 s.
A terminal turn end on a worktree session also triggers a debounced,
per-repository link-only refresh (persisting links, queuing `pendingSettle`,
and broadcasting) without running `settlePending()`, worktree reclamation,
or resetting the poll schedule. A repository gh cannot answer for a lasting
reason (gh missing, logged out, not GitHub) waits 15 min; a transient failure
(a GitHub 5xx, a timeout) retries on the next poll. An empty answer never
erases links the forge reported before.

**Merge settles through the Settle path, on the observed transition only.**
When a record's known links were not all merged and the next poll reports
every one merged, the host settles the session through
`SessionManager.settleSession` — the reap Settle (#980) and a merged Finish
(#924) use — and emits `session:autoSettled` so each renderer adds an Undo
entry and the toast. It never reaps a running turn (it waits for the turn to
end), never settles a dormant row that is already in Settled, and never
settles on the first sighting of an already-merged PR (an upgrade, a branch
checked out after its merge) or again after the user resumed a merged
session. `autoSettleMergedPullRequests` (Settings → General, default on) is
the default; `OwnedSessionRecord.autoSettleOnMerge` (the HUD title menu)
overrides it per session.

**Safe worktree and branch reclamation on merged PRs (#1408).** Never running
`git fetch`, `SessionManager` reclaims an unshared worktree on settle (or via
`reclaimMergedWorktree` when an already-settled session's open PR later merges
or backfills `headRefOid`) using a clean-only removal path (no `--force`, no
recursive `rm` fallback) and clears `record.worktree` only after verified
removal, preserving `record.pullRequests`. When every commit at `HEAD` and
`refs/heads/<branch>` is covered by a locally present merged `headRefOid` (or
already landed in local base), both the checkout and the local branch are
removed. When a PR's `headRefOid` is absent locally (for example, a commit
added in GitHub's web UI before merge), a second tier verifies that fetch and
push URLs match, `HEAD` is in `refs/heads/<branch>`, and targets are covered by
the last-known `refs/remotes/<remote>/<branch>`, removing the checkout while
keeping the local branch intact. Dirty checkouts, unpushed local commits,
uncovered detached `HEAD`s, and the base/default branch are never reclaimed.

## Rejected

- **A GitHub token or OAuth app in omp-ui.** A second credential store and a
  second login for something gh already holds; it would also need its own
  GHE host configuration.
- **Polling from each renderer.** Several windows and joined clients would
  multiply the gh calls, and a joined instance's checkout is not on the
  joiner's disk.
- **`gh pr list --head <branch>` per session.** One process and one API call
  per session per poll; the GraphQL alias batch answers a whole project in
  one.
- **Settling whenever the links read all merged.** A user who resumes a
  merged session to keep working would be settled again on every poll.

## Consequences

- PR links and auto-settle need `gh` installed and logged in on the machine
  that owns the session. Without it, sessions show no PR chip and nothing
  settles; the main log notes why once per backoff window.
- An in-app PR viewer (diff, comments, merge) remains out of scope; the
  branch diff pane already shows the diff.

## Addendum: merged-during-live first sighting and turn-end settle (2026-12-18)

PR links now carry `mergedAtMs` (the forge's `mergedAt`, epoch ms) for merged
PRs; persisted records preserve valid values and drop malformed ones without
dropping the link. A first merged sighting arms settlement only when
`mergedAtMs > liveStartedAt`, the current live process's start time — a
session resumed after its merge, or a fresh session checked out after its
merge, started after `mergedAtMs` and stays unsettled. A legacy merged link
without `mergedAtMs` does not arm on first sighting; a later poll that
backfills it evaluates the guard then.

The terminal turn-end refresh now runs `settlePending()` after its debounced,
per-repository link-only refresh (`allowReclaim: false`), without resetting the
periodic poll cadence and without directly calling `reclaimMergedWorktree`
(reclaim still runs through `settlePending`'s already-settled dormant path).
Pending intent is keyed by the live process start captured when it was armed,
so a resume that replaces the process drops the pending intent instead of
settling the successor. A `false` settle return is re-armed only while the
same live process remains; semantic refusals and thrown errors stay
single-shot.

## Addendum: checkout-session PR capture and number-based polling (2026-12-19)

Because Build mode no longer forces worktrees under the `auto` workspace policy
(#1460), checkout sessions (`worktree === null`) share `projectCwd` and cannot
be polled by `HEAD` branch. `PullRequestCreationTracker` (a `FrameObserver`
registered in `SessionManager`) watches rpc-ui `bash` `tool_execution_start` /
`tool_execution_end` frames for `gh pr create`, validates created PR URLs
against the project's git remote web origins, seeds `OwnedSessionRecord.pullRequests`
immediately, broadcasts, and schedules a debounced `PullRequestPoller` refresh.

`listRepositoryPullRequests` (`packages/core/src/pull-requests.ts`) batches
both `pullRequests(headRefName:)` aliases for worktree sessions and
`pullRequest(number:)` aliases for checkout sessions with linked PRs into the
same single `gh api graphql` call per repository (chunked at 40 total aliases).
Partial GraphQL errors (such as a deleted or transferred PR number returning
`null` alongside an `errors` array) still consume valid aliases when
`data.repository` is present. Checkout sessions flow through the same
`PullRequestPoller` auto-settle path on merge, while `reclaimMergedWorktree`
remains strictly gated on `worktree !== null`. PTY (terminal) checkout sessions
have no structured `tool_execution_*` RPC frames and remain out of scope.

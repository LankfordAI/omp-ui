# Swarm stage replaces the coordinator transcript column

> **Status:** Accepted, 2026-12-01 ([#1517](https://github.com/LankfordAI/omp-ui/issues/1517)). Amends [ADR-0103](0103-swarm-orchestration-over-owned-rpc-sessions.md) sections 6 and 7: while the swarm gate is on, a coordinator tab opens on the **Swarm stage** (Board and Lanes views) rather than the coordinator's raw transcript, and main persists an append-only **Swarm activity log** beside the board.

When a coordinator runs a `/swarm`, the coordinator's raw transcript is noisy compared to the swarm's shared board, member roster, and live state transitions. Keeping the swarm surface cramped inside the Inspector Rail Swarm pane forces the user to monitor multi-agent work from a narrow sidebar while the main column shows only one member's turn log.

## Decision

**1. The Swarm stage is coordinator-only (amends ADR-0103 section 6).** While `swarmEnabled` is on, a swarm coordinator tab mounts the **Swarm stage** in the main column (header with one-sentence headline, `Board` / `Lanes` view switcher, active view, steer bar, and member drawer) instead of the transcript and composer, with a `Swarm | Transcript` switch in the shared header to return to the coordinator's transcript at any time. Worker tabs are unchanged: workers still open directly onto their own transcript and composer, remain omitted from top-level sidebar sections, and continue to surface through the coordinator tether, the Attention stack, and the Inspector Rail Swarm pane. Plan reviews, subagent views, and column-posture panes still take the column and restore the stage when they close.

**2. The Swarm activity log is a third file that never bumps `meta.revision` (amends ADR-0103 section 7).** Each swarm persists `<swarmDir>/activity.jsonl` beside `meta.json` and `posts.jsonl`, recording per-member state transitions, `awaitingHuman` transitions, and throttled one-line tool-activity labels (`maxActivityEntries`, `activityThrottleMs`). Activity events emit on `swarm:event` with `kind: "activity"` carrying the current `meta.revision` without writing `meta.json` or incrementing `revision`, so high-frequency activity updates never trigger full meta/post refetches or disk rewrites. Once a swarm is closed, a closed fence prevents post-close coordinator turns from writing further entries.

**3. Views are renderer-only readers of one shared cache.** Both **Board** and **Lanes**, the shared header headline, and the member drawer derive from the same `swarmsById` slice (`detail`, `posts`, `activity`) plus the live broadcast `SwarmSummary` (`status`, `pendingApprovalTabIds`). Main owns no view-specific state, and the user's `Board | Lanes` preference persists in renderer `localStorage`.

**4. A user steer never advances a member's read cursor past an undelivered board post.** Generalizing single-member steering to groups and `@all` (`swarm:steer`) appends one `user-steer` post and delivers the steer command to each eligible recipient. A recipient's `lastReadSeq` and `deliveredSeq` advance to the steer post's `seq` only when that member has no queued wake (`pendingWake === null`). A member with a queued mention wake keeps its cursors so `flushWake` never drops undelivered board posts, preserving ADR-0103 section 3's delivery invariant.

## Consequences

- Starting `/swarm` opens the Swarm stage directly instead of opening the Inspector Rail Swarm pane beside the transcript, avoiding duplicate boards.
- Already-closed swarms opened on restart or tab re-entry default to the coordinator's transcript while keeping the stage header and `Swarm` switch reachable.
- Existing swarms created before this change have no `activity.jsonl`; reads return `[]`, roster lines fall back to state labels, and closed swarms never gain retroactive entries.
- Graph visualization, digest/work-item stages, and cross-host fleet workers remain out of scope.

## Graduation addendum

- **Default-on graduation:** Swarm graduated from Settings → Experimental to Settings → Swarm (`swarmEnabled` default on for new registries, with one-time `swarmDefaultOnSeeded` migration preserving later user opt-outs).
- **Constellation view shipped:** The Swarm stage now includes the **Constellation** topology view alongside **Board** and **Lanes**, plus a full-post reader and board/post copy actions.
- **Loop-safe remote relay:** Remote swarm updates moved from `swarm:event` in `REMOTE_TAB_EVENTS` to `remote-swarm:event` with reconnect resync.
- **Delta spend accounting & manual controls:** Added `baselineSpendUsd` delta spend-cap accounting (`swarmDefaultSpendCapUsd`), manual Pause/Abort/Unpause controls, and raise-cap/clear-cap resume.
- **Reopen on follow-up:** A swarm closed as `completed` or `stopped` (not `deleted`) reopens when the user messages `@coordinator` through `SwarmSteerBar` or the header **Continue swarm** action. Main boots a dormant coordinator if needed and waits for OMP to acknowledge the coordinator host tools while the swarm is still `closed`; only then does it rebase the coordinator spend baseline, top up near-limit headroom, flip the swarm back to `active` (activity/board writes resume), and deliver the framed prompt. A failed boot or refused registration therefore leaves the swarm closed with nothing persisted. While `status === "closed"` the closed fence holds for every other path, and workers stay retired — the coordinator spawns fresh ones.

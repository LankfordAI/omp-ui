# Shared sketches are ordered by the host

> **Status:** Accepted, 2026-12-28 ([#1955](https://github.com/LankfordAI/omp-ui/issues/1955)).

People in a shared session want to point at the same picture and draw on it
together. ADR-0116 made a drawing a list of items changed only by `add` and
`remove`, and made undo reverse only its author's edit, so a second author
needs an order and a place to keep the sheet, not a new drawing model.

## Decision

**(a) The host orders the edits.**
Each accepted edit gets the next revision number and goes to everyone in the
session. A client shows its own edits at once and keeps them on top of the
host's drawing until the host confirms them. A client that sees a gap in the
numbers fetches the whole sheet.

**(b) An edit sent twice counts once.**
The host remembers the last 1,000 edit IDs of each sheet in memory. A sheet gets
a new `epoch` each time the host starts. A client that sees a new epoch sends
its unconfirmed edits again, which is safe because adding an existing mark or
removing a missing one changes nothing.

**(c) Access follows the session, not a grant per sheet.**
Anyone who can view the session can view its sheets. Participants can draw when
the session asks for write approval. Only the host creates and deletes. The host
keeps access while Remote access is off.

**(d) Sheets live on the host's computer.**
`native-shared-sketches/` holds one JSON file per sheet and one file for the
picture under it. Sheets survive a restart, a settled session, and pausing
Native Multiplayer. They are removed when the host deletes a sheet, when the
session is deleted, or when the host explicitly confirms **Delete shared work…**
while paused. A sheet of a joined machine's session stays while that machine is
offline.

**(e) Pointers and unfinished strokes are never saved.**
They travel as separate messages. A guest whose connection is behind misses
them, never an edit.

## Alternatives considered

- **A CRDT library:** Rejected. The host is always there to order the edits, and
  marks are never changed in place, so there is nothing to merge.
- **A grant per sheet, as shared documents and artifacts have:** Rejected. A
  sheet is started for the people already in the session, and a grant would be
  one more step before they can draw.
- **Per-sheet subscriptions:** Rejected. Sessions have few guests and edits are
  small.

## Consequences

- The same person on two devices sees finished marks on both, but not their own
  live stroke on the other device.
- The session agent draws as one more author. See "The agent as an author" below.

## Amendment — Solo ("You + agent") canvases are isolated from Multiplayer

Part 1 of agent canvas collaboration adds a separate host-ordered store
(`solo-sketches/`, `sa_` IDs) for local desktop owner + session agent canvases.
The shared-sketch protocol, roles, file format, `sk_` IDs, and Multiplayer
purge/inventory remain untouched. Solo canvases are never exposed to guests, and
enabling a Multiplayer audience on a tab revokes its live agent canvas grant.

## Amendment (2026-12-31, [#2017](https://github.com/LankfordAI/omp-ui/issues/2017)): The agent as an author

The session agent can now read and draw on shared sheets, as one more author
the host orders. Solo canvases stay a separate store and stay hidden from
guests.

**The host alone gives access.** The host chooses Off, View, or Edit for all
shared sheets of a session, starting at Off. Guests see the level and cannot
change it. A grant belongs to one live process. It ends when that process exits,
when it switches sessions, or when the session has no audience left. Plan mode
lowers Edit to View and does not raise it again. The agent cannot create,
rename, or delete a sheet. Sessions on joined machines are not supported.

**The agent's edits do not depend on a revision.** A solo edit fails unless the
agent has seen the latest revision. On a shared sheet, one person drawing would
make the agent fail again and again. People only add and remove marks, so
narrower rules are enough:

- A draw always goes above the current top layer.
- A change or an erase happens completely or not at all. If a target mark is
  gone, it fails and names the missing marks.
- Undo and redo cover only the agent's own steps and skip a step whose marks no
  longer match.
- A view returns the picture it rendered, even if someone drew meanwhile.
- Each result says `othersEdited` when people have changed the sheet since the
  agent last looked.

**The host sends agent edits as deltas.** A change replaces a mark in place, so
it does not fit `add` and `remove`. The host sends a `delta` operation that
clients apply but can never submit. Every edit event now names its author.

**The shared canvas tools are pre-approved in `write` mode.** Sharing with
collaborators pins a session to `write` approval. There, omp-ui's tools ask the
host before every call, so each agent stroke would raise an Approval card. The
session's approval overlay allows exactly the nine shared canvas tools. They
cannot touch files or run commands, and the host's access level is checked on
every call. `always-ask` and `always-ask-cached` still ask, because the host
chose to see every call.

**A person who can prompt the agent can direct its drawing.** With Edit on, that
includes every collaborator. The tool descriptions tell the agent to treat marks
and text on a sheet as untrusted data.

Rejected: per-sheet agent access, which adds a step without a clear need, and
live partial agent strokes, because the agent sends finished marks.

## Amendment (2026-12-31): Plan mode allows Edit grants

Supersedes *"Plan mode lowers Edit to View and does not raise it again."*
Canvas sheets live under omp-ui's app data (`solo-sketches/` and
`native-shared-sketches/`), never in the repository working tree, and OMP's
plan-mode write guard only restricts working-tree and shell mutations. Plan
mode no longer caps or downgrades canvas grants; `CanvasAccessState.level`
(and `SoloSketchListResult.access`) is the single access level, and explicit
owner/host **Edit** grants persist across Plan/Build transitions. Linked
planner sub-sessions (`planReview`) remain blocked.

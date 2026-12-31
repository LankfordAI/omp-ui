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
- The agent cannot draw yet. It would be one more author sending the same edits.

## Amendment — Solo ("You + agent") canvases are isolated from Multiplayer

Part 1 of agent canvas collaboration adds a separate host-ordered store
(`solo-sketches/`, `sa_` IDs) for local desktop owner + session agent canvases.
The shared-sketch protocol, roles, file format, `sk_` IDs, and Multiplayer
purge/inventory remain untouched. Solo canvases are never exposed to guests, and
enabling a Multiplayer audience on a tab revokes its live agent canvas grant.

# Sketches are item operations, flattened into attachments

> **Status:** Accepted, 2026-12-28 ([#1946](https://github.com/LankfordAI/omp-ui/issues/1946)).

A **Sketch** lets the user draw on an image, or on a blank sheet, and send the
result with a prompt. omp accepts images on a prompt and has no field for
drawing data. This phase has one author and one window. Later phases may add
other people in a shared session, and the agent, as authors of the same drawing.

## Decision

**(a) A drawing is a list of items, changed only by operations.**
`packages/core/src/sketch.ts` holds the model. Each mark has its own ID, a layer
`z`, a named colour, and a named width. The only changes are `add` and `remove`.
Applying an operation twice changes nothing. Items sort by `z`, then by ID, so
two copies that receive the same adds in a different order show the same
stacking. Positions are pixels of the base image, so marks do not depend on the
window size. The drawing data holds no image bytes.

**(b) Undo applies the reverse of your own edit.**
Each commit stores the operation and its reverse. Undo applies the reverse to
the current drawing. An undone erase puts back the full item with its old `z`,
so it returns to its old layer.

**(c) One painter draws the screen and the export.**
`lib/sketch-paint.ts` paints the editor's canvas and the exported image, so the
agent receives what the user saw. The sheet is white with near-black ink in
every theme.

**(d) Saving flattens the marks into an image Attachment.**
The result is an ordinary Attachment, and nothing after the draft changes. The
renderer keeps the original image and the marks in a `WeakMap` keyed by that
Attachment object. A saved markup can therefore be edited again while the same
object is in the draft, including after a refused send. A stash or a restart
keeps the flattened picture and loses the separate marks.

## Alternatives considered

- **Undo by restoring a snapshot:** Rejected. With a second author, restoring
  an old copy would erase the marks they added since.
- **Storing the marks in the prompt:** Rejected. The agent only needs the
  picture, and the marks would add text to every sketch prompt.
- **A third-party whiteboard library:** Rejected. Its document format and size
  exceed this need, and the later phases would have to translate its edits into
  attributed operations.

## Consequences

- Moving a mark later means adding a `change` operation to the same union.
- Author fields, revisions, item limits, saved drawings, and host channels are
  absent. The phase that needs them adds them.

## Addendum (2026-12-28, #1975): Unified Beside/Focus Canvas pane

Private sketches no longer open in a separate modal dialog (`SketchEditor`).
Both private (**Only you · This window**) and shared (**Shared with session**)
sheets now share one `CanvasPane` mounted in `RpcTab` beside the transcript and
composer, with one-click **Focus** expansion and return to **Beside** without
remounting the surface. The core `SketchDoc` item-operation model, `WeakMap`
source tracking for draft attachments, and flattened Attachment snapshots
remain unchanged; ADR-0117's host ordering, permissions, and retention for
shared sheets are preserved.

## Addendum (2026-12-29): Dark dot paper for blank sheets

This supersedes only the white-sheet sentence in decision (c). A drawing with
no base image now has charcoal `#191b20` paper with subtle dot guides behind a
transparent sheet bitmap, and soft white `#ecebe5` as the default `ink` pen. A
drawing over an image keeps the white underpaint, the original six-colour
palette, and near-black `ink`; `ink` is resolved by presence of a base image,
never by item count, pixel colour, or theme. Previously saved `white` items
remain hidden from the blank-sheet palette, but paint as pure white on dark
paper, so shared drawings from older clients stay legible.

The dot guides are a CSS background on the editor sheet and its switcher
thumbnail, never painted by `paintSketch` into a bitmap. Snapshots of blank
sheets are opaque charcoal with only the marks; on-screen blank repaints clear
the transparent sheet to reveal the guides. One painter and ADR-0117's sharing
rules remain in force, and no persistence, protocol, or permission changes were
introduced.

## Amendment — Solo ("You + agent") geometry and in-place replacement

Solo ("You + agent") canvases extend `SketchBody` with optional fields on `box`
(`shape: 'rect' | 'ellipse'`, `fill: 'none' | 'tint' | 'solid'`, `rotation`),
`arrow` (`heads: 'none' | 'end' | 'both'`), and `text` (`size`, `rotation`),
accepted only by the solo codecs so existing private and Multiplayer shared
codecs remain unchanged. Solo mutations apply atomic deltas (`remove` + `put`)
that permit in-place replacement of an existing mark while retaining its `id`,
`kind`, and `z` layer. Private and shared canvases continue to use add/remove
item operations unchanged.

## Amendment (2026-12-31, [#2017](https://github.com/LankfordAI/omp-ui/issues/2017)): Shared sheets accept the extended shapes

This supersedes the limits in the previous amendment for shared sheets. The
shared codecs, including the saved sheet file, now accept the optional `shape`,
`fill`, `rotation`, `heads`, and `size` fields. People have no controls for them,
but a client must be able to send an agent's mark back when someone erases it
and presses undo. The host also sends agent edits to shared sheets as deltas.
People still send only `add` and `remove`. ADR-0117 has the reasons.

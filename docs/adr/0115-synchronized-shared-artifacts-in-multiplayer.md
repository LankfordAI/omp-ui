# Synchronized shared artifacts in multiplayer sessions

> **Status:** Accepted, 2026-12-28 ([#1936](https://github.com/LankfordAI/omp-ui/issues/1936)).

Multiplayer native sessions let collaborators follow transcripts, review diffs,
and co-edit session-scoped Markdown documents, but **Kept artifacts** lived
strictly inside the host's owner-only **Artifacts** library. Sharing a live
artifact board or tool with guests risked either weakening the browser
script-execution boundary (ADR-0082) or breaking single-writer SQLite ownership
(ADR-0090).

## Decision

**(a) Explicit per-session publication with pre-publication disclosure.**
Every `artifacts:*` channel stays owner-only and absent from guest allowlists;
joining a shared session exposes zero library entries. The desktop owner
explicitly publishes a **Kept artifact** into one live session after reviewing a
TOCTOU-fenced disclosure modal (`expectedCodeRevisionId` +
`expectedDataSnapshotId`) showing its format, revision, state summary, and
per-dataset consent checkboxes. Unchecked datasets are never read or sent to
collaborators, and approved datasets stay pinned to their approved heads until
the owner explicitly updates the publication. Guests address publications only
through opaque `art_<32hex>` handles (`SharedArtifactId`), never library UUIDs.

**(b) ADR-0082 browser script boundary preserved; live interaction on Managed OpenUI.**
Guest browsers never execute arbitrary HTML scripts and `htmlArtifactScripts`
remains `false` in `projectStateForGuest`. Live multi-user interaction runs on
**Managed OpenUI** kept artifacts (`format: "openui"`, `managed: true`) through
the whitelisted, lazy-loaded React catalog (`OpenUiSurface`, ADR-0106) with
`onContinueConversation={undefined}` so artifact edits never trigger agent turns.
Shared HTML artifacts always render script-free (`<iframe sandbox="">`,
`script-src 'none'`) in guest browsers, explicitly labeled as static previews
with a live read-only accepted state table and edit attribution; `interact`
grants are refused for HTML and document-only artifacts at both UI and host.

**(c) Single-writer storage, key-level CAS sync, and commit-time revocation fence.**
`ArtifactStore` (`library.sqlite`, `SCHEMA_VERSION = 1`) and desktop
`ArtifactGuestBroker` `<webview>` leases remain unchanged. Publication bindings,
per-principal `view`/`interact` grants, key attribution, recent edit history,
and bounded idempotency receipts persist in host-only mode-`0600` files under
`native-shared-artifacts/art_*.json`. All state mutations serialize on the host
through `ArtifactService.patchSharedUserState()`, which re-runs live principal,
session, capability (`edit_shared_content`), and grant authorization
synchronously inside `ArtifactStore.patchUserState()`'s `BEGIN IMMEDIATE`
transaction immediately prior to `COMMIT`. Disjoint key edits rebase cleanly;
same-key concurrent edits reject without writing and return explicit
`SharedArtifactKeyConflict` entries for human resolution (*Keep accepted* vs
*Apply mine over accepted*).

**(d) Subscription-scoped delivery, incompatible-revision pause, and strict revocation.**
`@omp-ui/server` tracks per-socket `wsSharedArtifactSubs` subscriptions,
delivers `shared-artifact:changed` only to subscribed sockets holding a live
grant, evicts subscriptions synchronously before unicasting
`shared-artifact:revoked`, and runs a final synchronous response gate before
serializing guest payloads. Accepting a newer library code revision pauses
shared mutations (`revisionStatus: "incompatible"`) until the owner reviews and
republishes (`updatePublication`, rotating `epoch`). Personal UI state
(selected artifact, expand toggle, scroll position, activity drawer) stays
strictly local to each client.

## Alternatives considered

- **Running HTML artifact `<script>` inside guest browser iframes:** Rejected —
  violates ADR-0082's browser boundary and cannot match desktop Electron's
  partitioned `<webview>` isolation.
- **Exposing `artifacts:*` channels to guests with per-item filtering:**
  Rejected — widens the library attack surface and risks leaking unshared
  library metadata or unapproved dataset bytes.
- **Last-write-wins blind state overwrite:** Rejected — silently discards
  collaborator edits during concurrent interaction or reconnect replay.

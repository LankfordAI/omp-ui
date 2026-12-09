# Ask chats pin the source session's summary as one hidden message, never a system-prompt flag

> **Status:** Accepted, 2026-10-20 ([#895](https://github.com/LankfordAI/omp-ui/issues/895));
> amended by [#1189](https://github.com/LankfordAI/omp-ui/issues/1189) (2026-11-16),
> [#1214](https://github.com/LankfordAI/omp-ui/issues/1214), and
> [ADR-0108](0108-standing-guidance-via-before-agent-start.md) ([#1655](https://github.com/LankfordAI/omp-ui/issues/1655), 2026-12-09).

*Ask about this session* starts a fresh **Chat** (ADR-0059) about another
session: the user wants to ask "what did that session decide, and why?"
without waking the source, polluting its transcript, or re-explaining it. The
new chat needs two things the plain chat spawn does not give it: a title that
names the source, and the source's summary as background the model can see on
every turn.

Facts that shape the design:

- omp's `--append-system-prompt` flag does not append: it **replaces** the
  user's own `APPEND_SYSTEM.md`. The omp 18.12.3 bundle resolves it as
  `const Z = u.appendSystemPrompt ?? D8()`, so any value passed silently drops
  the user's file ([#896](https://github.com/LankfordAI/omp-ui/issues/896);
  the #824 restart carryover used the flag until #896 moved it onto this
  mechanism).
- A hidden `sendCustomMessage({ display: false })` reaches the model like the
  plan-mode, knowledge-vault, and browser-pane bridges' messages do. After the
  first turn it persists in the transcript as a `custom_message` entry, so a
  `--resume` that re-arms the bridge would stack a second copy unless delivery
  first walks `sessionManager.getBranch()` back to the last `compaction` or
  `reset_boundary` entry and skips when the message is already there.
- The sidebar title comes from omp's session header: the watcher overwrites
  `cachedTitle` with the header title whenever it changes (`backend.ts`,
  `watcher-hub.ts`). A title omp-ui wants to keep must therefore be in the
  header, which means `set_session_name` before the first message
  materializes the session.

## Why not the obvious routes

- **`--append-system-prompt`**: replaces the user's `APPEND_SYSTEM.md`
  (above), so every Ask chat would quietly lose the user's own standing
  instructions.
- **A visible first prompt** carrying the summary: pollutes the transcript the
  user reads, and sending it starts a model turn the user never asked for.
- **A renderer-sent prompt after `ready`**: the same turn cost, plus a race
  with whatever the user types first.
- **A Seance consult only**: answers one question from the saved transcript,
  but leaves no chat to continue the conversation in. The Ask chat routes deep
  dives to Seance instead of replacing it.

## Decision

**The renderer requests a chat with an `askSource`; main pins the source's
summary as one hidden, deduplicated custom message delivered by a generated
bridge.**

- The renderer sends `NewChatSpawnRequest.askSource = { tabId, title }` from
  the sidebar row's *Ask about this session* action or the command palette.
  `parseSpawnRequest` accepts it on chat requests only (both strings
  non-empty, no extra keys).
- Main resolves the source record by `tabId`; a source with no saved
  transcript yet (no record, `sessionId` null, or no location on disk) refuses
  the spawn. It renders `omp-ui://sessions/<id>/summary` from disk — the
  source process is never woken, and an archived transcript is read in memory
  without being restored — and composes the pinned text with `askContextText`:
  a fixed head and tail naming the source session id and the read-only Seance
  route (`sourceSession "<transcript path>"`), with only the summary shrinking
  so the whole text stays within 8,000 UTF-16 units.
- The Ask chat's record stores `askSource: { tabId, sessionId }`
  (required-with-null, the #294 convention: absent loads as null, a malformed
  value drops only that record) and `cachedTitle` set to the trimmed title,
  capped at 200 characters. The chat is private when the source is private or
  the request asks for it.
- Main stages the text as `ask-context.md` in the chat's lineage dir. The
  `omp-ui-ask-context` bridge is written and loaded for **every** rpc spawn,
  so warm-pool tree hashes stay identical between warm and cold launches; it
  is armed only for Ask chats, through `initialCommands`:
  `set_session_name` while the session is unmaterialized, then
  `/omp-ui-ask-context set {"text": …}`.
- The bridge binds the root session on its first prompt, then sends one
  `{ customType: "omp-ui:ask-context", display: false }` message
  (`deliverAs: "nextTurn"`, `triggerTurn: false`, so arming costs no turn).
  Before every send it walks the current branch back to the last compaction or
  reset boundary and skips when the pinned message is already there. On
  `session_compact`, `session_branch`, and `session_switch` it re-runs
  delivery and lets that walk decide.
- Resume re-reads `ask-context.md`; when the artifact is gone it re-renders
  from the source, and when the source is gone too it relies on the copy
  already in the transcript.

## Consequences

- The user's `APPEND_SYSTEM.md` keeps applying to Ask chats, and the pinned
  context is invisible in the transcript view.
- The pin is a snapshot of the summary at spawn time. Later work in the source
  session reaches the chat only through the Seance route or a fresh summary
  read, never by rewriting the pinned message.
- A compaction re-sends the pin after the boundary, so long Ask chats keep the
  context the summary would otherwise lose.
- An omp without `sendCustomMessage` warns once
  (`omp-ui ask context: this omp cannot carry the pinned context to the agent`)
  and the chat runs without the pin.

## Amended by #896: the restart carryover

The #824 restart carryover now rides this mechanism. A native restart whose
transcript never materialized hands main the renderer's user/assistant digest,
and main used to pass it as `--append-system-prompt <lineage>/carryover-context.md`.

- The seed is the `omp-ui-carryover-context` bridge, built from the same
  `hiddenContextExtensionSource` generator as the Ask bridge
  (`packages/core/src/hidden-context-extension.ts`). It is written and loaded
  for every rpc spawn, so warm-pool tree hashes stay identical.
- It is armed through `initialCommands` only on a native resume whose record
  has `sessionId: null`, after the Ask pin and before any fleet prompt.
- It sends one `{ customType: "omp-ui:carryover-context", display: false }`
  message, capped at 65,536 UTF-16 units (`CARRYOVER_CONTEXT_CHAR_MAX`, the
  same ceiling the spawn-request parser enforces).
- It re-sends on no session event. The digest is earlier conversation: a
  compaction summarises it like any other history, and `/new` must not
  inherit it.
- After the successor's first turn the message persists as a
  `custom_message`, so later `--resume` launches keep it in history. The
  system-prompt flag lost it on every later resume.
- PTY launches no longer carry a seed, and no `carryover-context.md` artifact
  exists.

Why not keep the flag: omp resolves `appendSystemPrompt ?? <APPEND_SYSTEM.md
lookup>`, so any flag value replaced the user's `APPEND_SYSTEM.md`, the same
fault the Ask chat design avoids.

## Amended by #1189: the deep-dive tail is version-routed

The pinned tail this ADR composes named one route for anything the summary does
not cover: the read-only Seance consult (`task` with `agent: "seance"` and
`sourceSession`). omp 18.20.3 removed that agent, its slash command, and the
`sourceSession` parameter, so on a current harness the tail sent the chat's
model after a call that cannot exist.

`askContextText` now takes the installed harness version (main reads it beside
the transcript path — the chat spawns on this machine's binary) and routes the
tail: inside the seance window (18.11.3 ≤ omp < 18.20.3) the sentence above
stands unchanged; on omp ≥ 18.20.3 — and for an unknown version — the tail
names the routes that exist there: `read` the source's transcript path, or
`archive.session(path)` in eval (the `archive.enabled` prelude defaults on).
Both read-only, so the never-wake property this ADR is about survives; only the
`/seance` fallback sentence drops out of the removed harness's tail. The Ask
chat itself does not depend on Seance — the pin already carries the summary —
so no surface of the chat hides with the seance window closing.

## Amends / relates

- ADR-0059 (chats run in app-data scratch dirs) — an Ask chat is an ordinary
  chat with one more record field and one armed bridge.
- ADR-0055 (private sessions) — privacy is inherited from a private source.
- ADR-0048 (knowledge vault) — the ask-context bridge reuses the knowledge
  vault bridge's generated-extension shape, adding the branch dedupe walk.
- ADR-0003 (per-lineage session dirs) — `ask-context.md` and the generated
  bridge live in the chat's lineage dir and die with it.

## Amended by #1214: one deep-dive route

With the omp 18.22.0 floor, the pinned tail always points to `read` on the
transcript path or `archive.session(path)` in eval. It no longer checks the
harness version; neither route wakes the source session.

## Amended by #1655 (ADR-0108): snapshots only

[ADR-0108](0108-standing-guidance-via-before-agent-start.md) moved standing
guidance (`projectScope`, `knowledgeVault`, `browserPane`, `openUi`) onto
`before_agent_start` system-prompt appending (`omp-ui-standing-guidance.ts`).
`hidden-context-extension.ts` now serves only snapshot bridges (Ask chat pin
and Restart carryover), and the unused `dedupe: "content"` mode is removed.

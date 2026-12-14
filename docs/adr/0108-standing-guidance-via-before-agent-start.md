# ADR-0108: Deliver Standing omp-ui Guidance via `before_agent_start`

- **Status:** Accepted
- **Date:** 2026-12-09
- **Issues:** [#1655](https://github.com/LankfordAI/omp-ui/issues/1655)
- **Amends:** [ADR-0029](0029-browser-pane-offscreen-webcontents-and-loopback-cdp-bridge.md), [ADR-0048](0048-knowledge-vault-host-tools-and-home-folder-boundary.md), [ADR-0060](0060-ask-chats-pin-context-as-a-hidden-message.md), [ADR-0098](0098-agents-dispatch-cross-project-work-and-the-sidebar-tethers-it.md), [ADR-0106](0106-inline-generative-ui-via-openui-host-tool.md)

## Context

Previously, omp-ui delivered four standing instruction blocks through four separate generated extensions (`omp-ui-project-scope.ts`, `omp-ui-openui-guidance.ts`, `omp-ui-knowledge-vault.ts`, and `omp-ui-browser-pane.ts`). Each bridge:

- Patched `AgentSession.prototype.prompt` to bind the root `AgentSession` and ignore subagents.
- Persisted a hidden `display: false` `custom_message` into the session transcript via `sendCustomMessage`.
- Re-queued delivery on `session_compact`, `session_branch`, and `session_switch` so rebuilt contexts retained the guidance.
- Left stale copies in the transcript whenever text changed across respawns (while `knowledge-vault` and `browser-pane` lacked branch dedupe walks altogether and stacked copies across resumes).

Meanwhile, omp's `before_agent_start` extension hook allows returning `{ systemPrompt: [...event.systemPrompt, block] }` without replacing the user's `APPEND_SYSTEM.md` (unlike `--append-system-prompt`, which replaces it) and without writing any message into the transcript.

## Upstream Findings (omp 19.2.1 vs. 19.4.9)

1. **Tool-command catalog detection requires omp >= 19.4:** On omp 19.2.1 (`agent-session.ts:9984`), `baseToolCommandCatalogDelivered` was set to `result?.systemPrompt === undefined`, so returning any `systemPrompt` array from `before_agent_start` caused omp to treat the base tool-command catalog as dropped and re-emit mount/roster notices. In omp 19.4 (`agent-session.ts:1125-1134`), `toolCommandPromptDelivery(base, override)` checks whether every base block is preserved in the override array, so returning `[...event.systemPrompt, block]` preserves `catalog: true, routes: true`.
2. **Prompt-cache placement (Anthropic & OpenAI):** Anthropic's `applyHeadCaching` (`packages/ai/src/providers/anthropic.ts:3549-3572`) anchors the head cache breakpoint immediately before the first `<project-context>` or `<memories>` block. Appending one standing block at the end of `event.systemPrompt` places it after `<project-context>`, preserving cross-worktree head-prefix sharing while keeping the full system prompt byte-stable across every turn in the session.
3. **Subagent isolation without prototype patches:** Upstream `task/executor.ts:6024-6025` forwards parent `-e` extensions to Task subagents via `preloadedPreparedExtensions`, re-invoking the extension's default factory for each subagent with a fresh `ExtensionAPI` and `hasUI: false`. Keeping armed section text strictly inside the factory closure guarantees subagents start unarmed and return `undefined` from `before_agent_start`.

## Decision

1. **One consolidated bridge (`packages/core/src/standing-guidance-extension.ts` -> `omp-ui-standing-guidance.ts`):**
   - Replaces `project-scope-extension.ts`, `openui-guidance-extension.ts`, `knowledge-vault-extension.ts`, and `browser-pane-extension.ts`.
   - Pure text composition stays in `project-scope.ts`, `openui-guidance.ts`, `knowledge-vault-guidance.ts`, and `browser-pane.ts` (dropping the obsolete "replaces/supersedes any earlier message" sentences because the system prompt never accumulates prior copies).
   - `SessionManager` collects all active sections (`projectScope`, `knowledgeVault`, `browserPane`, `openUi`) inside `commandsAtReady()` and sends **at most one** `/omp-ui-standing-guidance set {...}` command ahead of `set_event_filter`, `set_host_tools`, and any fleet prompt.
   - `formatStandingGuidanceBlock` renders armed sections in canonical order (`["projectScope", "knowledgeVault", "browserPane", "openUi"]`) separated by `"\n\n"`, cached in closure state (`cachedBlock`) and recomputed only on `set` or `clear`.
   - `before_agent_start` returns `undefined` on `event.reason === "revive"`, when `cachedBlock === null`, or when `event.systemPrompt` already includes `cachedBlock`; otherwise returns `{ systemPrompt: [...base, cachedBlock] }`.
   - No `AgentSession.prototype.prompt` patch, no `sendCustomMessage`, no `session_compact` / `session_branch` / `session_switch` resend listeners, and no branch dedupe walk.
   - `writeRpcExtensions()` writes `omp-ui-standing-guidance.ts` unconditionally on every rpc spawn (including warm-pool builds), keeping `hashLineageTree()` identical between warm slots and cold spawns.
2. **Harness floor bump to `19.4.9`:**
   - Bump `MIN_SUPPORTED_OMP` in `packages/core/src/harness-floor.ts`, the CI live-test pin in `.github/workflows/check.yml`, and `packages/host-lite/Dockerfile` from `19.2.1` to `19.4.9` so every supported harness preserves tool-command catalog detection when `before_agent_start` appends to `systemPrompt`.
3. **What stays on custom messages:**
   - **Plan mode (`omp-ui:plan-mode` / `omp-ui:plan-mode-exit`):** Toggled Plan <-> Build mid-session. Moving ~5 KB of plan rules into `systemPrompt` would invalidate the entire prompt cache on every mode flip.
   - **Ask chat pin (`omp-ui:ask-context`) and Restart carryover (`omp-ui:carryover-context`):** Conversation snapshots, not standing instructions; remain on ADR-0060's `hidden-context-extension.ts` (with the now-unused `dedupe: "content"` branch removed).
   - **Fleet wakes (`omp-ui:fleet-wake`) and Council launchers:** Visible transcript events / turn triggers.

## Documented Upstream Caveats (omp 19.4.9)

- **Cold-resume agent-attributed wakes:** In omp 19.4.9, `#prepareUserAuthoredWake` (`agent-session.ts:12304-12309`) runs `before_agent_start` only for user-authored queued messages; `attribution: "agent"` wakes skip it, and the preceding prompt's `finally` calls `clearTurnSystemPromptOverride()` (`session-tools.ts:787-789`). `clearTurnSystemPromptOverride()` clears only the private override latch and leaves `agent.state.systemPrompt` intact, so any wake after at least one user-prepared turn still sees the standing block unless an idle base rebuild intervened. The narrow edge case is a crash-replayed fleet wake on a cold resumed session before any user prompt has run in that process. We accept this edge case rather than re-introducing a prototype patch or misclassifying agent wakes as user-authored queue chips.
- **Mid-turn `takeStepNotices` delta:** `session-tools.ts:2442` still checks `baseDelivered = this.#turnSystemPromptOverride === undefined` inside `takeStepNotices()`, which only runs when a tool call mutates the tool surface mid-run (for example `o2ctl mcp mount`). On that rare mid-run step, omp emits a small mount/roster delta notice even though the base catalog was preserved; this is harmless and self-clearing.

## Consequences

- Standing guidance leaves zero `custom_message` clutter in transcripts, never duplicates across resumes or compactions, and drops four generated extensions + four startup slash commands down to one.
- Task subagents remain isolated by closure scoping alone without monkey-patching `AgentSession.prototype`.
- Every session on omp < 19.4.9 auto-upgrades to the new floor on launch per `harness-floor.ts`.

## Amendment (2026-12-09): On-Demand `omp-ui://guide/*` References (#1656)

The standing guidance block delivered via `before_agent_start` is trimmed from ~8.0 KB down to ~1.6 KB by keeping only always-active boundary rules, proactive triggers, and explicit read pointers inline while serving the full session-aware Markdown guides on demand through `HostBridge`:

- `omp-ui://guide/dispatch` (`projectScopeGuide`): full cross-repository dispatch, `omp-ui_project_add`, live Plan/Build mode status, 2,000-character forwarding rule, and outside-checkout symlink/agent-folder/sudo rules. The standing `projectScope` pointer retains project/chat identity, role boundary, and the one-line hard fence on omp-ui data, omp session/auth folders, and omp's agent folder.
- `omp-ui://guide/vault` (`knowledgeVaultGuide`): full vault write boundary, search-before-write, both-home `docs/`, wikilinks, cleanup tools, Day write-up via `omp-ui://sessions`, configured `vaultNoteVoice`, and Reply link Markdown rules. The standing `knowledgeVault` pointer retains the vault name and proactive write trigger (preserving ADR-0048 finding #754 R7).
- `omp-ui://guide/browser-pane` (`browserPaneGuide`): full browser pane routing policy, live `browser.open({ name: "pane", url, app: "<cdpUrl>" })` snippet, and single-page lifecycle rules. The standing `browserPane` pointer retains pane availability and the direct-tools-first routing rule without embedding the loopback CDP token in the system prompt.
- `openUiGuidance` stays inline (tightened to ~410–435 chars) because its detailed component spec already lives at `omp-ui://openui/spec` and proactive rendering must remain visible without an extra read hop.

## Amendment (2026-12-14): Authored-HTML Fence in the `browserPane` Pointer (#1744)

The standing `browserPane` pointer now carries a one-sentence boundary — session-authored HTML goes inline, not served to the pane — with #1740-gated tool names: it names `omp-ui_render_ui` / `omp-ui_render_html` only when that spawn registered them (computed from the same resolved host-tool snapshot as the `openUi` section), and stays tool-neutral otherwise. The `omp-ui://guide/browser-pane` guide carries the same fence plus the http(s)-only load rule. The pointer's test cap rises from 500 to 700 chars (measured variants: 547–612, flag-less 554); the bridge ceilings (`STANDING_GUIDANCE_SECTION_MAX` 8 000, total 16 000) are unaffected.

# ADR-0106: Inline Generative UI via OpenUI Host Tool (`omp-ui_render_ui`)

- **Status:** Accepted
- **Date:** 2026-12-03
- **Issues:** [#1584](https://github.com/LankfordAI/omp-ui/issues/1584) (Phase 1), [#1583](https://github.com/LankfordAI/omp-ui/issues/1583) (Phase 2 boundary), [#1597](https://github.com/LankfordAI/omp-ui/issues/1597) (proactive guidance amendment), [#1660](https://github.com/LankfordAI/omp-ui/issues/1660) (split spec sections amendment), [#1744](https://github.com/LankfordAI/omp-ui/issues/1744) (render_html positive-scoping amendment)
- **Amends:** ADR-0043 (host tools & `#1127` direct-call admission)

## Context

In the native transcript, agents previously had only `omp-ui_render_html` for visual output. `omp-ui_render_html` renders arbitrary HTML/CSS/JS inside an isolated `<webview>` guest (desktop) or sandboxed iframe, which is appropriate for custom freeform simulations and persisted managed Artifacts (ADR-0090 / ADR-0101), but heavy for routine structured responses — charts, sortable tables, KPI cards, interactive forms, and guided follow-up controls — and carries `<webview>` overhead, desktop-only quirks, and no shared design system with the surrounding transcript.

We want agents to emit rich, interactive, theme-matched UI inline in the native transcript across Desktop, Remote Web, Android, and `host-lite` without executing arbitrary agent JavaScript, inflating the per-turn tool prompt, or bloating the renderer's entry bundle.

## Decision

Introduce a Phase 1 inline generative UI host tool, **`omp-ui_render_ui`**, paired with an on-demand read-only specification resource, **`omp-ui://openui/spec`**:

1. **Essential host tool (`omp-ui_render_ui`):**
   - Registered as `loadMode: "essential"` with a compact ~180-token description so it does not tax every turn's prompt budget.
   - Rides `HostBridge`'s `#1127` direct-call admission (`directCalls` / `consumedDirectCalls`): calls originating from `eval`, subagents, `multi_tool_use`, or `xd://` wrappers are refused.
   - Validated in `HostBridge` using `@openuidev/lang-core` before acceptance; malformed programs return structured validation diagnostics so the agent can retry cleanly.
2. **On-demand specification resource (`omp-ui://openui/spec`):**
   - Read-only URI resource backed by a checked-in generated JSON spec in `@omp-ui/core` (`packages/core/src/openui-spec.generated.json`), kept in sync by `openui:check`.
   - Agents read `omp-ui://openui/spec` only when they need the full component catalog and OpenUI Lang grammar, avoiding a multi-kilobyte tool description on every turn.
3. **Narrowed `omp-ui_render_html` scope:**
   - `omp-ui_render_html`'s description is narrowed to persisted/managed Artifacts (ADR-0090 / ADR-0101) and custom freeform HTML/Canvas/SVG/JS simulations, steering routine structured visuals and interactive cards to `omp-ui_render_ui`.

### Architectural & Security Invariants

1. **Zero arbitrary agent JavaScript:** Rendering uses a strict whitelisted React component catalog (`@openuidev/react-ui`) with no `<webview>` guest and no agent-supplied scripts. The same renderer surface works interactively across Desktop, Remote Web, Android, and `host-lite`.
2. **Zero outbound image/favicon egress:** `Card` drops Google favicon URLs (`CardSourceContext` sets `faviconUrl: ""`). All image-bearing components allow only `data:image/*` and `blob:` URIs. A capture-phase anchor guard plus `openOpenUiExternalUrl` enforce `isSafeHref` and remote loopback protection on every external link click.
3. **Zero tool-provider execution in Phase 1:** `Query()` and `Mutation()` expressions are rejected at host validation and the renderer passes `toolProvider={null}`. Local reactive `$variables`, `@Set`, `@Reset`, and pure built-in functions remain enabled for client-side interactivity.
4. **Zero entry-chunk bloat:** The `OpenUiCard` shell imports only the zero-dependency `@omp-ui/core/openui-contract` module. `OpenUiSurface` (which pulls `@openuidev/react-lang`, `@openuidev/react-ui`, `zod`, and layered CSS) is lazy-loaded as its own chunk; `check:bundle` asserts that `OpenUiSurface` remains lazy and that the entry chunk stays under `ENTRY_BUDGET_BYTES`.
5. **Zero Electron or React in `@omp-ui/core` (ADR-0002):** `openui-contract.ts` and `openui.ts` remain pure Node/TypeScript so `host-lite` bundles identically with zero Electron or React dependencies.
6. **Theme & cascade hygiene:** `style.css` declares `@layer theme, base, openui, components, utilities;` so OpenUI styles never clobber host utilities. Each card mounts a scoped `<ThemeProvider>` that never writes rules onto `body`. `GalleryModal` is replaced by `omp-ui`'s `Modal` (preventing `body.style.overflow` leaks). `@openuidev/devtools` auto-mount is suppressed via `globalThis[Symbol.for("openui.devtools.autoMount")] = true` and `publishObservability={false}`.
7. **Interactive `@ToAssistant` (`ContinueConversation`) dispatch & Clean-mode pinning:** `@ToAssistant` dispatches immediately via `sendPrompt` only when the tab is a live session, idle, not held, has no blocking dialog, approval card, or pending plan review, and passes a local single-flight guard. Running and completed `OpenUiCard` render items stay pinned in Clean mode, while validation-retry calls fold into work disclosure.

## Alternatives Considered

- **Embedding `@openuidev/browser-bundle` inside `<webview>`:** Preserves `<webview>` isolation but forfeits native theme/layout integration, reintroduces desktop-only `<webview>` quirks, breaks parity with Remote Web and Android, and adds per-card process overhead for simple structured cards.
- **Shipping the full OpenUI prompt specification inside the tool description:** Consumes thousands of tokens on every turn even in sessions that never render UI. Reading `omp-ui://openui/spec` on demand keeps baseline prompt cost to ~180 tokens.
- **Combining Phase 2 persisted OpenUI Artifacts into Phase 1:** Conflates ephemeral inline generative UI with SQLite retention, revision acceptance, dataset snapshots, and scheduled refresh (ADR-0090 / ADR-0101), delaying Phase 1 delivery and coupling unrelated storage contracts.

## Consequences

- Agents gain a fast, safe, theme-matched inline UI surface across all clients with negligible prompt and entry-bundle overhead.
- Keeping `packages/core/src/openui-spec.generated.json` checked in and verified by `openui:check` guarantees deterministic spec output in `host-lite` and CI without runtime introspection.
- **Phase 2 boundary ([#1583](https://github.com/LankfordAI/omp-ui/issues/1583)):** Persisting OpenUI cards as managed Artifacts (Keep/revision acceptance, dataset binding, and scheduled refresh) and any host-mediated `Query()`/`Mutation()` execution are explicitly deferred to Phase 2.

## Amendment: Proactive OpenUI Guidance (2026-12-04, #1597)

To keep native sessions from treating `omp-ui_render_ui` as opt-in alongside `omp-ui_render_html`'s explicit-request fence, two complementary layers steer proactive card usage without inflating baseline prompt cost:

1. **Proactive `omp-ui_render_ui` tool description (~245 tokens):** Pairs concrete *prefer* triggers (metrics/KPIs, numeric trends/charts, multi-item comparisons, structured tables, multi-section breakdowns, itineraries, interactive forms, clickable next steps) and *skip* triggers (brief answers, code edits, diffs, terminal diagnostics) plus a no-prose-duplication rule directly in `packages/core/src/host-bridge.ts`, while keeping the on-demand `omp-ui://openui/spec` design intact.
2. **Hidden-context bridge (`omp-ui:openui-guidance`, ADR-0060):** `packages/core/src/openui-guidance-extension.ts` generates a content-deduped `display: false` bridge (`resendOn: ["session_compact", "session_branch", "session_switch"]`, `dedupe: "content"`) calibrated to **Chat** vs. **Project** posture and deferring explicit plan documents to the session's plan-file instructions. `SessionManager` arms it at protocol readiness only on human-facing interactive native sessions (Chats, human project sessions, user-initiated fleet dispatches, and swarm coordinators), skipping `agent` fleet children, `routine`, `webhook`, `mcp`, and non-coordinator swarm workers so unattended/machine-consumed runs do not emit cards nobody views.

**Amended 2026-12-09 (#1655, [ADR-0108](0108-standing-guidance-via-before-agent-start.md)):** Proactive OpenUI guidance (`packages/core/src/openui-guidance.ts`) now delivers as the `openUi` section of the consolidated `omp-ui-standing-guidance.ts` bridge via `before_agent_start` instead of a content-deduped hidden custom message, and drops the obsolete "replaces any earlier" sentence.

## Amendment: Split `omp-ui://openui/spec` into Core + On-Demand Sections (2026-12-09, #1660)

The monolithic `omp-ui://openui/spec` document grew to ~56.6K chars (~15.7K tokens), loading all 17 card-block components, all 19 form components, built-in data functions, managed artifact rules, and five long examples into context even for routine tables, charts, and explainers.

1. **Slim core + five on-demand section URIs:** `generate-openui-spec.mjs` now emits one deterministic `packages/core/src/openui-spec.generated.json` containing the unchanged full JSON Schema (85 definitions), a slim core `prompt` served at `omp-ui://openui/spec` (~23K chars), five static markdown `sections` served read-only at `omp-ui://openui/spec/{cards,forms,functions,artifacts,examples}`, and a `componentSections` lookup table mapping every `Cards` and `Forms` component to its section slug.
2. **Section-targeted validation errors:** `validateOpenUiProgramWithParser` inspects each fatal `OpenUIError` (`unknown-function` -> `omp-ui://openui/spec/functions`, `componentSections[error.component]` -> `omp-ui://openui/spec/cards` or `omp-ui://openui/spec/forms`, core/unknown errors -> `omp-ui://openui/spec`) and appends only the matching section URI(s) so a single retry reads only the missing section.
3. **Bundle & core purity preserved:** All section URI constants and `parseOpenUiSpecResourcePath` live in zero-dependency `packages/core/src/openui-contract.ts` (invariant #4), while `packages/core/src/openui.ts` stays pure Node/TS (invariant #5).

## Amendment: Positive scoping of `omp-ui_render_html` for session-authored visuals (2026-12-14, #1744)

Decision §3 and the #1597 amendment recorded an *explicit-request fence* on `omp-ui_render_html` ("Call ONLY when the user explicitly asks…"). Native sessions read that fence as a suppression: asked to "build me a prototype", sessions authored HTML and pushed it into the browser pane (`data:text/html`, `setContent`, or a throwaway `python3 -m http.server`) instead of rendering an inline artifact card.

This amendment relaxes the fence:

1. **`omp-ui_render_html` is positively scoped** to standalone HTML/CSS/JS the session authors itself — UI prototypes, mockups, simulations, Canvas/SVG visuals — plus persisted managed Artifacts. The description opens with what the tool renders, not with a permission gate.
2. **The ordering stays: catalog first.** `omp-ui_render_ui` remains the preferred surface for catalog-expressible structured UI (charts, tables, dashboards, comparisons, forms, tabs); `omp-ui_render_html` is for custom layout, Canvas/SVG, or bespoke client-side JS that goes beyond that catalog, or a requested Keep-able Artifact. That ordered contrast is what prevents the relaxed fence from over-triggering.
3. **One boundary per surface:** the tool description owns the positive rule (it always travels with the tool); the browser-pane standing pointer and `omp-ui://guide/browser-pane` own a short negative — the pane shows pages already served over http(s), never session-authored HTML behind a throwaway server (matching ADR-0082 §5); `openUiGuidance` keeps its structured-reply posture with only the word "explicit" dropped.

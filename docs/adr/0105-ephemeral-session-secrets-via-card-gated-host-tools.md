# ADR-0105: Ephemeral Session Secrets via Card-Gated Host Tools

- **Status:** Accepted
- **Date:** 2026-12-02
- **Amends:** ADR-0043 (host tools & #1127 direct-call admission), ADR-0065 (remote fleet exec credential boundary)

## Context

Users periodically need an interactive native session to authenticate a local CLI (for example `sudo -S -k`, `docker`, `gh`, deployment tools) or call an authenticated HTTPS API without pasting credentials into the chat composer. Pasting a secret into the composer sends plaintext bytes across the `omp` RPC wire, embeds them in LLM provider requests, and persists them in `.jsonl` transcripts on disk.

At the same time, `omp-ui` does not sandbox the `omp` agent process: the agent already runs as the same OS user with general `bash`, `eval`, and `read` tools. Any design must therefore state its security boundary honestly instead of promising OS-level containment it cannot enforce.

## Decision

Expose two opt-in, action-first host tools registered conditionally behind a Settings → General toggle (`secretAgentAccess`, default `false`):

1. **`omp-ui_secret_exec`** — spawns a local command directly with `argv: string[]` and `shell: false`, injecting the secret into child `stdin` or a single validated POSIX environment variable (denylisting loader, shell-hook, proxy, and runtime injection variables plus `LD_*`/`DYLD_*` prefixes). Strips provider API keys and AppImage runtime variables from the child environment and tears down the full process tree on timeout or abort.
2. **`omp-ui_secret_http`** — executes a single HTTPS `fetch` directly from desktop main with the secret injected into one validated HTTP header (`redirect: "manual"` so credentials can never bounce across origins). Redacts `set-cookie` response headers and scrubs response headers, body, and thrown error messages before truncation.

### Human Consent & Direct-Call Admission

- Both tools use `loadMode: "essential"` and ride `HostBridge`'s `#1127` direct-call admission (`directCalls` / `consumedDirectCalls`): calls originating from `eval`, subagents, `multi_tool_use`, or `xd://` wrappers are refused before touching the secret service.
- Eligibility fails closed on unattended or delegated sessions: Plan mode, webhook, MCP, Routine runs, agent-dispatched fleet children, and swarm workers cannot register or invoke secret tools. Interactive native sessions (including Private sessions) are eligible when `secretAgentAccess` is enabled.
- There is no separate pre-collection tool. On first use of a label, a single `CardRequestGate` confirmation card (`SecretRequestCard`) presents the exact action (`argv` tokens, resolved `cwd`, delivery channel, or HTTPS method/origin/path/header) alongside a masked password field, honest disclosure copy, CLI persistence warnings (`docker`/`podman login`, `npm`/`pnpm`/`yarn login`, `gh auth login`, `sudo`), and an unchecked-by-default *"Keep until this session settles"* toggle (plus optional per-origin *"Auto-approve `<origin>` until settled"* for `secret_http`).
- First-time plaintext entry rides `secret-request:answer-new`, which is desktop-owner-local only: excluded from `TAB_ROUTED_REQUESTS` / `REMOTE_PROXY_CHANNELS` and rejected by `backend.handlers("remote")`. Remote viewers and web/Android clients see a read-only card with a working Deny button on first entry, and can 1-click approve or deny already-held secrets via `secret-request:answer-held` (zero secret bytes on the wire).

### RAM-Only Settle-Bound Lifecycle

- Held secrets live exclusively in main-process RAM inside `SessionSecretStore`, strictly partitioned by `tabId` as UTF-8 `Buffer`s (exact bytes, never trimmed).
- Held secrets survive idle hibernation/resume and in-place `/new`, `/switch`, and `/branch` within the same tab, and are never inherited by forks, fleet dispatches, routines, or swarm workers (new `tabId`).
- Held secrets are zeroed in place (`Buffer.fill(0)`) and deleted immediately on:
  - `settleSession` (never restored by `Mod+Z` / `session:unsettle`)
  - `deleteSession`
  - explicit user Revoke / Revoke all from the Session HUD `SecretsChip` (which also cancels any open held-reuse card targeting the revoked secret)
  - application exit (`killAll` → `disposeAll`)
- Output scrubbing (`scrubSecretOutput`) replaces raw, base64, base64url, URI-encoded, and JSON-escaped forms of every non-empty secret, regardless of length, across the entire collected buffer **before** 64 KiB byte truncation. Very short secrets can redact broad spans of ordinary output because every literal occurrence is removed.

## Threat Model & Honesty Contract

This feature provides **human consent** and **transcript/model non-disclosure**, not OS containment:

- **Guaranteed by construction:** plaintext secret bytes never cross the `omp` RPC wire, never enter LLM context or provider API payloads, never land in `.jsonl` transcripts, `SessionSummary` broadcasts, main logs, or diagnostics bundles, and never touch disk or another tab's store.
- **Not guaranteed:** because the invoked command or endpoint receives the secret, a command that writes credentials to disk (e.g., `docker login`, `gh auth login`, `npm login`, `sudo` timestamps) or transforms output in a way outside literal/standard encodings can still disclose or persist it. The confirmation card discloses this explicitly and highlights known credential-persisting CLIs.

## Rejected Alternatives

- **Separate `request_secret` pre-collection tool:** invites agents to collect secrets speculatively without showing the concrete action that will consume them.
- **Writing secrets to `.env` / workspace files:** breaks both invariants — files persist on disk and the agent's own `read`/`bash` tools pull them into model context.
- **Local loopback HTTP proxy:** adds local port/token surface and TLS CA artifacts when main-process `fetch` handles HTTPS header injection directly.
- **Shell command strings (`/bin/sh -c`) or binary allowlists:** shell metacharacters disguise what the user approves; `argv: string[]` with `shell: false` plus 1-click confirmation on every `exec` reuse keeps the approved invocation unambiguous.
- **Persistent vault / OS keychain (`safeStorage`):** turns a session-scoped consent flow into a persistent secret manager with cross-session blast radius.

## Amendments

- **ADR-0043:** generalizes `#1127` direct-call admission in `HostBridge` from artifact-only calls to all direct-card host tools (`omp-ui_render_html`, `omp-ui_artifact_capture`, `omp-ui_secret_exec`, `omp-ui_secret_http`).
- **ADR-0065:** clarifies that remote fleet exec (`omp-ui_fleet_exec`) still never handles passwords; ephemeral local session secrets are strictly local to the interactive desktop host session under ADR-0105.
- **Keep means always use:** `autoApproveOrigin` is replaced by session-scoped `alwaysUse` — checking Keep on first entry always uses the secret for both `secret_exec` and `secret_http` until settle or revoke; the HTTP origin pin still gates the fast path.

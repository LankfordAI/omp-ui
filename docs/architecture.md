# Architecture

omp-ui is an Electron application with one backend and two renderer transports. The desktop window reaches the backend over Electron IPC. A remote browser reaches the same backend over paired authenticated WebSockets: reliable control/terminal traffic and acknowledged pane frames (browser and device). Both renderers use the same React source and the same typed `OmpBackend` interface.

Start at the [Documentation home](README.md). See the [development guide](development.md) for repository workflows, [remote access](remote-access.md) for operating the browser transport, and [settings](settings.md) for user-facing configuration.

## System shape

```mermaid
flowchart LR
  subgraph clients[Renderer clients]
    er[Electron renderer<br/>shared React source]
    wr[Browser renderer<br/>shared React source]
  end

  er --> eb[OmpBackend]
  wr --> wb[OmpBackend]
  eb --> ipc[Sandboxed preload<br/>Electron IPC]
  wb --> ws[Browser WebSocket adapter]
  ipc --> main[MainBackend<br/>Electron main process]
  ws --> server[@omp-ui/server<br/>HTTP, auth, WebSocket]
  server --> main

  main --> sessions[SessionManager]
  main --> rim[RemoteInstanceManager<br/>WebSocket client per joined instance]
  rim -. tab-routed calls, merged state .-> other[Another omp-ui app<br/>its @omp-ui/server]
  sessions --> core[@omp-ui/core]
  core --> pty[node-pty<br/>omp TUI]
  core --> rpc[stdio pipes<br/>omp --mode=rpc-ui]
```

The browser path does not create a second application backend. `@omp-ui/server` accepts a `RemoteHost`, dispatches requests and notifications to `MainBackend.handlers()`, and mirrors backend events from `MainBackend.addSink()`. Session ownership, the registry, child processes, and updates remain in the Electron main process. The same main process is also the only client of any [remote instance](remote-instances.md) this app has joined: `RemoteInstanceManager` dials the other app's `@omp-ui/server`, and its projects and sessions arrive in the renderer as ordinary backend state.

## Package responsibilities

| Package | Owns | Does not own |
|---|---|---|
| [`@omp-ui/core`](../packages/core/src/index.ts) | Transport-independent Node logic: shared types and channel declarations, registry persistence, OMP path and session-file resolution, archive handling, worktrees, provider and settings logic, memory access, PTY spawning and batching, and the rpc-ui client and frame codec. | Electron windows, IPC, WebSockets, renderer state, or application update orchestration. |
| [`@omp-ui/desktop`](../packages/desktop/src/) | The Electron lifecycle, secure window and preload setup, `MainBackend`, the sole `SessionManager`, renderer and web builds, OS credential encryption, window and shell integration, remote-server lifecycle, the `RemoteInstanceManager` that joins other omp-ui apps, and app and OMP update state. | A second transport-specific business interface. Both IPC and WebSocket use the core channel table. |
| [`@omp-ui/server`](../packages/server/src/index.ts) | Static delivery of the browser bundle, token or password authentication, WebSocket request routing, reliable event fan-out, paired acknowledged image delivery, and the matching `connectInstanceClient` that desktop main uses to join another app's server. | Electron, the registry, sessions, OMP processes, or a standalone backend. It requires a `RemoteHost` supplied by desktop main. |
| [`@omp-ui/host-lite`](../packages/host-lite/src/index.ts) | The headless fleet member ([#1010](https://github.com/LankfordAI/omp-ui/issues/1010), [#1372](https://github.com/LankfordAI/omp-ui/issues/1372)): a plain-Node composition root around the same `RemoteHost` contract — its own data dir, registry, kernel-backed Linux data-dir lock, and machine key, a ChannelTable that answers remote-access settings, identity, `state:get`, and omp sessions booted from a session bundle of the real desktop sources. Ships both as a Linux SEA binary and as the official `ghcr.io/lankfordai/omp-ui-lite` OCI container image (`packageFormat: "container"` with immutable-image Fleet upkeep semantics). | Electron, and every desktop-only channel: absent from its ChannelTable, never stubbed — the transport's `unknown channel` rejection is the contract. It never forks session code: `scripts/bundle-session.mjs` bundles the actual `packages/desktop` cluster (its electron drift gate fails CI on any new runtime Electron import), which CI rebuilds on every check. |

`@omp-ui/core` is transport-agnostic, not browser-safe as a whole. It uses Node APIs and `node-pty`. The renderer imports only dependency-free subpaths such as `@omp-ui/core/types`, `@omp-ui/core/plan`, and `@omp-ui/core/advisor-stats`.

## Renderer and backend seam

[`BACKEND_CHANNELS`](../packages/core/src/backend-channels.ts) declares each capability once. The channel name, arguments, result, generated `OmpBackend` client, and `ChannelTable` handler shape all derive from that declaration. [`MainBackend.handlers()`](../packages/desktop/src/main/backend.ts) implements the request and notification sides once for both transports.

Request and notification argument codecs are required metadata on each `BACKEND_CHANNELS` declaration. Electron IPC and authenticated WebSocket traffic converge on the same core dispatch boundary, which validates exact tuples before a `ChannelTable` handler runs. Malformed requests reject with a channel-qualified static error; malformed notifications are dropped under the existing fire-and-forget policy. Backend events flow in the opposite direction and are not decoded here.

| Channel kind | Direction | Contract | Examples |
|---|---|---|---|
| Request | Renderer to backend, then one reply | Returns a promise that resolves a value or rejects with the backend error. | `state:get`, `session:spawn`, `plan:read`, `memory:overview`, `app:updateCheck`, `diagnostics:export` |
| Notify | Renderer to backend | Fire-and-forget input with no reply path. A handler must not depend on acknowledgement. | `pty:write`, `pty:resize`, `rpc:send`, `shell:write` |
| Event | Backend to every registered sink | Pushes state or process output to the desktop renderer and all connected browser clients. | `state:changed`, `pty:data`, `rpc:frame`, `shell:exit`, update and remote-state events |

The desktop preload builds the request, notification, and reliable-event bridge with `ipcRenderer.invoke`, `ipcRenderer.send`, and typed listeners. Pane frames bypass contextBridge: a fixed, top-level-frame-only handshake transfers a MessagePort into the renderer's main world. For a local browser pane the port carries only capture leases and geometry notices (`browser-pane-desktop-protocol.ts`); the pixels arrive as a Chromium tab-capture `MediaStream`. For a joined remote instance's browser pane, and for every device pane, it carries JPEG images: main filters desktop subscriptions before sending, permits one unacknowledged image per window and pane channel, and retains only the newest pending image per subscribed tab. Two streams, one per frame channel, share the port; every delivery names its channel (`browser-pane:frame` or `device-pane:frame`) and every ACK names it back, so each stream keeps its own credit. ACK follows painting or intentional drop; port replacement fences old replies and settles pending lease requests, and document replacement resets subscriptions. `renderer/src/backend.ts` combines this receiver with the preload bridge into the application's `OmpBackend` and exports the lease channel as `desktopPaneMedia`.

The browser adapter builds the same interface with WebSocket request ids, notifications, and event listeners. PTY and shell bytes stay on reliable `/ws` binary frames; pane frames (browser and device) use sequence-bearing binary envelopes on authenticated `/ws/frames`, paired by a live key sent over `/ws`. One image awaits ACK per pair, with only the latest pending image per subscribed pane channel and tab, so one tab's device frames never replace its browser frames. Browser consumers ACK after paint or intentional drop; joined main processes ACK after local relay handoff. Each downstream pair owns its own bound, independent of desktop credit. Reliable inbound messages have a 64 MiB ceiling; the ACK-only socket has a 1 KiB ceiling and cannot dispatch backend calls.

There is one renderer implementation under [`packages/desktop/src/renderer/src`](../packages/desktop/src/renderer/src/). The Electron build receives `window.ompBackend` from preload. The web bootstrap connects first, assigns the WebSocket-backed client to the same global, and only then imports the renderer entry. Backend-facing stores and views therefore use no transport-specific call path.

The diagnostic bundle ([`core/src/diagnostics.ts`](../packages/core/src/diagnostics.ts)) is the feature-seam example for redaction: callers hand the collector the raw settings object, and the scrub that replaces `remoteToken`/`remotePasswordHash`/`remotePasswordSalt` with presence booleans lives inside the collector, not in any caller — a new call site cannot forget it. The bundle's own `manifest.json` states the policy and lists every section with byte counts, so a recipient sees what the file holds.


## Android client

The standalone `android/` Kotlin app ([#1100](https://github.com/LankfordAI/omp-ui/issues/1100),
[#1754](https://github.com/LankfordAI/omp-ui/issues/1754)) loads the existing
remote renderer in a guarded WebView over two distinct trust paths:

- **Ordinary platform-trust path.** Unpinned HTTP/HTTPS hosts use WebView and
  Android's platform trust directly, keeping existing native sign-in (`HostSignIn`)
  and WebView cookies.
- **Certificate-pinned path.** Self-signed desktop HTTPS hosts paired via an
  `fp=sha256:…` link separate the canonical upstream `origin` (used for labels,
  saved-host persistence, and pin matching) from a deterministic virtual
  `viewOrigin` (`https://omp-{48 lowercase hex}.invalid`, derived from SHA-256 of
  the canonical origin, newline, and SPKI fingerprint). A private per-origin+pin
  OkHttp client (`PinnedHostTransport`) owns every upstream network call: bootstrap
  and auth (`GET /`, `GET /?t=…`, `POST /login`), virtual-origin GET assets/health
  via `shouldInterceptRequest`, downloads (`WebDownloads`), and both `reliable`
  and `frames` WebSockets. `HostWebViewClient` enforces a strict virtual-origin
  GET allowlist (`/`, `/assets/...`, `/manifest.webmanifest`, `/icon.png`,
  `/healthz`) with no redirects, cookies, or auth headers leaked into WebView, and
  blocks all direct upstream WebView traffic. Bootstrap requires HTTP 200 HTML
  with `<meta name="omp-android-pinned-transport" content="1">` in `<head>`.

`MainActivity` owns connection chrome, Android lifecycle/insets, document pickers,
and fold observations; `HostPolicy` owns endpoint and origin checks. All OMP
operations still cross the browser WebSocket adapter (`remote-backend.ts`,
delegating pinned virtual origins to `android-pinned-socket.ts`) into the host's
existing backend. The Android project has no Electron dependency and creates no
session backend.

An exact-origin, top-frame document-start script installs
`window.__ompAndroidViewport = { bookSplitX: null }`. Native WindowManager
updates set a vertical separating fold's right edge in CSS pixels and dispatch
`omp-android-viewport`; flat/horizontal/absent folds clear it. This is one-way
visual data, never a callable Java interface. The shell handles configuration
changes without recreating the WebView; actual process/renderer loss reloads
the sanitized origin rather than trying to restore DOM from WebView history.

System bars are transparent; the connected native root/window inset backplates
and WebView backing consume the document's effective opaque `--color-void`
([#1115](https://github.com/LankfordAI/omp-ui/issues/1115)), falling back to an
opaque body/root background when that token is unavailable. Both status-bar and
navigation-bar icon appearance flags derive from contrast against that color,
not a theme name or Android dark-mode setting. Native connection, failure, and
data-clearing surfaces keep `#101820` with light icons. A retained hidden host
can update its cached color without recoloring the native panel; returning to
that host applies its latest color.

The native form retains its fixed dark Material parent and explicit colors, but
`android:isLightTheme` resolves from day/night boolean resources. WebView uses
that attribute for `prefers-color-scheme`; it must follow the OS so the existing
renderer can implement **Follow system** on the retained view. This does not
select a hosted palette or enable algorithmic darkening.

The provider must support `DOCUMENT_START_SCRIPT`, `WEB_MESSAGE_LISTENER`, and
(for pinned views) `WEB_MESSAGE_ARRAY_BUFFER`. Before installing the document-start
script, native registers the four-argument WebMessage listener `__ompAndroidChrome`
with only `setOf(viewOrigin)` allowed. This is a color-only visual channel: native
checks the exact source origin, current WebView identity, and main-frame status,
accepts only a string matching `#[0-9a-fA-F]{6}`, and sends no replies. On pinned
views, `PinnedSocketBridge` also registers `__ompAndroidPinnedSockets` bound to
`setOf(viewOrigin)` alone: messages name socket lanes (`reliable` or `frames`)
never URLs, and are fenced by owning open view, exact `viewOrigin`, main-frame
status, active `JavaScriptReplyProxy`, and monotonic positive socket IDs. Neither
listener exposes a callable Java host interface, and no bridge or Java interface
is exposed to transcript frames or embedded subframes. The script retains its
exact-origin/top-frame gate and `__ompAndroidViewport` marker; viewport/fold
delivery remains one-way native to document, separate from the WebMessage channels.

The connected WebView has no native host bar ([#1108](https://github.com/LankfordAI/omp-ui/issues/1108)).
Android-only **Host connection…** navigation beside Settings links to
`omp-ui://host-connection`. The shell consumes that exact URL only for a
user-gestured GET in the main frame of its current trusted host view; other
requests to it are blocked. This opens the native host switch sheet without
navigating or destroying the WebView; this URL route uses navigation policy rather than a
callable Java interface. Native Back and main-frame load errors retain their
independent connection-panel paths.

`lib/android-shell.ts` isolates origin-local view recovery under
`omp-ui.androidView.v1`, bounded drafts under `omp-ui.androidDrafts.v1`, and
unconfirmed plain-text submissions under `omp-ui.androidPending.v1`. Draft and
pending stores each retain at most 16 entries of at most 32,768 characters.
Submission text is retained before composer clear; accepted handoff retires
only its pending ID. Recovery is an explicit append into the current draft,
never a replay. WebStorage disk commits are asynchronous: a sudden stop can
restore an older snapshot, so this is not exactly-once delivery.
The existing view schema and restoration path are reused, but Android only
reattaches authoritative live tabs, never calls spawn/resume during recovery.
Browser sessionStorage and the Electron update-version gate are unchanged.
Attachments, transcript content, and credentials never enter these snapshots.
While reading, `TranscriptView` captures a mounted visible block and compensates
its viewport offset only on width changes (#1101); resize scroll echoes cannot
overwrite that pre-reflow anchor. Follow mode and non-Android scrolling keep
their existing policies. Anchors are not persisted across process death.

Native Back dispatches a cancelable, exact-origin/top-frame `omp-android-back`,
not Escape. `lib/android-back.ts` selects only the topmost visible registered
surface; surfaces whose close would answer an agent or settle a session block
Back instead. Unhandled Back uses trusted native history or the connection
panel. `HostWebViewClient` clears credential-form history at the login boundary,
preserves HTML POST `/login` failures only for 400/401/429, and keeps foreign
main-frame admission separate from the HTTPS subresource allowance. Resource
redirect visibility remains limited by WebView; this is not an egress firewall.

Explicit local-data removal is all-host, not per-host: cookies are global to
the app's WebView profile. `LocalDataClearer` persists pending intent, destroys
every retained WebView, blocks reconnection, and uses the supported
`WebStorageCompat.deleteBrowsingData` completion callback before reporting
success. It also deletes every saved host, every saved sign-in, and the
Keystore sign-in key. Pending deletion survives recreation/process death;
unsupported providers preserve data and require an update.

The app saves each host's origin (and optional SPKI pin), with an editable name,
after its first successful page load or verified pinned bootstrap (at most 16 saved
hosts) and keeps one WebView per visited host, at most 4 live; the least recently
shown is destroyed and reloads on return ([ADR-0093](adr/0093-android-app-retains-host-views-and-saves-sign-ins.md)).
Each retained view keeps its own exact-origin policy, and only the visible one
drives native chrome. The renderer process is shared, so a renderer crash
reloads every retained view. Saved hosts appear in the connection panel and the
native switch sheet; the host page never sees the list.

For unpinned hosts, a saved sign-in (one password or pairing token per host) is
encrypted with a Keystore AES-GCM key using the origin as associated data, stored
in a `v1:` format, needs no unlock prompt, and is used natively without cookies
(`POST /login` or `GET /healthz?t=`); a typed password is saved only after the host
accepts it, and a pairing token only after the host serves a page for it. A retained
view uses its saved sign-in automatically at most once.

For pinned hosts, `SavedSignIns` stores only the derived `omp_ui_token` cookie
value and expiry (`PinnedSession`), never the raw password or pairing link,
encrypted under a separate preference namespace with AES-GCM associated data
binding both `origin` and `fingerprint`. WebView `CookieManager` never holds pinned
login cookies. Switching hosts does not clear ordinary cookies or origin-local
recovery; **Remove** deletes one host's entry and saved credential (or pinned
session) and closes its hidden view (and retires a pinned view even if active),
while the all-host clear above removes everything.

## Stats collection and read-only snapshots

The existing Stats view ([#1083](https://github.com/LankfordAI/omp-ui/issues/1083),
[ADR-0037](adr/0037-stats-view-reads-omp-stats-db-read-only.md)) reads host-local
usage for the active OMP profile, including activity outside omp-ui. One
`MainBackend`-owned core `StatsCollector` explicitly invokes the currently
resolved OMP executable with `stats --summary`. Opening Stats requests collection
when the last attempt is at least 60 seconds old; Refresh bypasses that cooldown,
never the single-flight guard. Closing or reloading either renderer does not
cancel the child. Shutdown starts TERM synchronously, escalates to KILL, and
retains the slot until actual closure; success also requires a read-only probe
of the intended database. Collection status is ephemeral host state, separate
from latest recorded request time.

`stats-source.ts` mirrors the verified writer's profile, directory-only dotenv,
custom-agent, and existence-gated XDG selection from a neutral home cwd. It
returns the intended target even before creation; it never selects a stale
alternate database. `stats-store.ts` opens only read-only SQLite connections and
collects aggregates, facets, and metadata in one read transaction after bounded
header preparation. Supported version-3 message rollups remain an optimization;
the verified OMP 18.17.0 version-2 layout takes raw fallback. Project-scoped and
per-file amounts use selected-window raw rows, with requests and tools aggregated
independently to avoid multiplying money or tokens.

`stats-attribution.ts` uses exact registry lineage ownership and `projectCwd`,
then confined bounded session headers, never decoded folder labels. Deleted
worktrees and nested agents retain their registered Project identity; Chats,
unregistered cwd groups, and unattributed rows remain distinct. Attribution
follows OMP's retained first-writer fork record, not immutable billing provenance.
The same strict `stats:overview`, `stats:sync`, and `stats:syncStatus` request
channels serve desktop and browser clients and preserve the instance-proxy seam;
there is no joined-host picker or fleet summation, and host-lite's table stays
intentionally limited.

OMP alone writes `stats.db`. No second ledger, transcript watcher, archive
restoration, repricing, or live-HUD receipts are added. Collection scans active
transcripts and retains already indexed history, excluding never-indexed gzip
archives. Coverage reports unknown states and owned-root mismatches rather than
claiming lifetime completeness. Costs are recorded/estimated USD usage, not
invoices or subscription charges. Tool error rates divide errors by recorded
outcomes only; missing outcomes do not mean running, and skipped non-executions
can carry non-error outcomes. All five filters apply to every breakdown, including
sessions in the selected range; day buckets and chart labels are UTC. Failed
reads or collection retain useful data with its original selection/source label.

## Usage telemetry

[`UsageTelemetry`](../packages/desktop/src/main/usage-telemetry.ts) is owned once by
`MainBackend` ([#1097](https://github.com/LankfordAI/omp-ui/issues/1097)). Basic
activity reporting is automatic in packaged builds: there is no opt-out registry
setting, backend channel, or UI switch. `telemetryModelsEnabled` defaults on, with
an opt-out switch; an explicitly stored false remains false. Theme sharing is a
separate, desktop-only setting that defaults on when unset; a saved off stays off. Its validated
v4 consent generation stays in the host registry; state broadcasts expose only
the derived Boolean (always false in Host Lite). No remote caller or agent tool
can change that consent. Preference commits reconcile revoked delivery
synchronously before the state broadcast. Unpackaged builds do not create
identities, collect, or report.

The main process reports foreground desktop activity once per UTC hour and freezes
public model/provider request aggregates after each UTC hour closes. The existing
poll runs every minute; Stats freshness can delay delivery, and later launches
catch up on eligible completed hours without backfilling historical activity heartbeats.
It shares the existing
`StatsCollector`; [`telemetry-stats.ts`](../packages/core/src/telemetry-stats.ts) reads
only the intended database in a read-only transaction, applies half-open absolute time bounds
from the first enabled run, and admits only exact registered active/archive lineages through
`resolveOwnedStatsAttribution`. Project/cwd/header resemblance never admits data.
Missing or failed collection does not turn into claimed usage; unavailable reads
leave the checkpoint in place. Closed-hour snapshots describe recorded data at
collection time, not lifetime completeness or late-index corrections: like the former
daily snapshots, they can miss requests indexed after a snapshot is frozen.

Only sanitized aggregate fields cross the network boundary. Exact membership in a
bundled public models.dev snapshot controls identifiers; user-defined catalogs and
unknown names cannot leak deployment names through public-looking prefixes. A
private atomic ledger beside the registry persists the random installation ID,
the model-sharing start time, frozen report UUIDs, and delivery checkpoints before sending to
PostHog's capture API. Pending report rows carry optional token fields; legacy frozen rows
drain without them and the ledger version stays 2 so the installation identity survives
upgrades. Retries retain UUIDs/timestamps; successful reports advance
their checkpoints. Switching model sharing off drops only the optional queue; the
installation ID and required activity reporting remain intact.
Requests have a five-second deadline and never gate app startup or session work.

`model_usage_hourly` events retain the UTC `date` property (`YYYY-MM-DD`) and add
`hour`, a canonical UTC hour ISO string (`YYYY-MM-DDTHH:00:00.000Z`). Their event
timestamp is `max(hour start, consent start)`. `app_active` retains `date` and an
event timestamp within the observed foreground hour. Model history before sharing
starts or while disabled is never backfilled. Upgrades preserve the identity and
checkpoints and drain already-frozen `model_usage_daily` reports before hourly
collection, without re-querying acknowledged historical requests. Historical daily
and new hourly reports represent non-overlapping workload; sum `requests` across
both event names to combine it, rather than counting aggregate events.

`theme_usage_hourly` uses the same installation ID and common metadata as
`app_active`. Its event timestamp is the frozen foreground observation in ISO
UTC. Additional properties are UTC `date`, `theme_key`, and `theme_is_default`
(whether the active slot uses its stock ID or an unresolved pick fell back).
Main reads the saved fixed or OS-selected slot, not renderer paint or preview
events. Exact curated IDs yield `builtin/<id>`. Verified stored origin from
`LankfordAI/omp-ui-themes` at `themes/<slug>.json` yields `official/<slug>`;
everything else stored is bucketed as `custom/other`. The existing publisher
contract is a lowercase alphanumeric slug with single hyphens, up to 64
characters. New slugs need no app or dashboard changes. Keep published filenames
stable: label and artwork updates preserve identity, but renaming the file starts
a different series. Do not reuse slugs for unrelated themes.

The version-2 ledger has a separate theme lane: last reserved UTC hour and at
most one pending row with its consent generation. It reserves and persists the
hour before sending, then retries the same event across timeout or restart, even
without focus. A retry does not sample again in that poll; missed hours and
clock rollback never create backfill. Revocation aborts in-flight delivery and
discards pending rows from any other consent generation, retaining the hour in
case a request was already accepted. Re-enabling generates a fresh consent ID,
so stale on-disk reports cannot replay. None of the local consent, registry, or
origin identifiers are sent, and activity/model queues survive theme changes.

Maintainer dashboards use Trends **Unique users** (distinct installations), grouped
hourly/daily or over 7-day/30-day windows; model workload uses summed `total_tokens`
(per-model `input_tokens`/`output_tokens`) with `requests` as the denominator. Events
emitted before token reporting shipped carry no token properties, so token sums only
cover hours after rollout.
The default overview's pageviews, screens, and session duration are not supplied.
Exclude synthetic `telemetry_setup_check` events from adoption charts.

No renderer SDK, autocapture, or person profiles are used. See
[Settings](settings.md#usage-telemetry-privacy-and-coverage) for the fields, coverage,
privacy policy, and maintainer dashboard configuration.

## Process and isolation invariants

- omp-ui must remain single-instance for each application data directory. Electron acquires `requestSingleInstanceLock()` before creating the backend. A second launch focuses the existing window and exits. OMP has no cross-process session lock, so two application instances could otherwise resume and write the same JSONL session.
- The Electron main process is the sole owner of live OMP children. `SessionManager` keys live and in-flight resume spawns by `tabId`, deduplicates before its first asynchronous resume step, and never starts a second process for the same owned session.
- The renderer is sandboxed. `contextIsolation` and `sandbox` stay enabled, while `nodeIntegration` stays disabled. Preload exposes only the generated `OmpBackend` through `contextBridge`; event listeners discard Electron's event object before invoking renderer callbacks.
- Renderer failure does not transfer process ownership. The main process keeps live sessions, guards dead event sinks, and may reload the renderer. A reload rebuilds state and rpc-ui history through the backend rather than adopting child processes in the renderer.
- Plan HTML (agent-authored plan artifacts, and HTML plan documents that arrive as transcript message text) renders only as `srcDoc` in an `<iframe sandbox="">`. The main process denies subframe navigation and sends allowed web links to the system browser. The renderer never receives a general filesystem read capability for plan files.
- The browser pane's `WebContents`, its `debugger`, and every CDP session stay in the main process. No channel returns any of them to a renderer: renderers receive JPEG frames and JSON state and send JSON input, and the only route into the page is the loopback, token-pathed bridge the owning main process hosts. The pane's partition denies every permission and download and loads only http(s) documents.
- Vault writes stay inside the vault's Home folder unless that vault's registry row allows writes outside it: main resolves every vault tool path, rejects `..`, symlink escapes, and dot-directories, and refuses roots that are the home directory, `/`, or an omp-ui or omp data root. Note bodies never enter logs or diagnostic bundles, and a body matching a known provider key shape is refused before it reaches disk.

## OMP execution modes

A live session has one process and one mode at a time. Switching mode reaps the current child, records the new mode, and resumes the same owned session through the other adapter.

| Mode | Child transport | Renderer data | Framing rule |
|---|---|---|---|
| Terminal, `pty` | `node-pty` runs the unmodified OMP TUI. Input, resize, and raw output cross the backend seam; xterm.js interprets the bytes. Core coalesces output for 5 ms before either transport sees it. | Terminal bytes only. OMP owns the visible TUI and its key handling. | No JSON interpretation. Preserve PTY bytes through core, IPC or WebSocket, and xterm.js. See [Phase 1: PTY embed](phase-1-pty-embed.md). |
| Native, `rpc-ui` | `omp --mode=rpc-ui` runs over stdin and stdout pipes without a PTY. Structured commands go in and protocol frames and `AgentSessionEvent` objects come out. | Native transcript render items, session state, extension UI, todos, tools, diffs, and subagent events. | Newline-delimited JSON. Core starts with a 1 MiB physical-frame limit, adopts a positive integer `maxFrameBytes` from OMP's `ready` frame, and then negotiates protocol v2. `rpc_chunk` sequences must be ordered and consistent and may reassemble to at most 64 MiB. A framing violation terminates the child. See [Phase 2: rpc-ui](phase-2-rpc-ui.md). |

The physical-frame limit applies to each newline-delimited stdout frame: 1 MiB until a valid `ready.maxFrameBytes` overrides it. Protocol v2 carries larger logical output as chunks. The 64 MiB reassembly limit applies after base64 decoding. The renderer receives only complete frames. Detailed command and event inventories remain in the linked phase reference rather than being duplicated here.

Every native command the renderer sends is armed with a 30 s budget, but that budget measures two different things because OMP answers on a single serial chain (`RpcInputDispatcher`). **Strict** commands — everything OMP answers from memory, plus a plain-text `prompt` — must be acknowledged within the window; expiry means the chain is wedged and is the diagnostic issue #302's attribution relies on, so it must keep firing. **Late-ack** commands are those whose handler OMP awaits before acknowledging: `compact`, `handoff`, `abort`, `abort_and_prompt`, `export_html`, `login`, `new_session`, `switch_session`, `branch`, `set_model`, `cycle_model`, `get_available_models`, `bash`, `predict_word`, and any `prompt` that is a slash command or contains `/skill:<name>` (OMP runs the whole agent turn inside that handler). For them the window measures the process's **silence**: `lastFrameAt` records the wall-clock of the last frame seen for the tab, and the budget re-arms for the remainder of the window while frames keep arriving, failing only after a full quiet window. Off-chain commands — `bash` and `predict_word`, flagged `offChain` in `SESSION_COMMANDS` (`packages/core/src/session-command.ts`) — are exempted client-side from that measurement: OMP dispatches them outside the serial chain and they emit no frames while they run, so a quiet pending one re-arms unconditionally and its completion never retires attribution for earlier commands ([#678](https://github.com/LankfordAI/omp-ui/issues/678), [#715](https://github.com/LankfordAI/omp-ui/issues/715)). `isLateAckCommand` in the renderer store's `shared` slice owns the classification. Waits are never left to expire against a process that went away — process exit, hibernation, boot, and session deletion all abandon them silently: a settling session hides its tab ([#926](https://github.com/LankfordAI/omp-ui/issues/926)) and focus falls back to the next visible session or the Welcome screen, so nothing dead stays on canvas; the exit card reports what happened when the session's **Settled** sidebar row resurfaces the tab, and a fresh boot already reports it from reconstructed state.

## Persistent Agents (experimental)

Enable **Settings → Experimental → Persistent Agents** locally, or use the
[Host Lite controls](../packages/host-lite/README.md#persistent-agents). Fresh
disabled owners do not create storage, probe a model or run a clock. An enabled
owner is independent of connected clients. A disabled client cannot drive a
joined owner. Choose a home host and name in Team. No primary, Project or
preexisting assistant is required. A primary selects the initial Briefing;
otherwise the workspace starts in Work queue.

The host records commands and deduplication receipts together in an owner-only
SQLite database beside the registry, using foreign keys, WAL and FULL sync.
An agent decision is independent of session attention and has its own revision,
policy epoch, effect digest and expiry. IPC and authenticated browser operators
fetch pages; notifications carry invalidations, not agent histories. Other
channels cannot grant authority. Delegation is one hop, to the named owner only.
An unavailable host is not an empty queue. Stop pauses work; a remote stop isn't
confirmed until the owner receives an acknowledgment. A lost dispatch or effect
acknowledgment is **unknown**, not permission to try again.

A commitment outlives tabs and session deletion. Discovery and learning are
independent. Disabling learning doesn't delete facts. Forget removes revisions,
not the original conversation or copies already delivered. Resolved activity
is eligible for removal after 90 days. Unresolved work, explicit history and
knowledge persist; dedupe receipts can survive longer than their owning item.
Vacation delays nonurgent notification delivery, not decisions. A recurrence
requires both Agents and Routines; transferring an independent Routine leaves
its original clock disabled. Unlink never reactivates the original.

Schema v2 adds additive STRICT tables for geometric identity profiles and
128px PNG images (`agent_profiles`, `agent_images`), workspace landing
preferences (`agent_workspace`), versioned templates and job drafts
(`agent_templates`, `agent_installs`, `agent_job_access`, `agent_job_triggers`),
private UTF-8 outputs (`agent_outputs`), owner connection descriptors and
resources (`agent_connections`, `agent_resources`), suggestion suppression
(`agent_suggestion_keys`), plan-mode handoffs (`agent_handoffs`), and manual
session participation (`agent_participants`, `agent_exchanges`, `agent_shares`,
`agent_execution_scope`, `agent_review_slots`). Capable enabled owners emit
`AgentFeatures.workspaceVersion = 1` over protocol 1; older owners keep Home,
Work queue, and private messaging without unsupported controls.

### Manual session participation and trials

Restricted runs (one-time trials, template drafting, session consultations, and
bounded automatic participation) construct read-only inputs via
`M/agents/restricted-input.ts` and deny all tools at `invoke`. Session context
reads only the active OMP branch of live, non-private native sessions via
`C/agents/session-prose.ts` and `M/agents/session-context.ts`, excluding system
prompts, reminders, tool calls, thinking, images, and secrets, and binding the
exact previewed bytes to a 5-minute digest. Consultations and proactive reviews
render as operator-only cards (`AgentExchangeRow`) outside `rpc.items`. Only an
explicit operator Share (or preconsented bounded Collaborative mode) delivers
attributed advice into the coding session through the internal owner-only
`omp-ui:agent-advice` fleet-wake bridge (`SessionManager.shareAgentAdvice`);
raw renderer/tool attempts to inject that custom type via `rpcSend` are dropped.
Disabling the experiment synchronously fences admission, ends active
participation, clears client caches, and leaves historical already-shared
messages as inert transcript entries.

### Execution boundary

The native probe on Linux x64, omp 19.5.1 (SHA-256
`c87d455208e2bb0787f5ede29384272aff0b1be833fe303cc53c0d494a893148`),
confirmed protocol 2 in Desktop and the bundled Lite path. With discovery and
native tools disabled, the explicitly registered RPC tools remained callable.
The probe compared registration, effective tool schemas, actual model requests
and effects. Ordinary write and unregistered calls returned tool-not-found.
A read-only worker saw only lookup and report; granted workers additionally
saw editTrackedText and runApprovedTest. Agent brains lack those effects.
Plain @file mentions otherwise expanded before inference even without tools;
the isolated rail encodes them as data. A changed binary, platform or launch
schema requires a new synthetic probe. No prompt-only or tool-hiding fallback.

Each process receives a fresh private home, cwd and native lineage. The host
reconstructs a bounded audience-compatible context and enforces current grants
and budgets at dispatch. A short-lived loopback inference capability is not a
provider key. Unsupported storage permissions, unverified tools or bindings,
unsupported bank layouts and unavailable worker sandboxes fail closed. This is
not an OS sandbox for arbitrary repository code: tests require rootless Podman
and a pinned local image; automatic publish, push, merge and mail are not granted.

### Recovery

Stop the owner and hold the offline registry lock before touching storage.
Never delete a corrupt database or ignore a newer schema. Keep the database and
WAL together. Migrations preserve a consistent pre-migration copy. With Agents
disabled, use the core offline recovery helper `stageAgentRestore` to validate a
same-owner, supported snapshot into an empty, owner-only staging directory. Do
not overwrite the source. Switch files only while offline, preserving the old
set separately. Restored work stays paused, grants revoked and bindings off.
Reconcile unknown actions, deliveries and outstanding charges against their
original IDs before reauthorizing. Never replay a potentially delivered effect.

## Session ownership and storage

OMP's JSONL files are authoritative for session identity, transcript content, title, status, and lineage changes. omp-ui's `registry.json` is authoritative for application preferences, registered projects, owned-session membership, `tabId`, current mode, agent mode, model and advisor choices, the compaction method captured by a fresh native session, worktree metadata, and cached display fields. Cached registry fields are fallback display data, not a replacement transcript.

- **Registry.** One `OwnedSessionRecord` represents one spawned lineage. Registry writes replace the JSON file atomically. An unknown or corrupt registry schema is quarantined rather than partially trusted.
- **Renderer reconciliation.** Each authoritative local project snapshot reconciles the renderer's mounted local tabs against current registry records. A missing local record drops its tab and renderer runtime. Joined remote projections follow the same rule, but an unreachable instance retains its last-known tabs until it rejoins and publishes an authoritative listing.
- **Project icon.** `ProjectRecord.icon` (issue #1000) is what a project's monogram box paints in place of initials. The owning instance builds it: `detectProjectIcon` (`packages/core/src/project-icon.ts`) walks a fixed candidate list (`favicon.ico`, `public/favicon.*`, `app/icon.*`, `app/favicon.ico`, `src/app/…`, `static/favicon.*`, `assets/icon.*`, vector first within each location), sniffs bytes rather than trusting names, and returns a `data:` URL. PNG and JPEG are shrunk to 64 px in main through `nativeImage` (`main/project-icon-raster.ts`, the only Electron step, injected into core per ADR-0002); an ICO yields its entry nearest 64 px, and SVG, GIF, WebP, and bitmap ICO entries, which `nativeImage` cannot decode, pass through only under 16 KiB because every icon rides every state broadcast. Detection runs off the add path and again at every launch for projects whose icon is detected or null; `{ source: "custom" }` (Project settings → Icon) and `{ source: "none" }` (Use initials) are standing choices it never overwrites. `project:setIcon` is in the remote proxy set, so a joined project's icon is read and stored on its own host and reaches other apps inside its `ProjectGroup`.
- **Sidebar order.** The registry's persisted arrays are insertion-ordered: projects append via `addProject`, and `addSession` inserts each session at the top, newest first. Nothing re-sorts them during state builds — activity refreshes cached fields in place — and only idle hibernation's tie-break reads that order. The renderer's `buildSidebarLists` (`lib/sidebar-sessions.ts`) defaults to open order (`launchedAt`, newest open first, [#921](https://github.com/LankfordAI/omp-ui/issues/921) — [ADR-0067](adr/0067-sidebar-lists-sessions-not-projects.md) addendum) and supports opt-in structured facets (State, Kind, Project, Machine, Flags, Linked PR, Opened), opt-in sorts (*Last activity* with pointer/focus hover freeze and *Title A→Z*), and opt-in derived grouping (*Project*, *Machine*, *Date opened*, *Kind*) inside the main list, **Working**, and **Settled** while keeping **Pinned** and **Snoozed** flat ([#1807](https://github.com/LankfordAI/omp-ui/issues/1807), [ADR-0110](adr/0110-sidebar-view-controls.md); `sort`, `groupBy`, and group collapse live in per-window `localStorage` via `lib/sidebar-view.ts`, while `query` and active facets stay session-local). It partitions into five sections — **Snoozed** (always available; outranks Pinned while preserving `pinnedAtMs`; idle native sessions park-hibernate without settling, and timed `snoozedUntilMs` deadlines are enforced by the owning host's `SnoozeClock` on both desktop and `host-lite`, stamping `reminderAtMs` on expiry to surface in the Attention stack, [#979](https://github.com/LankfordAI/omp-ui/issues/979), [#1323](https://github.com/LankfordAI/omp-ui/issues/1323)), **Pinned** (unsettled, non-snoozed with a `pinnedAtMs` stamp, earliest pin first, heading the main list and exempt from Working; the owning host stamps it through the tab-routed `session:setPinned`, [#981](https://github.com/LankfordAI/omp-ui/issues/981)), the unheaded main list (unsettled, no running turn or blocked on the user), **Working** (live with `turnRunning` — or, for local rpc-ui rows, a running background job per the async-jobs bridge snapshot, [#1026](https://github.com/LankfordAI/omp-ui/issues/1026) — not blocked on the user via `pendingPlan` / `awaitingHumanAnswer` — [#944](https://github.com/LankfordAI/omp-ui/issues/944)), and **Settled** (`settledAtMs !== null` or archived/missing, not snoozed; a settled pinned record keeps its pin here and returns to Pinned on resume, [#1137](https://github.com/LankfordAI/omp-ui/issues/1137)) ([#935](https://github.com/LankfordAI/omp-ui/issues/935), [ADR-0068](adr/0068-sidebar-working-and-snoozed-sections.md)). There are no move channels and no user-named sidebar groups; registries that still carry `sidebarGroups` or `sessionOrderFrozen` drop them on parse. **Settle** ([#980](https://github.com/LankfordAI/omp-ui/issues/980), [#1005](https://github.com/LankfordAI/omp-ui/issues/1005), [#1137](https://github.com/LankfordAI/omp-ui/issues/1137)) is the explicit way into Settled: the renderer's `store/slices/settle.ts` calls the tab-routed `session:settle` (`SessionManager.settleSession`, the #924 reap), and main stamps `settledAtMs` and clears `snoozed`/`snoozedUntilMs`/`reminderAtMs` after a successful settle or settle-intent hibernation (while `killAll` on app quit and snooze-park hibernation leave `settledAtMs: null` intact so unsettled dormant sessions stay in the main list, Pinned, or Snoozed). The slice keeps a renderer-local undo stack (one entry per action, this window and run only) that `Mod+Z` outside a typing target or the `SettleToast` Undo pops, restoring the snooze (without spawning when `target.snoozed` is true) and otherwise resuming through `resumeDead`/`openSession` when `wasLive` is true or clearing `settledAtMs` through `session:unsettle` when `wasLive` is false.
- **Linked pull requests.** ([#985](https://github.com/LankfordAI/omp-ui/issues/985), [ADR-0079](adr/0079-pull-request-links-ride-the-users-gh.md)) The owning host's main-process `PullRequestPoller` (`main/pull-request-poller.ts`) groups worktree records by project and asks `listBranchPullRequests` (`core/src/pull-requests.ts`) once per repository: one `gh api graphql` call with a `pullRequests(headRefName:)` alias per branch, run in the project checkout so gh resolves host and base repository. Results land on `OwnedSessionRecord.pullRequests` and ride the normal state broadcast to every client; `SessionRow` and `SessionHud` render the newest link through `PullRequestChip`. Cadence: 60 s focused, 5 min unfocused, immediate on focus after 30 s; lasting failures (gh missing, logged out, not GitHub) back off 15 min. A merged link carries `mergedAtMs` (the forge's `mergedAt` epoch ms); a first merged sighting arms settlement only when `mergedAtMs > liveStartedAt`, the current live process's start time, so a session resumed after its merge or checked out on an already-merged branch stays unsettled. On the observed open-to-merged transition or an armed merged-during-live first sighting, the poller waits out a running turn, calls `SessionManager.settleSession`, and emits `session:autoSettled` (mirrored from joined instances like `session:hibernated`), which `settle.ts`'s `recordAutoSettle` turns into an undo entry and the toast. `autoSettleMergedPullRequests` is the default; `autoSettleOnMerge` on the record (tab-routed `session:setAutoSettleOnMerge`) overrides it. A terminal turn end triggers a debounced, per-repository link-only refresh that runs `settlePending()` after persisting links, without resetting poll cadence and without directly calling `reclaimMergedWorktree`. `session:refreshPullRequests` runs a poll now.
- **Lineage.** A new owned session gets a pinned `omp-ui--<project-slug>--<uuid>/` directory directly under OMP's active sessions root and passes it as `--session-dir`. One OMP process may move through several session ids via `/new` or `/branch`; they remain one lineage and one tab.
- **Chat.** A chat (issue #894) is an owned session with no project. Main mints its working directory as `<userData>/chats/chat-<uuid>` (never sent by the renderer) and the record carries `chat: true`; no `ProjectRecord` exists, and `CH.addProject` refuses the chats root or anything inside it. `buildState` projects chat records into a separate host-local `BackendState.chats` array, never into `projects` or remote summaries. The directory is created only after the record is written, a branch shares its source's directory, deleting the last record that uses a directory removes it, resume recreates a missing one, and a boot sweep removes unreferenced `chat-*` directories against the live registry. Every spawn writes an `omp-ui-chat.yml` overlay pinning `mnemopi.scoping: global` ([ADR-0059](adr/0059-chats-run-in-app-data-scratch-dirs.md)). An Ask chat (issue #895) records its source as `askSource: { tabId, sessionId }`, stages the source's composed summary as `ask-context.md` in its lineage dir, and arms the `omp-ui-ask-context` bridge — loaded for every rpc spawn — to pin that text once as a hidden custom message, deduplicated by a branch walk back to the last compaction ([ADR-0060](adr/0060-ask-chats-pin-context-as-a-hidden-message.md)).
- **Plan handoff.** When an approved plan starts in a fresh or worktree implementation session, registry metadata on the implementation's `OwnedSessionRecord` owns the one-way `planImplementationSource` relation. It snapshots `sourceTabId`, `planTitle`, and the `local://` `planFilePath`. The planning record has no reverse link; the sidebar derives that link from current records. This relation never uses the transcript's `parentSession`. Only a successful seed acknowledgement transfers ownership: the renderer suppresses advisor-reply and stall auto-continue, then requests source shutdown — a live-voice handoff requests it before any voice-related await; a non-voice handoff defers the kill to the source's close-out window, whichever comes first of the in-flight planning turn ending (`agent_end`) or a bounded grace, so the planner can file lessons learned and notes (issue #844). A human prompt, abort, or resume into the source during that window clears the handoff mark and cancels the deferred reap. Main validates the persisted relation, project, and native modes inside the source tab's lifecycle queue, protects the captured process from replacement, and directly runs the bounded SIGTERM → 3-second grace → SIGKILL → 2-second observation reap (issue #840, superseding #283). Beyond the close-out window, no idle preference, safety probe, or busy-work veto delays this explicit cancellation. A failed reap leaves the source live and suppressed, warns the implementation tab, and does not retry or manufacture a dormant event. Source and implementation transcripts, artifacts, pinned lineage directories, provenance, and worktrees survive; explicit human resume restores the source's saved context. Deleting the planning session still cascades to its implementation descendants (issue #309).
- **Materialization.** OMP may keep a new session only in memory until it produces durable output. The registry record and `tabId` exist first, and `sessionId: null` remains valid. A lineage watcher adopts the JSONL header id after the file appears and follows later in-process session changes.
- **Restart carryover.** A native restart whose record still has `sessionId: null` hands main the renderer's user/assistant digest (#824). Main arms it as one hidden `omp-ui:carryover-context` message through the generated `omp-ui-carryover-context` bridge, never `--append-system-prompt`, which would replace the user's `APPEND_SYSTEM.md` ([#896](https://github.com/LankfordAI/omp-ui/issues/896), [ADR-0060](adr/0060-ask-chats-pin-context-as-a-hidden-message.md)).
- **Archive.** OMP garbage collection may gzip and move a lineage under the archive sessions root. omp-ui stores the lineage directory name and session id, not a cached absolute file path. Hydration resolves the active root first and the archive root second. Resume restores an archived lineage to the active root before spawning OMP.
- **Delete.** Explicit session deletion reaps a live child, removes the lineage from both active and archive roots, and only then removes the registry record. If file deletion fails, the record remains visible and retryable. This is the one destructive operation against the authoritative session storage. When the session has plan-handoff descendants, deletion cascades to their complete closure, each through this same per-session path (issue #309).
- **Worktree session.** A worktree session keeps its registered `projectCwd` for grouping and project-scoped settings, but runs OMP in a dedicated checkout under the app-data worktrees root. The checkout is its effective working tree for diffs, branches, file mentions, and its console shell. The session record persists the branch's cut point (`base`) — which may be a branch omp-ui created within the same create operation, the base branch named by the *new branch…* selection (issue #405); a minted session branch then carries it as its middle name segment, `<project>/<base>/<hash>`, whose first segment is the project's own slug (`slugifyProjectName` of the `projectCwd` basename, the rule the checkout slot directory uses) — and the Diff pane's Branch scope uses the recorded base to keep committed session work visible via merge-base. Deleting the session removes the checkout on a best-effort basis; the branch and commits remain in the project repository. Finishing a worktree instead **releases** it (issue #334): the record's `worktree` is cleared and the session respawns in the project checkout with `--resume`, keeping its transcript, tab, and lineage, wh…
- **Compaction method overlay.** The app default seeds only fresh native `OwnedSessionRecord` values. At each later native process spawn, core reads supported methods from the installed OMP binary's pristine `compaction.methodOrder` and the effective fallback order for the session working directory. SessionManager writes a per-lineage overlay that promotes the captured method and preserves those fallbacks. Unsupported or unreadable captures remove the overlay and defer to OMP. Terminal-origin sessions keep a null capture and never receive this overlay.
- **Subagent model overlay ([ADR-0031](adr/0031-subagent-model-selection-via-config-layers.md)).** A per-lineage `--config` overlay carries the session's `task.agentModelOverrides` choices: the session's own map, or — while it has none and the app preference is on — a `"*"` (inherit-the-session-model) entry for every agent in the registry roster. Unlike the advisor overlay, OMP re-reads this file before every subagent spawn, so `session:setSubagentModels` rewrites it in place and the change is live with no relaunch. The Global and Project layers of the same record are edited through the settings allowlist (replace-not-merge) and the project config writer's third-level map API (one entry at a time); the agent roster is refreshed on demand via `omp agents unpack`, never on the spawn path. A `"*"` entry resolves through `modelRoles.default`, so the session's `omp-ui-model.yml` overlay is passed on every spawn (an empty mapping when nothing is pinned) and rewritten in place on every `session:setModel` change; inheriting subagents follow the session's current model with no relaunch ([#881](https://github.com/LankfordAI/omp-ui/issues/881)).
- **Model hold ([#932](https://github.com/LankfordAI/omp-ui/issues/932), [#970](https://github.com/LankfordAI/omp-ui/issues/970)).** A live native session whose pinned model it could not boot on is *held*: main refuses turn-starting commands with the hold's notice until a `set_model` succeeds, and the record keeps the pin for the next spawn. Two reasons raise it. `unreachable`: the pinned model's models.yml endpoint failed a pre-spawn TCP probe, so omp-ui booted unpinned. `not-found`: omp ≥ 18.14 resolves a provider-qualified selector only by exact id or alias, so a stale `modelRoles.default` pin boots on omp's own fallback and prints `Default model <sel> not found. Using <fallback>` on stderr before `ready`; the client's stderr line seam raises the hold, and main then runs one bare `--model` boot (`readModelSelectorError`) to capture omp's `Did you mean …?` suggestions for the notice. A `--model` selector omp rejects (dev/test gate, recovery pick) exits 1 before `ready` instead; its exit tail carries `failedModel`, so the tab's failure surface offers the recovery picker, exactly as for a resume whose transcript model is gone (#774). A stale `task.agentModelOverrides` entry fails only that subagent at spawn ("No model selected"); the Agents pane's subagent model popover marks a session entry the live catalog does not list as *not found*.
- **Worktree pin overlay ([#833](https://github.com/LankfordAI/omp-ui/issues/833), [#1071](https://github.com/LankfordAI/omp-ui/issues/1071), [ADR-0089](adr/0089-suppress-ovnfs-in-owned-sessions-via-the-worktree-overlay.md)).** Both terminal and native session spawns write one per-lineage `--config` overlay pinning `worktree.onStart: off`, `worktree.onExit: keep`, and `ovnfs.path` at the lineage directory itself, a path no platform can execute. The first two prevent OMP's automatic session worktree creation and exit-time removal; the third suppresses ovnfs discovery, which 18.17 auto-enables from a reachable binary and which would otherwise steer agents to daemon checkouts omp-ui cannot see (see the ovnfs section below). Task isolation itself and explicit checkout commands stay OMP's, and `isolation.backend` is never named, so the native backend choice is untouched. There is no settings row for any of these three pins.
- **Private session overlay ([#852](https://github.com/LankfordAI/omp-ui/issues/852), [#1094](https://github.com/LankfordAI/omp-ui/issues/1094), [ADR-0055](adr/0055-private-sessions-quiet-overlay-plus-bridge-not-config-write.md)).** A session flagged `private` gets a per-lineage `--config` overlay pinning `autolearn.enabled: false`, `mnemopi.autoRetain: false`, and `hindsight.autoRetain: false` — the three automatic memory-write channels — plus a spawn-scoped `HINDSIGHT_AUTO_RETAIN=false` in the child environment (upstream's env-backed handle outranks every config layer, so the overlay alone loses to an exported true), and native spawns arm a generated bridge that drops `memory_edit`, `retain`, `learn`, and `manage_skill` from the live tool roster. The overlay deliberately never names `mnemopi.autoRecall`, `hindsight.autoRecall`, or `memory.backend`: private means write-quiet, not read-quiet, and the user's backend choice is untouched. Memories already queued in Hindsight's outbox belong to omp's own startup drain — the pin suppresses new submissions and never deletes old ones. The flag is per record, never a project default or last-used state; branches inherit it. Both spawn builders (`spawnOmp`, `RpcClient`) carry the pins on new spawns and resumes alike.
- **out:// reply overlay ([#969](https://github.com/LankfordAI/omp-ui/issues/969)).** omp 18.14 lets the agent reply mid-turn by writing to `out://`, gated by `out.enabled`, which omp resolves on only in its interactive TUI. Every rpc-ui spawn on omp ≥ 18.14 (`OUT_REPLIES_MIN_OMP`, read from `omp --version`) writes a per-lineage `--config` overlay (`omp-ui-out.yml`) pinning `out.enabled: true` unless a global or project config layer names the key, following ADR-0038. Older or unknown versions and user-configured values remove the artifact. The transcript presents a `write` to `out://` as assistant prose (core's `isReplyWrite`, ported from omp's TUI) and a bash result's `details.replies` as prose after its card. The gate is not registered against `MIN_SUPPORTED_OMP`, because an older omp has no `out://` scheme and keeps the plain cards.


Session lifecycle mutations are dependency-ordered rather than compensating
blindly. A failed fresh spawn stops its child and watcher before removing its
record, and reclaims only a checkout minted by that spawn after the record is
confirmed absent; a checkout borrowed through plan handoff is never owned by
the rollback. Cascade deletion runs each member through its normal per-tab queue,
settles the full closure, then asks core's `reclaimCheckouts` to deduplicate the
captured descriptors against an explicit snapshot of surviving records. The
console drawer follows the same ownership boundary through a separate
`ShellHost`; it is not part of the live OMP child map. A drawer kill sends the
PTY hangup, then SIGKILL after a 2 s grace on Unix, because a shell that
ignores SIGHUP would otherwise outlive the session that owned it.

See [Session storage and encoding](session-encoding.md) for the verified JSONL, title-slot, artifacts, root-resolution, and archive formats. Directory encoding is diagnostic only. Code must read the JSONL header instead of reconstructing a project path from a directory name.

### ovnfs and worktree authority

omp 18.17 turns ovnfs on by itself whenever its binary is discoverable:
`ovnfsCommand` reads a nonblank `ovnfs.path`, else looks for `ovnfs` on PATH.
Discovery alone changes agent behavior — the system prompt instructs agents to
open ovnfs checkouts instead of `git worktree add`, `git clone` or `cp -r`; an
allowed isolated task on `isolation.backend: auto` runs inside a daemon
checkout rather than a native clone; and `grep`/`glob` below a mount are
answered by the daemon. A daemon checkout never enters
`OwnedSessionRecord.worktree`, so the sidebar's repository-keyed project
identity (#63), the Diff pane, Finish worktree, and `reclaimCheckouts`
(only recorded checkouts in the canonical app-data slot) cannot adopt, finish,
or reclaim one. [ADR-0018](adr/0018-worktree-checkouts-in-app-data.md) owns
app-data Git worktree sessions, not daemon-managed mounts.

**Policy ([ADR-0089](adr/0089-suppress-ovnfs-in-owned-sessions-via-the-worktree-overlay.md)):
every omp-ui-owned session suppresses ovnfs.** `writeWorktreeOverlay` in
`packages/core/src/worktree-overlay.ts` writes the two worktree pins and
`ovnfs.path` pointing at **the lineage directory itself** — a path no platform
can execute (POSIX `execve` answers `EISDIR`/`EACCES` even with execute bits
set; Windows `CreateProcess` refuses a directory) that the overlay write's own
precondition guarantees exists, with no separate sentinel object to create or
defend. OMP treats a configured command it cannot run as "no ovnfs found" and
takes its native isolation fallback. A blank `ovnfs.path` is not an off switch:
the resolver trims it and falls back to PATH, so the pin must name a path that
can never be an executable, not merely an absent one. The overlay names neither
`isolation.backend` nor `task.isolation.enabled`, so the PAL's native backend
choice and the user's own isolation setting are untouched.

The scope is omp-ui-owned sessions only, both carriers: terminal spawns take
the overlay from `writeSessionOverlays` in
`packages/desktop/src/main/spawn-config.ts` and native spawns take it through
`writeRpcOverlays`, and both argv builders pass every overlay as `--config`.
An `omp` the user starts in a terminal keeps ovnfs entirely — omp-ui never
writes the global omp config, never mutates a child's PATH, and never hides or
removes the user's binary. The pin is unconditional with no settings row: a
session that could re-enable discovery is exactly the session whose checkouts
omp-ui cannot see.

`packages/desktop/src/main/ovnfs-isolation-live.test.ts` is the permanent
proof, against `omp --mode=rpc-ui` and a real ovnfs daemon scoped to its temp
base with `OVNFS_STATE`/`OVNFS_MOUNT`. It asserts runtime outcomes only — where
the isolated child's own stamped `$PWD` lands, the parent's applied bytes and
`git worktree list --porcelain`, and whether the daemon's state root exists at
all: an isolated task with ovnfs reachable runs outside any mount, its patch
still applies to the parent, and no daemon is ever started; a `ovnfs.path` the
user pinned in their own global agent layer — with every ovnfs-bearing PATH
directory stripped, so the overlay is the only thing that could win — is
outranked; and the no-ovnfs control run comes out byte-identical to the
suppressed run. Deleting the `ovnfs.path` line from the writer fails all three
arms, so no arm can pass on a machine where ovnfs merely could not run. The
file skips cleanly with no omp binary, below 18.17.0, or without a usable
ovnfs (`$OMP_UI_OVNFS_BIN` or PATH; an `ovnfs` that cannot serve a checkout
skips every case, including the comparison, which needs such a machine to mean
anything), so CI — where no ovnfs exists — never runs them.

Before suppression was implemented, the same harness live-confirmed the gap it
closes: discovery with no isolation overlay at all put the separate-checkout
directive in the provider request body; an isolated task under a real mount
left its checkout and `.omp-ovnfs-checkout.json` sidecar registered after the
parent was stopped (SIGTERM then SIGKILL, the Settle shape), with nothing in
omp-ui adopting or reclaiming them; and deleting a live checkout's source
degraded `diff`/`apply` to a silent no-op. None of that demonstrated data loss
— inside one checkout's own lifecycle the patch round-trip was byte-correct —
which is why the decision rests on ownership and visibility, not corruption.
These certificates are for omp/18.17.0 plus ovnfs v0.1.1; a later omp that
renames the key loses suppression silently, which is why the live file pins
outcomes rather than prompt text or embedded source strings.


## Feature seams

### Provider credentials

[`ProviderKeys`](../packages/core/src/provider-keys.ts) resolves catalogued environment variables from stored values, the inherited environment, and a captured login shell. Project `.env` files are report-only because OMP loads them itself. Desktop main supplies the OS `safeStorage` cipher, refuses storage when it cannot encrypt securely, installs resolved values into its own `process.env` before any spawn, and returns source labels, masked tails, and unreadable saved-variable names to renderers. Key material never crosses IPC or WebSocket. See [ADR-0010](adr/0010-provider-credentials-supplied-to-every-spawn.md).

Persistence and resolution are separate: `ProviderKeys` retains the original
accepted schema-version-1 base64 strings in an encrypted map and holds only
usable decrypted values in its plaintext map. Status includes
`unreadableStoredEnvs` in primary/alternate catalog order, containing names only;
the effective source, active variable, mask, and model-provider gate remain
usable-value contracts. Unrelated edits preserve every untouched blob, including
readable entries. Explicit replacement encrypts only its target; removal also
works without an available encryption backend. Both persist a candidate through
`writeTextAtomic` before publishing map or environment changes, so a rejected
mutation leaves the prior complete file and resolved environment intact.
Restarting reattempts decryption; recovery requires a compatible original OS
credential store, not a reconstructed OS key or repaired ciphertext. The
initiating mismatch in #724 remains unknown.

Provider sign-in is a separate seam over the same boundary. A `ProviderOAuth` controller in core first discovers the installed binary's login roster through `get_login_providers` in a bounded, bare, session-less rpc child (no tools, extensions, LSP, skills, or rules). Available rows resolve against the static presentation metadata, with unknown providers appended in omp order. The resolved catalog owns rendering, account reads, login, and logout lookup; no live owned session is required. Discovery failure retains the last successful roster only for the same binary path, otherwise the static compatibility catalog; successful empty discovery remains authoritative (issue #721).

The same controller drives one provider's login in a separate bare child. Desktop main answers `open_url` through the safe-external-link policy and publishes the flow's phase, prompt, and terminal state. omp writes credentials into its own auth storage, shared with terminal omp, so no token crosses IPC. The renderer receives provider metadata, stored-credential summaries, flow state, and errors. Stored credentials come from omp's rpc `get_logout_accounts`, one errand per unique roster id on the same bare child as discovery; a binary whose answer is `Unknown command:` keeps its roster but reports the accounts as unknown rather than empty (issue #779), and discovery's `authenticated` flag never establishes signed-in status or passes the spawn gate. Both verbs resolve login aliases through omp's own storage mapping, so an alias row shows and removes the canonical credential. Refreshes publish catalog and credentials together, share in-flight same-path work, fence older binary generations, and resample after credential mutations before completion. Teardown aborts discovery and prevents late publication. Sign-out runs omp's rpc `logout` with the exact credential id through the same controller, answering with the refreshed rows plus omp's description of any auth that still applies (issue #368).

The discovered roster includes non-subscription flows. RPC rejects secret input and setup prompts before an authorization URL; omp-ui preserves that error and directs users to the terminal UI, rather than adding a renderer secret-input path. The account-risk warning a `login-warning` provider types "yes" into is the one pre-URL prompt omp routes to RPC hosts since 18.22.1 (upstream #19527), so those rows sign in over RPC there; on an older binary — or an unknown version — `ProviderOAuth` publishes the row as terminal-only and the console drawer's `omp login` program carries the flow instead (issue #1197). Factory Droid is OAuth-only and has no supported API-key environment variable, so its row belongs solely to provider sign-ins; regional and agent metadata are not separate login providers.

### Child environment

An AppImage launch edits omp-ui's own `process.env`: the runtime exports `APPDIR`, `APPIMAGE`, `ARGV0`, and `OWD`; electron-builder's AppRun prepends the mount to `PATH`, `XDG_DATA_DIRS`, `LD_LIBRARY_PATH`, and `GSETTINGS_SCHEMA_DIR`; and every electron-updater relaunch stacks another copy. Every child that runs the user's programs starts from core's [`withoutAppImageRuntime()`](../packages/core/src/appimage-env.ts), which drops those variables and undoes each generation's AppRun edits. That covers the console drawer shell, every omp child through `ompChildEnv`, git, the login-shell key capture, the project open targets (VS Code, Files, Terminal), and the browser handoffs (transcript links, provider sign-in, release notes, the exported transcript). It is recomputed per spawn so provider keys installed later still ride along (ADR-0010). On Linux, Electron's `shell.openExternal` and `shell.openPath` launch `xdg-open` from omp-ui's own environment and accept no replacement, so the VS Code and Files targets and the browser handoffs go through [`system-open.ts`](../packages/desktop/src/main/system-open.ts), which spawns `xdg-open` itself, or `xdg-email` for a `mailto:` link as Electron does. That spawn cannot carry the XDG activation token Electron's launch mints, so on Wayland a browser that is already running opens the page without raising its window. `shell.showItemInFolder` stays on Electron, which asks the desktop portal or `org.freedesktop.FileManager1` over D-Bus; only its last resort, when neither service answers, opens the parent folder through `xdg-open` from omp-ui's environment. PTYs rendered by xterm.js (terminal tabs, the console drawer, its handoff TUI) also advertise `COLORTERM=truecolor`. Electron's own variables (`NO_AT_BRIDGE`, `GDK_BACKEND`, `CHROME_DESKTOP`, …) pass through unchanged.

### Web search provider order

The Providers page's **Preferred provider** select writes omp's `providers.webSearchOrder` on binaries that still publish it and otherwise the `web` role of `modelRoles` — a REPLACE-not-merge write of the whole merged global record, badged by the web role's own layer, Automatic deleting the key (ADR-0031, ADR-0036) — through the same `omp config set` boundary as every other global omp key (ADR-0025); omp-ui keeps no preference of its own. Its choices come from the installed binary: `readWebSearchProviders` in [`omp-settings.ts`](../packages/core/src/omp-settings.ts) runs `omp models --kind search --json` under an empty `HOME`, and the zero-import [`web-search-order.ts`](../packages/core/src/web-search-order.ts) subpath parses those rows into provider ids and maps a stored order or role selector to and from the select ([ADR-0035](adr/0035-web-search-provider-list-read-from-omp-model-catalog.md)). The pure half is bundled by the renderer; the spawn half stays main-process only, reached through the `web-search-providers:read` channel. omp validates neither the array nor its members, so the control is closed — free text is never offered — and a configured id omp's list lacks stays selectable, labelled as outside omp's list. A catalog read that yields nothing degrades to `discovered: false` plus a visible note rather than a fabricated catalog ([ADR-0027](adr/0027-web-search-provider-list-discovered-from-omp.md)).

### Managed OMP binary

Core owns binary discovery, version comparison, release asset selection, temporary-executable validation, and atomic replacement. Resolution prefers an explicit `OMP_UI_OMP_PATH`, then omp-ui's private managed copy, then `PATH` and known user install locations. Desktop main owns the visible update state and refreshes the resolved path after an install. Session and branch-name processes both use that resolved binary. The renderer never downloads or launches omp itself. Session titling needs no omp-ui process at all: it rides the rpc prompt channel as omp's own `/rename`, dispatched when the first substantive prompt's turn admits its user `message_start`, the frame that carries the prompt into omp's history — from that frame the digest is non-empty and the sidebar names the session while the first turn still streams, the way the TUI titles (issue #795). The first untitled `agent_end` stays the safety net: it fires the shot when the turn never admitted a user message, and otherwise only judges the outcome. A declined generation (omp's generator declines per-model, e.g. an HTTP 400 on the title request) retries at later turn ends — 3 attempts with a 15 s floor, judged against the record's title — and a persistent decline leaves the session untitled with omp's own decline notice per attempt (issue #791).

A first prompt the low-signal filter declines (a greeting, ack, or bare number) does not lose the title opportunity (issue #1090): the renderer that sent it holds an assistant-context deferral and counts digest-visible thinking/reply words across turns; at omp's own 40-word bar (`DEFERRED_TITLE_MIN_WORDS`, ported to `session-title.ts`) it spends the same `/rename` route — a greeting answered by a greeting never crosses it, so nothing is spent titling a session that has no task yet. Renderers reduce the same frames independently and latch only their own copy, so first-title ownership is one atomic claim in the owning instance's main process (`session:claimFirstTitle`) that every first-shot dispatch route must win immediately before dispatching — early arm, live-voice delegation, assistant-context deferral, turn-end safety net. The grant is first-come-first-served, refuses a stale/non-native or already-titled record (a typed name from any window retires the race at the arbiter), and only the winner dispatches `/rename` and carries the bounded retry ladder; losers latch closed with no attempt and retire in silence. The slot releases at process exit and tab delete so a successor gets its own chance; it lives in main's memory only, and losing it costs at most the idempotent duplicate a renderer reload can already cause. A claim still in flight when the tab's runtime is replaced retires without touching the successor's first-title state.

A replan refreshes that title (issue #804). omp's own replan refresh keys on the `todo` tool's `op:"init"` result but bails whenever `titleSource === "user"` — and a bare `/rename` writes its generator output with that very source, so every omp-ui auto-titled session looks user-named to omp's gate. omp-ui therefore owns the distinction as a persisted `autoTitled` marker on the registry record: the renderer's title dispatch sets it, every sidebar rename clears it (omp-ui's mirror of omp's gate; "Regenerate title" re-sets it), and the frame reducer emits a refresh effect on the same `todo init` frame omp would key on. The refresh re-dispatches the bare `/rename` only while the marker is set, the record is titled, the first-shot ladder has settled, and the last refresh is older than a 15 s floor; the watcher then carries the new title back to the sidebar from the session file. Terminal-origin (PTY) tabs stay out of scope — omp titles those itself and its own replan refresh applies there.

A harness floor (`MIN_SUPPORTED_OMP` in `packages/core/src/harness-floor.ts`) marks the oldest omp whose feature set the UI can honestly promise — the maximum of every per-feature `*_MIN_OMP` gate. `checkOmpUpdate` stamps every verdict with `belowMinimum`; below it the launch check downloads and installs automatically unless `ompAutoUpgrade` is off or `OMP_UI_OMP_PATH` pins a binary, stored dismissals are ignored and a **Later** is never persisted, and the renderer's version gates render disabled-with-reason controls instead of hiding the affordance.

### Plan mode and plan review

omp-ui drives plan mode via a generated per-lineage `omp-ui-plan` extension passed with `-e` on rpc-ui spawns across all supported omp versions (ADR-0111 amendment: upstream native plan approval on omp ≥ 19.8.3 self-executes in-place and lacks Worktree/Fresh/Compacted/HTML/staging support; native-plan frame handling remains wired for remote/future compatibility). The extension uses OMP's existing extension UI frames to publish mode state and block on plan review. It also drives OMP's own write guard; the renderer does not simulate read-only mode. Plan-file reads are confined in main to the owning lineage directory. HTML plans use the sandboxed renderer path described above. An HTML proposal passes main-owned plan preflight before any review surface exists: the generated extension's `select` request is claimed at the session's frame edge, the artifact is read through the confined plan reader, and the same parse/highlight/diagram pipeline plus a real layout probe run inside a hidden, script-less Chromium verifier window. A failed or inconclusive outcome answers the agent with located diagnostics through the proposal tool result — the agent repairs the reported ranges instead of presenting a broken document — and a passed proposal carries a main-authored `sourceHash` into the gate, where an `execute` answer re-checks the artifact bytes before implementation dispatches. Every renderer surface still prepares and verifies locally as the final check of what it actually shows ([ADR-0022](adr/0022-prepared-plan-verification-in-the-renderer.md), amended by the issue #312 follow-up; see also the ADR-0023 amendment on source-range composition). The decisions and unsupported OMP method hooks are recorded in [ADR-0007](adr/0007-plan-mode-via-generated-extension.md), [ADR-0013](adr/0013-plan-mode-as-read-only-with-on-demand-gate.md), and [ADR-0014](adr/0014-html-plans-authored-directly.md).

Session card → Plans also offers **Review from transcript…** when
the proposed-plan list is empty ([#1158](https://github.com/LankfordAI/omp-ui/issues/1158)).
Its opt-in picker reads `get_entries` and validates the current ancestry without
cutting at compaction. It selects one original user or completed assistant text
part and a whole-document or complete HTML-fence range, avoiding render-item
identity, joined parts, and Markdown normalization. The viewing client hashes
only the chosen original part and slice, then sends a bounded locator through
the separately advertised `omp-ui-plan-transcript` bridge. An older host that
does not advertise it gets no slash prompt fallback.

The owning extension probes its bound root session's entry, branch, identity,
and directory APIs. It reserves adoption before queuing, rejects busy or stale
sources, and rechecks after mode-entry awaits. Confined exclusive writes create
`local://transcript-<requestId>-plan.html` and an initial-provenance sidecar,
preserving the selected UTF-8 bytes. The explicit file goes directly to the
existing represented preflight/review path. Import starts no model turn and
grants no approval. Canonical files remain editable for explicit refinement;
the next gate validates their current bytes. Correlated receipts retain saved
paths and diagnostics across renderer reload and remote reattachment, but not
process restart. Failed imports create no pending proposal or library entry.

Plan review can execute in the planning session, execute there after compaction, or seed a fresh or worktree implementation session. Only the fresh and worktree choices create a plan handoff. The source snapshot is persisted before dispatch, and the new session begins in Build mode. Failed launch, setup, or seed acknowledgement leaves the planning process untouched. After an accepted seed, main immediately reaps the validated captured source through its existing per-tab queue, deliberately cancelling remaining work without consulting idle settings or safety probes. The real observed exit owns dormant publication and browser disposal; saved transcripts, artifacts, lineage, and worktrees remain resumable. Eligible voice intent may start one new destination call only after confirmed source shutdown, guarded by the destination runtime, voice generation, visibility, and owning-host admission; source voice acknowledgements cannot delay the reap and no realtime conversation or recap transfers. Same-session and compacted choices, Refine, Not now, and ordinary Plan→Build toggles retain their existing paths (issues #165, #238, #309, #316, and #840).

### Host tools and host URIs

Every rpc-ui spawn registers the `omp-ui://` read-only URI scheme and the namespaced `omp-ui_notify` and `omp-ui_render_html` host tools through the protocol's own `set_host_uri_schemes` / `set_host_tools` commands, which ride `initialCommands` so they land before the first turn on fresh spawn and resume alike ([ADR-0043](adr/0043-host-tools-answer-what-the-main-process-owns.md)). When the Vault registry is nonempty at spawn, ten essential host tools follow those two: `omp-ui_vault_search`, `_read`, `_list`, `_create`, `_append`, `_edit`, `_link`, `_rename`, `_delete`, and `_refactor`. When resolved enabled via global Host access settings (`renderUiAgentAccess`, `renderHtmlAgentAccess`, `sessionToolsAgentAccess`, `projectToolsAgentAccess`) and optional per-project or Chat overrides (`hostToolOverrides`, `chatHostToolOverrides`) — and not withheld by hard gates (`agent-recursion`, `external-sender`) — `omp-ui_render_ui` (`HostToolOptions.renderUi`), `omp-ui_render_html` (`HostToolOptions.renderHtml`), seven session scheduling tools (`omp-ui_session_dispatch`, `omp-ui_session_status`, `omp-ui_session_send`, `omp-ui_session_stop`, `omp-ui_session_finish`, `omp-ui_session_settle`, `omp-ui_session_pull`; `HostToolOptions.sessions`), and two local project tools (`omp-ui_project_list`, `omp-ui_project_add`; `HostToolOptions.projects`) follow independently; when at least one remote instance is joined and either the session is a chat or *Let agents manage remote fleet hosts* (`fleetAgentHostTools`) is on (`fleetHostToolsRegistered`), six remote Fleet host tools (`omp-ui_fleet_machines`, `omp-ui_fleet_exec`, `omp-ui_fleet_exec_poll`, `omp-ui_fleet_project`, `omp-ui_fleet_update`, `omp-ui_fleet_grant_raise`) follow (`HostToolOptions.fleet`; see [Fleet dispatch](#fleet-dispatch) and [ADR-0107](adr/0107-split-session-scheduling-project-tools-and-fleet-host-management.md)). When the user has turned on *Agents can use devices* (`deviceAgentAccess`, off by default) and the session was not requested by a webhook or an MCP client, the essential `omp-ui_device` tool follows those (see [Device pane](#device-pane)). When the user has turned on *Agents can change themes* (`themeAgentAccess`, on by default since #1177), under the same requester exclusions and only on a host that can store themes (never host-lite), the essential `omp-ui_theme_save`, `omp-ui_theme_list` and `omp-ui_theme_set` tools follow. When the user has turned on *Agents can draft issues* (`issueAgentAccess`, off by default) and the session was not requested by a webhook or an MCP client, the two essential tools `omp-ui_issue_draft` and `omp-ui_issue_file` follow last ([ADR-0095](adr/0095-agent-drafted-issues-ride-the-users-gh.md)). Like every gated host tool, a change to either setting applies at the session's next spawn or resume; `HostBridge` also enforces call-time authorization (`isAllowed(tabId)`). The main process answers them: `omp-ui://plan` serves the plan the session last proposed from the same validated snapshot or confined lineage reader the review pane uses, `omp-ui://sessions` serves the day's owned-session index and `omp-ui://sessions/<id>/summary` one session's summary (see [Knowledge vault](#knowledge-vault)), `omp-ui_notify` posts an immediate OS notification through the desktop notifier, bypassing the attention pipeline's delay and suppression, `omp-ui_render_html` validates an **HTML artifact** and answers at once (the document is the call's own arguments, so the transcript renders it flush from the session file — a chromeless inline surface in the transcript column, in a `<webview>` guest whose partition `html-artifact-guard.ts` locks to no network, permissions, or navigation. The frame sizes itself to the document: the injected guest script rewrites its own URL fragment to `#omph<px>` with the measured content height, which crosses no origin and issues no request, surfacing to the host as a `did-navigate-in-page` event whose reported height the host clamps to the published bounds ([ADR-0082](adr/0082-interactive-html-artifacts-run-in-a-locked-webview-guest.md) and its amendment)), vault tools perform checked filesystem I/O through core, session scheduling tools answer through `SessionScheduler`, local project tools answer through `LocalProjectRequests` and the local/fleet project list, remote Fleet host tools answer through `FleetHostManager`, `omp-ui_device` runs the bundled `agent-device` CLI against the tab's bound emulator through `DevicePaneHost` ([ADR-0086](adr/0086-device-pane-streams-emulator-grpc-and-drives-agent-device-through-a-host-tool.md)), and `omp-ui_theme_save` saves an authored theme through the same `saveStoredTheme` path and gate Settings → Appearance uses, reading an optional backdrop file only from inside the session's working directory and never applying the theme ([ADR-0094](adr/0094-themes-carry-backdrops-and-can-be-authored.md)), and the two issue tools recommend and file GitHub issues through the user's own `gh` CLI — omp-ui holds no token ([#414](https://github.com/LankfordAI/omp-ui/issues/414)) — where `_draft` renders the template body with host-supplied version facts and searches duplicates without writing anything, and `_file` refuses unless its arguments re-render the last draft's exact (title, repository, body) fingerprint ([ADR-0095](adr/0095-agent-drafted-issues-ride-the-users-gh.md)). Host frames arrive on the RPC client's input-order seam before delivery, so the answerer's ownership mark exists before the renderer's fallback stub can double-answer; a per-request watchdog answers a generic error if anything stalls, so an agent's host call can never hang. The one exception is a project request on this computer ([ADR-0099](adr/0099-agents-add-projects-on-this-computer-through-a-confirmation-card.md)): `omp-ui_project_add` suspends its watchdog while the user answers the card, then rearms it for the register or clone that follows; a cancel or tab exit aborts the call's signal and nothing runs. PTY-embedded and remote-instance processes receive no registration; their host frames reach the renderer stub, which answers a well-formed error result.

### Kept artifact library

The graduated `artifactLibraryEnabled` flag (default on since [#1307](https://github.com/LankfordAI/omp-ui/issues/1307),
seeded once on upgrade from pre-graduation registries) is the exception to the
spawn-only host-tool gates above ([#1121](https://github.com/LankfordAI/omp-ui/issues/1121),
[ADR-0090](adr/0090-session-authored-artifact-library-and-scoped-data.md)). It
extends `omp-ui_render_html` with optional `artifact` metadata and adds the
essential, stage-only `omp-ui_artifact_capture`. `HostToolOptions` captures
vault/fleet/device membership; hot updates change only its artifacts bit.
Unique command IDs, process identity, desired epochs, acknowledgements and
30-second deadlines fence registration. Cold ready and warm arm resolve a
synchronous initial-command factory after asynchronous spawn work, using the
latest setting and re-admitting every initial prompt at the final rail.

Capture advertises a flat object schema across providers. The observed
OpenRouter Responses route rejected its former root union before inference
when Artifacts was enabled ([#1135](https://github.com/LankfordAI/omp-ui/issues/1135)).
Status-dependent requirements remain in `ArtifactService.stageCapture` and the
store: captured calls require datasets and omit message; failed calls require
message and omit datasets. Inapplicable fields must be absent, not null.
Nested render dataset `value`/`valueFile` exclusivity is unchanged.

`MainBackend` owns a lazy `ArtifactService` before `SessionManager`. The
separate core `ArtifactStore` writes
`<registry-parent>/artifacts/library.sqlite` through `node:sqlite`, never an
OMP database. An off experiment creates no store; source-deletion maintenance
may open an initialized existing store without creating one. Project and Chat
origins are retained metadata, not library ownership/deletion boundaries.
Source cleanup drops only unkept drafts/unfinished captures and revokes only
those surfaces; accepted content, references and writers remain independent.

SQLite WAL/FULL transactions own the committed host/PID/nonce lease, normalized
payload graph, quotas, CAS heads, publication and reclamation. Root/files are
private regular storage with symlink and owner checks. Immutable payloads are
hashed; retained-snapshot integrity checks reuse verified hashes only until
another SQLite connection commits. User edits allocate changed state-key blobs
and reuse datasets/code. Logical retained payload plus metadata is limited to
256 MiB per artifact and 1 GiB globally; this is not a physical SQLite/WAL size
promise. Corruption, unknown schemas and foreign owners are refused, not reset.

Main supplies source facts and stages render/capture results before answering
the native tool call. Host answer IDs never stand in for native tool-call IDs.
Persisted draft details are lookup descriptors, not renderer authority. Trusted
historical import streams confined JSONL/gzip, proves the exact session header,
canonical arguments and successful native result, and bounds target records at
64 MiB/30 seconds while skipping oversized unrelated lines. Initially unknown
session IDs adopt only observed same-runtime facts, including deletion tombstones.

Human Keep/accept/Apply/discard/delete use typed artifact channels; generic IPC
validates the app root WebContents and non-null root main frame before dispatch.
Human maintenance follows the same posture: rename (record title only — grants
keep their Keep-time titles and renames publish without artifact IDs so open
writers survive), prune (newest-N plus every head/grant/capture/refresh/draft
reference spared; never automatic, never moves heads), restore (copies an old
snapshot's links into a new head with cause `restore` and fresh dataset heads,
fencing in-flight captures through the existing head rechecks), capture discard
and refresh dismissal (`dismissed` terminal status fails late staging/apply closed
while the agent run itself keeps running), and save/export reads whose bytes come
only from the store, written to a human-chosen path at 0600 or as browser-blob
downloads. `describe`/`list` carry advisory retained/library byte figures computed
from the same expressions `checkQuota` enforces; lists order by `updatedAt DESC,
id DESC` behind an opaque compound cursor.
Authenticated browser WebSockets retain their independent authorization path.
Artifact failures preserve typed JSON statuses through Electron's error-message
serialization and contextBridge rather than becoming empty successes. Library
lists/events/backend state contain metadata only; selected content uses bounded
UTF-8 pages.

Plain transcript guests mount only while their tab is visible and defer their
first mount behind a one-way IntersectionObserver latch — background tabs never
hold guest processes — while scroll-out never evicts (measured heights, tickets
and uncapturable guest state make teardown worse than idling). An expanded plain
card mounts exactly one guest. Escape on any artifact-partition guest reclaims
native keyboard focus in main before the renderer restores focus to its trigger:
a host-side `focus()` alone cannot take input back, because native focus for a
guest rides the root frame's focused `<webview>` element and `WebContents` has no
blur API, so the guard/broker blur that element from the trusted root frame and
then refocus the root. Plain guests also render a host-owned failure/reload row on
`did-fail-load`/`render-process-gone`.

Managed desktop surfaces alone receive the self-contained sandboxed CommonJS
artifact preload. A main-issued unique data URL and single-use 30-second ticket
bind hello to the actual locked-session guest, root main frame, document, owner
and gate epoch. Hello begins during preload initialization, not the first later
API call. Every load/save checks that binding and live store lease. Only
`load()` and CAS `saveState()` are exposed; no Node, generic IPC, networking,
credentials, tools or human publication methods. Pre-IPC and main-side rate,
inflight and JSON bounds are independent. One surface writes a draft/artifact;
other/historical views are read-only. Receipts follow COMMIT, theme changes do
not replace managed URLs, and external heads revoke the writer without swapping
its loaded snapshot. Plain documents retain the no-preload legacy guest;
scripts-off and browser clients use static frames.

The artifact refresh block leads the wire, ahead of session references,
which are followed by artifact references and then annotations ([ADR-0092](adr/0092-artifact-refresh-requests-ride-the-prompt-as-a-parsed-block.md)):
a leading `<artifact refresh>` block carries a fixed hint line plus request,
artifact, title and dataset fields per entry (at most eight, bounded by the same
12 KiB constant references use), and only a proven leading block strips —
lookalikes stay prose and admit nothing. The renderer peels the whole stack
through one helper (`splitWireBlockStack`). At most eight artifact references
name immutable code/data IDs and recorded data consent. Grants authorize paged
manifest/definition/provenance reads; state/dataset parts require explicit
immutable consent. Definition metadata contains contracts, not initial
state/dataset values. Artifact draft chips (references and refresh requests
alike) live outside RPC reset state and survive dormant resume, queue
restoration and same-tab rewind; cross-tab paths refuse a refresh's stash apply
or drop it with a notice on restore, move and background ask. Late attachments
are not cleared by another send, and
navigation generations prevent slow attachment from stealing newer focus.

Refresh now spawns an ordinary background run (a Plan-mode session in the
retained origin project, else a Chat), prepares against that tab, and sends the
prepared request as its first prompt; adding to an existing session's draft
attaches a removable reference and refresh chip without sending anything
([ADR-0091](adr/0091-artifact-refresh-now-runs-in-a-background-session.md),
[ADR-0092](adr/0092-artifact-refresh-requests-ride-the-prompt-as-a-parsed-block.md)).
A **Scheduled refresh** puts the same ask on a Routine's clock: each bound fire
mints its own request for the run's session and rides it as the first prompt
([ADR-0101](adr/0101-scheduled-artifact-refresh-rides-the-routine-run.md)).
The request rides the prompt as the leading `<artifact refresh>` block and the
transcript renders it as a compact card, legacy prose prompts included.
Neither path executes connectors automatically. Preflight checks gate/grants and
destination without binding a dormant process; actual send binds the current
runtime/session. Captures report complete selected datasets or explicit failure.
Human Apply rechecks code, exact schemas and selected dataset heads, retaining
current manual state and untouched datasets. A no-capture turn remains awaiting;
known process exits are interrupted. Compatible code acceptance preserves current
working data; stale/incompatible candidates stay unaccepted. Old references never
move. Off synchronously revokes the epoch, closes access/guests, preserves data
and chips, and blocks renderer, held deadline/Send now/dormant and final spawn
delivery. Roster errors cannot suppress the flag broadcast. Lite does not
advertise the experiment; joined-instance proxy channels do not include it.

### Streaming frame cost

A long native turn is dominated by `message_update` frames, and in the protocol's default full mode each one re-ships the whole accumulated assistant message — quadratic bytes per turn, which is what several live tabs pay per keystroke of streaming. Every rpc-ui spawn therefore negotiates `set_event_filter` with `messageUpdates: "delta"` (core's [`event-filter.ts`](../packages/core/src/event-filter.ts), fixed response-correlation id), riding the same `initialCommands` tail and ADR-0043 registration guarantee as the host commands, so it lands before the first turn on fresh spawn and hibernate-resume alike. In delta mode the frames carry only the fragment `delta` instead of the `partial` snapshot (measured on the managed binary: median `message_update` 10,197 B → 155 B for the same three-tab turn, 24.3 MB → 0.67 MB total). The transcript reducer in `lib/transcript.ts` adapts per frame, not per mode: a frame carrying `partial` folds the snapshot path; one carrying only `delta` accumulates — tool args stream into `ToolItem.argsText` with a tolerant best-effort parse behind the #97 live draft view. `text_end` / `thinking_end` / `toolcall_end` still carry the complete block and `message_end` carries the authoritative message content, which the reducer reconciles the accumulation against, so a dropped or mis-merged frame self-heals at message end rather than corrupting the transcript; a dev build warns when the two disagree. The same reconcile is where omp's between-tool narration lands: omp 18.12 flags thinking blocks with `narration: true`, and in delta mode that flag is visible only on the `message_end` content, so the reducer splits those blocks onto `AssistantItem.narration` there and the transcript presents them as reply text behind `supportsNarration` (issue #884). No mode flag crosses the IPC boundary, and the coalescing cap and stall watchdog key off frame fields that exist in both modes. An older runtime answers `success: false` and keeps shipping full snapshots — a complete, silent fallback the same reducer handles; the spawn logs one warning naming the fallback (issue #718).

### Transcript rendering

The native transcript renders a bounded tail window of render items, never
the tab's whole history ([ADR-0057](adr/0057-native-transcript-renders-a-bounded-tail-window.md)):
following shows the newest 150 rows, reading freezes the window, and "load
older" pages 150 more in on demand. Per-row work must therefore stay inside
the window — anything that scrolls to a transcript row from outside the
component goes through `requestTranscriptReveal` in
[`lib/transcript-reveal.ts`](../packages/desktop/src/renderer/src/lib/transcript-reveal.ts),
never a `[data-item-id]` DOM query, because the row may not be rendered.
Tab bodies are `memo` components (`RpcTab`, `TerminalTab`) and `App` must not
subscribe to a whole per-tab slice: a hidden tab must not pay for an `App`
re-render it has no props in.

Stream frames keep being reduced eagerly (watchers, unread marks, plan gates,
queue counts stay frame-exact); only the render commit is batched — the #187
next-frame flush for lifecycle frames and the #481 cap for delta frames. The
batch's hold gate is painting-aware: it holds while the window is hidden or
the tab itself is not painting (performance plan Phase 1). `RpcTab` reports
its `active` prop through the store's `setTabPainting` before paint, and a
false→true edge flushes whatever the background held, so switching to a tab
shows its settled state in the frame it appears.

A provider replay replaces an abandoned assistant attempt mid-stream, and its
boundary is `message_update.assistantMessageEvent.type === "start"` (issue
#1089): the reducer clears the streaming item's text/thinking/narration (never
adopting the snapshot a `start` carries — upstream empties it for exactly this
reason) and retracts the running tool previews trailing it whose execution
never started. Execution state is the explicit `ToolItem.executionStarted`
flag set by `tool_execution_start`, never `argsStreaming === false`:
`toolcall_end` clears that flag before execution begins, so inferring from it
would retract genuinely executing and background-parked calls, which keep
identity and lifecycle through the replay. Tool-call correlation by
`streamIndex` is positional within the current streaming message, so a later
call reuses its content index without inheriting an abandoned preview's state;
an ordinary initial `start` (no streaming item yet) simply opens the assistant,
identically in full and delta event modes.

### MCP configuration, runtime status, and OAuth recovery

MCP configuration resolution stays in transport-agnostic core and returns only a redacted effective view: credentials, headers, auth and OAuth blocks, source errors, and URL secrets never reach a renderer. Resolution and writes are keyed on the working tree whose project-scope config decides, which for a worktree session is its checkout rather than the project root; the checkout carries a `.omp` symlink to the project's own directory so OMP resolves the project's config there and a write lands on the project's real file (issue #325). A live native session's connection truth comes from OMP's `mcp:connection-status` event bus through a third per-lineage generated extension. That extension reduces raw events to server names plus `auth` or `connection` failure kinds and publishes the snapshot over OMP's existing `setStatus` frame. `MainBackend` forwards the ordinary rpc frame, so Electron and remote-browser renderers derive the same transcript notice, Session HUD badge, and manager-row state without a new backend channel or session-file entry.

A project-scope disable of a row the user-level allowlist force-enables has to clear that pin, because OMP reads both override lists from the user file alone. Clearing it alone would drop the server in every other project whose global-scope winner says `enabled: false`, so when that winner is a file omp-ui may write, core flips it to `enabled: true` first and the pin becomes redundant instead of load-bearing. A tool-owned winner has no such lever — omp-ui never mutates another tool's config — so that case stays global and the DTO's `disableReach` tells the row's tooltip which of the two it is (issues #324, #326).

A config write is not a live change: OMP has no MCP RPC verbs. `/mcp reload` is the runtime lever — OMP handles it internally (`disconnectAll` → `discoverAndConnect` → `refreshMCPTools`) and answers `agentInvoked: false`, so the viewer's MCP footer offers it for a live pinned tab (typed into the TUI for a terminal tab) instead of restarting the process (issue #327).

OAuth recovery is deliberately separate from runtime observation. OMP refuses `/mcp reauth` over rpc-ui, so an effective HTTP or SSE row in a live native session hands the command to a real OMP TUI in the console drawer. The TUI runs with `--no-session`; after browser consent, the user exits it with `/quit` and reloads MCP in the live session. A reload rebinds that process's MCP tool set; a restart also replaces its `MCPManager` and clears the old process-scoped snapshot.

Runtime status is compatibility-bound to OMP versions that emit `mcp:connection-status`. OMP's `startup.quiet` also suppresses those startup events. In either case omp-ui degrades silently: configured servers remain visible in the viewer's redacted MCP tab, but the UI does not parse `/mcp list` prose or claim that configured means connected.

The same modal is now the session-capabilities viewer (issue #374): MCP configuration plus the loaded Skills and complete registered Tools rosters of the pinned live native session. Its rosters come from a fourth per-lineage generated extension, rewritten on every spawn and passed with `-e` beside the plan, advisor, and MCP-status bridges. Following [ADR-0008](adr/0008-advisor-accounting-via-generated-extension.md) discipline, the extension patches `AgentSession.prompt` and binds the first session that prompts as the root — descendant and subagent sessions never republish the roster of the session the tab represents. Sampling is read-only by construction: skills are read as data, never loaded, refreshed, or recovered from the system prompt, and MCP ownership comes only from the scalar metadata each registered tool reports. The bridge itself is no longer purely read-only: since issue #379 it also executes one deliberate tool enable/disable, and that single mutation verb is its only write. Every settled root prompt forces a publish, an `unref`'d digest poll samples every 2 s between prompts, and the bridge stops polling when the root session shuts down.

The wire contract is the pure [`capabilities.ts`](../packages/core/src/capabilities.ts), which the renderer imports directly as a dependency-free subpath ([ADR-0002](adr/0002-transport-agnostic-core.md)); the generated source interpolates the same constants, so publisher and parser cannot drift. A snapshot publishes skills and tools as `available` rosters or an `unavailable` reason (`missing-api`, `read-failed`, `payload-too-large`), caps each description at 2048 characters, and replaces a roster that serializes past 256 KiB with a `payload-too-large` snapshot rather than shipping a partial inventory — the parser rejects an over-budget payload outright. It also publishes `toolControl` — `available`, or `unsupported` when the field is absent because the bridge predates tool control — and the latest retained `toolMutation` result, so mutability is read from the payload and never inferred from an OMP version string. Every publication carries a per-spawn `processKey` and a strictly increasing `revision`, so a reader keeps the newer revision within a process and replaces a predecessor's inventory wholesale on a new key; a separate reader-side generation counter keeps an in-flight channel read from overwriting a newer push.

The snapshot also carries omp's own magic-keyword table with its settings gate (the `magicKeywords` section): the generated bridge imports omp's exported `MAGIC_KEYWORDS` and reads `magicKeywords.enabled` plus each `magicKeywords.<id>` through omp's config registry, so a live `omp config set` republishes within the 2 s poll and the composer's draft preview — and the plan review's switches — follow omp's own decision rather than a mirrored table ([ADR-0036](adr/0036-generated-bridges-read-omp-settings-through-its-config-registry.md)); a session's tool requirements are checked against the published Tools roster, and an unknown gate falls back to painting every draft keyword.

The running composer border is notice-driven renderer state, not a capability prediction (issue #726). The root frame reducer stages only hidden custom `message_start` notices with `display: false` and exact canonical `${id}-notice` types (`workflowz` uses `workflow-notice`) in `TabRuntime.pendingTurnKeywords`. At the first user `message_start` after `turn_start`, those words replace `RpcTabState.activeTurnKeywords`, including an empty replacement for ordinary input; later users in the same batch union their notices in `MAGIC_KEYWORDS` order. A tool-only `turn_start`, assistant `message_end`, tool work, retries, and compaction keep the active generation. Queue snapshots, send acknowledgments, subagent envelopes, and draft edits cannot activate it, and actual notices are never re-filtered through a later settings snapshot.

`agent_start` resets staging and active state; `agent_end`, fatal process errors, settled agent-invoking prompt results, exit/hibernation, relaunch, and actual non-null session identity replacement clear it. Initial session-ID materialization and `agentInvoked: false` results preserve unrelated active work. This state is transient, never persisted or reconstructed from history; a renderer attaching without observed live input retains the ordinary busy indicator. Desktop and browser composers render one border: active keywords use one `PerimeterGlow` with concatenated existing palettes, ordinary running work uses the existing copper sweep, and idle drafts retain their first-keyword preview. One shimmer clock animates active work without focus while unfocused draft paint stays static; reduced motion, including live preference changes, pins the visible gradient to phase zero. No new protocol or animation primitive is involved.

The last snapshot that parsed is cached on the main-process `RpcLiveEntry`: transient, per-process, never persisted to the registry. Main's frame interception drops a malformed capabilities frame rather than letting it masquerade as an empty roster, and drops a killed spawn's frames rather than letting them publish into its successor's tab. Boot hydration, a late-joining renderer, and the viewer's refresh read through the generated `session:capabilities` channel — one `BACKEND_CHANNELS` entry, so the shared handler serves IPC and WebSocket with no transport-specific code — and the result maps the tab's lifecycle directly: `missing-session`, `not-live`, `terminal` for a PTY tab, `bridge-unavailable` when the extension could not be written at spawn, `starting` until the first publication, otherwise `available` with the snapshot. A Tools switch writes through the generated `session:tool-enabled` channel — one more `BACKEND_CHANNELS` entry on this seam, bound to `SessionManager`, so the shared handler again serves IPC and WebSocket with no transport-specific code, and the first in the viewer's contract that mutates a running session rather than writing configuration. It carries the `processKey` and `sessionId` the viewer observed, and main re-validates them against the live entry, so a successor under the same tab answers `stale` rather than quietly mutating the new process. Browsing the viewer never prompts the model; the bridge's session inputs are its hidden arm command at spawn and the hidden mutation command a clicked switch dispatches, and neither starts an agent turn.

Tool control adds the bridge's one write (issue #379): beside its read-only arm command the generated extension registers a strict `tool "…JSON…"` verb, and a malformed or unknown-field payload is rejected rather than falling through to the arm path. Main holds the busy barrier before it dispatches — a running turn, a queued prompt, an abort, an unresolved human-answer request, a lifecycle operation, or another tool mutation is refused with `busy`, never queued — and OMP's own `runToolRegistryMutation` is the runtime lock the verb queues on, the same queue the MCP reload chain and lifecycle paths serialize through. Completion cannot come from that verb's RPC response, which proves only that the dispatch was accepted, so the runtime retains the latest mutation result and force-publishes it into the snapshot — refusals included — and the observer confirms a change only by matching request id + `processKey` + `sessionId` + tool name + requested value inside the published roster; OMP's tool policy answers a refused change as `mode-required`, and the republished roster, never an error string, is what proves it. The request carries a 30 s main-clock deadline minted in main; past it the outcome is `unconfirmed`, never a retry, so a switch that could not be observed is never reported as moved. The plan bridge shares that queue and now owns only the temporary `write` addition it makes on Plan entry, which it removes on exit; it no longer snapshots and restores the enabled roster, so a tool the user toggled during Plan keeps that choice ([ADR-0013](adr/0013-plan-mode-as-read-only-with-on-demand-gate.md)). The unresolved human answer that gates the barrier is main-owned state: the plan-review gate rides the session summary as `pendingPlan`/`planSettle`, and the open blocking dialogs beside it as `pendingDialogs` ([`dialog-gate-tracker.ts`](../packages/desktop/src/main/dialog-gate-tracker.ts)), so every viewer — including a late joiner — reconciles one owner's list rather than a renderer-local queue left prompting after a sibling answered (issue #555).

Beside the rosters, the same three tabs carry **scoped capability catalogs**
(issue #383, [ADR-0025](adr/0025-scoped-capability-catalogs.md)): config truth
resolved at global or project scope, never a roster imitation and never a
probe session. Reads go through one core module,
[`capability-catalog.ts`](../packages/core/src/capability-catalog.ts), which
parses the omp settings layers (one `readOmpSettings` call feeds the tool
gates and the `skills.*` gates alike) and walks the SKILL.md roots from the
version-pinned table in
[`omp-capability-keys.ts`](../packages/core/src/omp-capability-keys.ts) —
shadowed losers included and labeled, omp's embedded curated skills named as
un-listable rather than guessed at. Writes route by scope and never across it:
global mutations go through `omp config set` (omp validates the value);
project mutations edit `<cwd>/.omp/config.yml` through a line-scoped editor
([`project-config-writer.ts`](../packages/core/src/project-config-writer.ts))
that preserves every untouched byte — comments included — and refuses with the
offending file and line rather than reformatting YAML it cannot read in its
two-level grammar. The catalogs reach the renderer over the
`capabilities:scoped` channels; the HUD title menu's Capabilities item and the palette's global action
open them unpinned, project settings embeds them at the project's scope, and
the session-pinned viewer is unchanged.

The advisor roster (ADR-0039) adds two channels, `watchdog:roster` and
`watchdog:roster:set`, over omp's `WATCHDOG.yml`: core reproduces omp's
discovery/merge ([`watchdog-config.ts`](../packages/core/src/watchdog-config.ts)),
including omp's read-only `WATCHDOG.md` instructions-file discovery, which is
listed in the roster result but never parsed or edited (#691), and rewrites a
whole file only when it can do so losslessly. The advisor-stats frame gains
additive `advisors` and `configWarnings` fields describing the root session's
roster; aggregate cost and tokens are unchanged.

### Slash commands in native sessions

A native session's composer accepts the same slash commands as the terminal TUI. A few commands map to omp-ui surfaces and never reach the child; every other command line is forwarded to OMP.

| Composer input | Handling |
|---|---|
| `/new` | Opens a new tab session; the composer never dispatches it. |
| `/plan`, `/no-plan` (bare) | Toggle plan mode through the generated extension described above. |
| `/mcp`, `/mcp list` (bare) | Open the capabilities viewer's MCP tab for the session's own working tree. Every other `/mcp …` subcommand forwards normally — including `/mcp reload`, which the viewer's MCP footer sends. |
| `/goal …`, `/guided-goal …` | Never forwarded as prose: OMP's `/goal` spec is TUI-only, so a forwarded line would reach the model as text and start a turn that talks about the goal instead of changing it. The composer intercepts the family and dispatches omp's native rpc `goal` command (`get`, `create`, `pause`, `resume`, `drop`); its response settles the command row ([ADR-0046](adr/0046-goal-mode-via-native-rpc-goal-command.md)). `/guided-goal` enables the `goal` tool and sends the guided-goal prompt. Terminal tabs keep forwarding the line to OMP's own TUI. |
| `/vibe …` | Never forwarded as prose: OMP's `/vibe` spec is TUI-only, so a forwarded line would reach the model as text and start a turn that talks about workers instead of spawning them. The composer dispatches a hidden command to the generated vibe bridge instead, whose published result settles the command row ([ADR-0041](adr/0041-vibe-mode-in-native-sessions-drives-omp-worker-tools.md)). Verbs the native bridge does not carry (`scope`, `undo`, …) answer with that reason rather than falling through as prose. Terminal tabs keep forwarding the line to OMP's own TUI. |
| `/btw <question>`, `/btw` | Never forwarded as prose: OMP's `/btw` is still TUI-only (`handleTui`, no `handle`), so a forwarded line would become a normal model turn and pollute the transcript ([#682](https://github.com/LankfordAI/omp-ui/issues/682)). In a native tab the composer dispatches OMP's native `btw` command and opens the Side questions pane, adding no transcript row; bare `/btw` opens the pane ([#775](https://github.com/LankfordAI/omp-ui/issues/775)). An omp below 18.6.3 (or an unobserved version) dispatches nothing and the pane shows itself unavailable. Terminal tabs keep forwarding the line to OMP's own TUI. |
| `/<file command with side: true>` | Never forwarded as a prompt in a native tab (omp ≥ 18.13.0 runs these as `/btw` only in its TUI). The generated side-commands bridge publishes the live session's side set and renders the line with omp's own `renderFileSlashCommand`. The composer sends the result through native `btw`, opens the Side questions pane, and titles the topic with the typed command ([#955](https://github.com/LankfordAI/omp-ui/issues/955)). |
| `/autoresearch start` | Bare `start` opens the New experiment dialog for the session's project; `start <text>` starts the experiment interview in this session with the text as the rough description ([#567](https://github.com/LankfordAI/omp-ui/issues/567), [ADR-0032](adr/0032-experiments-configured-in-conversation.md)). `/autoresearch lab` opens the Lab, likewise never forwarded. Every other `/autoresearch…` form — bare, a goal, `off`, `clear` — forwards verbatim: it is OMP's own extension command, which dispatches over rpc-ui without a dialog ([ADR-0030](adr/0030-experiments-read-autoresearch-from-two-sources.md)). |
| `/council …` | Native, non-chat tab: the composer queries the session owner's process Council status, not current Settings. Available forwards verbatim; empty refuses with an Open council settings action and relaunch guidance; unavailable, disabled, starting, missing-session, not-live, terminal, and query failures append a failed row and send no prompt ([ADR-0088](adr/0088-council-replaces-code-review.md), [#1155](https://github.com/LankfordAI/omp-ui/issues/1155)). |
| Any other advertised command | Forwards as a `prompt` frame with the command acknowledgement lifecycle below. |
| Unknown `/word` | Forwards as a literal model prompt. No command row appears; OMP starts a real agent turn. |

The composer's slash palette completes in two stages (`lib/slash-completion.ts`). While the command word is being typed it fuzzy-searches the roster, nesting each command's advertised subcommands under it. Once whitespace follows the word, the word is resolved exactly against the roster and only that command's subcommands are offered, fuzzy-matched by name against everything after the word; with no match the palette is not mounted, so `Enter` runs the line verbatim and never rewrites a typed argument into a completion.

A forwarded command appends a command render item in the transcript that starts `running` and settles from the `response` frame: an RPC failure settles it `failed` with OMP's own error text, `agentInvoked: false` settles it `done`, and `agentInvoked: true` settles it `agent` because the resulting agent turn renders on its own. An older runtime that omits the acknowledgement data leaves the item `running` until the matching `prompt_result`, mapped by request id, settles it `done` or `agent`, or the tab's next `agent_start` settles it `agent`. A command sent while the agent is streaming goes out unchanged; OMP rejects it and the item settles `failed`.

`command_output` frames attach to the newest running command item, joined by newlines and capped at 64 KiB with a head-preserving truncation note; with no running command item the text falls back to an info notice. OMP 17.3.8 emits `command_output` for builtin replies over rpc-ui, and the command row renders that text - in the docked transcript and, since the hero treats command rows as ambient, in the fresh-session hero footer as well. Runtimes that emit no reply leave the row settled but textless; omp-ui does not fabricate those replies from adjacent RPC state.

Tool cards project `details.meta.truncation` and `details.meta.limits.columnTruncated`
through the renderer-safe `parseBashToolTruncation` parser in live events and history
([#1065](https://github.com/LankfordAI/omp-ui/issues/1065)). Beside minimizer provenance,
the card shows the omitted side and recorded line/byte magnitude, plus `maxColumn`
and its unit when present. Upstream `direction` names the retained head or tail;
the card labels the opposite, omitted side. Missing or malformed metadata adds
no decoration and needs no version gate. Output notices and their recovery
selectors remain untouched. This tool-result metadata is distinct from the
RPC `BashResult` fields used by shell rows, including RPC's `columnMax` name.

`web_search` cards project `details.failures` through the renderer-safe
`parseWebSearchFailures` parser in live results and history
([#1066](https://github.com/LankfordAI/omp-ui/issues/1066)). Each valid provider
failure adds a rose chip with its label, reason, and optional status, including
204 for an answer without sources. Reasons are flattened and capped at 240
characters defensively. Missing metadata and malformed entries add nothing,
without a version gate. Chips remain visible when output is collapsed. Failures
never change the result verdict: a successful fallback keeps its success check;
an all-failed result keeps its error status and exposes the provider diagnoses.

#### Shell commands in native sessions

A composer draft whose trimmed text starts with `!` is OMP's shell command, not a prompt ([#678](https://github.com/LankfordAI/omp-ui/issues/678)): the composer dispatches the concurrent `{ type: "bash", command }` RPC directly — no model turn, no `@`-resolution, no images — and appends one shell render item at submit. The item settles only from the command's completion response, correlated by id: `cancelled: true` settles it `cancelled` (OMP omits `exitCode` there), otherwise it settles `done` with the output (capped at 64 KiB head-preserving, like slash output) and exit code; a non-zero exit is the command's outcome, not a dispatch failure. An RPC failure or process abandonment settles the row `failed`/`cancelled` respectively; the dispatch is quiet, so a failed command never paints the session-level banner. A stop control on a running row sends `abort_bash`, which cancels every bash running in that process — OMP offers no per-command abort — and each affected row settles from its own response. The output enters the model's context through OMP's own `bashExecution` session entry, and `historyToItems` maps those entries back to shell rows on resume. `cd` inside one command does not persist to the next: the rpc path carries no session-cwd transition. Terminal (PTY) tabs keep the TUI's own `!`/`!!` handling, including its cwd tracking.

#### Ghost completion in native sessions

While the user types a prose word at the end of a native draft, the composer asks OMP to finish it and paints the answer as dim ghost text after the caret ([#715](https://github.com/LankfordAI/omp-ui/issues/715)). The engine is OMP's: `{ type: "predict_word", text, cursor }` answers `data.suffix`, a string or `null`. OMP gates the request server-side to end-of-line prose words and runs it off its serial chain, so it answers while a turn streams; a newer request replaces one still waiting, which answers `null`. A failing prediction daemon answers `success: false` and fails fast for about 30 s. `spelling.autocomplete: off` makes every answer `null`, and an OMP older than 18.4.9 answers `Unknown command:`.

The host pre-gates before asking (`wordGhostCandidate` in `lib/use-word-ghost.ts`): the caret must end the whole draft, not merely its line, and the draft must end in a letter, mark, or apostrophe. The composer projects the suffix as a clipped end-of-draft widget, so it neither enters the Markdown source nor changes wrapping. Inline code and fenced blocks are CodeMirror decorations over that same source; prediction and the automatic `@` picker are suppressed at a caret in formatted code. A shell command draft is never asked about even though OMP's own gate would allow it ([#861](https://github.com/LankfordAI/omp-ui/issues/861)). A slash draft is asked about with its command word elided (`wordGhostLead`), because OMP's gate rejects any *line* whose trimmed text starts with `/` — and `predict_word_feedback` runs the same gate, so feedback carries the elided coordinates too or the engine never learns from an accept inside an argument. While the command word is all there is, the slash palette owns Tab and there is no prose word to ask about. The composer also requires focus, a collapsed selection, a live process, no worktree conversion in flight, and no open slash or `@` palette. A request goes out 100 ms after the last edit, and every draft or caret change bumps a sequence id, so an answer for an older draft is dropped.

`Tab` accepts the ghost plus a provisional space: a typed space is swallowed into it, and any of `-.,;:!?)]}` replaces it, as in OMP's editor. `→` accepts without a space. Typing characters that match the ghost (case-insensitive) projects the remainder at once without asking again. Feedback mirrors OMP's editor: `accepted: true` on `Tab` or `→`; `accepted: false` only when an appended keystroke diverges from the ghost, carrying the pre-keystroke text, cursor, and suggestion; caret moves, deletions, blur, submit, and history recall hide the ghost silently. Feedback (`predict_word_feedback`) is sent fire-and-forget with no id: it rides OMP's serial chain, so a tracked wait queued behind a long `compact` would hit the strict budget and pollute #302's attribution. Its id-less response is dropped by `frame-reduction`.

Support is learned per process, on `TabRuntime`, from behaviour rather than version: the first `Unknown command:` answer switches prediction and feedback off until the process is replaced, and any other failure backs off for 30 s. Neither failure paints the session banner or adds a transcript item. `installedVersion` cannot decide this, since it describes the app's binary rather than the running process, and a remote instance runs its own. Ghost text stays live while the agent runs.

`open_url` extension UI requests, emitted by RPC login and OAuth flows, route to the system browser: the renderer calls `window.open`, main's window-open handler denies the window and passes the URL through `openExternalSafe`, which gates schemes to https, http, and mailto. The request is answered `confirmed: true` and the transcript records an opened-browser marker. A request without a valid URL is cancelled as before.

### Goal mode

A native session can hold an OMP goal: an objective the runtime keeps working
toward across turns, with token accounting and an optional budget. The goal
belongs to OMP. omp-ui stores no goal of its own, meters no tokens, and asks no
model to pretend; it drives omp's native rpc `goal` command (omp 18.4.11+)
([ADR-0046](adr/0046-goal-mode-via-native-rpc-goal-command.md), superseding
ADR-0024's generated bridge). An older omp answers `Unknown command: goal`, and
the command row shows an update hint.

Goal state rides three frames: the `goal` command's response, `get_state.goal`,
and `goal_updated` events (`{ goal, state }`). `goalStateFromFrame` in core
parses all three; a frame that says nothing about goals leaves state alone, and
a malformed one keeps the last good state. Main's `GoalStatusTracker` mirrors
the latest `GoalState` per live tab and clears it on process exit;
`SessionSummary.goal` carries it to late subscribers and rehydrating renderers,
including remote ones (absent when no live process reported, `null` when the
process reports no goal). The renderer patches the same frames into
`RpcTabState.goal`.

Continuation is omp's own loop. Each rpc-ui spawn reads the user's
`goal.continuationModes` with `omp config list --json`; when it contains
`"interactive"`, the spawn passes a `--config` overlay (`omp-ui-goal.yml`)
that adds `"rpc"`, so omp continues the goal in rpc-ui as its TUI would. A user
who removed `"interactive"`, or a failed read, gets no overlay and no automatic
continuation. Terminal tabs get no overlay.

The composer's command family and a HUD chip read the state. The chip shows
status and token use and opens a popover with the objective, usage, elapsed
time, Pause or Resume, and a two-step Drop; each button dispatches the matching
`/goal` line. An unfinished goal blocks entering Plan mode in the renderer and
in the generated plan bridge, which reads omp's native `getGoalModeState`; omp
itself refuses to create or resume a goal in plan mode. Automatic prompts
(advisor reply, stall auto-continue) stand down while a goal owns the session.
A goal omp reports as enabled and active vetoes ordinary idle hibernation,
since that would kill omp's continuation in the child; a paused, budget-limited,
or complete goal applies no veto. Accepted plan handoffs explicitly cancel
remaining source work instead (issue #840), after the planning turn's close-out
window — turn end or bounded grace, whichever comes first (issue #844).

### Vibe mode

A native session can hold OMP's vibe mode: the model becomes a director that
spawns and steers worker sessions with OMP's own `vibe_*` tools. The mode, the
workers, their tiers, and their screens belong to OMP. omp-ui stores no director
of its own and re-implements no worker semantics: a per-lineage generated
extension activates the tools and drives their `execute` implementations, and
publishes what the runtime reports
([ADR-0041](adr/0041-vibe-mode-in-native-sessions-drives-omp-worker-tools.md)).

The channel follows the generated-bridge pattern: `ui.setStatus("omp-ui:vibe", <json>)`
publishes a monotonic `VibeSnapshot` — availability, the mode flag, the worker
roster (state, tier, turn count), and any correlated command result — keyed in
main by the process that answered, carried to late subscribers on
`SessionSummary.vibe`, and polled every 1.5 s while the mode is on because
workers move without a command. A command row settles from the snapshot's
`requestId` correlation, never from a model turn. On resume the bridge replays
OMP's `custom:vibe-session-lifecycle` transcript entries: a saved-on mode
survives a crashed process, workers whose transcripts survived but whose
screens did not are reported `parked`, and an explicitly killed worker stays
killed — omp-ui tombstones the kill rather than resurrecting the row.

Two bridge interlocks keep the single persisted mode slot honest: vibe entry
refuses Plan mode and an unfinished goal, and plan entry refuses an active vibe
mode — each refused in the renderer's toggle *and* in the generated bridges, so
neither the raw RPC path nor a race window slips past. Goal start refuses an
active vibe mode in the renderer only, since omp's rpc goal path ignores vibe
mode. The bridges' entry and exit share one transition chain under
`Symbol.for("omp-ui:mode-transition")`, and every rpc spawn arms them in the
order mcp, vibe, plan; vibe's restore reads omp's native goal state before
re-arming a saved mode. A vibe mode with work in flight vetoes ordinary idle
hibernation beside the goal veto; an idle roster owns no loop and applies none.
This does not veto explicit cancellation after an accepted plan handoff (#840).

### Background jobs

OMP keeps background jobs — async `bash` commands, background `task`
subagents, eval agents — in an in-process async job manager no rpc frame
carries: `get_state` only reports `hasPendingAsyncWork`. A per-lineage
generated bridge ([ADR-0054](adr/0054-background-jobs-ride-a-generated-bridge.md))
is the only surface: `omp-ui-async-jobs.ts` captures the root session through
the `AgentSession.prototype.prompt` hook and, once armed by the hidden
`/omp-ui-async-jobs` command at boot, polls
`getAsyncJobSnapshot`/`inspectAsyncJob` every 1.5 s, publishing a digest-gated,
revisioned `AsyncJobsSnapshot` on `ui.setStatus("omp-ui:async-jobs")`. Detail
fields (command, cwd, pids, exit code, output tail) come from
`inspectAsyncJob`; when the serialized snapshot passes 256 KiB the bridge
degrades by byte rungs — short tails, empty tails, no job widgets, then
`available: false`. Since omp 18.12.3 the v3 snapshot also carries each
running job's live job widget. That is the rendered view `inspectAsyncJob`
returns, reduced to a headline, a stage, and up to four blocks. It also
carries a task subagent's `completionPercent` and `stage`, read from the job
manager's progress entry (issue #954). omp computes those two only in
interactive mode, so rpc-ui sessions report them empty.
Kill rides the same command as `/omp-ui-async-jobs kill <json>` with no
`streamingBehavior`: omp resolves extension commands inside `prompt` before
its streaming check, so a kill works mid-turn. The request carries the
publisher's `processKey` and the target job's `startTime` — omp reuses `bg_N`
ids after eviction — and the outcome returns on the next snapshot's `result`,
correlated by `requestId`. Cancellation takes two routes (issue #1077): a job
the root session owns goes through `cancelAsyncJob`; a subagent-owned job goes
through the job manager's owner-guarded cancel with that row's own owner, which
cancels exactly that job and never its owning task. Degradation is by method
presence: a missing `cancelAsyncJob` clears `canCancel`, and one without the
manager's `cancel` clears the v5 `canCancelNested`, so a nested row renders no
Kill the pane cannot honour; the HUD jobs chip follows `canCancel`; the chip
also shows the freshest widget's figure. Task
jobs already on the Agents roster are excluded from
the badge count (omp's own rule). Named `bash` services are
daemon-supervised and never enter the job manager; they stay outside this
seam (`omp ps`).
Since the v6 snapshot the bridge also tails a detected redirect target (issue
#1154): a bash job whose command redirects everything to a file produces zero
PTY bytes, so omp reports no output while running and a silent-output
placeholder after. The bridge recognizes only a single simple command with
exactly one literal file redirect, probes the target with open-first
`O_NOFOLLOW`, guards it (regular file, no `/proc`//`/sys`, a ±2 s mtime window
around the job's lifetime), and reads at most 4 KiB from EOF; the per-job
`outputFile` names the tailed path so the pane labels the field `output · <path>`
instead of presenting the tail as the job's own stream. POSIX hosts only, and
captured output always wins over the tail. See the ADR's v6 addendum.

### Session spend

`get_session_stats` is context-scoped: omp sums only the live message list,
so compaction drops every earlier assistant message, and background subagents
(async `task`, eval pool agents) never appear on the root at all. A per-lineage
generated bridge ([ADR-0056](adr/0056-session-spend-is-read-from-session-transcripts.md)),
`omp-ui-session-spend.ts`, computes the whole-session total from disk instead.
It captures the root session through the `prompt` hook. The boot arm
(`/omp-ui-session-spend`) starts a 2 s poll (10 s once idle) that tails the
root session file and every `*.jsonl` found recursively under its artifacts dir
(`sessionFile` minus `.jsonl`). Each file keeps a byte offset, an inode, and a
partial-line remainder, so a poll reads only the bytes appended since the last
one. A shrunk or re-inoded file is rescanned. The bridge publishes a
digest-gated, revisioned `SessionSpendSnapshot` (`main`, `subagents`, `total`,
`transcripts`) on `ui.setStatus("omp-ui:session-spend")`.

The counting rule sums `usage` from assistant `message` entries and
`model_usage` entries at or after each file's `session` header timestamp, so
fork copies count once. `toolResult` usage is never counted, because a sync
task's `details.usage` re-reports its own transcript. Advisor transcripts are
excluded; the advisor roster readout owns them. A `.jsonl` with no session header in
its first 4 KiB is ignored. When the root session file changes (`/new`,
`/branch`, resume), the bridge starts a new total.

The Session card's **Session details** page and the compact sheet's Spend row
read the snapshot when it is `available`, and fall back to
`get_session_stats` otherwise. That covers an unpersisted session, the moment
before the arm lands, and a joined remote instance on an older omp-ui. The
bridge runs on whichever host owns the omp process, so remote sessions need no
new IPC. `get_session_stats` still owns Session details' message counts, failed-edit
counts (`editRejections`), and context usage.

### Experiments (autoresearch)

OMP's `/autoresearch` loop owns the whole experiment: the mode, the benchmark
runs, and the record. omp-ui stores no experiment of its own and writes nothing
OMP owns ([ADR-0030](adr/0030-experiments-read-autoresearch-from-two-sources.md),
issue #559); it reads from two sources, because no single seam carries the state.

The autoresearch bridge sits behind the `autoresearchEnabled` flag
(Settings → Experimental, default off). With the flag off the spawn path never
writes `omp-ui-autoresearch.ts` into the lineage dir and never sends the arm
command, so `propose_experiment` is never registered and no snapshot is ever
published. The Lab surfaces sit behind a separate app-global
`experimentsEnabled` flag (also default off): with it off the renderer hides
every Lab and New experiment entry point and `/autoresearch start|lab` fall
through to OMP verbatim. The council subsystem keeps its own `councilEnabled`
flag — no longer an Experimental gate: default on, edited on Settings → Council
— over the bridge package, its overlay, its roster snapshot, and the Project
settings → Council tab ([#739](https://github.com/LankfordAI/omp-ui/issues/739)).

Live mode, goal, and tool activity come from another per-lineage generated
extension. The pure wire contract is
[`autoresearch.ts`](../packages/core/src/autoresearch.ts), which the generated
`omp-ui-autoresearch.ts` interpolates so publisher and parser cannot drift; the
bridge reduces the root session's branch (`sessionManager.getBranch()` walking
OMP's `autoresearch-control` entries) and watches `tool_execution_end`, then
publishes an `AutoresearchSnapshot` on the existing extension-status key
`ui.setStatus("omp-ui:autoresearch", …)`. `AutoresearchStatusTracker` in main
keeps the newest accepted snapshot per tab, keyed on the process that answered,
and `SessionSummary.autoresearch` carries it to late and remote subscribers. A
bridge whose API is missing publishes `available: false` with the reason rather
than a guess.

Run history comes from OMP's per-project autoresearch SQLite databases, read
directly by [`autoresearch-store.ts`](../packages/core/src/autoresearch-store.ts)
with one read-only connection per request and no write path at all — the ADR-0017
discipline, including discovery: omp-ui derives the deterministic path but never
creates a file. The renderer sends `projectCwd` plus an optional `tabId`; main
confines every read through `experiments.ts` and serves the project-proxied
`autoresearch:overview`, `autoresearch:experiment`, and `autoresearch:runLog`
channels, so a remote renderer reads the host that owns the checkout.

The renderer's `lab` slice holds the Lab's view state and the per-project cache,
and the Lab surface is a main-pane view, not a tab and not a session card
page: opening it hides the tab column, and `focusOn` closes it. Its rows link an
experiment to an owned session by effective checkout plus branch, which is also
how a session's HUD chip finds the experiment it is running.

New experiment launches sequence through the ordinary worktree spawn path:
spawn a worktree rpc-ui session on a minted `autoresearch/<slug>/<hash>` branch
(ADR-0018) with the launch recorded as provenance on the registry record, wait
for ready, apply the session's model, dispatch bare `/autoresearch` to arm
OMP's mode, then send one kickoff prompt whose fields are exactly
`init_experiment`'s parameters. A non-git project launches at the project
checkout with OMP's own warning; a jj-only workspace is refused before spawn.

An experiment's fields can also be configured in conversation (#567,
[ADR-0032](adr/0032-experiments-configured-in-conversation.md)). The autoresearch
bridge additionally registers a `propose_experiment` tool with the runtime's
`pi.registerTool`; after an interview in a native session — started by the
dialog's **Configure with the agent** button or by `/autoresearch start <text>`
— the model calls it, and the tool blocks on a `select` whose title carries the
`omp-ui:experiment-proposal:` sentinel plus the JSON spec. `frame-reduction`
intercepts that sentinel like the plan-review one and hands the spec to the
`lab` slice, which opens the New experiment dialog prefilled;
`reconcilePendingDialogs` splits the frame out of the generic queue so a late
joiner hydrates it the same way (#555). To main the select is an ordinary
blocking dialog — awaiting-answer, hibernation, and the stall watchdog need no
new tracker. Launch runs the sequence above unchanged and answers the gate with
`launched:<json>` (branch and spec as launched) only after the spawn resolves,
so a failed spawn leaves the gate pending; closing the dialog answers `revise`.
The proposing agent's `brief` rides the kickoff prompt — it is not an
`init_experiment` parameter and not launch provenance.

Two deliberate absences. There is no hibernation veto — a benchmark runs inside
a turn, so the running-turn probe already covers the work, and OMP replays its
control entries and re-checks the branch on resume — and there is no Plan-mode
interlock, since the loop and the read-only guarantee are OMP's. OMP's own
`autoresearch` `setWidget` frame is answered (OMP blocks on the reply) and
swallowed in native tabs: its content is the snapshot and the Lab.

### Advisor

Advisor enablement and model selection are session state. Core writes a per-lineage `--config` overlay, and a change relaunches a live child with `--resume` because OMP binds the root advisor at process start. A second generated extension treats the root switch as a ceiling on every task descendant before its prompt starts. It also publishes root advisor configuration and context together with session-tree advisor cost and token totals over an existing extension status key. Advisor notes remain structured transcript events. Renderer logic handles the bounded late-review fold and idle-session reply; the transport and server do not interpret advisor content. See [ADR-0005](adr/0005-session-scoped-advisor-via-config-overlay.md), [ADR-0008](adr/0008-advisor-accounting-via-generated-extension.md), [ADR-0009](adr/0009-late-advisor-concerns-folded-into-plan-execution.md), and [ADR-0012](adr/0012-advisor-reply-on-idle-sessions.md).

A dev/test spawn gate ([#371](https://github.com/LankfordAI/omp-ui/issues/371), [#372](https://github.com/LankfordAI/omp-ui/issues/372)) puts the gate on the same contracts: the gate's model and advisor selectors go into the same `--model` argument and `omp-ui-advisor.yml`/`omp-ui-model.yml` overlays, and the renderer displays them as read-only `DEV/TEST` choices in the composer chips and PlanReview's implementation setup whenever `spawnGate` is present in app state. The gate is display-only downstream of spawn resolution: the on/off switch and model pickers keep editing the registry record, which the gate never rewrites — so an ungated relaunch and a running gated instance disagree only in the overlay, which is exactly the point of the seam.

### Council

`/council` and the model-callable `omp-ui_council` tool ride a per-lineage
extension package directory, `omp-ui-council/` in the lineage dir, passed with
`-e <dir>` ([#1049](https://github.com/LankfordAI/omp-ui/issues/1049),
[ADR-0088](adr/0088-council-replaces-code-review.md)). Its `package.json`
declares the bridge entry `omp-ui-council.ts` through `omp.extensions`, and
`agents/omp-ui-council.md` is the dedicated, read-only council agent: omp
discovers `agents/*.md` for explicit `--extension` directory roots, so the
agent loads with the bridge and nowhere else. The subsystem sits behind its
own `councilEnabled` flag (Settings → Council, default on since the subsystem
graduated from Experimental): with the flag off an rpc spawn writes neither
the package nor the overlay nor the snapshot, and Project settings hides the
Council tab (#739). PTY-tab support is explicitly deferred — it needs
`spawnOmp` extensions plumbing plus a proof that the omp TUI surfaces async
task results back to the model — so PTY tabs neither load the bridge nor
take the overlay.

Dedicated Council preparation owns the package, snapshot, and overlay, not the
generic RPC bridges. Main resolves the council once per RPC process launch
(`writeCouncilForSpawn`). `resolveCouncilRoster` takes the project document,
else the global one, else nothing: the council is empty by default, with no
shipped member and no session-model fallback. The launch set is the first
three enabled members that name a model; validation warns about every other
enabled member, and a stored member without a model (migrated legacy data) is
listed but never launched. A document may also carry one trial member
(`trial`). It is validated like a member and does not count against the three.
By default it launches only when at least one member does, in a separate batch
with no say in conclusions; when `trialFullMember` is `true`, validation
promotes it into `members` (up to four launched in the single council batch,
able to launch on its own) and leaves `trial` `null`.

Preparation builds one coherent frozen launch snapshot, including member
instructions, configuration warnings, and the optional trial. The overlay and
bridge derive from that same snapshot. The bridge embeds its ready or
unavailable launch state as inert JSON in the generated extension; it never
reads the roster manifest at runtime. `omp-ui-council-roster.json` remains a
version-2 manifest only for warm-slot content hashing, including instructions,
warnings, and trial; generated TypeScript bytes are intentionally excluded
from that hash. Warm-slot reuse compares launch content, not current bridge
source. Each new process captures its own preparation result; neither later
Settings edits nor another preparation in the lineage changes a running
process's Council state.

The `omp-ui-council.yml` `--config` overlay is pushed after the RPC overlays:
`task.batch: true`, `task.perCallModel: "on"`, and one
`modelRoles."omp-ui-council-N"` chat role per launched member (1–3, or up to 4
when the trial slot is promoted), each the
member's selector verbatim, plus `omp-ui-council-trial` for a launched trial
member (omitted when promoted). An empty council writes no overlay but still gets a ready, empty
snapshot and bridge. omp approves a per-call model only when a chat role in
an operator layer names it, and objects deep-merge across layers, so the
overlay grants exactly the members' models while the user's own roles survive.
The overlay never writes `task.agentModelOverrides`, and the member agent's
name never appears there, so the subagent overlay's `{"task": "*"}` umbrella
(ADR-0031) cannot conflict with the pins. The old review bridge, overlay, and
snapshot files in a reused lineage dir are removed.

Preparation failures are stageful (`resolve`, `overlay`, `snapshot`, or
`extension`) with a diagnostic message. They produce unavailable process
status, no Council grants, and, where package generation succeeds, a
diagnostic-only bridge embedding the failure instead of a roster. Failure to
write that bridge leaves its extension path absent. Council failure is
nonfatal to unrelated session work; it is not misreported as an empty council
or reduced to a generic restart hint. There is no retry, model substitution,
automatic restart, or hot patch. Edits apply on relaunch; an already-running
old bridge needs one relaunch to receive this implementation (#1155).

Project settings → Council edits the project or global document over `council:roster` and
`council:roster:set`; Settings → Council hosts the same editor for the
global document (#1053). Seeding lives in main (`seedCouncilRosterIfUnset`,
#1055): at boot, after the shell-key capture, gated on `councilEnabled`, and
awaited in the settings enable handler before the flag commits. It writes over
those same channels only for a never-authored (null) global document — a
deliberately saved empty roster is never re-seeded; for a local project the
*Pick…* palette reads omp's chat catalog, so no live session is needed.
`council:roster` and `council:roster:set` are proxied to the owning remote
instance: a user-scope write through the proxy edits the owner's global roster,
the same model as `watchdog:roster:set`. `settings:setCouncilEnabled` stays
unproxied, so a joined instance's Council tab follows the local flag.

In a native, non-chat tab, the composer intercepts `/council` before any model
turn and queries `getSessionCouncilStatus(tabId)` over `session:council-status`,
routed to the tab's owning instance. It consults the live process's captured
launch result, never current Settings or a roster disk read. Available status
carries the member count and forwards the command unchanged. Empty status
carries configuration warnings and appends a failed row whose *Open council
settings* action opens Project settings → Council; the user must relaunch
after editing. Unavailable status reports the preparation stage and message.
Disabled, starting, missing-session, not-live, terminal, and status-query
failures also refuse locally: no prompt is sent and no model turn starts.
The bridge independently refuses an embedded empty or unavailable state.
Ordinary PTY and Chat routing stays unchanged. The precise trigger of the
reported user incident has not been established; #1155 addresses the state
coherence and refusal boundaries without claiming a reproduced root cause.

`/council <request>` is ask mode; `/council review [pr <n> | <ref> |
<from>..<to>]` is review mode, and any other text after `review` is an ask.
Review mode requires a git checkout and resolves the target once with async,
cancellable `git`/`gh` probes to concrete commit ids (refusing empty targets;
PR review requires `gh`). The bridge never spawns anything itself: no
extension ctx in omp exposes `callTool`. It composes one `task` batch with one
item per member — name `council-<member>`, agent `omp-ui-council`, the
member's model, and the mode's playbook followed by the member's instructions
and the diff target or request — and hands it to the session model through
`pi.sendMessage` with `deliverAs: "nextTurn", triggerTurn: true`,
inert-fenced. The bridge authorizes only the exact member batch (and its
optional separate trial batch, after the voting call succeeds) at both
`tool_call_final` and `before_subagent_spawn`; direct use of `omp-ui-council`
outside a Council launch is refused with guidance to use `scout`, `reviewer`,
or the default `task` agent. On OMP 19.9.2+, the bridge also observes
`tool_approval_requested` and `tool_approval_resolved` in a 15-minute ledger
keyed by broker `approvalId` and correlates a supplied `tool_call_final.approvalId`
once against an approved matching `(toolCallId, launchId, phase)` tuple (omitted
`approvalId` keeps the prior-grant / older-OMP path). Because
`before_subagent_spawn` does not carry an `approvalId`, active dispatches and
one-use child slots remain keyed by provider `toolCallId`, two overlapping
same-ID dispatches still hit the collision veto, and `tool_result` requires
main/root context plus a matching real `tool_result.input` before releasing
slots or enabling the trial batch (#2036). Existing sessions pick up the updated
bridge on relaunch. The tool result forbids the model from launching members itself;
the launch message opens with an already-running guard so a wave already
underway is awaited rather than re-launched; and the bridge suppresses a
same-intent second launch for 60 s, collapsing duplicate device calls into one
queued message (issue #1285). If the batch call fails, the model reports omp's error verbatim
and never retries without a member or with a different model. A trial member
rides the same launch message as a second one-item batch for a second `task`
call, because omp checks every item before dispatching any and one unavailable
model would fail the whole call. If that second call fails the council carries
on. Members run as
background subagents (their steering, cancellation, and the hibernation veto
are plain subagent behavior, ADR-0045) and results arrive as `async-result`
wake turns, which the session model summarizes per member: agreement,
disagreement, and next steps. The trial member's answer stays out of that
summary and out of every decision. The session model reports it in a separate
"Trial model" section, never waits for it, and labels a point only it raised
as trial-only and not acted on. In review mode its score sits in the last
table row, labelled (trial), and the loop stops on the council members'
findings alone. Members never edit files or post to GitHub. The
ask playbook asks for `POSITION:`, `REASONING:`, `RISKS:`, and `CONFIDENCE:`
lines. The review playbook owns the review contract: one findings format, the
`no findings.` terminator, a `review incomplete:` notice for a blocked review
or drifted PR head, and a final `SCORE: <0-10>/10` line (or `SCORE: none`).
The session model tabulates each member's score per review round, never
inventing one; it may fix findings within the reviewed scope and start a fresh
round, up to three, and puts the table in an open pull request's description
under `## Council review`, never as a comment.

A third intent, the plan review (#1156), is tool-only: the bridge tool's
`plan` argument names a plan artifact matching `COUNCIL_PLAN_PATH_PATTERN`
(`local://<slug>-plan.md` or `.html`, shared verbatim by the renderer's
`isCouncilPlanPath` and the generated bridge) and cannot be combined with
`request`, `review`, or `target`. There is no `/council plan` form, because omp
refuses an extension command mid-stream and the planner is blocked in
`xd://propose`. The plan intent runs no git probe; each member gets
`COUNCIL_PLAN_PLAYBOOK` (severity-ranked findings against the plan file, or
`no findings.`) and the plan path. The launch tells the planner to call the
`wait` tool until every member answers, because omp 18.18.7 plan mode folds no
async result into a turn and adds a plan-mode reminder when a turn ends with
text only. The planner then revises the plan file for the blocker and major
findings it agrees with, plus the user's change notes, and writes the same slug
to `xd://propose` again, revised or not. The renderer offers the action in
`PlanReview` only when `useSessionCouncilMembers` sees the Council switch on,
a ready or running process, the advertised extension `council` command, and
`available` process status. The store's `sendPlanToCouncil` answers the gate
with refine through the same path as refine (acknowledged for HTML, the select
reply for markdown), settles the row as `refined`, and steers
`councilPlanReviewPrompt`. No verdict value, plan record, or channel changed.

### Rewind and the session tree

Rewinding a native session to an earlier prompt rides OMP's existing `branch` RPC: the renderer never rewrites the session file, and the abandoned turns stay in it as another branch. A hover chip on each user row (`packages/desktop/src/renderer/src/components/TranscriptView.tsx`) stages the action; the click is refused while the tab is streaming, because `branch` clears OMP's own prompt queue and a refused click is honest while a queued one is not ([#680](https://github.com/LankfordAI/omp-ui/issues/680)).

omp-ui's transcript render items do not carry OMP entry ids, so a row-to-entry correlation is positional: the k-th visible user row maps to the k-th user-message entry on the leaf path (`lib/session-rewind.ts` walks `get_entries`' entries from `leafId` to the root, honoring a compaction's `firstKeptEntryId` truncation) and is verified by re-deriving the row's text from the entry through the same `userContentFromContent` used at ingest. A mismatch refuses the action rather than rewinding to the wrong entry. The accepted confirmation (`{kind: "rewind"}` on the one-pending-confirmation lifecycle) dispatches `branch` with the entry's id; a `cancelled: true` response (a hook veto) reloads nothing. Edit-and-resend captures the prompt into a per-tab snapshot map (cleared with the tab runtime in `disposeTabRuntime`) and, after the branch lands and history reloads, hands the text and images to the new branch's composer queue — never a silent replace-the-draft path. Because `branch` with the first user entry reparents to a brand-new session id in the same lineage directory, the file watcher adopts the new header id and the quiet `get_state` that follows merges identity belt-and-braces.

Jumping to an arbitrary tree entry — an assistant turn, or a sibling branch left by an earlier rewind — needs `AgentSession.navigateTree(entryId, { summarize })`, which is in-process only: OMP's rpc surface reads the tree (`get_tree`) but has no dispatch case that jumps. Per ADR-0007 that makes this one more per-lineage generated bridge, `tree-extension.ts`, beside the plan, advisor, capabilities, and autoresearch bridges. Its pure wire contract is [`session-tree.ts`](../packages/core/src/session-tree.ts), which the renderer imports directly as a dependency-free subpath ([ADR-0002](adr/0002-transport-agnostic-core.md)) so publisher and parser cannot drift. The bridge reduces the session manager's tree to a `TreeSnapshot` — flattened nodes with a 160-character preview each, the leaf id, and the leaf-to-root `activePath` — and publishes it as JSON on the existing extension-status key `omp-ui:tree` with a monotonic `revision`, republishing on branch and turn-end events; a payload past 256 KiB publishes `available: false` with `payload-too-large` rather than a partial roster, and the parser rejects an over-budget publish outright so the last good snapshot stands. An API the runtime does not expose reads `missing-api`, never an empty tree. Navigation rides the hidden `/omp-ui-tree navigate <id> [summarize]` command; because the prompt acknowledgement proves only that the dispatch was accepted, completion settles from the snapshot's `navigation` field — the same snapshot-correlation discipline as the vibe bridge — with the summarize path polled longer since it can run a model turn. The `SessionTreeViewer` modal (HUD title menu's Session tree item, command palette) renders the snapshot: prompt rows rewind through the entry id directly (`stageRewindEntry`), other rows stage a navigate confirmation naming the discarded-entry count, optionally asking the model to summarize the abandoned turns.

Side questions (`/btw`, [#682](https://github.com/LankfordAI/omp-ui/issues/682), native since [#775](https://github.com/LankfordAI/omp-ui/issues/775)) ride OMP's own rpc-ui commands — `btw { question, recordId? }`, `btw_cancel { recordId? }`, `get_btw_history` (omp ≥ 18.6.3, upstream #14110) — with no per-lineage generated bridge. OMP's `/btw` slash entry is still TUI-only, so the composer intercept keeps driving the command from the renderer; the answer streams as `btw_delta` / `btw_record` frames that frame reduction applies before the transcript reducer, so a side question never becomes a transcript row. OMP writes the history in `btw-history/`, which makes topics started in the TUI and topics asked on the page one history. omp-ui only deletes from it ([#1987](https://github.com/LankfordAI/omp-ui/issues/1987)), because OMP has no delete command: its store re-reads the folder while no side question runs and treats a missing record as deleted. The renderer hides a deleted topic at once and calls the tab-routed `side-question:delete` channel only when the 8-second Undo expires, so quitting during Undo keeps the topic. The host that owns the session then removes the record and title files from every session artifacts dir in the lineage ([`side-question-delete.ts`](../packages/core/src/side-question-delete.ts)). During a run OMP answers `get_btw_history` from memory, so the renderer filters deleted ids out of that reply. Multiplayer guests cannot reach the channel. The renderer builds the pane's `BtwSnapshot` from those frames and commands through the pure reducers in [`side-questions.ts`](../packages/core/src/side-questions.ts), whose strict record grammar validates every record before it can touch a snapshot; `running` → `interrupted` normalisation at store-open stays OMP's loader's job. One question runs at a time (omp enforces the rule; the slice pre-empts it locally for instant feedback), and a session switch simply clears the display state — the next process republishes its own topics. Topic titles for side commands ([#955](https://github.com/LankfordAI/omp-ui/issues/955)) are omp-ui's own, kept in renderer storage, because rpc strips omp's `title`. Records carry per-turn `images`, which omp resends on a follow-up; the pane shows them as thumbnails.

Subagent control (steer/kill, [#684](https://github.com/LankfordAI/omp-ui/issues/684), [#713](https://github.com/LankfordAI/omp-ui/issues/713)) rides omp's native rpc verbs, `steer_subagent { subagentId, message }` and `cancel_subagent { subagentId }` (omp 18.4.9+, [ADR-0045](adr/0045-subagent-control-via-native-rpc-verbs.md), superseding ADR-0040's generated bridge). Both are late-ack `SESSION_COMMANDS`: a steer's response waits for the subagent to accept the message, and a cancel waits for its turn to unwind. The response is the whole result: success, `{ cancelled: false }` for an id omp no longer runs (idempotent, no notice), or omp's own failure sentence (`Subagent not running: <id>`, `Subagent refused the message: …`) shown verbatim under the roster. An `Unknown command:` answer from an older omp shows an update hint, and nothing is retried. `get_subagents` stays the status truth: a cancel's `aborted` `subagent_lifecycle` frame pulses the roster refresh, and a settled kill refreshes once more for a session whose subscription is off. The Agents pane and the SubagentView banner offer steer and kill exactly where omp accepts them — roster status `running` or `pending` — and nothing elsewhere; PTY tabs keep omp's TUI UX. Hibernation refuses to kill a tab whose `get_state` probe reports `hasPendingAsyncWork` — 18.4.2's `get_state` has no `subagentCount`, and a background child is an asyncJobManager job — with a strictly parsed probe where a missing field means "cannot verify" and the tracker rearms instead.

### App feedback host

Session and project lifecycle confirmations and backend error notices render through one feedback host (`AppFeedback`) as DOM `alertdialog` elements on the shared overlay stack — never `window.alert` or `window.confirm`, which blocked the renderer and were undrivable for tests and remote clients ([#373](https://github.com/LankfordAI/omp-ui/issues/373)). The host shows one dialog at a time: the oldest error notice outranks a pending confirmation (the confirmation stays staged), dismissing the last notice restores it, and while an accepted effect is in flight the dialog is locked against dismissal to prevent double dispatch. All dialog state lives in the store (`errorNotices`, `lifecycleConfirmation`); the lifecycle slice re-checks its target on acceptance, so a session or project that changed while the dialog was open resolves safely.

### Updates

omp updates and omp-ui application updates are separate state machines. For the application, core handles release lookup, package detection, and checksum-verified downloads. For omp, core selects the release binary, validates the temporary executable, and replaces the managed copy atomically. Desktop main owns background-check policy, dismissal state, progress events, Electron package staging, installer handoff, and guarded restart or quit. The remote server only transports the same update channels. See [Releases](releases.md) for supported package policy.

### Remote transport

Desktop main owns whether remote access is enabled, its bind address and port, its token, its password hash, and server restart policy. `@omp-ui/server` owns HTTP delivery and authentication, both `/ws` and paired `/ws/frames` upgrades, JSON request routing, and event fan-out. Both sockets accept the minted token or a password-derived session credential; a frame socket additionally needs the key of a live reliable connection. The server has no registry or session implementation beyond `RemoteHost`. Reliable-connection loss reloads and rehydrates the browser; frame-only loss reconnects independently and replays the latest eligible image without interrupting reliable traffic. See [Remote access](remote-access.md) for trust and network constraints.

#### Remote instances

A [remote instance](remote-instances.md) is another omp-ui app this one has joined as a client ([ADR-0028](adr/0028-remote-instances-joined-by-main-process-proxy.md)). Desktop main owns the join end to end: `RemoteInstanceManager` holds one paired transport client per joined instance, signs in once with the password or takes the token from a pasted token link, and persists only the derived credential — encrypted by the OS `KeyCipher` in `remote-instances.json` beside `registry.json`, handled like `provider-keys.json` (`0600`, never read by the diagnostic bundle, refused when no credential store exists). The desktop renderer never sees a credential or a socket; it keeps its single `OmpBackend`.

The join is a handshake, not a bare connection. After the reliable and frame sockets are paired, main asks `instance:identity`; a rejection naming an unknown channel marks the remote *incompatible*, and an `instanceId` equal to this app's own persistent registry `instanceId` marks it *self*. Otherwise main reads the remote's `state:get`, adopts only its `projects` and `modelFavorites`, and publishes them as `BackendState.remoteInstances[i].projects` / `.modelFavorites`. Local `projects` and local `modelFavorites` stay local-only — a remote tab's model palette reads that instance's favorites, never this app's — and the proxy never reads a remote's own `remoteInstances`, so joins are one level deep and an A↔B mutual join cannot recurse.

Routing is by tab id. Every request or notification in `TAB_ROUTED_REQUESTS` / `TAB_ROUTED_NOTIFIES` (from `core/remote-instances.ts`) carries the owning `tabId` first; `routeByTab` wraps `MainBackend.handlers()` so a tab owned by a joined instance is forwarded to it and every other tab runs locally, with `session:spawn` routed by `resumeTabId` only for a resume. Project-scoped calls reach a remote through `remote-instance:request` and `remote-instance:notify`, which forward only channels in `REMOTE_PROXY_CHANNELS` — registry and session lifecycle, branches, worktrees, MCP and capability catalogs, project files — plus one app-scoped entry, `favorites:toggle`, addressed by `instanceId` because a favorite belongs to the instance, not to a session or project. Host-local opens, settings, updates, providers, remote access, diagnostics, and the remote's own remote-instance channels are refused. The renderer builds one thin `OmpBackend` per instance over those two channels for project-scoped actions and keys its project maps by `projectKey(instanceId, path)`. Because a joined app learns ownership from the owner's `state:changed`, an owner publishes every fresh native tab's record before any of that tab's events can escape — before `arm()` replays a warm-adopted child's parked `ready` (issue #907) and before constructing a cold fresh `RpcClient` (issue #1636) — so the socket's in-order delivery lands the projection ahead of `rpc:frame`. As defense-in-depth against older hosts or races across an in-flight snapshot, `RemoteInstanceManager` also provisionally tracks tab ids returned by proxied `session:spawn` until `state:changed` adopts them (or a full `state:get` on reconnect replaces the snapshot).

Model choice follows the owner end to end. The palette's catalog rides the tab-routed rpc path — the live session's own `get_available_models` over `rpc:send` — so a remote tab lists the models its host's session reports; favorites come from that instance's projection; and project model pins (`project:setDefaultModel`, `project:setDefaultAdvisorModel`) plus advisor defaults (`advisor:defaults`) ride the project channels, so they read and write the remote's own registry. A remote tab whose host reports no catalog never opens this app's Providers page — it shows noninteractive guidance naming the instance, because provider credentials are host-local.

Events are filtered the same way. Channels in `REMOTE_TAB_EVENTS`, including terminal output and `browser-pane:frame` / `browser-pane:state`, are mirrored into local sinks unchanged: the transport envelope is removed at receipt, but terminal bytes and JPEG payloads are not re-encoded across either hop. A remote `state:changed` replaces that instance's `projects` and `modelFavorites` and triggers a local broadcast, with a partial or malformed payload keeping the last good projection rather than clearing either; every other remote event — update state, remote-access state, the remote's own notifications — is dropped. One event is converted rather than mirrored (issue #498): the host's `branch:changed` carries `instanceId` null because it is host-scoped, so `RemoteInstanceManager` re-stamps it with the joined instance's id and delivers it to local renderers only — never into the sink set, so a converted event cannot re-enter a socket relay and loop across a mutual join. The viewed-tab hibernation exemption follows the viewer: `tab:viewed` runs locally and is then forwarded to the owning instance, with a `null` sent to the instance the client just left, and `stall:cap` follows its tab.

A dropped reliable socket after a successful join marks the instance *unreachable*, keeps its projects, favorites, and tab ids, and schedules a reconnect with capped backoff (1 s doubling to 30 s). A `401` marks it *sign-in required* and stops retrying. Frame-only loss instead reconnects the companion in place (500 ms doubling to 5 s); it does not cycle the join or interrupt PTY/control traffic. On full rejoin the renderer re-boots each open rpc-ui tab, re-sends `pty:resize` for each terminal tab, and drops tabs whose sessions vanished. `killAll()` stops every remote client before the local server, so quitting disconnects cleanly and leaves the remote's sessions running.

### Session migration and credential carry

Two omp CLIs move state between machines, and omp-ui wraps both without re-implementing either ([#888](https://github.com/LankfordAI/omp-ui/issues/888)). `session pack` / `session unpack` carry one session's transcript (plus its blobs and artifacts) to a different machine; `auth export` / `auth import` carry every stored credential. Both live in `packages/core/src/session-transfer.ts` as pure CLI wrappers with the same rules as `anonymizeSession`: main process only, argv arrays, nothing parsed that omp does not need parsed.

A migration is a three-leg relay coordinated by a renderer store slice (`store/slices/migrate.ts`) over six new channels (`session:pack-start` / `-chunk` / `-abort`, `session:ingest-start` / `-push` / `-finish`, all in `REMOTE_PROXY_CHANNELS`). The source host packs into a 0600 temp file; the renderer pulls base64 chunks (4 MiB) one at a time and pushes each to the target's append-writer before requesting the next, so neither side ever holds the full bundle; the target closes the file, runs `omp session unpack --cwd`, and relocates the placed transcript into a freshly minted ADR-0003 lineage dir ([ADR-0058](adr/0058-migrated-sessions-land-in-minted-lineage-dirs.md)) before registering the row. Live sessions refuse packing — omp itself refuses to pack a transcript another process writes — and an archived source is unarchived first. After the target answers, the source copy is marked via `omp session moved --to`, so resuming the stale original forks instead of silently diverging; that marking is warn-only (a remote source cannot answer it, and the warning says so verbatim). Staged bundles expire through a 10-minute idle sweep on both hosts; `packAbort` releases the source bundle as soon as the last chunk lands. Transcript bytes may ride the renderer because transcript content already is renderer-visible; credential bytes never take this path.

Credential carry uses `auth:carry-to-instance` / `-from-instance` (orchestration, local main only) over `auth:export-bundle` / `auth:import-bundle` (host-local verbs, proxied): the bundle's base64 transits main-to-main through the proxy and never enters a renderer, a log, or a result value the renderer reads ([ADR-0028](adr/0028-remote-instances-joined-by-main-process-proxy.md)). File routes (`auth:save-bundle`, `auth:pick-bundle-file`, `auth:import-file`) run their native dialogs in main; the saved bundle is the user's own plaintext secret copy, and every route passes a mandatory lifecycle confirmation naming exactly what plaintext goes where before anything touches disk. Temp credential files are 0600, zero-filled, then unlinked (`shredFile`).

**Continue on another fleet host** ([#1858](https://github.com/LankfordAI/omp-ui/issues/1858), [ADR-0112](adr/0112-session-handoff-carries-worktree-through-fleet-git-bundle.md)): `SessionHandoff` (`packages/desktop/src/main/session-handoff.ts`) orchestrates in the acting app's main behind local-only `session:handoffPreview` / `session:continueOnHost` and the `session:handoffProgress` event. Host legs are proxied: source `session:handoff-info` / `-stop` / `-git-open` / `-mark-moved`, target `session:handoff-preflight` / `-git-cleanup` / `-finish`, and `session:ingest-abort`. Transcript transfer reuses the #888 pack/ingest channels through the acting main rather than the renderer; git transfer opens a source pull, pushes the bundle to the target sync ref through fleet git-bundle channels, and materializes a worktree with `core/session-handoff-git.ts` (`preflightHandoffWorktree`, `materializeHandoffWorktree`, `cleanupSyncRefs`). Only worktree sessions carry git state; checkout sessions carry transcript/settings only; chats refuse. Source rows gain `movedTo` (refused by `prepareResumeRecord`, skipped by worktree reclaim) and target rows gain `movedFrom`; the renderer follows the moved chain on click and the row menu offers only **Open on &lt;label&gt;**. Host Lite and older hosts refuse at call time.

### Fleet dispatch

A fleet dispatch starts a fresh native owned session on this app or a joined remote instance and gives it a first prompt the owning instance delivers itself ([#899](https://github.com/LankfordAI/omp-ui/issues/899), [ADR-0061](adr/0061-fleet-dispatch-rides-the-spawn-request.md)). The prompt rides `session:spawn` as `NewRpcSpawnRequest.fleet` (new rpc-ui project sessions only — never a terminal session, a chat, a resume, a plan implementation, or an experiment). The owner writes the record with `fleet: { dispatchId, batchId, dispatchedAt, requestedBy }`, stages the prompt as `fleet-prompt.md` in the lineage dir (core's `fleet-host.ts`), and appends `set_session_name` (while unmaterialized) and the `prompt` command `omp-ui-fleet-prompt-<dispatchId>` as the last `initialCommands` entries. A successful response deletes the staged artifact; until then a resume re-sends it, so a crash before the acknowledgement re-delivers and an acknowledged prompt is never sent twice. `SessionManager.spawn` dedupes by `dispatchId` against existing records and in-flight spawns before its first await, and a dispatched spawn is never adopted from the warm pool.

The dispatching side is split into two services in desktop main ([ADR-0107](adr/0107-split-session-scheduling-project-tools-and-fleet-host-management.md)), sharing member-call helpers in `fleet-member-call.ts`: `FleetHostManager` (`packages/desktop/src/main/fleet-host-manager.ts`) owns remote-host inventory (`machines()`, `machine()`, `localMachine()`), `requester()`, remote exec/detach/poll, remote project management, grant raises, provider key rollout, project copy, and remote updates (`updateMachine`, `update`, `updateAll`); `SessionScheduler` (`packages/desktop/src/main/session-scheduler.ts`) sits above `FleetHostManager`, owns child-session lifecycle (`dispatch`, `pending`, `dismissPending`, `statusText`, `send`, `finish`, `stop`, `settle`), and consumes `FleetHostManager`'s `machines()` and `requester()` purely as placement input. `fleet:machines` lists this app first, then each joined remote in store order, each with the `FleetHostReport` it answers on `fleet:hostReport` (4 s bound): CPU count and utilization sampled over 200 ms, total and available memory, live sessions and running turns, per project its repository key, `HEAD` commit, provider readiness, and advisor default, the member's login user and declared project roots ([#904](https://github.com/LankfordAI/omp-ui/issues/904)), and its OS (`os`, probed once per process by core's `detectHostOs`) and package managers (`packageManagers`, from `detectPackageManagers`, cached 60 s; a manager missing from the PATH fleet exec children inherit is listed with its absolute path) ([#905](https://github.com/LankfordAI/omp-ui/issues/905)). An older member omits `os` and `packageManagers`; `FleetHostManager` normalizes both to null through `parseFleetHostOs` and `parseFleetPackageManagers`, which also drop malformed values instead of failing the report. A remote that answers with an unknown channel is *unsupported* — both apps need the version that ships fleet dispatch. Automatic placement uses core's `placementScore` — `weight × cpuCount × (1 − cpu) × (available / total memory)`, the preference weights Prefer 100, Normal 50, Less often 25, Manual only 0 — and scores 0 a report older than 15 s by the scheduler's clock or stamped more than 5 s ahead of it, CPU unknown or at or above 95%, or free memory at or below 5%. Candidates are machines with a project of the reference project's repository key and a ready model provider (a reference with no key can only run on its own machine); `choosePlacement` picks distinct machines best first and the request is refused, naming the eligible count, on a shortfall. Several targets share a `batchId`; each gets its own `dispatchId`, and a worktree target mints its own branch.

Each remote `FleetMachine` also carries `address`, core's `fleetMemberAddress(url)` — the join URL's hostname with IPv6 brackets stripped, null for this computer — and `sshReachable`, from `probeSshPort` (`packages/desktop/src/main/ssh-probe.ts`): a TCP connect to `FLEET_SSH_PORT` (22) bounded at 1.5 s that never rejects, cached 15 s per host in the dispatcher and run concurrently with the host report request; this computer and an unjoined member are never probed and read null, as do an older member's missing `user` and `projectRoots`. `formatFleetMachines` renders them as the member's `ssh:` line, which sessions use to provision a member over their own `ssh` — omp-ui opens no SSH connection and holds no keys. The rung-3 clone and register verbs register through the backend's `addProjectPath` (`FleetServerDeps.addProject`), the same path as `project:add`, so repository-key resolution and the gitdir head watch match a user add ([#906](https://github.com/LankfordAI/omp-ui/issues/906)); a registration failure after a successful clone refuses with `cloned to <dest> but registration failed: …` ([ADR-0064](adr/0064-sessions-provision-members-over-their-own-ssh.md)).

**Remote VS Code open** ([#995](https://github.com/LankfordAI/omp-ui/issues/995), [ADR-0083](adr/0083-remote-checkouts-open-in-local-vs-code-over-the-users-ssh.md)) reuses that row. `FleetHostManager.machine(instanceId)` reads one joined member the way `machines()` does (host report, cached port-22 probe). `RemoteVsCodeOpener` (`packages/desktop/src/main/remote-vscode-open.ts`) answers the host-local `project:remoteVsCodeTarget` and `project:openRemoteVsCode` channels: core's `remoteVsCodeTarget` (`packages/core/src/remote-vscode.ts`) turns the row into ready or a reason (`noVsCode`, `noReport`, `badTarget`, `sshClosed`) after an ssh-safe character check on the join host and the reported user, and an open additionally requires the `remoteVsCodeEnabled` setting, a joined instance, and a path that instance reported as a project, session cwd, or worktree. `vscodeRemoteSshUrl` writes `vscode://vscode-remote/ssh-remote+<authority><path>?windowId=_blank` with the authority in Remote-SSH's own `HostInfo.toAuthorityString` form, and `ProjectOpener.openRemoteUrlInVsCode` hands it to the `vscode:` handler through the same retry path as the local Open in VS Code. The renderer's `useRemoteVsCodeTarget` (`lib/remote-vscode.ts`) asks only while a remote project's quick-open page or a remote session's title menu is open; none of these channels is proxied.

Machine upkeep adds three proxied channels and one local route ([#905](https://github.com/LankfordAI/omp-ui/issues/905), [ADR-0065](adr/0065-machine-upkeep-rides-detached-exec-and-member-sealed-keys.md)). `fleet:execDetach` starts a Detached exec, needs Full control on the member, and answers at once with an `execId`. `fleet:execPoll` waits up to 25 s for it to finish, then answers with its state (`running`, `exited`, `timed-out`, `cancelled`, `revoked`), exit code, and output, or kills it first when `cancel` is set; it runs no ladder check, because only the dispatcher instanceId that started an exec can poll it. On the member, `FleetDetachedExecs` (`packages/desktop/src/main/fleet-detached-exec.ts`) owns the processes: a 30-minute owner cap the caller may only shorten, at most 4 running and 32 finished records kept per member, the last 64 KiB of each stream retained (a running poll shows the last 4 KiB). Both exec lanes launch through `packages/desktop/src/main/fleet-shell.ts` (`resolveFleetCwd`, `launchFleetShell`), so detached and synchronous commands share the fixed shells, the pwsh-to-cmd.exe fallback, and the process-tree kill. Start, refusal, and finish each append one `exec-detached` audit line; polls are not audited. `FleetServer.enforceDetached` runs after every grant change and after the exec switch or ceiling changes, and kills with state `revoked` any running exec whose dispatcher no longer passes the Full-control check; `Backend.killAll` disposes the rest on quit. For keys, the Fleet view calls the local `fleet:rolloutProviderKeys` with env names only. The dispatcher reads each value with `ProviderKeys.rolloutValue` (stored, then environment, then login-shell; never a project `.env`) and sends them main-to-main on the proxied `fleet:providerKeys`, where the member's `FleetServer.providerKeys` checks Full control and stores each through its own `ProviderKeys.setKey`. Audit lines, logs, refusal text, and renderer payloads name env names only, never values. An older member answers all three proxied channels with an unknown channel, which the dispatcher turns into an "update omp-ui there" refusal.

Fleet maintenance is the sibling lane for the member's own versions ([#905](https://github.com/LankfordAI/omp-ui/issues/905), [ADR-0066](adr/0066-fleet-members-update-themselves.md)). The Fleet view and the agent tool call the local `fleet:updateMachine` with `{ machineKey, request }`; it resolves the member and forwards `request` (`{ target: "omp" | "app", action: "check" | "stage" | "apply", version, allowLiveSessions }`) on the proxied `fleet:updateMember`, which needs Full control plus the exec master switch through the same `FleetServer.check()` as exec, and polls the proxied `fleet:updatePoll` by `jobId`. Nothing but the instruction crosses the socket: the member installs on itself through its own verified path — core's `downloadOmp` (which runs `omp --version` on the staged binary and renames atomically into the managed path) or electron-updater staging on the app. On the member, `FleetMaintenance` (`packages/desktop/src/main/fleet-maintenance.ts`) keeps one running job per machine, caps it at `FLEET_MAINTENANCE_TIMEOUT_MS` (10 minutes), retains the 8 most recent finished records for polling, and settles jobs `succeeded`, `failed`, or `revoked` — never cancelled, because each install downloads to a temp file and renames only on success. Polls run no ladder check: like exec polling, only the dispatcher instanceId that started the job may poll it. The existing `FleetServer.enforceDetached()` now revokes both registries with one predicate after every grant, ceiling, or switch change; the running omp install checks the job's `shouldCommit()` immediately before its atomic rename — the temp file is abandoned and the old binary stays in place — while the app path needs no mid-stage guard because staged bytes are inert and apply is a separate gated request. Apply is always deferred: a fleet `apply` never calls `AppUpdater.restart()` — that would kill every PTY and RPC child on the member — it arms `setInstallOnQuit(true)` instead, and refuses while live sessions run unless `allowLiveSessions` says otherwise. Start, refusal, and finish each append one `update` audit line naming target, versions, and job id; polls are not audited. An older member answers both proxied channels with an unknown channel, which the dispatcher turns into the skew refusal (`<name> runs an omp-ui without fleet updates; update omp-ui there`).

A **Fleet terminal** is the interactive lane ([#991](https://github.com/LankfordAI/omp-ui/issues/991), [ADR-0084](adr/0084-fleet-terminal-is-a-leased-pty-above-full-control.md)). The ladder gains a fifth rung, `terminal`, above `full`; opening needs it plus `fleetExecEnabled`. On the dispatcher, `FleetTerminalClient` (`packages/desktop/src/main/fleet-terminal-client.ts`) answers the local `fleet:terminalStart` / `Close` / `Input` / `Resize`, mints the terminal id, and lists open terminals in `BackendState.fleetTerminals` (memory only). It reaches the member through five proxied channels — `fleet:terminalOpen`, `fleet:terminalRenew`, `fleet:terminalEnd`, and the notifies `fleet:terminalWrite` / `fleet:terminalSize` — each carrying the claimed requester. On the member, `FleetServer` checks the rung and `FleetTerminals` (`fleet-terminals.ts`) runs the login shell through core's `spawnShell` in the home directory, acting only on terminals the same requester opened. Its bytes leave as `fleet:memberTerminalData` / `fleet:memberTerminalExit`, which `sendToRenderers` drops for the member's own window. The dispatcher's `RemoteInstanceManager` hands those two names to `FleetTerminalClient`, which converts the ids it opened into the local `fleet:terminalData`. Neither name is in `REMOTE_TAB_EVENTS`, so a mutual join cannot relay them back. The dispatcher renews every 10 s; the member ends a terminal unrenewed for 45 s, any whose dispatcher drops below Terminal (`enforceLadder`, the same re-check that revokes detached execs), and all of them on quit. The renderer keeps each open terminal's `FleetTerminalView` mounted, hidden with `display`, so returning to the Fleet view keeps its scrollback.

Targets are spawned concurrently: locally through `SessionManager.spawn`, remotely through the proxied `session:spawn`. A remote rejection reading *remote connection lost*, or no answer before the caller's deadline, is an *unknown* outcome, never retried: it joins `BackendState.fleetPending` until a session with that `dispatchId` appears in local or remote state or the user dismisses it. A user retry re-sends one explicit target with `retryOf`, reusing both ids, so the owner's dedupe absorbs a spawn that did land. The fleet channels in the proxy allowlists are `fleet:hostReport`, `fleet:sessionSummary`, `fleet:exec`, `fleet:projectManage`, `fleet:projectFiles`, `fleet:grantRung`, `fleet:grantRaise`, `fleet:execDetach`, `fleet:execPoll`, `fleet:providerKeys`, `fleet:updateMember`, and `fleet:updatePoll`; `fleet:machines`, `fleet:dispatch`, `fleet:dismissPending`, `fleet:rolloutProviderKeys`, `fleet:projectCopyPreview`, `fleet:copyProject`, `fleet:updateMachine`, and the placement and agent-dispatch settings are local to the dispatching app. Repository keys come from `resolveRepositoryKey` (the checkout's web remote, `host/owner/repo` lowercased); paths never match machines.

Session scheduling, local project, and remote Fleet host tools are registered through two independent gates in `packages/core/src/session-dispatch.ts` ([ADR-0107](adr/0107-split-session-scheduling-project-tools-and-fleet-host-management.md)), applied at the next spawn or resume like the vault tools; each call runs at omp's `exec` host-tool approval tier and is also checked at call time in `HostBridge` (`isAllowed(tabId)`) and `SessionManager` (`projectRequestEligibility` checks `projectToolAccess`, `grantRaiseEligibility` checks `fleetHostToolsRegistered`). `SESSION_TOOLS` (`HostToolOptions.sessions`) and `PROJECT_TOOLS` (`HostToolOptions.projects`) resolve independently via `resolveHostToolEnabled` + `sessionToolAccess` / `projectToolAccess`: agent-dispatched sessions and swarm workers are withheld (`agent-recursion`); webhooks, MCP, and routines are withheld (`external-sender`); ordinary human sessions (including Chat, whose default `chatHostToolOverrides` enables both) follow their resolved boolean. `FLEET_TOOLS` (`HostToolOptions.fleet`) follow `fleetHostToolsRegistered`: withheld when `sessionAccess !== "granted"` or when 0 remote instances are joined (`!hasRemoteInstances`), otherwise granted for Chats or when `fleetAgentHostTools` (*Let agents manage remote fleet hosts*; absent persisted key seeds from `fleetAgentDispatch`) is on. `omp-ui_session_dispatch` passes a 45 s deadline so its answer lands inside the 60 s host-answer watchdog. Its optional `planMode` (default false) rides `FleetDispatchRequest.planMode` unchanged, so the owner arms Plan mode before it delivers the prompt, exactly as for a user dispatch. Its optional `model` and `thinkingLevel` ([#956](https://github.com/LankfordAI/omp-ui/issues/956)) ride `FleetSpawnSpec`, sent only when requested and only to members whose host report carries `modelFavorites`. When an agent omits `model` ([#1329](https://github.com/LankfordAI/omp-ui/issues/1329)), the dispatching session's active model rides `FleetSpawnSpec.preferredModel` as a soft preference (retried once without `preferredModel` against older remote owners that reject the field). The owner resolves the record's model before anything is minted: an explicit `model` must be in its `omp models` catalog with a reachable endpoint; otherwise a runnable `preferredModel` wins, then for an agent dispatch the first favorite that qualifies, else the project chain; a level must be `auto` or one of the model's efforts. A refusal fails that copy with the owner's reason. The spawn answer's `choice` names what the record started on. With no `machines` and one copy (`count` omitted or 1), `sessionToolDispatchRequest` returns an explicit pick on this computer when this computer is ready, is not Manual only, and holds the project — the given path, or the first checkout carrying the repository key — with a ready model provider ([#943](https://github.com/LankfordAI/omp-ui/issues/943)); otherwise it falls back to automatic placement. The New session dialog's auto runs are unchanged. `omp-ui_session_status` reports each session's state with its `fleet:sessionSummary` once it is not working (5 s bound per summary). A remote-owned session's tools answer from that host's own fleet.

**Fleet results, long-poll status, and session send** ([#957](https://github.com/LankfordAI/omp-ui/issues/957), [#958](https://github.com/LankfordAI/omp-ui/issues/958), [#959](https://github.com/LankfordAI/omp-ui/issues/959), [ADR-0069](adr/0069-fleet-results-wake-the-dispatching-session.md)). Each `started` or `unknown` outcome of an agent dispatch writes a watch into the dispatching session's fleet-wake ledger, `<dirname(registryFile)>/fleet-wake/<parentTabId>.json` in app data (`FleetWakeCoordinator`, `packages/desktop/src/main/fleet-wake.ts`). On every state broadcast main checks each watched child with core's `fleetChildSettled` (`packages/core/src/fleet-wake.ts`); a child's first settle stages one Fleet result carrying its summary, and each new wait on the user stages a Fleet notice, at most 3 per dispatch. Staged messages ride the parent's `initialCommands` on spawn or resume, or reach a live parent once per process, as `/omp-ui-fleet-wake-<wakeId>`; the generated fleet-wake bridge posts them with `sendCustomMessage` (`customType` `omp-ui:fleet-wake`, `display: true`, `followUp` while streaming, `nextTurn` with `triggerTurn` while idle), so delivery starts a turn in the parent. Main removes an entry when it sees that message's `message_end`, or when the bridge reports the branch already holds it; a dormant parent is resumed at most once per 60 s. `omp-ui_session_status` takes `waitMs` (0 to `FLEET_STATUS_WAIT_MAX_MS`, 45 s): while a matched session is working or has not finished its first run, or an outcome is pending, the scheduler waits on broadcasts until one of them settles or starts waiting on the user, which with the 5 s summary race stays inside the 60 s watchdog. `omp-ui_session_send` sends a follow-up (`queue` or `steer`) to a session the caller dispatched over the proxied `fleet:send` (Dispatch rung across instances, audited as `send`); the owner stages it in the child's lineage `fleet-inbox.json` and consumes it on omp's success response, like `fleet-prompt.md`, answering within 15 s for a live child and resuming a dormant one.

**Session finish** ([#978](https://github.com/LankfordAI/omp-ui/issues/978), [#1013](https://github.com/LankfordAI/omp-ui/issues/1013), [#1014](https://github.com/LankfordAI/omp-ui/issues/1014)). `omp-ui_session_finish { dispatchId, landedOn? }` runs the Finish worktree settle path for a dispatched worktree session whose work already landed, and nothing more. `landedOn` (#1013) declares where the work landed when it is not the base branch — a release branch the dispatcher merged into, say; the owner verifies the declaration exactly like the derived destination and never trusts it. It follows `omp-ui_session_send`'s route: `SessionScheduler.finish` pre-checks the requester, the proxied `fleet:finish` channel carries it to the owner, `FleetServer.finish` gates a foreign instance on the Dispatch rung and audits as `finish`, and `SessionManager.fleetFinish` re-checks that the requester started the session — the dispatching agent tab, or the MCP client for `finish_session` (#1166). The owner refuses a session with no worktree, one with a pending operation, a running turn, or a pending human answer, and refuses unless `WorktreeOps.landedFinish` holds. That check requires the destination — the declared `landedOn`, or the branch resolved from the recorded base (`resolveMergeDestination`) when unset — a readable clean checkout and the recorded branch already in the destination (`readMergeBackStatus`), and the checkout's HEAD in the destination (`readWorktreeLanding`), because an agent may have committed on a working branch of its own. When the checkout directory is already gone (`worktreeCheckoutMissing`, #1014) the two checkout-bound reads are skipped and the check runs on project-side facts alone — destination exists, and the recorded branch ref, if it still exists, is an ancestor of it — so an out-of-band `git worktree remove` can never strand the row; the outcome then reports `checkoutKept: "gone"` with no working branches, since the HEAD reflog died with the directory. Then it settles the session (`settleSession`), re-runs the landed check (the process could commit until it died), and calls `releaseWorktree` with `mergedInto: destination`; a dormant tab is demoted without a relaunch. `readWorktreeLanding` reads the worktree's own HEAD reflog for the branches the checkout held. A branch whose own reflog starts strictly after the worktree's first HEAD entry counts as made there and is deleted through `removeWorktreeBranch`'s ancestry rule; an older branch, or a branch with no reflog, is reported as kept (`not-made-here`). The answer names the worktree, the minted branch, and each working branch outcome, or the refusal reason.

**Webhooks** ([#997](https://github.com/LankfordAI/omp-ui/issues/997), [ADR-0075](adr/0075-webhooks-ride-the-remote-access-listener-with-per-webhook-secrets.md)). `startRemoteServer` takes an optional `WebhookIntake`; while its `enabled()` reads the `webhooksEnabled` setting as true, `POST /webhooks/<id>` (a 22-character base64url id) is routed before the remote credential check. The server caps the body at 64 KiB, verifies `X-Hub-Signature-256` or `Authorization: Bearer` against the webhook's secret (`packages/server/src/webhook-auth.ts`), requires UTF-8, and hands the intake only the body and sanitized request facts. `WebhookService` (`packages/desktop/src/main/webhook-service.ts`) owns `WebhookStore` (`webhooks.json`, secrets through `KeyCipher`, `0600`) and `WebhookDeliveryLog` (`webhook-deliveries.json`, 200 rows, `0600`), applies the per-webhook and app-wide hourly limits and the `X-GitHub-Delivery` replay window in memory, answers `202`, then calls `SessionScheduler.dispatch` with one explicit pick, `{ kind: "webhook" }`, and a 45 s deadline; the prompt is core's `webhookPrompt`. Like an agent-dispatched session, a webhook-started one never registers the session scheduling, project, or Fleet host tools. The `webhooks:*` channels are host-local, like `remote:*`, and `webhooks:state` never carries a secret: the plaintext crosses only in the create and rotate replies.

**MCP endpoint** ([#996](https://github.com/LankfordAI/omp-ui/issues/996), [ADR-0080](adr/0080-mcp-endpoint-rides-the-remote-access-listener-with-scoped-client-tokens.md)). `startRemoteServer` also takes an optional `McpIntake`; while its `enabled()` reads the `mcpEndpointEnabled` setting as true, `/mcp` is routed before the remote credential check to `handleMcpRequest` (`packages/server/src/mcp.ts`): stateless MCP streamable HTTP with JSON responses, one JSON-RPC message per POST (initialize, ping, tools/list, tools/call; notifications answer `202`, GET `405`), a 1 MiB body cap, and a same-host `Origin` check. The intake authenticates the `Authorization: Bearer` token and answers each `tools/call`. `McpEndpointService` (`packages/desktop/src/main/mcp-endpoint-service.ts`) owns `McpClientStore` (`mcp-clients.json`, SHA-256 token hashes, `0600`), `McpCallLog` (`mcp-calls.json`, last 200 calls without arguments), and the per-client and app-wide hourly limits. It re-reads the client's scope on every call and answers from `FleetHostManager` (`machines()`, `formatFleetMachines`) and `SessionScheduler`: the fleet session rows (private sessions and chats filtered out), the owner-rendered session summary, `dispatch` with requester `{ kind: "mcp", sourceTabId: <client id> }` (Plan mode by default, optional `model`/`thinkingLevel`), and the per-session verbs `send`, `finish` (kind `mcp`), `stop`, and `settle`. The last three route through `SessionScheduler`'s shared owned-child check to the proxied `fleet:finish`, `fleet:stop`, and `fleet:settle` and the owner's `SessionManager.fleetFinish`/`fleetStop`/`fleetSettle`. `session_status`'s `waitMs` waits on `MainBackend.#nextBroadcast`, the waiter session status uses. Every session verb's owner check is `fleetRequesterOwns`: the recorded requester's kind, instance, and id must all match. `setHostToolsCommand` withholds the session scheduling, project, and Fleet host tools from `mcp`-started sessions. The `mcp-endpoint:*` channels are host-local, never in `REMOTE_PROXY_CHANNELS`.

The same keys drive the Project quick-open's merged row: checkouts sharing a non-null `repositoryKey` merge into one row across this app and every joined instance, whose subline names every machine holding a checkout; a null key never merges ([#903](https://github.com/LankfordAI/omp-ui/issues/903), [ADR-0063](adr/0063-unified-project-view-keys-on-repository-identity.md), [ADR-0067](adr/0067-sidebar-lists-sessions-not-projects.md)). `lib/repository-members.ts` owns that grouping (`checkoutEntries`, `groupByRepository`), and `repositoryMembers(state, instanceId, projectCwd)` answers a session's sibling checkouts for the composer's machine chip. A single-machine launch from the New session dialog deliberately rides the direct spawn path — `launchSession(projectCwd, { instanceId })` onto `SessionManager.spawn` or the proxied `session:spawn` — rather than `fleet:dispatch`, so it carries no `FleetProvenance`: hand-launched sessions never show the HUD's *Dispatched from* chip or join the Dispatches section, and dispatch stays the Fleet face's multi-target or auto fan-out. Sessions remain pinned to their owner instance; the machine is a label on the session row, not a wall.

The machine chip moves an unprompted native session to another member instead of launching a second one ([#936](https://github.com/LankfordAI/omp-ui/issues/936)). It renders only for an rpc-ui, non-chat record with no worktree and `sessionId: null`, and only when the repository has two or more members. `moveUnpromptedSession(tabId, target, draft)` refuses (returns null, nothing spawned) unless those conditions still hold and the target differs from the owner pair, then runs in this order: spawn on the target with `newSession`, carrying `private` and `planMode` from the source record; wait for boot with `pollUntilSettled`, because `bootRpcTab` resets the tab slot and a composer queue written earlier would be wiped; queue the draft onto the new tab's composer queue (`queueComposerText`, `queueComposerAttachment`, `queueComposerDocument`), dropping path-only documents with a warn notice since the path names a file on the source machine; and erase the empty source with `eraseSession` (`session:delete`, proxied for a remote owner) only if a fresh read of its record still has `sessionId: null`, so a source that materialized meanwhile keeps its transcript. Model and advisor are not carried: the target project's defaults apply on the target host. A failed or timed-out spawn leaves the source untouched.

### Routines

Routines ([ADR-0100](adr/0100-routines-scheduled-sessions-with-compiled-tool-policy.md), [#1244](https://github.com/LankfordAI/omp-ui/issues/1244)) are host-local scheduled native sessions, opt-in behind `routinesEnabled` on its own **Settings → Routines** page on desktop (or `omp-ui-lite routines enable` / `OMP_UI_LITE_ROUTINES=1` on Host Lite, [#1368](https://github.com/LankfordAI/omp-ui/issues/1368); off by default on both). On Host Lite, `RoutineService` rides the headless session bundle with a local-only dispatcher (`local-routine-dispatch.ts`), Markdown plan proposals (`planFormatOverride: "md"` + lineage-confined `plan:read`), vaults/artifacts/OS notifications disabled, and an exclusive `lite.lock` + `0600` OS-local control socket for host-local gate and spend mutations (`settings:setRoutinesEnabled` and `settings:setRoutineSpendDefaults` stay off the LAN WebSocket table).

- **Contract and stores (`packages/core/src/routine.ts`, `routine-store.ts`).** `RoutineStore` keeps definitions, notices, and schedule cursors in `routines.json`; `RoutineRunHistory` keeps one audit row per fire in `routine-runs.json`. Both sit beside `registry.json` and are written atomically at mode `0600`. A routine id is 128 random bits in base64url, a name is at most 80 code points, and instructions are at most 20,000 UTF-16 units. Schedules reuse `PromptSchedule` from `scheduled-prompt.ts`, including the `@yearly`/`@monthly`/`@weekly`/`@daily`/`@hourly` macros. The destination is a registered local project only.
- **Catalog (`main/routine-catalog.ts`).** `RoutineCatalogService` lists the tools a project's runs could see: omp's static built-in roster plus `omp-ui_vault_*` when vaults are registered; the live `CapabilitySnapshot.tools` of a running native session in that project; otherwise a one-shot `omp --mode=rpc-ui --no-session` capabilities probe (15 s bound, cached 60 s per project and MCP-config fingerprint). omp mounts MCP tools after its first snapshot, so the probe keeps reading snapshots until every enabled configured MCP server has reported tools; at the bound it answers the latest snapshot and marks missing servers stale. Offline, it answers the last-known tools with a stale-server warning. It never writes omp config.
- **Scheduler (`main/routine-scheduler.ts`).** `RoutineScheduler` waits at most 60 s per step so OS sleep catches up, persists the next fire time before dispatching, folds missed fires into one `late` fire with a notice, and enforces four synchronous admission gates in order (skipping scheduled fires, never queuing): (1) per-routine overlap (`overlap` — `turns.isRunning || awaitingHumanAnswer || postRunning`, or history row still `running` covering spawn-to-`agent_start`), (2) per-Project lane (`project-lane-busy` — keyed on canonical fire-time `projectCwd`, never `worktree.path`), (3) ADR-0101 per-`artifactId` guard (`artifact-busy`), and (4) the non-configurable host concurrency ceiling `ROUTINE_HOST_MAX_CONCURRENT_RUNS = 3` (`host-lane-busy`). A `worktree` run parked on an Approval card releases both its Project lane and its host slot (keeping only per-routine overlap and any bound-artifact guard); a `checkout` run parked on an Approval card releases its host slot while holding its Project lane (protecting `projectCwd` where `scripts.pre` runs). Resuming a parked card never re-gates on scheduler capacity. `RoutinesState` and `RoutinesDiagnostics` publish additive `activeRunTabIds?: string[]` (oldest active turn first) alongside legacy `activeRunTabId`. It dispatches through `SessionScheduler.dispatch` with requester kind `"routine"` and a 45 s deadline. **Run now** does not advance the next fire time and refuses inline with `Another routine is running on this project — try again in a moment` (same Project), `Another routine is already refreshing this artifact — try again in a moment` (same bound artifact), or `Too many routines are running on this host — try again in a moment` (host ceiling).
- **Spawn.** `SessionManager.spawnInner` stamps `OwnedSessionRecord.routine` (the routine id and name plus the fire-time compiled approval map, denied built-ins, and spend caps), pins `approvalMode: "always-ask"`, and forces `private: true`. `writeSessionOverlays` writes `omp-ui-approval.yml` (`always-ask` plus a complete `tools.approval` map of `allow` / `prompt` / `deny`) and `omp-ui-spend.yml` (`session.warnCost` / `maxCost`, omitted when both are 0) on every launch and resume, so human continuations keep the compiled policy. When the policy denies built-in tools, the `routineGuard` bridge (`routine-guard-extension.ts`, hidden command `/omp-ui-routine-guard`) removes them from the roster. `isOutsideSenderKind` treats `routine` like `webhook` and `mcp`: session scheduling, local project, remote Fleet host, device, theme, and issue tools are withheld. `setSessionApprovalMode` refuses a routine run, and `forkSession` clears `routine` so a fork is an ordinary session. The first prompt is the instructions followed by a fixed untrusted-content clause (`routinePrompt`).
- **Lifecycle (`main/routine-lifecycle.ts`).** `RoutineLifecycleManager`, a `FrameObserver`, owns every per-run timer: the 60 s self-Settle grace after a terminal `agent_end` (cancelled by a new turn or an open answer gate, then `settleSession`), the 24 h Approval card deadline (it sends `Deny` on the still-open frame), and the fire-time pinned wall clock (`timeoutMinutes`: `null` = 30 min default, `0` = unlimited, `1..1440` min, #1290; breach calls `settleSession` and records Failed). It also records cost-cap, usage-limit, and error outcomes on the history row. Turning the gate off parks every timer without reaping live runs.
- **Notifications (`main/desktop-notifier.ts`, #1294).** Generic `turnEnded` is suppressed for routine tabs. Each routine carries an opt-in `notifications` struct (`onStart`, `onApproval`, `onComplete`, `onFail`, `agentMessage`, all off by default), pinned onto `RoutineRunPin` at fire time. Banners post immediately via `DesktopNotifier.notifyRoutine`, replace per run, survive 60 s self-Settle, and dismiss on tab view, Approval card close, or app quit; pre-spawn failures focus the routine via host-local `routines:focus`. When `onComplete && agentMessage` is on, the fire-time compiler emits `"omp-ui_notify": "allow"` and `routinePrompt` asks for a completion summary, with a host-authored completion banner fallback if none is sent.
- **Run hooks (`main/routine-scripts.ts`, #1283).** A routine may carry two user- or agent-authored shell commands (#1289); they run outside every tool-policy layer as the host user, but only ever behind a human click — enable, Run now, or Test: the pre hook runs in the destination project checkout inside `dispatchRoutine()` before catalog compilation or spawn (nonzero exit or 60 s timeout refuses the fire as `pre-script`; exit 78 records a neutral `pre-script-skip` and dispatches nothing), and the post hook runs once in the run's pinned working directory from the lifecycle manager, between outcome finalization and arming the settle grace — never rewriting the run outcome, only recording the fixed `postScript` column. Both go through `launchFleetShell` with a provider-key-scrubbed env and the fixed `OMP_UI_ROUTINE_*` variable set; unattended output is discarded, and gate-off or quit kills live hook children. A post hook never holds a host concurrency slot: a `worktree` post hook holds only that routine's overlap latch (the scheduler checks `postRunning(tabId)` before liveness), while a `checkout` post hook also holds its Project lane synchronously from post claim through reap and hook completion (`postRunningCheckoutProjects()`).
- **Retention (`main/routine-retention.ts`).** At boot, after each fire, and on gate re-enable, `RoutineRetention` deletes dormant, gate-free runs whose last activity (`cachedModified ?? launchedAt`) is older than 30 days through `deleteSession(tabId, false)` — an unmerged branch is kept — marks their rows `pruned`, and drops rows fired more than 30 days ago. A reply typed into a run advances its activity and exempts it. Pruning pauses while the gate is off. Deleting a routine clears `routine` on its surviving runs, which become ordinary sidebar sessions.
- **Service and channels (`main/routine-service.ts`).** `RoutineService` owns CRUD, Dry run, Run now, delete-release, and the attended Test script action behind `routines:getState`, `routines:create`, `routines:update`, `routines:remove`, `routines:runNow`, `routines:testScript`, `routines:dryRun`, `routines:toolCatalog`, `routines:state`, and `routines:focus`, plus `settings:setRoutinesEnabled` and `settings:setRoutineSpendDefaults`. Joined remote instances proxy the eight `routines:*` request channels and `models:readChat` via `REMOTE_PROXY_CHANNELS` ([#1306](https://github.com/LankfordAI/omp-ui/issues/1306)), while `settings:setRoutinesEnabled` and `settings:setRoutineSpendDefaults` remain strictly host-local (and absent from Host Lite's LAN WebSocket table); no webhook or MCP endpoint verb reaches them, and the eight `omp-ui_routines_*` host tools answer through the same service handlers (#1311). Mutating and run channels reject with `Routines is disabled in Settings → Routines` while the gate is off. Approval card answers from a joined instance ride the existing tab-routed `rpc:send`.
- **Agent surface (`omp-ui_routines_create` / `omp-ui_routines_update` plus six endpoint tools, ADR-0100 amendments as amended by #1311).** Eight host tools let an ordinary session's agent reach the full Routines surface when the user explicitly asked — create, update, list/get state (`omp-ui_routines_list`), remove, run now (`omp-ui_routines_run_now`), dry run (`omp-ui_routines_dry_run`), tool catalog (`omp-ui_routines_tool_catalog`), and test script (`omp-ui_routines_test_script`) — registered only while `routinesEnabled` is on and never for an outside-sender kind. Each endpoint tool is a thin validated wrapper over the same `RoutineService` handler the renderer channel calls, so every service-side guard (the gate, registered-project checks, run-now's overlap/project-lane/artifact/host-ceiling refusals, test-script caps) applies verbatim. Create builds the stored input through `routineInputFromAgentCreate` (`core/routine.ts`), which forces `enabled: false` and host-stamped review fields while carrying an agent-chosen `workspace`, `deny`, and `artifact`. Update parses with `parseRoutineAgentUpdateArgs` (field-level merge, per leaf; an id-only call is refused) and merges over the stored record through `routinePatchFromAgentUpdate`, which lands `enabled: false` unless the call carries an explicit `enabled` — arming by agent is a per-call explicit act the user asked for — keeps omitted `allow`/`deny` lists verbatim, replaces either list when sent, restates `workspace` alone or with `projectCwd`, and restamps the review when either list changes; `RoutineService.updateFromAgent` reads, merges, and patches in one call so `wasEnabled` describes the state the patch replaced. Both tools may carry `scripts` hooks (per-phase capped and control-char-checked). The tool result carries an `omp-ui://routine/<id>` review link (`routineFocusUri` / `parseRoutineFocusUri`); `Markdown.tsx` renders it as a clickable chat link that dispatches `focusRoutine(id)` in the routines slice, opening the view with that routine selected. The URI is a chat-link-only scheme: reading it answers an explanatory error.
- **Renderer.** `buildSidebarLists` skips any session with `routine != null`; `buildAttentionEntries` keeps a routine run with an unread mark as `ready` after it settles. `ApprovalCard` drops the session-wide choice for routine runs — and offers **Always deny** and **Always allow**, which answer the held prompt immediately and record the tool key in the routine's `toolPolicy.deny` or `toolPolicy.allow` for future fires (#1276, #1328) — and `ApprovalModeControl` hides.
- **Diagnostics.** The optional `routines` section carries counts and flags only (`enabled`, spend defaults, routine and enabled counts, the active run tab, waiting-approval count, recent outcome counts). The manifest records "routines.json (routine instructions and policies) and routine-runs.json are never read".
- **Security invariant.** Routine runs are unattended sessions that read attacker-controlled content. Their boundary is the compiled per-lineage tool policy (#1252) plus the outside-sender tool exclusions (fleet, device, theme, issue tools withheld); the untrusted-content notice in their first prompt is advice to the model, not a boundary. Every Routine run is Private (ADR-0055): nothing a run reads can become memory or a managed skill. routines.json and routine run history are read by neither the diagnostics bundle nor any broadcast; they, their notices, and their audit rows never contain credentials or prompt text beyond the fixed strings this contract defines. Routine management is restricted to the desktop renderer, authenticated remote web clients, joined remote instances ([#1306](https://github.com/LankfordAI/omp-ui/issues/1306)), and ordinary-session `omp-ui_routines_*` tools ([#1311](https://github.com/LankfordAI/omp-ui/issues/1311)) — never a webhook, an MCP client, or a Routine run itself, and toggling `routinesEnabled` or spend defaults always stays host-local.

### Swarm

- **Persistence (`SwarmStore`).** Each swarm persists under `<dirname(registryFile)>/swarms/<swarmId>/` as atomic `meta.json` plus crash-safe NDJSON (`appendJsonlLine`) for `posts.jsonl` and `activity.jsonl`. Historical closed swarms are lazy-loaded on demand, the activity log is bounded (`maxActivityEntries`), and spend updates are debounced before writing.
- **Host tools (`HostToolController`).** `omp-ui_swarm`, `omp-ui_swarm_post`, and `omp-ui_swarm_read` register dynamically per `swarmRole` (`"none" | "coordinator" | "member"`). Long-running operations use `HostCallControl` watchdog rearm and cancellation, and `remove_member` supports a `preserveWorktree` escape hatch when retiring a worker whose branch is not yet landed.
- **Wake extension (`omp-ui:swarm-wake`).** Shares the fleet-wake extension (`FLEET_WAKE_COMMAND_PREFIX`) so mention wakes requeue cleanly across warm-park teardown, with `resumeForSwarm` cleanup on resume.
- **Warm park and lifecycle fences.** Distinguishes intentional warm-park exits (`intent = "park"`) from unexpected `onExit` failures, pauses on non-quota/stall errors, enforces `settleSession` and `switchMode` fences while a swarm is active, and pauses on cold restart with mention replay on resume.
- **Quiescence and wake-cap headroom.** A deterministic quiescence watchdog tracks idle members; wake-cap enforcement supports `extraWakes` headroom and pauses the coordinator cleanly when the cap is reached.
- **Delta spend accounting.** Records `baselineSpendUsd` at swarm start on existing tabs so spend caps measure only swarm-attributable delta against the per-swarm cap or `swarmDefaultSpendCapUsd`.
- **Remote relay.** Streams swarm updates over the loop-safe `remote-swarm:event` channel (replacing `swarm:event` in `REMOTE_TAB_EVENTS`) with reconnect resync. `host-lite` pins `swarmEnabled` to `false` (single desktop host owner per [ADR-0103](adr/0103-swarm-orchestration-over-owned-rpc-sessions.md)).
- **Worktree promotion on coordinator delete.** Tracks `swarmWorkerTabIds`; deleting a coordinator reclaims clean/empty worker worktrees and promotes any unlanded or dirty worker worktrees into top-level Settled sessions.

### Live voice

omp's live-voice surface for omp-ui is the `live_connect` / `live_stop` / `live_mute` verbs plus the `live_phase`, `live_transcript`, and `live_end` frames; core's `live-voice.ts` reduces them into the tab's `LiveSnapshot`, and the renderer's `startLiveVoice` mints a fresh per-connection UUID (`connectionId`) into that snapshot because omp's turn numbers restart at 0 on every connection ([#809](https://github.com/LankfordAI/omp-ui/issues/809)). Since omp 18.14.0 the renderer owns the call's WebRTC peer ([#967](https://github.com/LankfordAI/omp-ui/issues/967), [ADR-0071](adr/0071-live-voice-runs-on-a-renderer-owned-peer.md)): `lib/live-peer.ts` opens the microphone, plays the remote track, meters both RMS levels into `reportLiveLevels` (omp sends no `live_levels` for a caller-owned peer), and opens the `oai-events` data channel; `live_connect` carries its fully gathered SDP offer and returns `sdpAnswer`, and omp keeps the signaling and the sideband that delivers transcripts, delegations, and its own final-message appends. Output audio now reaches the renderer as a WebRTC track but nothing records it yet. A `Voice recording reference` is `v1/<sessionId>/<connectionId>/<role>/<turn>`; `liveAudio:list` / `liveAudio:read` (`packages/desktop/src/main/live-audio.ts`) answer refs against `<lineageDir>/live-audio/` with lexical-plus-realpath confinement and honest `ready` / `unavailable` / `incomplete` states — no capture source exists yet, so every reference answers `unavailable` today and the transcript strip marks each final assistant row accordingly. See [ADR-0049](adr/0049-live-voice-audio-history-beyond-omp-s-exposure.md).

The peer runs in whichever renderer starts the call: the desktop shell, a remote web client, or a joined remote-instance tab ([#968](https://github.com/LankfordAI/omp-ui/issues/968), [ADR-0072](adr/0072-live-voice-runs-on-the-client-that-starts-it.md)). The live verbs ride `rpc:send` to the session host like every other command, so no channel was added; `liveTranscript:*` and `liveAudio:*` are tab-routed so a joined tab's spoken turns land in the owner's lineage dir. `canOpenLivePeer()` (`lib/live-peer.ts`: `RTCPeerConnection` plus `navigator.mediaDevices.getUserMedia`) gates the controls and `startLiveVoice`, which replaces #816's host-local gate; a non-secure `http://<lan-ip>` origin fails it. On `pagehide` the store closes each peer it owns and sends `live_stop`, because omp sees no browser-side peer state and would keep the call open. A plan hand-off carries only the call this renderer owns.

A `connecting` snapshot is the one live wait contractually bounded — a handshake, not user silence — so a `connecting` snapshot older than `LIVE_CONNECT_TIMEOUT_MS` (20 s, under the 30 s RPC command budget) is locally ended with a retryable error, and a `live_stop` whose response never arrives ends the snapshot too, so a stalled call always stays restartable ([#827](https://github.com/LankfordAI/omp-ui/issues/827)).

Tab visibility parks the call instead of muting it ([#811](https://github.com/LankfordAI/omp-ui/issues/811), [ADR-0050](adr/0050-live-voice-park-resume-with-vendored-instructions.md)): an unviewed tab must not listen at all — leaving an armed tab closes its call (the recap folds first; every `live_stop` dispatch closes the renderer's peer first, and omp discards what the call never heard) and returning opens a fresh `live_connect` whose `instructions` carry the base prompt (vendored verbatim from the bundled omp, because a passed string replaces omp's default) plus the voice recap and any pending voice feedback. The realtime model neither speaks from its instructions nor reads them back, so once the peer's data channel reports `session.started` the store also appends the recap on the silent `commentary` channel and then every carried pending answer as omp's own `"Agent Final Message"` frame, which the model speaks unprompted (ADR-0071; `response.create` is refused on a client-delegation call and `session.update` cannot change instructions). `liveArmed` is the intent — set by a successful start, cleared only by an explicit stop or the plan hand-off's carry-over; `liveParked` is the closed-call state the guard's enter path resumes from. Answers a parked or orphan call could never speak are stored from the turn's `agent_end` (the delegation flags in `reduce-agent-event.ts` decide who delivers) and cleared by the resumed call's first final assistant transcript. A stored orphan an open call never heard restarts the call once the call has settled idle (ADR-0070) — never mid-speech. The sidebar row mirrors the runtime's three booleans (`store.liveVoice`) so a closed call still shows its state.

Hold-to-talk ([#965](https://github.com/LankfordAI/omp-ui/issues/965), [#966](https://github.com/LankfordAI/omp-ui/issues/966), [ADR-0070](adr/0070-live-voice-holds-to-talk.md)) replaces work parking and progress reports: the peer's microphone track starts disabled and every start, resume, or reconnect sends `live_mute {muted:true}` right after `live_connect`, so nothing is transmitted until the user holds `R` (focus outside any text field; `use-live-talk-hotkey.ts`) or the capsule's talk button; `setLiveTalking` enables the track and sends `live_mute {muted:false}` to keep omp's phase in step, and a release disables both after `LIVE_TALK_RELEASE_TAIL_MS` (800 ms) so the server hears trailing silence; while that gate is open the peer's speaker gate also pauses local playback, so the call never hears its own answer through the speakers and gets truncated by the server VAD ([#1024](https://github.com/LankfordAI/omp-ui/issues/1024), [ADR-0087](adr/0087-live-voice-speaker-yields-to-the-microphone.md)). Nothing closes the call mid-turn any more, so omp's own `"Agent Final Message"` append reaches the open delegation and the voice speaks the result. Because omp's `muted` phase outranks `speaking`, the capsule shows core's derived `liveDisplayPhase` (output level against `LIVE_OUTPUT_ACTIVE_LEVEL`), and the orphan restart fires on a call that has sat idle for `LIVE_ORPHAN_SETTLE_MS` instead of on `listening`, which never occurs at rest. Reconnects (visibility return, plan review, orphan restart) still ride the single-flight switch in `live-switch.ts`: it dispatches `live_connect` only after the `live_stop` acks, and a module-scoped cancellation generation, bumped by every explicit stop and by `discardTabRuntime` (which also closes the peer), invalidates in-flight dispatches. A peer that fails mid-call closes omp's half with `live_stop`. Known limit: omp exposes no turn-detection control, so a long pause during a hold can still end the user's turn.

Long-turn control ([ADR-0109](adr/0109-live-voice-turn-control.md)) avoids premature server-VAD cutoffs on `quicksilver=v2` (which rejects `turn_detection` updates and `input_audio_buffer.*` events). When Voice input is enabled (`state.voiceInputEnabled`), `setLiveTalking` keeps the WebRTC mic track muted (`track.enabled = false`) and captures phrases locally through `lib/stt-capture.ts` (`PhraseSegmenter` + `backend.transcribeAudio`), streaming previews into `LiveVoiceStrip` and allowing `Escape` to cancel. On release or unlock, normal coding turns submit verbatim via RPC `prompt` (with a silent `channel: "developer"` copy over `oai-events` and renderer-sent `"Agent Final Message"` on `agent_end`, because `session.context.append` never emits `delegation.created`), while active plan-review turns deliver over `oai-events` using `developer` prefix chunks and a trailing `speakable` chunk. `Shift+R` or the capsule's Lock button latches `liveTalkLocked` across `window` `blur`. Without STT configured, the raw WebRTC path remains active and flags `liveTurnSplit` if the server emits `turn.done` / final `live_transcript` (`role: "user"`) while `liveTalking` is still held.

Voice joins the plan gate without owning it ([#818](https://github.com/LankfordAI/omp-ui/issues/818), ADR-0051 amended): a new proposal frame closes the armed call through the same single-flight switch and reopens it; once the peer reports `session.started`, `buildLiveInstructions`'s `contextAppends` hand the call the complete readable plan as commentary appends after the voice recap (the gate rules, a part count, then the text split at 500 bytes, never trimmed), and a requested briefing adds one speakable cue last, after any carried result ([#1001](https://github.com/LankfordAI/omp-ui/issues/1001), [ADR-0073](adr/0073-live-voice-plan-review-rides-context-appends.md)). The plan never rides the reconnect `instructions`, which the model does not read. One automatic spoken briefing fires per gate identity when voice is armed; the runtime marker records the request, not proven speech, so a re-presented gate with a fresh identity still wakes a briefing while the identical gate never repeats one. "Explain this plan" is the explicit briefing; with voice off the action becomes "Start live voice and explain". The closed microphone between holds gates capture only — briefings still speak. Verdicts stay human-only: nothing spoken executes, refines, or defers. On execute the hand-off carries voice to the viewed destination (fresh or worktree session): the source's call is stopped and acknowledged — and any wake that raced the stop closed — before the destination's `live_connect`, so exactly one tab owns a call at any moment (#822).

### Multiplayer

OMP owns Collab hosting entirely; omp-ui only opens rooms, reads them, and closes them, and only for terminal tabs — `/collab` lives in the TUI, and the RPC protocol exposes no collab surface, which the UI shows as an unavailable dialog rather than silence ([#686](https://github.com/LankfordAI/omp-ui/issues/686)). `CollabTracker` (main) polls `omp collab list --json` on a fixed cadence while at least one PTY child is live and matches registry rows to tabs by OS pid, so a foreign host — an `omp` the user started outside omp-ui — is never surfaced: rows only matter when their pid is one of ours. A probe failure or a missing binary holds the last snapshot rather than flashing every tab off. Share and stop are keystroke routes: `/collab`, `/collab view`, or `/collab stop` goes into the tab's PTY — the same channel every other terminal input uses — and success is the registry row appearing or clearing on a later poll, never an assumed round-trip; a share with no row within the settle window rejects with omp's own doubt. Join links come from `omp collab link <pid> [--view] --json`, fetched on demand — the room key lives in the link's URL fragment, so the renderer holds links only while the Multiplayer dialog is open, and the registry's generation counter (omp re-rooms on `/new`, `/resume`, and branch switches) re-fetches them on rotation. Per-tab snapshots broadcast on change only, mirror into the `collab` store slice (absent row is off), and retire with the tab. A terminal tab's chip, the dialog, the palette action, and the first-share privacy gate read that slice and nothing else. See [Multiplayer](collab-sharing.md) for the user-facing trust model.

### Browser pane

Desktop main owns the pane. `BrowserPaneHost` (`packages/desktop/src/main/browser-pane-host.ts`) keeps one offscreen `WebContents` per live rpc-ui tab in the app-wide `persist:browser-pane` partition. Native paint delivery stays stopped, and the page-zoom density model and 30 fps ceiling apply to both capture paths below. The host's device-emulation override is cleared before being set only when it re-asserts params its debugger session last applied or that state is unknown; a size-changing resize sets directly, because Chromium applies new params without the clear (identical re-sends are dropped). The #653 probe matrix found the accelerated-canvas resize loss in the window's own surface resize, not that emulation cycle, so the condition is params bookkeeping; the loss itself is an open upstream bug with no host-side workaround.

A local desktop viewer uses tab capture (#651). Main mints a single-use `webContents.getMediaSourceId(requester)` lease bound to the requesting window, plus a matching single-use permission grant on the pane partition (`createMediaCaptureGrants`, `browser-pane-guard.ts`): Chromium asks the *captured* page's session to approve the capture, and every other permission, including page camera and microphone requests, stays denied. `renderer/src/lib/browser-pane-media.ts` opens the stream with `getUserMedia({chromeMediaSource: "tab"})`, reads it through `MediaStreamTrackProcessor` with a one-frame buffer, draws each `VideoFrame` to the canvas and closes it. No pixels pass through the main process. Each lease names a page generation, which strictly increases when a page is created or destroyed; main sends `media-geometry` on resize and on subscribe/port-ready replay, and `media-ended` on page destruction, so the renderer asks for exactly one new lease per change instead of polling. Chromium captures odd dimensions at the next lower even size and resamples, so after the root metrics override resolves the host pads the compositor surface to even dimensions. The CSS viewport and devicePixelRatio stay unchanged; the renderer crops to the logical pixels. A desktop viewer keeps its page alive but does not start CDP capture.

Remote viewers and joined remote-instance panes keep JPEG. `browser-pane-capture.ts` owns a private flattened CDP session and requests JPEG screencast frames from Chromium, whose encoder runs off the JavaScript main thread. Capture requires a committed document and a JPEG viewer; it uses quality 70 while loading and 85 when settled. Only the newest unpublished encoded event is retained, and every event receives its own CDP ACK, including repeated tokens and discarded frames. A generation fence prevents late attach results or old-document frames from entering a replacement stream. Capture errors appear in the existing pane state, without a native-paint fallback or automatic retry loop.

Main parses JPEG SOF dimensions, trims an even-surface padding column or row by rewriting only the SOF size (`trimJpegToWidthHeight`; no re-encode), assembles the unchanged eight-byte header once, caches the frame, and publishes `browser-pane:frame` to sinks. Remote delivery retains its authenticated paired WebSocket protocol and independent credit. No relay re-encodes JPEGs. Diagnostics report `lastFrameProcessMs` for base64 conversion, JPEG-header inspection and wire assembly, not Chromium's compression time. Hidden desktop panes stop their capture track and retain no active canvas writer; remote-only viewing causes no desktop work.

Each successful paint reconciles frame metadata through the store's equality guard. This restores screenshot attachment readiness after clear-data recreation even when the mounted painter's dimensions have not changed (#655), without storing image bytes or repeatedly publishing unchanged metadata in React state. Screenshot attachments come from the painter: the JPEG painter returns its last frame, and the media painter encodes the canvas at quality 0.85 on demand.

The host applies renderer input from `browser-pane:input` and exposes the page to the agent through the loopback, token-pathed CDP bridge (`browser-pane-bridge.ts`). The generated `omp-ui-browser-pane.ts` extension delivers that endpoint as one hidden message. The private capture session is not an agent client, and its events never reach agent-owned sessions. `browser-pane:pick` is tab-routed for the element hand-back; app-scoped `browser-pane:clear-data` clears only this host's partition. The endpoint lives with the live rpc tab; the page is created on first open or first agent attach, survives a process restart, and is destroyed with hibernate, delete, and a switch to terminal mode. Renderers hold no page handle: they receive frames and JSON state and send JSON input. See [ADR-0029](adr/0029-browser-pane-offscreen-webcontents-and-loopback-cdp-bridge.md).

With a project's `browserClock` on, the bridge passes each forwarded `Page.captureScreenshot` result through `BrowserPaneHost.stampScreenshot`, which stamps the image in the main-owned `clock-stamper.html` page (`ClockStamper`) using the renderer's `lib/clock-stamp.ts`. The renderer uses the same library for the camera and pick hand-backs.

### Device pane

Desktop main owns the pane ([#1006](https://github.com/LankfordAI/omp-ui/issues/1006), [#1009](https://github.com/LankfordAI/omp-ui/issues/1009), [ADR-0086](adr/0086-device-pane-streams-emulator-grpc-and-drives-agent-device-through-a-host-tool.md)). `DevicePaneHost` (`packages/desktop/src/main/device-pane-host.ts`) keeps one entry per live rpc-ui tab and binds at most one Android emulator to it. Serial ownership is exclusive; AVD reservations cover creation and boot, and tab/serial leases cover forwarded agent commands until the actual child work settles. Operation and entry generations fence late results, including work finishing after disposal or rebinding.

The Android SDK is resolved on the owning host by `resolveAndroidSdk` (`packages/core/src/android-sdk.ts`): `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then the OS default root, never `PATH`. Every Android child gets `androidChildEnv`, built on the AppImage-cleaned environment. Inventory groups **Running**, **Stopped**, and **Create**; existing AVDs remain selectable outside the creation catalog. Explicit creation runs the owner's `avdmanager create avd` with an exact native SDK profile, installed image package, and new name. `device-profiles.ts` offers small/medium phones and tablets, Pixel 9/9 Pro XL/Tablet/Fold/9 Pro Fold, and generic 7.6/6.7/8-inch foldables only when the SDK contains the native definition. Legacy fixed-panel names are layout references, not OEM foldables or posture capabilities. There is no donor, implicit creation on Boot, automatic SDK download, or rewrite of an existing AVD. Only a newly created AVD gets `hw.keyboard=yes`, with config readback; native display and hinge definitions stay SDK-owned.

Creation requires complete, stable, owner-installed mobile images with matching package/metadata identities, the host-native ABI (`x86_64` or `arm64-v8a`), and the profile's API floor. Stable `android-N-extM` packages are eligible when extension metadata agrees; an SDK extension is not a platform minor version, and `IsBaseSdk=false` is not by itself a preview marker. API 24/25 use the older vendor-free file layout. Preview, TV, Wear, Automotive, cross-ABI and incomplete images are not fallback choices. The chooser defaults to the highest eligible installed API, proposes an API-specific unused AVD name, and requires image/name confirmation. Missing SDK components, command-line tools, images or native profiles have owner-side reasons and copyable prerequisite commands; nothing installs automatically.

**Boot** starts an existing AVD headless and detached (`-no-window -no-audio -no-boot-anim`), checks host acceleration, discovers its serial, and waits for `sys.boot_completed` before binding. Create and Boot return accepted operations, not readiness; `phase`, `operation`, `screen` and `inputReady` report progress. Physical rotation (0/90/180/270) and native posture are observed controls, never CSS rotation or dimension presets. A setter only schedules work: a 15-second confirmation loop checks physical-model readback and a fresh native screenshot; posture additionally requires independently supported and committed Android guest state, with an observed inactive display allowed when the device really sleeps. Closed/half-open/open/flipped/tent are offered only from actual hardware, native and guest evidence, with unsupported reasons. Guest app orientation policy still applies; forwarded agent-device `orientation` retains guest lock/auto semantics, separate from physical rotation.

`EmulatorGrpcClient` (`packages/desktop/src/main/emulator-grpc.ts`) speaks `EmulatorController` over `node:http2`, using the dependency-free protobuf subset in `packages/core/src/emulator-proto.ts`. The discovery file supplies the endpoint/token, or `adb -s <serial> emu grpc <port>` enables one. One `streamScreenshot` per binding runs only while a view subscribes; it requests RGBA8888 bounded to a 1280-pixel long edge. Newest message wins and at most one image is encoded per 33 ms, R/B-swapped into a reusable host buffer and JPEG-encoded at quality 80 with `nativeImage`. Native observations establish control completion, geometry and readiness independently of encoding or the frame cache: hidden operations may take screenshots but encode no JPEG. Losing the last subscriber stops capture, releases input, clears pending/cache work and timers; resubscription obtains a fresh screenshot when no current cache exists. Disposal closes the host resources, not the detached emulator. `DevicePaneDiagnostics` reports encode/coalescing counts and encode time, not an end-to-end performance benchmark.

Device state/input/frame protocol is **v2**. Each binding has a UUID and each geometry transition a positive u32 revision, including same-size 180-degree changes. The device codec uses a **28-byte** header: u16 width, height and density-times-100, the `0x4450` marker, 16 binding UUID bytes, then the u32 geometry revision (network byte order). Browser framing remains unchanged. The shared JPEG painter takes an injected decoder and checks current identity before decoding and again before drawing; dropped or superseded deliveries still settle their ACK and every decoded bitmap is closed. The existing lossy envelopes retain separate browser/device channel-and-tab pending slots and desktop channel credit; authenticated paired `/ws/frames` retains one unacknowledged image per pair. State/frame reordering, reload and reconnect require a newly painted current identity before input.

Input arrives on `device-pane:input` and leaves over a long-lived `streamInputEvent`. Main maps unit coordinates from the painted image through native screenshot rotation, display identity, folded region/offsets and native input extents; capture and input extents can differ, including Pixel Fold cover aliases. Neither `wm size` nor width/height swapping defines input geometry. Unknown geometry or an inactive guest/native screen disables input immediately. Every touch, key, button and text carries binding/revision identity; per-write guards recheck generation, geometry, sender, subscription and lease after asynchronous clipboard work and before queued gRPC writes. Transitions release original pointer coordinates/display and held keys, cancel wheel work, and invalidate the old frame before admitting new input. Printable ASCII uses keyboard text; other commits use clipboard paste. Touch-only wheel input becomes a finite host-owned, distance/time-bounded swipe, not a guessed native wheel event or unbounded fling. Native wheel is used only with positive runtime evidence for the emulator controller's own axes and matching display geometry.

`omp-ui_device { args }` reaches the same owner through `HostBridge`. `planDeviceCommand` (`packages/core/src/device-tool.ts`) handles `targets`, `profiles`, `create`, `state`, `use`, physical `rotate` and `posture` through the host's real inventory/actions; Create returns a running operation and callers poll State. Other allowlisted verbs run the bundled `agent-device` under `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, fixed `--platform android --serial <serial> --session <session>`, a bound-serial allowlist and a 50-second child bound. Agent-supplied selectors are refused. Forwarded commands hold leases that refuse competing UI binding/control changes, release user input, and fence late completion; a bare screenshot returns an inline image. Commands open the pane and show acting state; nothing closes it automatically. **Agents can use devices** remains off by default, takes effect at spawn/resume and excludes webhook- or MCP-requested sessions.

Browser and device panes share one slot beside the native transcript; opening one closes the other. Device layout is `placement` (`split`, `column`, `sheet`), not physical `posture`; the browser API keeps its existing `posture` name. Every `device-pane:*` request is tab-routed to the owning instance, and state/frames mirror back: remote viewers use the owner's SDK and controls, never viewer-local Android tools. Closing the pane keeps its binding and emulator; **Disconnect** releases the binding but leaves the emulator alive. Confirmed **Power off** targets the captured current binding only (`setVmState(SHUTDOWN)`, then `adb emu kill` if needed); stale confirmations are refused. Hibernate, terminal-mode switch and quit dispose host resources and remember the serial for a later ensure; delete forgets it. Renderers receive only frames/JSON state and send JSON input, never gRPC endpoints, tokens or serial-to-port mappings.

### Knowledge vault

The Vault registry is one registry setting, `vaultRegistry` (`{ vaults, defaultWriteVault }`), parsed by `parseVaultRegistry` (`packages/core/src/vault-registry.ts`), which drops malformed and duplicate rows and repairs the default instead of throwing. A row is keyed by its folder basename and stores no Obsidian id: main looks the 16-hex id up in Obsidian's own `obsidian.json` by realpath when it needs one, and detection reads that file's `cli` key without ever running the Obsidian binary. The `vault:*` channels (`vault:detect`, `vault:add`, `vault:import`, `vault:remove`, `vault:setDefault`, `vault:setHomeFolder`, `vault:setWritesOutsideHome`, `vault:open`) run on the owning desktop; a web client of that desktop reaches them through the remote server, and none of them is in a remote-instance proxy set, so a joined app refuses them. Every root passes `validateVaultRoot` (`knowledge-vault.ts`) when it is added and again whenever it is used: it refuses the home directory, the filesystem root, omp-ui's data folder, and omp's agent, sessions and archive roots, while a missing `.obsidian/` only warns. `vault:open` takes a registry name and a vault-relative note path, confines the note under the validated root, builds the `obsidian://open` URI in main (`?vault=<id>&file=` when Obsidian lists the vault, `?path=` otherwise), and hands it to `openExternal`, which on Linux spawns `xdg-open` detached. No URI part comes from page or agent content; `openExternalSafe` and `isSafeHref` still drop `obsidian:` links found in content.

The F2 host-tool slice (#765) puts vault dispatch in main and revalidates the registered root on every call. Reads exclude dot entries; append, edit, and link stay inside the Home folder unless the row's outside-home toggle widens them, while create always stays inside it. Create writes a byte-zero provenance stamp and appends the project note's link to its Index note; project-less notes omit the project key and get no Index entry. Exact vault-name/path read tokens gate edit and link, with a current-byte hash check at commit. Search and list output is capped at 24,000 characters, resulting notes at 2 MiB, and writes at 25 per tab per `turn_start`; pinned secret shapes are checked before the byte cap and disk mutation. Each write or refused write emits one body-free log line. Plan mode does not gate vault writes. Edits and links return numbered line diffs through the existing transcript consumer. Both PTY and rpc-ui spawns write an overlay disabling omp's reserved `vault://` protocol; overlay failures retain the existing warn-and-continue policy, so only a successfully written overlay pins it off.

The F3 slice (#766) stores a project's Knowledge home as `ProjectRecord.knowledgeHome` (null when unset) through `project:setKnowledgeHome`. The Knowledge tab lists a joined instance's vaults through the names-only `vault:names`, and both channels are in the remote-instance proxy sets. On every rpc-ui spawn with a vault registered, `resolveKnowledgeHome` (`packages/core/src/knowledge-home.ts`) resolves once. A set home becomes docs, a broken pin, or `home.vault ?? defaultWriteVault`. An unset home routes offline: repo docs when the project root is not a git repo, has no remote, or its origin (or sole remote) owner is a login in the GitHub CLI's `hosts.yml`; the vault otherwise. Each git call has a 5 s timeout, with no network and no `gh` subprocess. A vault or both result arms the generated `omp-ui-knowledge-vault.ts` extension through `initialCommands`. On the browser pane's delivery shape, it sends one hidden `omp-ui:knowledge-vault` custom message to the root session and re-queues it after a compaction, branch, or session switch. Docs, broken, and vault-less outcomes carry no write part, and no sentence of the message mentions plan mode.

Vault notes are filed under a per-project folder that `resolveVaultProject` (`packages/core/src/knowledge-home.ts`, #787, #794) works out once per rpc launch beside the Knowledge-home resolve. When the git remote (`origin`, else the only remote) has a web face, the folder is the remote's web path nested as `Owner/Repo` in its original case, and GitLab subgroups nest one folder deeper per group. The lowercased path is the project's Project key. No remote, no web face, or an unresolvable remote yields the plain slug folder and no key, which files notes exactly as before. For a keyed project `omp-ui_vault_create` first looks for an omp-ui-stamped Index note anywhere under the Home folder whose frontmatter carries that `project-key`, and uses its folder if one exists. So a folder the user moved, or one whose casing differs on another machine, keeps receiving the project's notes. If the computed folder's Index belongs to a different key, the create is refused. Each keyed create then adopts older folders after its other checks pass. It always adopts the #787 `slug-owner` folder, and adopts the plain slug folder only on first claim, when no Index with the key exists yet. Only notes stamped `omp-ui: true` directly in those folders move. Notes the user wrote, name collisions, and notes linked by path from outside the Home folder (when writes outside it are off) stay put and are listed in the tool result. Full-path wikilinks to moved notes are rewritten, the old Index's link lines merge into the new Index, and emptied legacy folders are removed. An older Index without the key gets `project-key` added.

The F5 slice (#768) adds two read-only day resources to the `omp-ui://` scheme, rendered by `packages/core/src/sessions-resource.ts` from owned-session records. `omp-ui://sessions[?day=YYYY-MM-DD]` lists the sessions whose `cachedModified` falls on that host-local day (today by default), one row per lineage, grouped by project with the newest activity first, and capped at 24,000 characters at a row boundary. `omp-ui://sessions/<id>/summary` answers that row plus the session's last completed assistant text, cut at 2,000 characters. The text comes from the active transcript's 1 MiB tail (the whole file only when the tail holds none) or from an archived `.jsonl.gz` decompressed in memory. Nothing is written, and no user-message text crosses. HostBridge reads only the `day` query key, and a malformed day or an unknown session id answers a fixed error. Whenever a vault is registered, the spawn message gains a Day write-up part, so a docs-routed or broken-pin home sends that part alone.

The F4 renderer slice (#767) derives its surfaces from the transcript alone. `reduceEvent` and `historyToItems` pass each tool result's `details` through `parseVaultDetails` into `ToolItem.vault`; `TranscriptRow` renders the four write tools as `VaultToolCard`; and `touchedVaultNotes` (`lib/vault-notes.ts`) folds the main transcript's settled writes into the Session pane's "Vault notes". No channel or event carries notes touched, so a joined app or browser client lists what its transcript shows, and subagent buffers are never read. See [ADR-0048](adr/0048-knowledge-vault-host-tools-and-home-folder-boundary.md).

### Memory

OMP exposes no memory command over rpc-ui. Core therefore reads mnemopi SQLite banks directly with `node:sqlite`, one read-only connection per request, and writes none. There is a single memory channel, `memory:overview`. The renderer sends `projectCwd`, never a database path; main resolves and confines both banks itself. Reads coexist with OMP's WAL writer. omp-ui discovers existing project banks and does not derive or create their hashed names. The settings surface reports configured banks but does not claim to show the exact memories OMP injected into a running session. See [ADR-0017](adr/0017-memory-pane-reads-mnemopi-sqlite-directly.md).

### Session history reads

Core reads omp's `~/.omp/agent/history.db` directly with `node:sqlite` (`packages/core/src/history-store.ts`), one read-only connection per call, closed in `finally`, writing nothing — the same discipline as the Memory, autoresearch, and stats stores, and the renderer never sends a database path. omp 18.16 is where concurrent reads of agent.db and history.db became safe upstream (the OFD-lock fix, upstream issue #15586 / PR #17833); regardless of that hardening, omp-ui MUST stay read-only and short-lived on omp-owned databases forever. history.db carries session titles with no tombstones: rows for deleted sessions linger until `omp gc`, so omp-ui uses them only as a gap-fill title source behind the session-file/cached title chain ([#1034](https://github.com/LankfordAI/omp-ui/issues/1034)), never as a liveness signal.

## ACP is deliberately unwrapped

omp already provides an Agent Client Protocol server over stdio:

```bash
omp acp
```

The command speaks newline-delimited JSON-RPC. omp-ui does not wrap it, proxy it through `OmpBackend`, or present itself as an ACP client. ACP clients should invoke omp's capability directly. If omp-ui later owns an ACP spawn, the same pinned lineage and registry rules will apply; an external ACP client's sessions remain outside omp-ui ownership. See [Phase 3: ACP](phase-3-acp.md) for the verified capability and interoperation notes.

## Architecture decision records

Each current record is indexed once below. Superseding records remain linked because they explain why the present implementation has its shape.

| Record | Decision |
|---|---|
| [Electron over Tauri](adr/0001-electron-over-tauri.md) | Use Electron's consistent Chromium and xterm.js behavior across platforms instead of system webviews. |
| [Transport-agnostic core (`packages/core` + `OmpBackend`)](adr/0002-transport-agnostic-core.md) | Keep OMP-facing Node logic free of Electron and expose one typed backend interface over IPC or WebSocket. |
| [Per-lineage pinned session dirs inside OMP's default sessions root](adr/0003-per-lineage-session-dirs.md) | Give every owned lineage a direct-child `--session-dir` so ownership is structural and OMP garbage collection keeps its data reachable. |
| [Design tokens and UI primitives](adr/0004-design-tokens-and-primitives.md) | Build renderer views from semantic theme tokens and shared primitives, reserving the signal accent for liveness and success. |
| [Session-scoped advisor, driven by a per-lineage `--config` overlay](adr/0005-session-scoped-advisor-via-config-overlay.md) | Store advisor state per session, apply it through a lineage config overlay, and relaunch live sessions when it changes. |
| [Pasted images: inline bytes for rpc-ui, a scratch file for the PTY](adr/0006-image-paste-in-both-modes.md) | Send rpc-ui images as inline base64, but hand terminal mode a bracketed-paste path to a bounded scratch file. |
| [Plan mode, driven by a per-lineage generated extension](adr/0007-plan-mode-via-generated-extension.md) | Drive rpc-ui plan state and review through a generated lineage extension and OMP's existing extension UI frames. |
| [Advisor accounting, delivered by a second generated extension](adr/0008-advisor-accounting-via-generated-extension.md) | Publish reduced OMP advisor usage from a generated extension instead of parsing text or recalculating usage in the client. |
| [Late advisor concerns are folded into plan execution](adr/0009-late-advisor-concerns-folded-into-plan-execution.md) | On execute, wait for the drafting turn's bounded late advisor review and fold new concerns into every implementation context. |
| [Provider credentials are omp-ui's problem, and they ride `process.env`](adr/0010-provider-credentials-supplied-to-every-spawn.md) | Resolve provider keys once in main, store user-entered values with OS encryption, and supply them to every OMP child through `process.env`. |
| [AppImage as the sole first-party Linux artifact, via a staged bridge](adr/0011-appimage-only-linux-distribution.md) | Ship AppImage as the sole supported first-party Linux artifact with a per-user install and in-place update path. |
| [An advisor review that lands on an idle session is answered by a reply](adr/0012-advisor-reply-on-idle-sessions.md) | Batch late findings into a bounded automatic follow-up in the same idle rpc-ui session. |
| [Plan mode is the read-only mode, with the plan gate on demand](adr/0013-plan-mode-as-read-only-with-on-demand-gate.md) | Enforce read-only exploration in Plan mode and open a review gate only when the user asked for a plan and the agent proposed one. |
| [HTML plans are authored directly, as the one and only plan file](adr/0014-html-plans-authored-directly.md) | Treat the self-contained HTML artifact as the sole plan file when HTML plan format is selected. |
| [Unsigned per-user NSIS for the Windows x64 preview](adr/0015-unsigned-windows-nsis-preview.md) | Distribute the Windows x64 preview as an unsigned per-user NSIS installer until publicly trusted signing is available. |
| [Plan implementation always begins in Build mode](adr/0016-plan-implementation-always-begins-in-build.md) | Start every approved-plan implementation in Build mode regardless of the default mode for ordinary new sessions. |
| [The Memory pane reads mnemopi's SQLite directly](adr/0017-memory-pane-reads-mnemopi-sqlite-directly.md) | Read mnemopi banks directly from main with confined, read-only SQLite because OMP exposes no runtime memory command. |
| [Worktree checkouts live in app data](adr/0018-worktree-checkouts-in-app-data.md) | Put worktree-session checkouts under app data and remove the checkout, but not its branch or commits, when deleting the session. |
| [Stall auto-continue after stalled turns](adr/0019-stall-auto-continue-after-stalled-turns.md) | When a turn dies to a stream stall, post the diagnostic at the turn-end and dispatch a bounded continue prompt into the same idle rpc-ui session. |
| [Plan-handoff descendants are deleted with their source](adr/0021-cascade-delete-of-plan-handoff-descendants.md) | Deleting a session erases its complete plan-handoff descendant closure; a session without descendants is deleted alone. |
| [Prepared plan documents are verified in the renderer before presentation](adr/0022-prepared-plan-verification-in-the-renderer.md) | Verify a prepared HTML plan structurally and with a script-less layout probe; amended (#312 follow-up): main owns the submission gate for every client ahead of review, and the renderer check stays as each surface's final local verification. |
| [Goal mode, driven by the same generated-extension discipline](adr/0024-goal-mode-in-native-sessions.md) | Run the `/goal` family in native sessions against OMP's own goal runtime, published as a monotonic snapshot instead of forwarded prose — superseded by [ADR-0046](adr/0046-goal-mode-via-native-rpc-goal-command.md): omp's native rpc `goal` command replaces the bridge. |
| [Glass chrome via backdrop-filter](adr/0026-glass-chrome-via-backdrop-filter.md) | Make chrome planes translucent over an achromatic backdrop wash with backdrop-filter, keeping the reading plane and terminals opaque. |
| [The web-search provider list is discovered from omp](adr/0027-web-search-provider-list-discovered-from-omp.md) | Probe the installed binary for its provider ids instead of transcribing a catalog, and degrade to configured ids only when discovery fails — superseded by [ADR-0035](adr/0035-web-search-provider-list-read-from-omp-model-catalog.md): the enumeration source is now the model catalog. |
| [Remote instances are joined by the main process, not the renderer](adr/0028-remote-instances-joined-by-main-process-proxy.md) | Let desktop main dial each joined omp-ui app, hold its credential, merge its projects into backend state, and route tab-scoped traffic by tab id, so the renderer keeps one backend and every client sees the same joined instances. |
| [The browser pane is an offscreen WebContents streamed to renderers and bridged to the agent over loopback CDP](adr/0029-browser-pane-offscreen-webcontents-and-loopback-cdp-bridge.md) | Render the shared page offscreen in desktop main, stream JPEG frames on a lossy event to every view, take input back as JSON, and hand the agent a host-local, token-pathed CDP endpoint through a generated extension — never a WebContentsView, never omp's Chromium, never `--remote-debugging-port`. |
| [Experiments read autoresearch from two sources](adr/0030-experiments-read-autoresearch-from-two-sources.md) | Take live autoresearch state from a generated bridge over the existing `setStatus` frame and run history from OMP's own SQLite databases, read-only per request, since no rpc command, no extension-importable storage, and no wire-visible control entry can carry either alone. |
| [Subagent model selection via omp's config layers](adr/0031-subagent-model-selection-via-config-layers.md) | Edit `task.agentModelOverrides` at Global, Project, and a live per-lineage overlay scope, with a roster-expanded `"*"` umbrella at Session scope so subagents default to the session's own model. |
| [Experiments configured in conversation](adr/0032-experiments-configured-in-conversation.md) | Let the main model propose an experiment through a bridge-registered `propose_experiment` sentinel select the New experiment dialog answers — no one-shot drafting, no loop in the interview session, no main-process gate tracker. |
| [Proposed plans outlive their process; the review gate does not](adr/0033-proposed-plans-outlive-their-process.md) | Persist each proposal and its verdict on the owned session record, derive an interrupted plan from a pending record with no live gate, and re-raise a real review through the plan extension's review verb — never a gate-less execute, never a re-propose turn. |
| [The web-search provider list is read from omp's model catalog](adr/0035-web-search-provider-list-read-from-omp-model-catalog.md) | Enumerate web-search providers from `omp models --kind search --json` under a pristine environment — designed JSON, offline, credential-free — keeping ADR-0027's closed-list contract and synthetic-reason degradation. |
| [Generated bridges read omp settings through its config registry](adr/0036-generated-bridges-read-omp-settings-through-its-config-registry.md) | Read the effective value with a literal dynamic import of omp's config registry and `lookup(id).get(session.settings)` — layered, live, read-only — because 18.3.2's `Settings` has no string-key `get` and every alternative either writes or guesses. |
| [Goal mode via omp's native rpc goal command](adr/0046-goal-mode-via-native-rpc-goal-command.md) | Drive goals through omp's rpc `goal` command, `get_state.goal`, and `goal_updated` (omp 18.4.11+, no fallback); budgets at creation only; continuation is omp's own, armed by a per-spawn `goal.continuationModes` overlay that follows the user's `"interactive"` setting; the HUD chip opens pause/resume/drop controls. |
| [Code review as a batch of background subagents](adr/0047-code-review-roster-via-background-subagents.md) | `/code-review` composes one `task` batch from the app-state reviewer roster (issue #738 amended storage: per-project/global registry documents, one-time `REVIEW.yml` import) and hands it to the model via `pi.sendMessage` (`triggerTurn`) — no extension can spawn; reviewers are `task` items with per-item model pins, results return as `async-result` wakes; rpc-only, guarded by an idempotent `async`/`task.batch` overlay — superseded by [ADR-0088](adr/0088-council-replaces-code-review.md). |
| [Knowledge vault host tools and the Home folder boundary](adr/0048-knowledge-vault-host-tools-and-home-folder-boundary.md) | Ten essential vault host tools answered in main write, rename, delete and merge stamped, indexed notes inside a vault's Home folder; exact-path read tokens gate every mutation, plan mode does not, and omp's reserved vault:// protocol is pinned off. |
| [Live voice audio history beyond omp's exposure](adr/0049-live-voice-audio-history-beyond-omp-s-exposure.md) | Recordings are addressed by `v1/<sessionId>/<connectionId>/<role>/<turn>` refs into omp-ui-owned per-lineage storage; omp ≤ 18.8.6 exposes no output audio anywhere, so every reference honestly answers `unavailable` until a future omp supplies bytes. |
| [Live voice parks with vendored instructions](adr/0050-live-voice-park-resume-with-vendored-instructions.md) | Leaving a tab closes its live call (armed intent kept, recap folded, answers stored) and returning reopens with `live_start` instructions; omp's `instructions` field replaces its default prompt wholesale, so omp-ui vendors the 18.8.6 base verbatim and appends recap/pending sections. |
| [Park the live call while the agent works](adr/0051-park-the-live-call-while-the-agent-works.md) | A delegated backend turn closes the viewed tab's live call on the first quiet output frame after a loud one (edge-triggered `live_levels`, no mid-turn `listening`), and `agent_end` wakes it with the answer as pending voice feedback; stop-ack-before-start wire order and a module-scoped cancellation generation keep close/reopen safe. Superseded by ADR-0070. |
| [Live progress reports reuse the park's switch](adr/0053-live-progress-reports-reuse-the-park-s-switch.md) | An opt-in cadence wakes a work-parked call every N minutes to speak one `<progress-report>` sentence carried in `live_start` instructions, then re-parks; the marked wake rides the existing single-flight switch at strict-lowest precedence so a finished answer always speaks ahead of a scheduled report. Superseded by ADR-0070. |
| [Background jobs ride a generated bridge](adr/0054-background-jobs-ride-a-generated-bridge.md) | A per-lineage bridge polls omp's async job manager and publishes a digest-gated revisioned snapshot on `setStatus`; kill rides the same hidden slash command with no `streamingBehavior`, guarded by `processKey` plus the target's `startTime` because omp reuses `bg_N` ids; degradation is by method presence. |
| [Session spend is read from the session's transcripts](adr/0056-session-spend-is-read-from-session-transcripts.md) | A per-lineage bridge tails the root journal and every non-advisor subagent transcript under its artifacts dir incrementally, summing assistant and `model_usage` usage at or after each file's header timestamp and never `toolResult` usage; `get_session_stats` (context-scoped) and `getUsageStatistics()` (no token split) are rejected and kept only as the fallback. |
| [The native transcript renders a bounded tail window](adr/0057-native-transcript-renders-a-bounded-tail-window.md) | Render the newest 150 render items and page older ones in on demand, because DOM cost — not the store array — stalls the window on long-running tabs; outside code reveals rows through `requestTranscriptReveal`, never a DOM query. |
| [Migrated sessions land in minted lineage dirs](adr/0058-migrated-sessions-land-in-minted-lineage-dirs.md) | After `omp session unpack`, relocate the placed transcript and artifacts into a freshly minted ADR-0003 lineage dir before registering the row, because ownership is the dir's shape; the source copy stays and is marked via `omp session moved --to`. |
| [Chats run in app-data scratch dirs](adr/0059-chats-run-in-app-data-scratch-dirs.md) | A project-free chat runs in a main-minted `<userData>/chats/chat-<uuid>` directory with a `chat: true` record marker and a global-memory overlay, published through a host-local `BackendState.chats` array, because a sentinel pseudo-project would contradict "explicitly registered" and leak into remote projections. |
| [Ask chats pin context as a hidden message](adr/0060-ask-chats-pin-context-as-a-hidden-message.md) | An Ask chat carries its source session's summary as one hidden `omp-ui:ask-context` custom message from a generated bridge, deduplicated by a branch walk, with its title set through `set_session_name`, because `--append-system-prompt` replaces the user's `APPEND_SYSTEM.md` and a visible or renderer-sent prompt pollutes the transcript and costs a turn. |
| [Fleet dispatch rides the spawn request](adr/0061-fleet-dispatch-rides-the-spawn-request.md) | The dispatch prompt rides `session:spawn` as `NewRpcSpawnRequest.fleet` and the owning instance delivers it as the last `initialCommands` entry, deduplicated by `dispatchId`, never automatically retried, placed by the dispatcher's main with T3 Code's load-balanced score; agent tools are consent-gated and never reach an agent-dispatched session, because `rpc:send` after spawn is unacknowledged and a central queue repeats the reverted #479 host split. |
| [Fleet results wake the dispatching session](adr/0069-fleet-results-wake-the-dispatching-session.md) | A watched agent dispatch stages a visible `omp-ui:fleet-wake` custom message in an app-data ledger when its child settles or waits on the user, delivered exactly once through a generated bridge that starts a turn in the dispatcher; `omp-ui_fleet_status` long-polls within the 60 s watchdog, and `omp-ui_fleet_send` stages follow-ups in the child's lineage inbox, because polling and re-dispatching waste turns and blocking tools outlive the watchdog; `omp-ui_fleet_finish` (#978) settles and releases an already-landed dispatched worktree session through the Finish worktree settle path, never merging |
| [Live voice holds to talk](adr/0070-live-voice-holds-to-talk.md) | Every live call starts muted and opens the mic only while `R` or the capsule's talk button is held (800 ms release tail); work parking and progress reports are removed so the call stays open through delegated work and omp speaks the final message, because a parked call never heard omp's final-message append |
| [Live voice runs on a renderer-owned peer](adr/0071-live-voice-runs-on-a-renderer-owned-peer.md) | omp 18.14's `live_connect` runs the call on a WebRTC peer the renderer owns (mic, speaker, level meters, `oai-events` data channel); a resumed call gets the voice recap as a silent commentary append and each carried pending answer as omp's `"Agent Final Message"` append, because the realtime model neither speaks from nor reads back its instructions and `response.create` is refused on a client-delegation call |
| [Live voice runs on the client that starts it](adr/0072-live-voice-runs-on-the-client-that-starts-it.md) | With the call on a renderer-owned peer, remote web clients and joined remote-instance tabs get live voice: the peer stays on the client, `live_*` signaling rides the tab-routed `rpc:send` to the session host, the gate is `canOpenLivePeer()` (WebRTC plus a microphone), and a closing page sends `live_stop` for each call it owns, because #816's host-hardware reason no longer holds |
| [Live voice delivers the reviewed plan as context appends](adr/0073-live-voice-plan-review-rides-context-appends.md) | A plan-review reconnect sends the reviewed plan's full readable text as commentary appends after the voice recap, then, when a briefing is requested, one speakable cue after any carried result; the `<plan-review>` instructions section is removed, because the realtime model never read it and the call could neither brief nor discuss the plan |
| [Held prompts are sent by the owning host at the usage reset](adr/0074-held-prompts-sent-by-the-owning-host-at-usage-reset.md) | Send at reset ([#986](https://github.com/LankfordAI/omp-ui/issues/986)): the owning host keeps one held prompt per native session on its record (`heldPrompt`, payload in the lineage dir), and `HeldPromptScheduler` — the last frame observer — sends it through `rpcSend` or a resume's `initialCommands` at the reported reset plus a minute, re-arming when the turn fails on omp's usage-limit class and never re-sending an admitted prompt; omp's `retry.waitForUsageReset` caps at `retry.maxDelayMs` and cannot span hours |
| [Webhooks ride the remote-access listener with per-webhook secrets](adr/0075-webhooks-ride-the-remote-access-listener-with-per-webhook-secrets.md) | Webhooks ([#997](https://github.com/LankfordAI/omp-ui/issues/997)): `POST /webhooks/<id>` is matched before the remote credential check and authenticated only by the webhook's own KeyCipher-encrypted secret (GitHub HMAC or bearer, timing-safe), off by default behind `webhooksEnabled`; the body joins the template as a fenced untrusted block and the session is a fleet dispatch with requester kind `webhook`, so it never gets fleet tools; per-webhook and app-wide hourly limits, GitHub delivery-id dedupe, and a 200-row audit list bound the intake, because the remote credential is full host control and must never be pasted into a third party |
| [Project copy clones on the member and carries chosen gitignored files](adr/0076-project-copy-clones-on-the-member-and-carries-gitignored-files.md) | Copy project to… ([#992](https://github.com/LankfordAI/omp-ui/issues/992)): the member clones the checkout's https remote with the rung-3 `clone` verb, then the user's chosen gitignored files (1 MiB each, 8 MiB total, no file naming a Provider key) travel main-to-main on the rung-3 `fleet:projectFiles`, which writes new files only inside a registered checkout under a declared root; private and SSH-only remotes fall back to ADR-0064 provisioning |
| [Annotations ride the prompt text as a leading block](adr/0077-annotations-ride-the-prompt-text.md) | Comment on a transcript or plan selection ([#983](https://github.com/LankfordAI/omp-ui/issues/983)): omp's `/annotate` is TUI-only, so annotation chips ride the next prompt as a leading `<annotations>` block (`>` quote lines, comment lines, `\` escapes) that the transcript derivation parses back into chips; omp's tag masking keeps quoted keywords inert, and the plan review frame gains `allow-same-origin` (no script token) so the dock can read the selection |
| [Imported themes pass the curated contrast gate](adr/0078-imported-themes-pass-the-curated-contrast-gate.md) | Settings → Appearance follows the OS between a light and a dark theme pick (`prefers-color-scheme` in the renderer, `nativeTheme` for the plan verifier) and imports VS Code colour themes; `@omp-ui/core/theme` holds the one derivation and contrast gate, which the owning host runs before saving an import and the registry read runs on every stored one ([#999](https://github.com/LankfordAI/omp-ui/issues/999)) |
| [The MCP endpoint rides the remote-access listener with scoped client tokens](adr/0080-mcp-endpoint-rides-the-remote-access-listener-with-scoped-client-tokens.md) | MCP endpoint ([#996](https://github.com/LankfordAI/omp-ui/issues/996)): `/mcp` speaks stateless MCP streamable HTTP, is matched before the remote credential check, and is authenticated only by a per-client bearer token stored as a SHA-256 hash, off by default behind `mcpEndpointEnabled`; each client holds a cumulative `read`/`dispatch`/`send` scope mirroring the Fleet rungs, sessions it starts are fleet dispatches with requester kind `mcp` (Plan by default, no fleet tools), it can send only to sessions it started, private sessions and chats are never readable, and hourly limits plus a 200-row argument-free audit list bound it, because the remote credential is full host control; amended (#1162–#1166) with `session_status` `waitMs`, `start_session` model choice, and `stop_session`/`settle_session`/`finish_session` on the client's own sessions |
| [Scheduled prompts fire on the owning host, in Build](adr/0081-scheduled-prompts-fire-on-the-owning-host-in-build.md) | Scheduled prompts ([#987](https://github.com/LankfordAI/omp-ui/issues/987)): one schedule per native session on its record (`scheduledPrompt`: text, `once` or five-field cron read in the setter's IANA zone, `nextRunAtMs`, notices), fired by `ScheduledPromptRunner` through `rpcSend` or a Build resume's `initialCommands` (`/omp-ui-plan off` first when the process is in plan mode); a run in progress skips the fire with a notice, fires missed while closed run once with a `late` notice, and `nextRunAtMs` advances before the send so an occurrence never goes out twice |
| [Remote checkouts open in this computer's VS Code over the user's own SSH](adr/0083-remote-checkouts-open-in-local-vs-code-over-the-users-ssh.md) | Remote VS Code open ([#995](https://github.com/LankfordAI/omp-ui/issues/995)): on by default behind `remoteVsCodeEnabled` (amended [#1036](https://github.com/LankfordAI/omp-ui/issues/1036)); a remote project or session opens in this computer's VS Code through a `vscode://vscode-remote/ssh-remote+…` URL main builds from the member's join host, reported user, and a path the member reported, enabled only while port 22 answered; omp-ui opens no SSH connection and holds no key, and the channels are never proxied (amends ADR-0028's host-local rule) |
| [Session references ride the prompt text as a leading block](adr/0085-session-references-ride-the-prompt-text.md) | Session references ([#984](https://github.com/LankfordAI/omp-ui/issues/984)): a dropped sidebar row or `@`-palette pick becomes a chip; on send a leading `<session references>` block (version-routed hint line — seance inside 18.11.3–18.20.2, read/archive on omp 18.20.3+ per [#1189](https://github.com/LankfordAI/omp-ui/issues/1189) — then title/session/machine/path per session) precedes the annotations block, and the transcript derivation parses both accepted hint forms back into chips. The tab-routed `session:reference` channel resolves the owner's `os.hostname()` and fresh transcript path, because omp's seance resolver finds a bare id only in the caller's own session dir; references are same-instance only and drop on any host-changing move |
| [The device pane streams the emulator's gRPC screen and drives agent-device through a host tool](adr/0086-device-pane-streams-emulator-grpc-and-drives-agent-device-through-a-host-tool.md) | Device pane ([#1006](https://github.com/LankfordAI/omp-ui/issues/1006), [#1009](https://github.com/LankfordAI/omp-ui/issues/1009)): owner-side explicit SDK-native creation and observed physical controls; exclusive bindings, reservations/leases and generation fences; native capture/input geometry and v2 binding/revision identity in a 28-byte device header; subscription-driven capped JPEG on the existing acknowledged transport. The gated `omp-ui_device` host tool uses the same inventory/actions and leased, serial-fixed agent-device commands. Historical encoder measurements are not a current performance claim. |
| [Live voice goes half-duplex: the speaker yields while the mic is open](adr/0087-live-voice-speaker-yields-to-the-microphone.md) | Half-duplex speaker gate ([#1024](https://github.com/LankfordAI/omp-ui/issues/1024)): while `LivePeer.setMicEnabled` has the mic transmitting (a hold, or the 800 ms release tail) the renderer pauses the call's own `<audio>` playback, so the realtime server's input VAD never hears its own answer through the speakers and truncates it mid-sentence; the close resumes only if playback was running when the hold began, and genuine barge-in over the wire is unchanged |
| [Council replaces code review with a roster of pinned member models](adr/0088-council-replaces-code-review.md) | Council ([#1049](https://github.com/LankfordAI/omp-ui/issues/1049)): /council asks 1-3 pinned member models through one task batch on a dedicated omp-ui-council agent shipped in a per-lineage extension package; a --config overlay turns task.perCallModel on and grants exactly the members' models; empty by default. |
| [Session-authored artifact library and scoped data](adr/0090-session-authored-artifact-library-and-scoped-data.md) | Default-off independent SQLite retention, immutable consented references, human code/data acceptance, session-mediated refresh, and a narrowly scoped managed preload without weakening the network sandbox ([#1121](https://github.com/LankfordAI/omp-ui/issues/1121)). |
| [Artifact Refresh now runs in a background session](adr/0091-artifact-refresh-now-runs-in-a-background-session.md) | Refresh now ([#1132](https://github.com/LankfordAI/omp-ui/issues/1132)): one click spawns an ordinary background run (Plan-mode session in the locally registered origin project, else a Build-mode Chat) titled `Refresh: <artifact>`, prepares against it and sends the request as its first prompt; captures stay staged for human Apply, the run is kept, overlapping runs rely on Apply's dataset-head check, and adding to an existing session's draft still sends nothing (amends ADR-0090). |
| [Artifact refresh requests ride the prompt as a parsed block](adr/0092-artifact-refresh-requests-ride-the-prompt-as-a-parsed-block.md) | Refresh display ([#1139](https://github.com/LankfordAI/omp-ui/issues/1139)): the ask becomes a fourth leading grammar block (`<artifact refresh>`, fixed hint line, four fields per entry, ≤8/12 KiB, proven-leading-only strip) so the user bubble shows a compact card instead of raw prose, legacy terminal-form prompts recognized for the same card; admission narrows from regex-anywhere to that leading parse and refuses a refresh whose paired grant was chip-removed; the draft path is a removable chip, not editable prose; pending refreshes survive same-tab queue/Esc/held/rewind, refuse stash apply into another tab, and drop with a notice on restore/move/background-ask; `splitWireBlockStack` is the renderer's single owner of peel order (amends ADR-0090/0091). |
| [Themes carry backdrops and can be authored](adr/0094-themes-carry-backdrops-and-can-be-authored.md) | Authored themes and backdrops ([#1168](https://github.com/LankfordAI/omp-ui/issues/1168)): stored themes are imported (`vscode-`) or authored (`custom-`) from a few seeds through one host save path that runs the contrast gate plus a signal-is-green rule (OKLab hue 100°–200°, chroma ≥ 0.03; authored only); a theme may carry an image or CSS-animated SVG scene backdrop stored by SHA-256 beside the registry and shown only through `<img>`; floors are unchanged, so text sits on a near-solid reading card over a transparent stage, plane opacity never drops below the theme's backdrop floor, and the scene is blurred once with no new `backdrop-filter`; scene motion is on by default and swaps to a still when hidden or under reduced motion; the gated `omp-ui_theme_save` tool saves but never applies (amends ADR-0004, ADR-0026, ADR-0043, ADR-0078) |
| [Agent-drafted issues ride the user's `gh`](adr/0095-agent-drafted-issues-ride-the-users-gh.md) | The gated `omp-ui_issue_draft` / `omp-ui_issue_file` pair: `_draft` renders the repo template's exact markdown with host-supplied version facts and searches duplicates through the user's own `gh` (no token, #414); `_file` is the only write and refuses unless its arguments reproduce the last draft's (title, repository, body) SHA-256 fingerprint, so what the user approved in the session is byte-for-byte what gets filed; secrets-shaped titles and bodies refuse before anything is shown; webhook- and MCP-started sessions never get the tools (amends ADR-0043) |
| [Themes install from GitHub theme repositories](adr/0096-themes-install-from-github-theme-repositories.md) | Theme repositories ([#1178](https://github.com/LankfordAI/omp-ui/issues/1178)): Settings → Appearance adds public `github.com` repositories whose root `omp-ui-themes.json` lists themes with their seeds and backdrop kind; the owning host fetches only from `api.github.com` and `raw.githubusercontent.com` with URLs it builds from a canonical owner/repo, a pinned commit and a validated path, refuses redirects, sends no token, caps every body, and checks each file's git blob SHA against the tree; install refuses a file that disagrees with its index entry and stores it through the same `saveDraft` gate as an authored theme carrying an `origin` (repository, path, commit, blob, per-theme animate); never auto-updated, scenes still until allowed, human-only, editing detaches; Preview fetches one theme file on demand through the same checks and shows its backdrop as a still frame, storing nothing (amends ADR-0094) |
| [The official theme repository is listed by default and theme indexes carry details](adr/0097-official-theme-repository-is-listed-by-default-and-theme-indexes-carry-details.md) | `lankfordai/omp-ui-themes` is listed under Show without using a slot and downloads nothing until browsed; `officialThemes` hides it; nothing is bundled ([#1209](https://github.com/LankfordAI/omp-ui/issues/1209)); index v2 (`omp-ui-themes.v2.json`) carries tags, author, description, added date and featured from per-theme details files, generated with v1 by a tool the official repository's CI runs; the wall gains tag and backdrop filters, sort and paging; Share saves the two files a contribution needs |
| [Agents dispatch cross-project work, and the sidebar tethers it](adr/0098-agents-dispatch-cross-project-work-and-the-sidebar-tethers-it.md) | Project scope guidance ([#1226](https://github.com/LankfordAI/omp-ui/issues/1226)): a hidden `omp-ui:project-scope` message, armed at protocol readiness from the same fleet tool access that registers the fleet tools, keeps a native session's repository changes in its checkout — dispatch (granted), report-to-user (granted, private), report-to-parent (agent-dispatched); the ADR-0060 generator gains opt-in content-aware dedupe so worktree convert/release, fork and migration re-pin; the renderer derives parent ↔ child links from `fleet.requestedBy` (agent only, R1–R6) for the sidebar's dispatch tether (sibling of the draggable row and of attention-card buttons; 4 lines, settled folded), the child's ↳ marker and hover button, and a clickable HUD chip; amends ADR-0067 (a tether repeats children; sections and open order unchanged) |
| [Agents add projects on this computer through a confirmation card](adr/0099-agents-add-projects-on-this-computer-through-a-confirmation-card.md) | Project requests ([#1228](https://github.com/LankfordAI/omp-ui/issues/1228)): `omp-ui_fleet_project` on `"this computer"` registers a checkout or clones an https/SSH URL only after the user's Allow on an omp-ui card (with a destination picker for clones); the host call's watchdog is suspended while the card is open; eligible sessions are granted, not private, not in Plan mode (chats included); one open request per tab, three per run; card clones run `git clone --filter=blob:none --progress` with a 1-hour wall cap and a 3-minute stderr-inactivity kill, stream progress as the ephemeral `cloneProgress` summary field, keep a failed partial checkout when `.git` exists, and resume it on retry; amends ADR-0043, 0061, 0062, 0064, 0069 and 0098 |
| [Routines: opt-in per-host scheduled sessions held to a compiled per-lineage tool policy](adr/0100-routines-scheduled-sessions-with-compiled-tool-policy.md) | Routines ([#1244](https://github.com/LankfordAI/omp-ui/issues/1244)): an opt-in, host-local, off-by-default gate; each fire starts one fresh Private native session through `FleetDispatcher.dispatch` with requester kind `routine`, held to a spawn-time compiled `always-ask` + `tools.approval` overlay and spend caps; per-Project active-turn lane with host ceiling 3 ([#1450](https://github.com/LankfordAI/omp-ui/issues/1450)), 60 s self-Settle, 24 h Approval card auto-Deny, configurable wall clock (30 min default, `1..1440` min, or unlimited, [#1290](https://github.com/LankfordAI/omp-ui/issues/1290)), 30-day retention; `routines:*` channels never proxy to joined instances; amends ADR-0038, 0055, 0061, 0067 and 0075 |
| [Scheduled artifact refresh rides the Routine run](adr/0101-scheduled-artifact-refresh-rides-the-routine-run.md) | Scheduled refresh ([#1303](https://github.com/LankfordAI/omp-ui/issues/1303)): a human-only Routine `artifact` binding (artifactId + datasetIds + `autoApply`; agent host tools carry no key); each bound fire preflights the live library (`artifact-missing` reason code on a miss), pins the binding into `SessionRoutine`, and at boot wraps the staged fleet prompt with the exact ADR-0092 grant + refresh-block grammar minted by `prepareRoutineRefresh`, admitted and bound by the existing loop; capture staging unchanged; per-routine default-off `autoApply` lets the host apply a staged capture only while every store fence still matches; the compiler force-allows `omp-ui_artifact_capture` while bound (deny wins), amending ADR-0100 |
| [Swarm orchestration over owned rpc-ui sessions](adr/0103-swarm-orchestration-over-owned-rpc-sessions.md) | Multi-agent `/swarm` orchestration ([#1492](https://github.com/LankfordAI/omp-ui/issues/1492)): main-process `SwarmManager` coordinates owned native `rpc-ui` workers and verifiers over a durable NDJSON board (`meta.json`, `posts.jsonl`, `activity.jsonl`) with per-member approval cards, dynamic host tools (`omp-ui_swarm*`), warm parking, delta spend caps, and unlanded worktree promotion on coordinator delete. |
| [Swarm stage replaces the coordinator transcript column](adr/0104-swarm-stage-replaces-the-coordinator-transcript-column.md) | Coordinator tabs open on the **Swarm stage** ([#1517](https://github.com/LankfordAI/omp-ui/issues/1517)): replaces the raw transcript with a header, Board / Lanes / Constellation views, a steer bar, and a member drawer backed by a shared renderer cache and append-only `activity.jsonl`. |
| [Inline generative UI via OpenUI host tool (`omp-ui_render_ui`)](adr/0106-inline-generative-ui-via-openui-host-tool.md) | Inline generative UI ([#1584](https://github.com/LankfordAI/omp-ui/issues/1584), [#1597](https://github.com/LankfordAI/omp-ui/issues/1597)): essential direct-call-gated `omp-ui_render_ui` host tool (~245-token proactive description, `@openuidev/lang-core` validated in `HostBridge`) paired with on-demand `omp-ui://openui/spec` backed by checked-in `packages/core/src/openui-spec.generated.json` (`openui:check`) and a content-deduped `omp-ui:openui-guidance` hidden-context bridge (ADR-0060) armed on human-facing interactive native sessions (Chat vs. Project posture; skipped for `agent`, `routine`, `webhook`, `mcp`, and non-coordinator swarm workers); strict whitelisted `@openuidev/react-ui` catalog with zero arbitrary JS, zero outbound image/favicon egress, zero `Query()`/`Mutation()` tool-provider execution in Phase 1, lazy-loaded `OpenUiSurface` chunk, pure Node/TS `@omp-ui/core`, layered CSS with scoped `<ThemeProvider>`, and guarded `@ToAssistant` dispatch; persisted OpenUI Artifacts deferred to Phase 2 ([#1583](https://github.com/LankfordAI/omp-ui/issues/1583)). |
| [Split session scheduling, project tools, and fleet host management](adr/0107-split-session-scheduling-project-tools-and-fleet-host-management.md) | Clean cutover ([#1629](https://github.com/LankfordAI/omp-ui/issues/1629)) splitting 12 monolithic `omp-ui_fleet_*` tools and `FleetDispatcher` into 14 tools across 3 explicit namespaces (`SESSION_TOOLS` / `SessionScheduler`, `PROJECT_TOOLS` / `LocalProjectRequests`, and `FLEET_TOOLS` / `FleetHostManager`) with two independent gates (`fleetAgentDispatch` *Let agents dispatch sessions* and `fleetAgentHostTools` *Let agents manage remote fleet hosts*, suppressed when 0 remotes are joined and seeded from `fleetAgentDispatch` on upgrade), call-time authorization in `HostBridge` and `SessionManager`, and unchanged inter-host wire channels. |
| [Sidebar view controls: structured filters, opt-in sort, and derived group-by](adr/0110-sidebar-view-controls.md) | Renderer-only sidebar view controls ([#1807](https://github.com/LankfordAI/omp-ui/issues/1807)): zero-regression open/flat default; structured facets (AND across facets, OR within State/Kind/Project/Machine/Linked PR, AND within Flags, single-select local-calendar Opened); opt-in Last activity (with pointer/focus hover freeze and FLIP bulk-reorder suppression) and Title A→Z sorts while Pinned keeps pin order; opt-in derived grouping (Project keyed on `ProjectFace.seed`, Machine, Date opened, Kind) inside active/Working/Settled with collapsible subheaders and group-scoped Shift+click selection; per-window localStorage for sort/group/collapse and session-local active filters; amends ADR-0067 and ADR-0068. |
| [Session handoff carries a worktree through fleet git-bundle channels](adr/0112-session-handoff-carries-worktree-through-fleet-git-bundle.md) | Continue on host ([#1858](https://github.com/LankfordAI/omp-ui/issues/1858)): acting main orchestrates transcript via existing pack/ingest channels and git state via fleet git-bundle push/pull plus worktree materialization; only worktree sessions carry git state, checkout sessions carry transcript/settings only, chats stay host-local, source `movedTo` refuses resume and jumps to target `movedFrom`, Host Lite/older hosts refuse at call time. |
| [The session card replaces the inspector rail](adr/0114-session-card-replaces-inspector-rail.md) | One surface per native tab ([#1883](https://github.com/LankfordAI/omp-ui/issues/1883)): a floating **Session card** (`components/session-card/`) with the machine, checkout, and agents on its main card and the former rail panes as pages. It docks only when the computed column keeps 560px of transcript, and takes no part in `resolveDesktopPanelWidths`. Commit is a prompt to the session's agent, queued per window until the session is idle. `branch:diffStat` returns base totals and the uncommitted file count; `host:stats` is proxied, so a joined instance reports its own load. |
| [Untrusted sessions stay untrusted](adr/0118-untrusted-sessions-stay-untrusted.md) | Untrusted project mode ([#1926](https://github.com/LankfordAI/omp-ui/issues/1926)): per-session permanent `untrusted` mark on `OwnedSessionRecord`, inherited by forks, swarm workers, linked sessions, and reused worktrees; refuses to start on omp < 19.8.15 or unknown; passes `--untrusted-project` outside the project cwd and closes omp-ui's own project config, worktree setup, warm pool, and agent session-dispatch paths. |

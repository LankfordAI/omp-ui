# Remote access

Remote access opens the running desktop app in another browser. The browser has the same control as the desktop view, including reading and editing files, starting sessions, and running commands. Treat every connection URL and credential as full access to the host.

[Documentation home](README.md)

## Set up remote access

1. Keep the omp-ui desktop app running and open **Settings > Remote access**.
2. Set a password. omp-ui trims leading and trailing whitespace when it saves the password. The result must contain at least 8 characters and no more than 512 UTF-8 bytes. Password sign-in is the primary and safer sharing path.
3. Choose a bind address:
   - **localhost** listens only on `127.0.0.1`. Use it for a browser on the same computer or when an HTTPS service on that computer forwards traffic to omp-ui.
   - **Local network** listens on `0.0.0.0`. Other devices on the LAN can connect.
4. Set a whole-number port from `1024` through `65535`.
5. Turn on **Enable remote access**. Wait for the status to say `listening`.
6. Copy the connection URL or scan the QR code. With a password set, the browser opens the sign-in page. Without a password, the displayed URL and QR code carry the access token.

The page also lists other reachable IPv4 addresses when local-network binding is enabled. If the port is already in use, choose another port and try again.

## Understand what is hosted

The desktop app owns the only live `MainBackend`, session registry, and running omp processes. Its local renderer and every connected browser are additional views of that same backend. A command from any view reaches the same handler, and backend events fan out to all connected views. Remote access does not copy a session or start another omp process. The same listener is what another omp-ui app joins when it adds this one as a [remote instance](remote-instances.md).

The browser pane is hosted the same way. A browser connected to this app sees the pane live and can click, type, and navigate in it. Only desktop renderers size the page; browser clients scale its frames to fit their own. Images use a separate authenticated frame connection, with one image awaiting acknowledgment and only the newest pending image per subscribed tab. The acknowledgment follows paint or an intentional drop. A slow image connection does not put images ahead of terminal output or control replies on the reliable connection. Frame-only reconnect resumes images without restarting that reliable connection. Hosts, joined instances, and browser bundles must all support this paired transport; reverse proxies must forward WebSocket upgrades for both `/ws` and `/ws/frames`.

The knowledge vault is hosted the same way. Vault notes live on the desktop host, and the agent's vault tools read and write them there while a browser client is connected; the browser's Knowledge vault settings page shows that host's registry, and "Open in Obsidian" on a vault card copies the note's `obsidian://` link rather than opening Obsidian on the browser's own machine. Paste it on a machine with the same vault to open the note there.

Routines are hosted like webhooks. A browser connected to this app shows the Routines page for this machine — create, edit, run, and remove routines, and answer their approval cards — because holding the remote credential already means controlling this host. Routine runs live only on this machine; a phone sees them while the app is open, and since Android gets no notifications, a card nobody opens is answered by the automatic deny when it expires.

Live voice runs on the device you talk from ([#968](https://github.com/LankfordAI/omp-ui/issues/968)). The browser that starts a call opens its own microphone and speakers and carries the audio over its own WebRTC connection to the voice service; only the call's setup and its talk/stop commands travel through the desktop host, which keeps the session. The live control appears in a browser client and on a joined remote instance's tab, as it does in the desktop app. A browser needs a secure context for a microphone: `http://localhost` and an HTTPS origin qualify, but a plain `http://<lan-ip>` origin offers no microphone at all, so that client sees neither the live control nor the dictation microphone. Closing or reloading the browser tab ends its call.

Inline Markdown note titles in native replies also copy a portable link in a browser client, including one hosted in an Electron browser pane, or in a tab owned by a joined instance. The title stays readable, with two-second "Link copied" feedback beside it. A refused clipboard exposes the selectable URI. These inline actions never route an open request to the unattended owner; unresolved ownership copies too.

The HTTP and WebSocket server is embedded in the Electron main process. It starts at desktop launch when remote access was left enabled and stops when the desktop app quits. Closing a browser only removes that view. When the server is running, changing the bind address, port, password, or token restarts it without stopping live sessions. Disabling remote access stops the server, and enabling it starts the server.

A browser view survives being backgrounded — a phone locking or opening the camera/file picker kills its WebSockets, and the page reconnects on its own within seconds, keeping its open tabs and composer draft. Terminal output produced while the link was dead is not replayed; the terminal repaints with the next bytes.

## Android app client

The installable Android app lives in `android/`; see [build and installation](development.md#android-app).
Both the rebuilt APK and the hosted web bundle (`omp-android-pinned-transport` marker)
from a compatible build are required for certificate-pinned pairing; ordinary hosts
also need a compatible served renderer for Android recovery and **Host connection…**
navigation.

Two connection paths exist, depending on how the desktop host is served:

- **Trusted HTTPS or local HTTP (ordinary platform trust).** Enter the host's root
  HTTP/HTTPS address or token link, then sign in on the host's sign-in page. Saving
  the host lets Android store an encrypted password or pairing token for native
  re-authentication on that unpinned host while cookies remain in WebView storage.
  For NetBird over plain HTTP, use the host's private IP/DNS name and local-network
  bind; plain LAN HTTP is unencrypted and a NetBird tunnel protects only traffic
  carried through it.
- **Self-signed desktop HTTPS (certificate-pinned pairing).**
  1. On the desktop, open **Settings > Remote access** with self-signed HTTPS listening
     (bound to **Local network** or reachable over your LAN/VPN).
  2. If multiple addresses are listed, pick the desired LAN or VPN address in the
     **QR address** selector above the pairing QR code. In password mode the QR code
     and **Android pairing link** omit any access token and carry only `?fp=sha256:…`;
     in token-only mode they carry both the token and `fp=`.
  3. In the **omp-ui Android app** (not Chrome), tap **Scan QR code** and scan the QR
     code from desktop Settings — or copy and paste the **Android pairing link** as a
     fallback.
  4. Compare the full fingerprint shown in **Verify desktop fingerprint** against
     **Settings > Remote access** on the desktop, then tap **Trust this key**.
  5. Sign in natively when prompted (password dialog or scanned/pasted token).

Once paired, reconnecting to that saved host checks the same SPKI pin silently without
prompting again. If the desktop's certificate key changes, Android refuses to send
requests or credentials and fails closed with **Desktop fingerprint changed. Copy a
fresh Android pairing link from that desktop.** The previously saved pin remains in
place until verified replacement: pasting a new pairing link prompts **Verify desktop
fingerprint** again and never replays credentials saved under another pin. Android
never installs a system CA, never uses `SslErrorHandler.proceed()`, and never falls
back to HTTP.

The cover display uses the compact shell's sessions sheet. The unfolded inner
display docks the sidebar when the available viewport is 600–899 px wide and at
least 600 px tall; landscape can use the desktop-width layout. The keyboard can
temporarily reduce the available height below the docked threshold. Folding and
rotation retain the WebView, selected tab, draft, and mounted reading block.
Book posture uses native fold information when the device supplies it.

The status and navigation bars automatically follow the current hosted theme's
canvas (`--color-void`), including fixed themes, imported themes, and **Follow
system** changes. Icon contrast follows the actual canvas color, not the
theme's name. Pages without the token, such as sign-in, use an opaque body/root
background. There is no separate Android theme preference. Native connection,
failure, and data-clearing panels retain their original `#101820` background
and light icons; while a host view is hidden behind a panel, its latest color
is cached and applied when you return.

This native integration requires a rebuilt/reinstalled APK containing #1115 (and
[#1754](https://github.com/LankfordAI/omp-ui/issues/1754) for certificate-pinned
pairing); updating only the hosted renderer cannot change an older APK's system bars
or add native TLS pinning. After installing that APK, future hosted fixed/imported
themes and **Follow system** changes need no reinstall. The WebView provider must
support document-start scripts (`DOCUMENT_START_SCRIPT`), WebMessage listeners
(`WEB_MESSAGE_LISTENER`), and binary WebMessages (`WEB_MESSAGE_ARRAY_BUFFER` for
pinned views); update Android System WebView if any required feature is unavailable.

After Android kills the process, reconnect using the remembered origin: valid
cookies, the selected still-live tab, and plain-text drafts can recover. Recovery
never resumes a settled session or starts another omp process. Each host origin
retains at most 16 drafts and 16 unconfirmed submission entries, each limited to
32,768 characters; longer text remains memory-only. An accepted handoff removes
its unconfirmed entry without deleting a newer draft. If delivery was not
confirmed before the app stopped, **Add unconfirmed text** explicitly copies it
into the current draft; nothing is automatically resent. Check the transcript
first: the host might already have received it.

WebStorage recovery is best-effort, not an exactly-once or durable-send guarantee.
An abrupt stop before a disk commit can restore an older snapshot. Unsent
attachments and the process-death transcript scroll position are not restored.
App data is excluded from cloud backup and device transfer.

The connected app has no separate native host-address bar. Open **Host connection…**
beside Settings in the sessions navigation (the hamburger menu on a narrow screen)
to show the native panel without destroying the current host view. **Return to
current view** or Android Back dismisses it. Connecting to another host asks before
replacing that view and preserves saved data. Native Back closes the keyboard or
one safe renderer surface first. It does not synthesize Escape, answer agent
decisions, settle sessions, or abort a running turn. Otherwise it navigates trusted
host history or opens the connection panel. A host load failure opens that panel
directly, so recovery does not depend on a working renderer menu.
Credential-form history is cleared at the sign-in boundary, so Back cannot
revisit a login POST. Wrong-password and lockout HTML stays on the host's sign-in
page rather than being replaced by a native connection error.

**Remove** deletes one saved host entry, its saved sign-in or pinned session, and
(for a pinned host) closes its live view. **Forget saved sign-in** removes the stored
credential while keeping the saved host and its pinned fingerprint. **Clear saved
hosts and sign-ins** asks before closing all views and removing **all hosts'**
cookies, saved sign-ins and pinned sessions, saved fingerprints, local drafts/view
storage, cached web data, and the remembered address. Host-owned sessions and
processes are unchanged. Reconnect remains disabled until deletion completes,
including after app recreation. If the WebView provider cannot confirm complete
browsing-data deletion, the app preserves the data and asks for a provider update.

Attachments use Android's document picker; host/blob downloads use the
save-document picker, capped at 64 MiB. Only user-initiated external HTTP(S) GET
navigation opens outside the host WebView. Direct foreign main-frame POSTs are
blocked separately from the broader HTTPS subresource allowance. WebView does
not expose every resource redirect destination or POST body: this is not an
egress firewall, and the trusted host must not redirect credential POSTs to
other origins. File, content, intent, and JavaScript navigation are refused.
No callable Java bridge is exposed to transcript frames.

The shell has no server push or native microphone capture. It can request
notification permission for opt-in agent checks, and optional camera permission
only when you tap **Scan QR code** to scan a pairing QR code (never exposed to
web content). It requests no microphone or broad-storage permissions. Web
content permissions are denied.

### Agent notifications and access

Foreground clients receive immediate invalidations and reload the queue on
reconnect. In Team → Settings connect Android alerts, then enter the one-time
code for that saved host in Android. The app stores an encrypted, revocable
alert-only credential, not the WebView login. The host returns opaque item IDs,
categories and sequence numbers only. Generic notifications open the saved
host's authenticated queue. The 15-minute network-constrained checks are best
effort, not instant push. Denied permission, force-stop, power saving or being
offline can prevent notifications. Reconnect to see current work. Disable the
checks or revoke the binding when retiring a device.

Only the owner can enable Agents. A shared authenticated operator session can
view and manage enabled owners. Machine pairing alone is not operator access.
Direct agent peers use pinned TLS, explicit pairing on both hosts and independent
directional grants. No recursive forwarding or inherited personal Fleet tools.

Optional intake uses a distinct credential audience under `/agents/v1/`, TLS
outside loopback and no ambient browser credentials. An event binding accepts
one item: POST `events/<bindingId>` with UTF-8 JSON `{eventId,timestamp,text}`
(timestamp in Unix milliseconds, within five minutes), signing the exact body
with `X-Hub-Signature-256: sha256=<hex HMAC-SHA256>`. Limit 64 KiB, 60 events
per binding per minute. The scoped `mcp` route offers only `agent_ask` and
`agent_status` with client-owned request IDs. Telegram accepts text only from
the configured bot, chat, sender and topic. None can approve work or configure
the owner. These are not the general webhook, MCP or Fleet endpoints.

## Authentication

### Password sign-in

omp-ui stores a fresh salted scrypt hash, not the password. After a successful sign-in, the server puts a password-derived credential in an `HttpOnly`, `SameSite=Strict` cookie. The cookie authenticates HTTP requests and both WebSocket connections, and browser JavaScript cannot read it. The frame connection also presents an ephemeral pairing key issued by its reliable connection; that key alone cannot authenticate or outlive the reliable connection.

Password failures are tracked in memory per client IP. The fifth consecutive wrong password starts a 60-second lockout. A wrong password after that lockout expires doubles the next lockout to 120 seconds, then 240 seconds, up to a 15-minute cap. A successful sign-in clears the failures for that IP. Restarting the embedded server also clears its in-memory lockout records.

### Token fallback

A randomly generated 32-byte token remains valid while password sign-in is enabled. Use the **Token link (fallback)** when entering the password is impractical. The server accepts the token in either form:

```text
http://127.0.0.1:PORT/?t=TOKEN
Authorization: Bearer TOKEN
```

Opening a token URL stores that token in the same `HttpOnly` cookie, then uses the cookie for later requests. If no password is set, token authentication is the only mode and an unauthenticated request receives `401 Unauthorized` instead of a sign-in form.

A token URL is a credential, not a bookmark safe to publish. URLs can remain in browser history, copied text, proxy logs, and QR-code photos.

## Revoke access

Password and token credentials have separate revocation controls:

- **Change or clear the password** to invalidate password-derived cookies. The fallback token and existing token links remain valid.
- **Regenerate the access token** to invalidate old token links, bearer tokens, and cookies created from that token. Password-derived cookies remain valid if the password did not change.

When the server is running, either action restarts it, so every connected WebSocket drops immediately. A client whose other credential is still valid can reconnect. To revoke all access, change or clear the password and regenerate the token.

## Choose a safe network boundary

Local-network mode binds to `0.0.0.0`. Fresh registries default **Transport security (TLS)** to **Self-signed (HTTPS)**, which encrypts remote traffic and verifies the desktop by SPKI SHA-256 fingerprint through pairing QR codes and links. You can also supply a **Custom cert**, or choose **Off (HTTP)** for plain HTTP. Anyone who obtains the password, cookie, or token can exercise full agent control, and plain HTTP on a LAN does not protect credentials or session data from interception or modification.

Prefer localhost. If another device must connect, supply HTTPS in front of the localhost listener with a TLS terminator or a private-network service such as Tailscale Serve. Keep the omp-ui listener off the public internet.

A plain `http://<lan-ip>` origin is not a secure browser context. The responsive browser client still works, and omp-ui has fallbacks for correlation IDs and text copying. Browsers will not offer secure-context-only capabilities such as PWA installation or service-worker-backed offline support on that origin. `http://localhost` receives the browser's special trustworthy-origin treatment. An HTTPS terminator restores a secure browser context for remote devices.

## Webhooks

Webhooks let an outside event, such as a GitHub pull request, a failed deploy, or a `curl` from a script, start a session ([#997](https://github.com/LankfordAI/omp-ui/issues/997), [ADR-0075](adr/0075-webhooks-ride-the-remote-access-listener-with-per-webhook-secrets.md)). They are off by default. Turn on remote access, then **Settings → Webhooks → Accept webhooks**, and create a webhook there. Each webhook is an endpoint on this listener:

```text
POST http://127.0.0.1:PORT/webhooks/WEBHOOK_ID
```

A webhook sender is not a remote-access client. The remote password, cookie, and token never authenticate a delivery, and a webhook secret never opens the app. Each webhook has its own random secret, shown once when you create the webhook or rotate the secret:

- **GitHub signature (HMAC):** set the secret as the webhook's secret in GitHub. omp-ui checks `X-Hub-Signature-256: sha256=…`, the HMAC-SHA256 of the raw body.
- **Bearer token:** send `Authorization: Bearer SECRET`. A secret in the query string is never accepted.

```bash
body='{"ref":"main","status":"failed"}'
sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')
curl -X POST "http://127.0.0.1:4677/webhooks/$WEBHOOK_ID" \
  -H "Content-Type: application/json" -H "X-Hub-Signature-256: sha256=$sig" -d "$body"
```

A delivery that authenticates answers `202 Accepted` with a delivery id, and omp-ui starts one fresh native session in the webhook's project, on this computer or a joined remote instance, in the webhook's mode and workspace. Its first prompt is the webhook's template, then a notice that what follows is untrusted outside input, then the request body in a fenced block labelled with the webhook name, the `X-GitHub-Event` header, the content type, and the size. The session's header reads **Started by a webhook on HOST**, and it never gets the session scheduling, project, or Fleet host tools.

Other answers: `401` for an unknown id, a wrong signature or token, an unreadable secret, or a disabled webhook (all look the same); `413` for a body over 64 KiB; `400` for a body that is not UTF-8 text; `429` with `Retry-After` when the webhook's hourly limit or the app-wide limit of 60 deliveries per hour is reached; `200` without a new session when GitHub redelivers an `X-GitHub-Delivery` id omp-ui already accepted. Every delivery to a known webhook appears in **Recent deliveries** with its status and outcome; the body, the headers, and the secret are never recorded. The rate limits and the redelivery check reset when omp-ui restarts.

Anyone who holds a webhook's secret can start sessions in its project with whatever they put in the body. New webhooks start in **Plan** mode, so a payload that tries to steer the agent meets the plan review before anything changes. Exposing webhooks to the internet means exposing this listener, so put an HTTPS terminator or tunnel in front of the localhost listener and forward only the `/webhooks/` path. Without HTTPS, an attacker who captures a signed delivery can replay it.

## MCP endpoint

The MCP endpoint lets an outside app or agent, such as Claude Desktop, a chat bot, a script, or another omp, drive omp-ui over the Model Context Protocol ([#996](https://github.com/LankfordAI/omp-ui/issues/996), [ADR-0080](adr/0080-mcp-endpoint-rides-the-remote-access-listener-with-scoped-client-tokens.md)). It is off by default. Turn on remote access, then **Settings → Remote access → MCP endpoint → Accept MCP clients**, and add a client there. The endpoint speaks MCP streamable HTTP on this listener:

```text
POST http://127.0.0.1:PORT/mcp
Authorization: Bearer CLIENT_TOKEN
```

An MCP client is not a remote-access client. The remote password, cookie, and token never open `/mcp`, and a client token never opens the app. Each client has its own token, shown once when you add the client or rotate its token; omp-ui keeps only a hash of it. **Copy MCP URL** right after creating a client puts the URL and a client config with the token on the clipboard:

```json
{
  "mcpServers": {
    "omp-ui": {
      "type": "http",
      "url": "http://127.0.0.1:4677/mcp",
      "headers": { "Authorization": "Bearer CLIENT_TOKEN" }
    }
  }
}
```

Each client has a scope, and sees only the tools its scope allows:

- **Read only:** `list_machines`, `list_projects`, `list_sessions` (project sessions on this computer and every joined instance; private sessions and chats are never listed), and `session_status` (state and the latest landed reply); pass `waitMs` (up to 45000) to wait for a working session, or one just started, to finish or change state before it answers; keep it under your client's request timeout.
- **Dispatch:** also `start_session`, which starts one session in a project with a prompt. It starts in **Plan** mode unless the call passes `planMode: false`, in a fresh worktree unless it passes `workspace: "checkout"`. It starts on the project's default model unless the call passes `model` (a `provider/id` from that machine's catalog) and `thinkingLevel`; the owning machine refuses a model or level it cannot run. The session reads **Started by an MCP client on HOST** and never gets the session scheduling, project, or Fleet host tools.
- **Send:** also, for sessions this client started: `send_to_session` (queued after the current turn or steered into it); `stop_session`, which aborts the running turn and leaves the session idle; `settle_session`, which settles it like the sidebar's **Settle** (its process stops, it moves to **Settled**, and its worktree stays; `send_to_session` resumes it); and `finish_session`, which cleans up a worktree session whose work already landed, like `omp-ui_session_finish` (it settles the session, removes its worktree, and deletes its fully merged branches; `landedOn` names a branch other than the base). Stop, settle, and finish refuse a session waiting for your answer; settle and finish also refuse one that is working. All four refuse sessions another client or you started.

New clients start at **Read only**. A client may start sessions and send messages up to its hourly limit (6 by default; empty means none), and all MCP clients together up to 60 per hour; over a limit the tool answers with a refusal. The limits reset when omp-ui restarts. Stopping, settling, finishing, and waiting never count toward a limit. Unknown, disabled, and missing tokens all answer `401`; a request from a browser page on another origin answers `403`. Every call appears in **Recent MCP calls** with its tool, target, outcome, and duration; prompts, messages, and tokens are never recorded.

A **Dispatch** or **Send** token lets its holder start agent sessions on any ready fleet machine with prompts of its choosing, and a **Read only** token reads the titles and latest replies of every project session. Keep the listener on localhost or behind HTTPS so tokens are not sent in the clear.

## Build the browser bundle for development

Packaged desktop builds include the browser bundle. From the repository root, build it for a development checkout with:

```bash
npm run build:web --workspace @omp-ui/desktop
```

The embedded server can still start when `index.html` is absent or is not a file. The password sign-in page remains available when password authentication is enabled, and authenticated WebSocket behavior remains available for diagnosis. For every authenticated static request, the server asynchronously checks whether `index.html` is a file. When it is absent or not a file, requests for the browser app return `503 Service Unavailable` with a missing-bundle build hint. After the first build or a rebuild completes, reload the same URL to load the current bundle; the listener, credentials, and pairing URL stay unchanged.

The missing-bundle notice in **Settings > Remote access** records availability only when the server starts. It is a historical startup diagnostic, not a live availability check, and may remain visible after the bundle has been built.

## Join a headless member

A machine that runs no desktop app can still be a fleet member: `omp-ui-lite` (the `@omp-ui/host-lite` workspace, [#1010](https://github.com/LankfordAI/omp-ui/issues/1010)) is a plain-Node process that owns its own data dir, spawns omp sessions from the same session code the desktop ships, and answers the very join protocol described above — there is no second protocol. Install it with `packaging/install.sh` (linux-x64 v1, checksum-verified release assets; node-pty unpacked next to the binary), or run it from a checkout with `npm run serve -w @omp-ui/host-lite`.

1. Start it: `omp-ui-lite serve`. The first run mints an access token, persists it with its bind and port in the member's own data dir (`OMP_UI_LITE_HOME`, default `<dataHome>/omp-ui-lite`), and prints the listening token URL — that URL is the pairing URL.
2. On the owner app, open **Settings → Remote instances**, press **Join**, and paste the printed URL exactly as for any other instance: the token rides in it (`…/?t=TOKEN`) and the password field hides itself. Give the member a nickname if you like.
3. The member appears in the sidebar's machine list like a joined desktop app. Its project sessions, dispatch, fleet channels, and opt-in Routines ([#1368](https://github.com/LankfordAI/omp-ui/issues/1368)) behave as documented in [Remote instances](remote-instances.md); desktop-only surfaces (windows, the browser pane host, vaults, artifacts, OS notifications, updates, and host-local settings setters) are simply absent from its channel table — a joiner calling one gets the same `unknown channel` answer an older client gets, never a stub.

`omp-ui-lite status` probes the local listener without touching any session. To opt into 24/7 Routines on the headless host, run `omp-ui-lite routines enable` (optionally with `--warn <usd> --max <usd>`) or set `OMP_UI_LITE_ROUTINES=1` in `service.env`; note that when `OMP_UI_LITE_ROUTINES` is set in `service.env`, it takes precedence on every service restart over prior CLI toggles. The shipped systemd unit (`packaging/omp-ui-lite.service`) plus `loginctl enable-linger` keep it running across logout; the join URL and token never change under it, so a machine joins once.

## Persistent Agents over remote access

Remote browser and Android clients access Persistent Agents only after operator
authentication and only when both the client and owning host have
**Settings → Experimental → Persistent Agents** enabled. Toggling the gate and
entering local credentials remain owner-local only and are never exposed on the
LAN API. Joined hosts with `workspaceVersion: 1` expose templates, connections,
and manual session participation alongside Home, Briefing, and Work queue;
older protocol-1 hosts continue working with an update hint instead of
unsupported controls. Disconnecting or disabling clears client caches and
suspends automatic participation leases after the 60-second heartbeat timeout.

## Managed public HTTPS for Native Multiplayer

For off-network Native Multiplayer sharing without opening Remote access or forwarding ports,
omp-ui provides opt-in **Managed public HTTPS** in the Multiplayer dialog and in
**Settings → Remote access**.

- **Isolated guest-only ingress:** Managed public HTTPS starts a dedicated loopback-only guest
  server (`127.0.0.1:0`) exposing strictly Native Multiplayer guest routes (`/share/*`, guest
  assets, and guest `/ws`). Owner sign-in (`/login`, `/?t=`), discovery (`/healthz?discover=1`),
  webhooks, MCP, Fleet pairing, and Persistent Agent endpoints are never mounted on it.
- **Three providers:**
  - **Self-hosted relay (`@omp-ui/relay`):** Outbound WSS tunnel to your own HTTPS relay server
    (`single-host` default needs no wildcard TLS; optional `subdomain` mode supports multi-host
    teams). See [Self-hosted relay](managed-share-relay.md).
  - **Cloudflare Named Tunnel (`cloudflared-named`):** Stable custom HTTPS hostname on your own
    Cloudflare-managed domain (available on Cloudflare's Free plan). Click **Sign in with
    Cloudflare** once to authorize a domain; omp-ui runs `cloudflared tunnel login` in an isolated
    temporary directory (never touching `~/.cloudflared`), encrypts the origin certificate and
    tunnel credentials in your OS credential store (with an explicit RAM-only fallback when no
    keyring is available), provisions the tunnel and DNS route on first start, and runs
    `cloudflared` with in-memory credentials (`TUNNEL_CRED_CONTENTS`). Subsequent starts reuse the
    same hostname immediately with no `trycloudflare.com` DNS wait.
  - **Cloudflare Quick Tunnel (`cloudflared`):** Zero-VPS ephemeral `trycloudflare.com` fallback
    with explicit TLS-termination and ephemeral-origin disclosure. Prefers a system `cloudflared`
    binary on `PATH` (or `OMP_UI_CLOUDFLARED_PATH`) and otherwise downloads a pinned,
    SHA-256-verified release only after confirmation. Cloudflare can take 15 minutes or more to
    publish a new hostname. omp-ui waits up to 30 minutes and shows its progress. Cancelling and
    starting again gets a new hostname and starts the wait over.
- **Non-destructive:** Enabling or stopping Managed public HTTPS never modifies Remote access
  settings or your configured **Public share URL** (`remotePublicOrigin`). While active, a
  TitleBar chip displays live status and provides one-click **Stop public access**.

## Related guides

- [Settings](settings.md) covers the rest of the Settings surface.
- [Remote instances](remote-instances.md) joins another omp-ui app's sessions into this app's sidebar list, and its projects into the project quick-open, over the same listener and credentials.
- [User guide](user-guide.md) explains the session controls shared by desktop and browser views.
- [Troubleshooting](troubleshooting.md) covers remote connection and authentication failures.
- [Development](development.md) lists the repository build and validation workflows.

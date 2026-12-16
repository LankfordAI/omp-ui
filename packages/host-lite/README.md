# @omp-ui/host-lite

Headless omp-ui fleet member (issue #1010): a Node process that owns its own
data directory, spawns omp sessions with the same session code the desktop
ships, and answers the fleet join protocol over `@omp-ui/server`'s remote
transport. A desktop app joins it exactly like any other remote instance —
there is no second join protocol, and this package has zero Electron imports.

## Run

```sh
omp-ui-lite init [--ceiling <rung>] [--root <path> ...] [--port <n>] [--bind lan|localhost] [--routines]
                                                      # idempotent setup; mints token and prints pairing URL
omp-ui-lite serve                                     # start the member; first run mints a token
omp-ui-lite status                                    # reachable/unreachable probe of the local listener
omp-ui-lite token [--url]                             # print the persisted join token (or tokenized template URL)
omp-ui-lite --version                                 # print the stamped omp-ui-lite version
omp-ui-lite access [status]                           # show Fleet ceiling, project roots, grants, and bind/port
omp-ui-lite access ceiling <observe|dispatch|manage|full|terminal>
                                                      # set host-local Fleet execution ceiling
omp-ui-lite access roots list|add <abs-path>|remove <abs-path>
                                                      # inspect or update allowed Fleet project roots
omp-ui-lite access grants list|set <dispatcherId> <rung|reset>
                                                      # inspect or update per-dispatcher Fleet grants
omp-ui-lite routines [status]                         # show host-local Routines gate, spend defaults, and run counts
omp-ui-lite routines enable [--warn <usd>] [--max <usd>]  # opt into Routines on this host (atomic with optional caps)
omp-ui-lite routines disable                          # pause Routines without reaping live runs
omp-ui-lite routines spend [--warn <usd>] [--max <usd>]   # update host-wide default spend caps (when enabled)
```

Join from an owner app: **Settings → Remote instances → paste the URL**.
Container deployment: [`docker/README.md`](docker/README.md) and [`docker/compose.yaml`](docker/compose.yaml) (`ghcr.io/lankfordai/omp-ui-lite`).
System service: `packaging/omp-ui-lite.service` + `loginctl enable-linger "$(id -un)"`.
Install script: `packaging/install.sh` (linux-x64 v1; checksum-verified release asset,
`session-bundle.mjs`, `package.json`, and `node_modules` unpacked adjacent to the binary in `~/.local/lib/omp-ui-lite/`).
Pass `--service` to install and enable the systemd user unit (with linger and live pairing URL output),
and optional `--ceiling <rung>` / repeatable `--root <dir>` flags to write `~/.local/share/omp-ui-lite/service.env`.

## Configuration

| Variable | Meaning | Default |
| --- | --- | --- |
| `OMP_UI_LITE_HOME` | data root (registry, machine key, instance id, `lite.lock`, `control.sock`) | `<dataHome>/omp-ui-lite[-dev]`, mirroring the desktop root's parent |
| `OMP_UI_LITE_KEY_FILE` | 32-byte key file for the credential cipher (must be mode 0600) | unset → protector chain below |
| `OMP_UI_LITE_CEILING` | boot-time override for `fleetExecCeiling` (`observe`, `dispatch`, `manage`, `full`, or `terminal`; throws on invalid value) | unset → persisted registry value |
| `OMP_UI_LITE_PROJECT_ROOTS` | boot-time override for `fleetProjectRoots` (`:`-separated on POSIX, `;`-separated on Windows; every entry must be a valid non-root absolute path) | unset → persisted registry value |
| `OMP_UI_LITE_BIND` | boot-time override for `remoteBind` (`lan` or `localhost`) | unset → persisted registry value (`lan` on fresh installs) |
| `OMP_UI_LITE_PORT` | boot-time override for `remotePort` (integer `1024..65535`) | unset → persisted registry value (`4677` on fresh installs) |
| `OMP_UI_LITE_ROUTINES` | boot-time override for `routinesEnabled` (`1`/`true` or `0`/`false`; takes precedence on restart over prior CLI toggles when set in `service.env`) | unset → persisted registry value (`false` on fresh installs) |
| `OMP_UI_LITE_OMP` | explicit path to the `omp` binary | unset → searches `PATH` via `resolveOmpBinary` |
| `OMP_UI_LITE_BUNDLE` | explicit path to `session-bundle.mjs` | unset → `../lib/omp-ui-lite/session-bundle.mjs` (SEA), `./session-bundle.mjs`, or `../dist/session-bundle.mjs` |
| `OMP_UI_LITE_CONTAINER` | set `1`/`true` in immutable container images for `packageFormat: "container"` and redeploy-only Fleet upkeep | unset (`false`) |
Settings that mirror the desktop's remote-access page (`remoteEnabled`,
`remoteBind`, `remotePort`, `remoteToken`) persist in this root's registry, not
Electron userData.

## Persistent Agents

Experimental, off by default. Use `omp-ui-lite agents status`, `enable`,
`disable` or `stop-all` on the owner. The local control socket or locked offline
registry is required; the LAN API has no setter. `OMP_UI_LITE_AGENTS` accepts
`1`/`true` or `0`/`false` at boot and prevents conflicting edits. Verify
isolation status before assigning work. Disabling stops owned work, not other
sessions or independent Routines. On restart, overdue checks reconcile first.
See [ownership and recovery](../../docs/architecture.md#persistent-agents-experimental).

Host configuration uses explicit JSON arrays. A minimal example with a local
OpenAI-compatible streaming provider and one reviewed text note:

```sh
export OMP_UI_AGENT_MODELS='[{"model":"inert","account":"fixture","endpoint":"http://127.0.0.1:8090/v1/chat/completions","credentialRef":"OMP_UI_AGENT_KEY_FIXTURE","maxTokens":512}]'
export OMP_UI_AGENT_SOURCES='[{"source":"vault","label":"Replies","root":"/srv/notes","path":"replies.md"}]'
```

Supply the named key separately through protected host configuration. No
OAuth store or ordinary provider variable is forwarded. Model selection is
explicit; an unknown price requires both a bounded daily call and token limit.
Set integer `inputMicroUsdPerMillion` and `outputMicroUsdPerMillion` for a
priced binding. Zero autonomous allowance blocks spending. Direct messages are
separate. Review the selected account, zone, frequency and limits before enabling
work. Grant only the required source. In Team → Responsibilities add a condition,
comparison text and a deadline. Missing evidence never counts as a missing reply.

With Routines enabled and an allowance, “Brief me every weekday at 09:00
America/New_York” creates a private weekday briefing. Review its clock in
Responsibilities. Only unlocked active schedules can be adjusted by the agent;
paused, stopped and deleted schedules require operator action. For a worker,
choose **Ask every time** to approve one local task against the displayed commit,
files and tests. This never grants push or publish. To authorize a worker or
peer status in a scheduled assignment, include the exact grant ID from Settings
in its source quote. Discovery cannot delegate. Quiet hours and Vacation defer
nonurgent notifications, not Home results or the next recurrence.

For tracked Project text use `source: project`, a registered absolute `project`
and a relative `path`. Memory reads require selected bank and row IDs. MCP reads
require a reviewed read-only operation and pinned schema. `OMP_UI_AGENT_WORKERS`
selects a registered project, full commit, approved files and fixed test commands;
Linux file mediation and rootless Podman are required for edits and tests.
`OMP_UI_AGENT_PEERS` selects direct Fleet peers by host and peer ID, pinned HTTPS
origin and fingerprint, approved remote agent IDs and a protected credential
reference. Pair explicitly at both ends. A peer token never authorizes a general
Agents command. No automatic checkout transfer or machine provisioning.

Host Lite runs the same `AgentService` (schema v2, `workspaceVersion: 1`),
owner connections, one-time trials, and manual session participation as Desktop.
Credentials stay local to the Lite host via its protected credentials store or
environment configuration; remote clients cannot write credentials or toggle
the local gate. Turning off Persistent Agents on either the controller or the
Lite owner ends active participation leases and stops new admission without
claiming unacknowledged remote stops.

Use the protected pairing record, not a raw peer token. For Desktop, the
outbound `credentialRef` is the UUID of the pinned joined instance. On Lite,
place the other host’s single-use pinned HTTPS invite in the owner-only file
`<dataDir>/agent-peer-<remoteHostUUID>.invite` (mode 0600); the owner redeems
it for an agent-only credential. Lite’s `credentialRef` is the remote host UUID.
In each `OMP_UI_AGENT_PEERS` entry set `approved: true`, the remote `hostId`,
local inbound `peerId`, `origin`, `tlsFingerprint`, `credentialRef` and
`agents` (remote `agentId` and `label` pairs). Restart after configuration and
grant the matching direction on each host. Removing the pairing revokes the
corresponding access. Workspace **Stop all** reports unreachable owners
separately. Reconnect and stop them explicitly rather than assuming they stopped.

Optional [channels](../../docs/remote-access.md#agent-notifications-and-access)
start disconnected. Connect in Team → Settings, then set `OMP_UI_AGENT_CHANNELS`
entries with `bindingId`, `revision` and a dedicated `credentialRef` beginning
`OMP_UI_AGENT_CHANNEL_`. Rotate the secret and revision together. For Telegram
use a numeric bot ID and `chat.sender.topic` (topic 0 for no topic). No external
account is required. If Telegram polling stops, remove any conflicting webhook
or poller, then choose **Reconnect Telegram** on the same binding. This does not
resend a message whose delivery is uncertain.

Import only exported text snapshots. Review selections and
conflicts before confirming; imported records have no live channels or grants.

## Credentials

Provider keys and machine secrets seal through `src/credentials`: AES-256-GCM,
single-line `v1lite:` envelopes, protectors in priority order
`OMP_UI_LITE_KEY_FILE` → OS Secret Service (seam; deferred) → `<root>/machine.key` (0600).
**Trust boundary:** the file protector is OS-user-grade secrecy — anyone who can
read your home directory can read the key. Same grade as any file-based seal;
there is no secure enclave on a headless box, and this package does not pretend
otherwise. Lite seals and desktop `safeStorage` seals are mutually unreadable by
design (opaque binary vs tagged string; namespaces never overlap).

## What a member answers

Handshake: `instance:identity` (`{ instanceId, version }`) and `state:get`
(full `BackendState`, same shape the desktop builds — the owner's parser is fixed).
Projects resolve and backfill `repositoryKey` so checkouts unify across hosts.
Traffic: only `REMOTE_PROXY_CHANNELS` (see `packages/core/src/remote-instances.ts`)
— tab-routed session traffic, fleet exec/terminal/project/session/provider-key legs
plus `fleet:sessionSummary`, git/branch/worktree control with live `HeadWatcherHub`
(`branch:changed`) and `PullRequestPoller`, composer file/mention/advisor/model-catalog
and session-reference UX, project settings and scoped capabilities/MCP/watchdog/council
controls, favorites, the eight `routines:*` channels, `models:readChat`, and
lineage-confined `plan:read`. Desktop-only surfaces (windows, browser/device panes,
`dir:browse`, `stall:cap`, vaults, artifacts, OS notifications, bare-metal updates),
secondary headless subsystems (`stats:*`, `autoresearch:*`, `session:pack-*`/`ingest-*`,
`auth:export/import-bundle`, `liveAudio:*`/`liveTranscript:*`), and host-local settings
setters (`settings:setRoutinesEnabled`, `settings:setRoutineSpendDefaults`) are
**absent from the table**, not denied. Operator Routines mutations ride the
OS-user-only local control socket (`<dataDir>/control.sock`, mode `0600`) or an
exclusive-lock-guarded offline CLI write when no daemon owns `<dataDir>/lite.lock`.

## Ground rules for contributors

1. Zero edits to `packages/desktop`, `packages/core`, `packages/server` from this
   package's work — the whole point is a blast radius of one directory (#479 lesson).
2. Session behavior comes from current main via `scripts/bundle-session.mjs`
   (esbuild over the desktop sources with Electron leaves shimmed); the bundle
   **fails to build** if the runtime-Electron closure grows — do not paper over
   that failure, fix the seam.
3. No OS-keychain assumptions; no update feed or supervisor here (members are
   disposable by design).

## Tests

`npm run test -w @omp-ui/host-lite` · proof: `node proofs/join-two-instances.mjs`
(two instances, real transport, fake session bundles).

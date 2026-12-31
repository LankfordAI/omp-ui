# Troubleshooting

Start with the symptom you see. These checks use app status and supported controls. Do not edit omp-ui's registry, session JSONL files, or stored credential files.

When an app problem needs a report, export a diagnostic bundle first: **Settings → Advanced → Export diagnostic bundle…**, or the command palette's **Export diagnostic bundle…**. The zip collects the logs, lifecycle breadcrumbs, versions, registry state, and per-project git status in one file, with credentials scrubbed and transcripts excluded unless you tick that option ([Settings → Advanced](settings.md#advanced)). For an app that never starts, there is no dialog to reach — fall back to the raw log paths below.

## `omp` is missing or a new session exits

### Cause

omp-ui normally runs its managed `omp` binary. If no managed copy exists, it can fall back to the desktop app's `PATH` and known install locations. A desktop launch does not necessarily have the same `PATH` as an interactive shell, so `omp --version` in a terminal may test a different binary.

### Check

Open Settings → About. The **omp path** row is the binary omp-ui selected, and the **omp version** row is the version it read. Then open Settings → Updates and check the **omp binary** status. The About path is authoritative for the app.

A managed copy takes precedence over a copy on `PATH`. If About shows a valid binary but the new session reports that no model provider is configured, continue with [A provider or model is missing after desktop launch](#a-provider-or-model-is-missing-after-desktop-launch).

### Fix

On Settings → Updates, choose **Install** when the binary is missing or **Update now** when an update is offered. The app verifies the download before replacing its managed copy. New sessions use the installed binary; a live session keeps the process it already started.

`OMP_UI_OMP_PATH` is only a development override for testing a local `omp` build. It takes precedence over the managed copy and is never replaced — not by a click and not by the below-floor auto-upgrade, which skips a pinned binary entirely. Do not use it to repair an installed app. Developers can find the development workflow in the [development guide](development.md).

## A provider or model is missing after desktop launch

### Cause

Provider keys enter a session's environment when `omp` starts. A desktop launch may not inherit exports from an interactive shell. On Linux and macOS, omp-ui also captures supported provider variables from the login shell once during app startup. Windows has no login-shell capture. A key added after a session started cannot change that running process.

### Check

Open Settings → Providers. If the project already has a session, focus it first so the page can report that project's `.env` source. Each configured row has a source chip:

- `saved here` means omp-ui stored the key in the OS credential store.
- `environment` means the desktop process inherited it.
- `shell profile` means startup login-shell capture found it on Linux or macOS.
- `project .env` means omp-ui found a key in the focused project's dotenv files. omp loads those files itself; omp-ui only reports the key.

A row without a source chip is not configured for that scope. A search-provider key does not provide a model.

### Fix

Add the model provider key through Settings → Providers. If no OS credential store is available, omp-ui refuses the write. On Linux or macOS, export the supported variable from the login shell profile and restart omp-ui. On Windows, set it as a user environment variable and restart omp-ui. Do not edit omp-ui's credential storage.

Spawn a new session after the source chip appears. Existing live sessions keep their original environment. Do not re-enter a key already reported as `project .env`; it already applies to sessions spawned in that project. See [Settings](settings.md#providers) for source priority and storage behavior.

## A remote URL is unavailable

### Cause

Remote access works only while the desktop app is running. The default `localhost` bind is reachable from the same machine only. Other supported causes appear in Settings as a stopped server, a port conflict, or a missing browser bundle in a development checkout.

### Check

Open Settings → Remote access. Confirm that remote access is enabled and the status says **Listening on** the expected port. Copy the displayed **Connection URL** rather than reconstructing it. For another device, confirm that **Bind address** is **Local network**. If the status is an error, use the message shown there; `port … is already in use` identifies a port conflict.

A packaged release includes the browser bundle. A `503` response that says the bundle is missing applies to a development build. The missing-bundle notice in Settings describes availability when the server started, not its current availability.

### Fix

Keep the desktop app open. For another device, change the bind address to **Local network**, then use the newly displayed connection URL. Choose another port in the supported range if the current port is in use.

For a development checkout with a missing bundle, run this exact command from the repository root:

```bash
npm run build:web --workspace @omp-ui/desktop
```

After the build completes, reload the same connection URL. The server checks bundle availability on each authenticated static request, so no remote-access restart is needed. Remote access uses plain HTTP; read the exposure and sign-in guidance before enabling a LAN bind in [Remote access](remote-access.md).

## A Cloudflare Quick Tunnel stays on "Waiting for Cloudflare DNS"

### Cause

Cloudflare sometimes publishes new `trycloudflare.com` hostnames late. The tunnel is already running, but its hostname does not resolve until Cloudflare adds it to DNS. This can take 15 minutes or more. omp-ui keeps the same tunnel and hostname for up to 30 minutes.

### Check

The **Hostname in Cloudflare DNS** step shows how long omp-ui has waited and what Cloudflare's nameservers last answered. To ask a nameserver yourself, replace `NAME` with the hostname shown in the panel:

```bash
dig @kevin.ns.cloudflare.com NAME.trycloudflare.com
```

`NXDOMAIN` means Cloudflare has not published the hostname yet. Do not open the link in a browser to test it. An early visit can make your DNS remember the hostname as missing for about a minute.

The `[managed-share]` lines in `main.log` record the hostname, the DNS result, the wait time, and any failure. On Linux:

```bash
grep '\[managed-share\]' ~/.config/@omp-ui/desktop/logs/main.log
```

### Fix

Leave the tunnel running. You can close the dialog, and the title bar chip keeps showing the wait. Cancelling and starting again gets a new hostname and starts the wait over.

If omp-ui stops after 30 minutes, wait a while before trying again, or switch to a **Cloudflare Named Tunnel** (using your own Cloudflare-managed domain), a [self-hosted relay](managed-share-relay.md), or a stable **Public share URL**.

## A Cloudflare Named Tunnel reports a DNS conflict or zone mismatch

### Cause

- **DNS conflict (`code: 1003`):** A DNS record already exists in Cloudflare for the custom hostname you entered. By default, omp-ui refuses to overwrite existing DNS records.
- **Zone mismatch:** The hostname you entered does not belong to the Cloudflare domain you selected during **Sign in with Cloudflare**.
- **Deleted or revoked tunnel:** The tunnel was deleted in the Cloudflare Zero Trust dashboard or the origin certificate was revoked.

### Fix

- **DNS conflict:** Choose a different subdomain, delete the conflicting record in Cloudflare DNS, or enable **Replace existing DNS record if one already exists** and retry.
- **Zone mismatch:** Click **Sign out**, click **Sign in with Cloudflare**, and authorize the Cloudflare domain that matches your custom hostname.
- **Deleted or revoked tunnel:** Click **Reset tunnel** to provision a fresh tunnel while staying signed in, or click **Sign out** to re-authorize your Cloudflare account.

## A remote view says "Reconnecting" after a phone locks or opens the camera

### Cause

Opening the system camera or file picker, or locking the phone, backgrounds the browser tab. Mobile browsers commonly suspend or discard the tab, which drops its two WebSockets. This is expected platform behavior, not a server fault.

### Expected behavior

The strip shows **Reconnecting** for a few seconds while the page redials both connections. When they re-pair, the view recovers on its own: open tabs return, the composer keeps its draft (including a photo you just took), and transcripts refill from the host. A terminal tab shows its last painted frame until new output arrives — bytes missed while the link was down are not replayed. The view only offers **sign in again** when the credential was actually revoked (the password changed or the token was regenerated) — never for a camera round-trip or a screen lock.

### Fix

None needed: keep the strip visible and wait a few seconds. If it stays up after you return to the network, reload the connection URL once; the page restores its own open tabs on a browser client.

## A session started on a joined remote host never leaves the boot skeleton

### Cause

The new tab paints the boot skeleton, the composer shows the restarting placeholder, and the model chip says no models are available on the host — then, after 60 seconds, a boot-stall banner (or, on a fresh plan handoff, a 15-second notice that the fresh session never finished starting). Before the fixes for issues #907 and #1636, a host could emit the session's first `ready` frame before publishing the session record via `state:changed` — both when adopting from the warm session pool (#907) and on cold fresh spawns when a large session registry slowed `state:changed` past child startup (#1636) — so this app routed the tab's boot commands to itself and they were lost.

### Check

On the remote host, open the logs folder and read `breadcrumbs.log`: a `warm-adopt` line for the stuck tab's id (or a `spawn-attempt` → `session-spawn` gap longer than ~400 ms on a cold spawn) confirms this cause. Then compare both apps' versions in Settings → About.

### Fix

Update both apps to a build that contains the fixes for issues #907 and #1636 and restart them into it; the host owns the ordering, and the joining app also provisionally tracks newly spawned remote tab ids. A stalled tab can be recovered without restarting: close it and open the session again from the sidebar.

## A dismissed update card does not return

### Cause

Choosing **Later** remembers the dismissal for that exact offered version. omp-ui updates and managed `omp` updates have separate cards, launch-check switches, and dismissal records. A managed-omp **Later** never sticks while the installed binary is below the version omp-ui requires: that card returns every launch, because the offer is a requirement.

### Check

Open Settings → Updates. Inspect the omp-ui and omp binary sections separately. A remembered offer appears as **Dismissed:** followed by its version. The status line also reports manual check errors, available updates, and the installed version.

### Fix

Choose **Re-offer** in the matching section. It clears that dismissal and immediately checks again. Use **Check now** when there is no dismissed row. A dismissal never suppresses a later version.

See [Releases](releases.md) for the supported update paths on Linux and macOS and for the Windows preview.

## A session is absent from the sidebar

### Cause

The sidebar lists owned sessions only: sessions launched by omp-ui and sessions produced in the same process by `/new` or `/branch`. A session launched by running `omp` in a terminal is outside that scope, even when its working directory is a registered project.

The main list shows only running sessions. Every session with no process — dormant, hibernated, archived, or missing — sits under the collapsed **Settled** section at the bottom of the sidebar. The search box at the top can also hide a session whose title, plan, project, and machine name do not match.

### Check

Clear the search box and open **Settled (N)**. Confirm that the project path is registered and that omp-ui launched the session. Closing a tab only hides its view; its owned session remains in the sidebar, and selecting it resurfaces the tab.

### Fix

Register the project, then start the session from the project quick-open (**New session** in the sidebar header): `Enter` on the project row, or **New terminal session** or **New session…** on its project page. omp-ui does not import terminal-created history. Do not add records to the registry or move or edit session JSONL files to make one appear.

See [The session list](user-guide.md#the-session-list) for how the sidebar orders and splits sessions, and [Projects and sessions](user-guide.md#projects-and-sessions) for the owned-session scope.

## A Plan, advisor, omp, Memory, provider, or MCP change looks stale

### Cause

These controls apply at different times. Settings → General also contains defaults for future sessions, while each live session has its own Plan and advisor state. omp and Memory values are layered, and a project value can override a global value saved through Settings.

### Check

Use the timing category for the control you changed:

| Control | When it applies | What to check |
| --- | --- | --- |
| Advisor auto-reply | Immediately in open native transcript tabs | This controls replies to late advisor findings, not whether the advisor is enabled. |
| Plan format | The next time a native session enters Plan mode | It does not rewrite a plan already in progress. |
| Default agent mode | A new native session | It does not change a live or resumed session or a terminal tab. |
| Default compaction method | A fresh native session captures it; later resumes reuse that capture | It does not change a live session or any terminal-origin session. “omp configured default” defers to omp's global/project `compaction.methodOrder`. The method list (and its descriptions) tracks the installed omp binary, so an omp update can add or remove methods; a captured method the binary no longer publishes is ignored at spawn and the session defers to omp's configured order. |
| Default advisor | A new session with no remembered advisor state for that project | A project's last-used advisor setting wins. |
| Live Plan or advisor control | The current session | Change it in the session controls. An advisor change respawns that session so `omp` can bind it at process start. |
| omp model roles, omp advisor configuration, and Memory settings | The next session spawn | Settings writes the global layer. A `project` chip means the focused project's layer is still effective. Follow the installed omp description for other omp settings. |
| Provider key | The next session spawn | Check the source chip for the focused project. |
| MCP toggle | The next session spawn, or immediately in a live session that reloads MCP | Check whether the MCP manager is scoped to a working tree or to global configuration. A worktree session's manager is scoped to its checkout, which resolves the project's `.omp/` through a symlink. |

### Fix

For a live session, use its Plan and advisor controls instead of changing a default. For future sessions, change the matching General setting; toggle the advisor in a session from that project if you want to replace its remembered advisor state.

Focus a session from the affected project before checking omp, Memory, Providers, or project MCP settings. If an omp or Memory row has a `project` chip, the global write succeeded but the project's `.omp/config.yml` still wins; change or remove that project override instead of editing omp-ui state. Spawn a new session after a process-bound omp, Memory, or provider change. For MCP, open the manager from the live session and choose **Reload MCP in this session**, or apply the change to the next session.

See [Settings](settings.md) for layer and timing details and [User guide](user-guide.md) for live session controls.

## omp-ui won't start (Linux)

### Cause

An app-menu launch runs the AppImage with `Terminal=false`, so a failure before Electron starts — the AppImage runtime, or shared-library loading — shows no error. The window also never appears if a previous omp-ui process is still alive: omp-ui is single-instance, and a second launch exits silently while the first instance keeps the single-instance lock.

### Check

Run the AppImage from a terminal so the error is visible:

```bash
~/.local/bin/omp-ui.AppImage
```

Anything stuck holding the single-instance lock:

```bash
pgrep -a omp-ui
```

If a process is listed, it is the previous instance; a new launch exits while it lives. Architecture sanity (the Linux build is x64-only):

```bash
uname -m
```

If a process runs but no window appears:

```bash
tail -50 ~/.config/@omp-ui/desktop/logs/main.log
```

### Fix

| Terminal signature | Fix |
| --- | --- |
| FUSE mount error text (`dlopen(): error loading libfuse.so.2`, `No suitable fusermount binary found`, `Cannot mount AppImage`) | Applies to direct launches only (terminal or file manager) — the application-menu entry avoids FUSE entirely. Re-run the installer to get the current static-runtime AppImage. For direct launches, `sudo apt install fuse3`, or run `APPIMAGE_EXTRACT_AND_RUN=1 ~/.local/bin/omp-ui.AppImage`. |
| `error while loading shared libraries: …` | Re-run the installer; it verifies the Electron binary's system libraries and prints the exact `sudo apt install …` command. Older installers: install the package that provides the named library. |
| `Exec format error` | The machine is not x64. The Linux build is x64-only. |
| Silent immediate exit | A previous omp-ui instance is still alive and holds the single-instance lock. Find it with `pgrep -a omp-ui`, kill it, then relaunch. |

## A release download needs verification

### Cause

The Linux installer downloads `SHA256SUMS.txt` and verifies the AppImage automatically. Manual downloads need the matching release manifest. A checksum verifies downloaded bytes against that manifest; it does not by itself establish publisher identity.

### Check

Use assets only from the project's GitHub Releases page. Confirm the platform and architecture before installing. Linux AppImage and macOS builds are supported. Windows is an unsigned preview; macOS is signed and notarized.

### Fix

For Linux, use the supported [`packaging/install.sh`](../packaging/install.sh) command from [Getting started](getting-started.md). For a manually downloaded AppImage or preview asset, follow the checksum procedure in [Releases](releases.md) rather than copying a command from elsewhere. Stop if the selected asset does not match its manifest entry.

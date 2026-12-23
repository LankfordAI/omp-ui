# Releases and updates

This guide explains what users receive from a release and how maintainers publish one. For installation, start with [Getting started](getting-started.md). See [Architecture](architecture.md) for the boundary between the Electron desktop app and the managed `omp` binary.

## Unreleased

- **omp 19.8.11 harness floor & release triage**: raised `MIN_SUPPORTED_OMP` to omp 19.8.11 (via 19.8.6), so an installed omp below it auto-upgrades the managed copy at launch, and adopted the omp 19.8.3–19.8.11 release triages (#1834, #1842, #1854, #1867, #1875, #1880, #1881, #1890).
- **omp 19.8.3–19.8.11 settings, providers & live voice**: Settings and provider surfaces cover omp 19.8.3–19.8.11, including `providers.deltaTunnel` (replacing retired `providers.stencilDeltaTunnel`), `extendedContext`, `plan.enabled`, `btw.inject`, `spotlight.experiment.enabled`, `tools.artifact*`, `paste.autoFileThreshold`, `live.idleStopMinutes`, `task.promptCacheFanout`, `display.requestStatusDelaySeconds`, `task.capEffortAtParent`, `tools.agentCursorStyle`, `modelRoleStorage`, `thinkingTitles` live streaming disclosures, `providers.fireworksTier`, and `live.model` (GPT-Live 1.1 / Grok Voice 3.0 with local host-audio routing); the Providers page adds SubQ, Sarvam, Neuralwatt, and Fireworks Nexus entries, and Session HUD / limits render metered kWh/USD windows and omp 19.8.3 `get_state` status fields (#1835, #1836, #1838, #1839, #1843, #1853, #1868, #1869, #1876, #1877, #1878, #1882).
- **omp 19.8.7–19.8.11 `/loop`, RPC-native `/goal`, todos & mid-turn asides**: added `/loop` over RPC with `LoopChip` progress, **Abort & pause** controls, and idle-hibernation veto; forwarded `/goal` and `/guided-goal` natively over RPC with `/goal budget` and `<rough-goal>` draft recognition; wired `todo_updated` RPC events into the native transcript; added `Alt+S` (`foldAside`) and `Alt+I` (`sendBtwSteer`) shortcuts for parked/folded mid-turn asides and steers; and retained native RPC plan-frame compatibility while keeping the `omp-ui-plan` extension as the default plan driver (#1837, #1870, #1872, #1873, #1879, #1891).
- **Session card replaces inspector rail & relocated context controls**: replaced the native tab's inspector rail with one floating/dockable **Session card** ([ADR-0114](adr/0114-session-card-replaces-inspector-rail.md)) holding Machine load, Open in, Branch, agent-driven Commit all, Changes, and Agents plus Todos, Agents, Jobs, Plans, Swarm, Side questions, and Session details pages; moved the context meter, compaction threshold notch, **Compact now**, and **Auto-compact** into **Session details**, removed the wide desktop `GaugeChip`, and aligned the docked card's transcript scrollbar to the right edge (#1883, #1892, #1893).
- **Continue a session on another fleet host**: added cross-host **Session handoff** ([ADR-0112](adr/0112-session-handoff-carries-worktree-through-fleet-git-bundle.md)) to move an owned session — carrying its transcript, worktree state via git bundle, and lineage — onto another joined desktop host while marking the source row read-only with **Moved to** / **Open on** navigation (#1858).
- **Firefox Companion (experimental)**: opt-in local desktop integration ([ADR-0113](adr/0113-firefox-companion-transport-and-native-worker.md)) pairing real Firefox profiles and containers over an authenticated loopback WebSocket with an isolated native accessibility worker for opt-in toolbar add-on UI (#1862).
- **Remote-first mobile surface (Triage Deck)**: added a dedicated remote-first mobile shell for Android and narrow remote web clients with **Triage**, **Sessions**, and **Hosts** views, host-filtered attention and Ready counts, and foldable-aware docked transitions (#1851).
- **Persistent Agents UI redesign & agent authoring tools**: redesigned the Persistent Agents workspace with consolidated Team/Home chrome, Markdown replies, frosted composer shell, and a closed-by-default resizable drawer + right icon strip; added `omp-ui_agents_list`, `omp-ui_agents_propose_create` (RAM-only prefilled create form), and fenced `omp-ui_agents_update` host tools gated to interactive non-private native sessions (#1841, #1866).
- **Session secrets, checkout PR links, Clean mode & performance**: keeping a held session secret now reuses it automatically for the rest of the session; checkout sessions automatically link pull requests opened via `gh pr create`; Clean transcript mode preserves completed assistant replies across multi-phase turns; and renderer, main, and core hot paths coalesce streaming deltas, narrow Zustand subscriptions, and cache/index disk reads (#1840, #1846, #1857, #1874).

## Choose a download

A stable release has exactly five distributable files. Replace `<version>` with the tag version without its leading `v`.

| Platform | Status | File | Use |
|---|---|---|---|
| Linux x64 | Supported | `omp-ui-<version>.AppImage` | Install and run omp-ui |
| Windows x64 | Unsigned preview | `omp-ui-<version>-windows-preview-x64-setup.exe` | Per-user NSIS installer |
| macOS Apple Silicon | Supported | `omp-ui-<version>-mac-arm64.dmg` | Install omp-ui |
| macOS Apple Silicon | Supported | `omp-ui-<version>-mac-arm64.zip` | Squirrel.Mac update payload |
| Android | Signed preview, Android 10+ | `omp-ui-<version>-android.apk` | Install manually on an Android device |

The macOS packages are Developer ID signed and notarized. [Issue #124](https://github.com/LankfordAI/omp-ui/issues/124) closed with that acceptance verified — notarized tagged artifacts and a physical-Mac self-update — so macOS is a supported release platform. Intel Macs are not supported: the Intel build was dropped in [issue #908](https://github.com/LankfordAI/omp-ui/issues/908). On an Intel Mac, electron-updater skips arm64 files, so the update check finds no ZIP it can install and reports an error; it never installs the Apple Silicon build.

Linux uses AppImage as its sole first-party supported format. Community packages may exist, but the project does not support them. The policy and cutover history are recorded in [ADR-0011](adr/0011-appimage-only-linux-distribution.md).

Install or repair the supported Linux release without root:

```bash
curl -fsSL https://raw.githubusercontent.com/LankfordAI/omp-ui/main/packaging/install.sh | bash
```

The installer verifies the AppImage against `SHA256SUMS.txt`, writes it to `~/.local/bin/omp-ui.AppImage`, and creates the per-user desktop entry and icons. Before touching an existing install it verifies the Electron binary's system shared-library dependencies on the staged AppImage and, if any are unresolvable, stops with the exact `sudo apt install …` command to run first. The AppImage is built with the static AppImage runtime (no FUSE2 dependency), and the installer's menu entry falls back to the runtime's extract-and-run mode when the system provides no FUSE mount support.

## Understand the release files

The five distributables ship with six supporting files, plus three headless fleet member files, for 14 stable release assets in total:

- `latest-linux.yml` names the AppImage and supplies its SHA-512 update metadata. The AppImage blockmap is embedded, so Linux does not publish a separate blockmap file.
- `latest.yml` names the Windows installer and supplies its SHA-512 update metadata.
- `omp-ui-<version>-windows-preview-x64-setup.exe.blockmap` supports the NSIS differential download.
- `latest-mac.yml` names the Apple Silicon DMG and ZIP, with their sizes and SHA-512 digests. The ZIP is the Squirrel.Mac update payload.
- `SHA256SUMS.txt` contains one SHA-256 line for each of the five distributables, including the APK.
- `SHA256SUMS-macos-arm64.txt` covers the DMG and ZIP. The workflow creates it during platform verification, then creates the combined manifest after all platforms finish.
- `omp-ui-lite-linux-x64` is the headless fleet member's single-file binary and `omp-ui-lite-linux-x64.sha256` its checksum; `host-lite-node-pty-linux-x64.tgz` unpacks `package.json`, `session-bundle.mjs`, and `node_modules` adjacent to the binary. These stay out of the update-manifest lanes; `packages/host-lite/packaging/install.sh` downloads exactly these names on both stable and `OMP_UI_LITE_CHANNEL=nightly` (see [issue #1010](https://github.com/LankfordAI/omp-ui/issues/1010), [issue #1372](https://github.com/LankfordAI/omp-ui/issues/1372)).
- Official Host Lite OCI container image (`linux/amd64`) published to `ghcr.io/lankfordai/omp-ui-lite` with tags `:v<version>`, `:<version>`, and `:latest` on stable releases (plus Buildx provenance & SBOM attestations), and `:nightly` and `:<nightly-version>` on nightly runs ([#1372](https://github.com/LankfordAI/omp-ui/issues/1372)). Prune old untagged/superseded nightly image manifests periodically in GHCR package retention settings.

The SHA-256 manifests and update metadata detect corrupt or substituted bytes. They do not establish publisher identity. macOS gets publisher identity from Developer ID signing and notarization. The Windows preview has no equivalent trusted Authenticode signature yet.

### Android APK distribution and signing

Download `omp-ui-<version>-android.apk` from a stable GitHub Release, check its
`SHA256SUMS.txt` entry, and allow installation from the downloading app when
Android asks. Later release APKs install over the existing release-signed app
without clearing its sign-in or saved host data. A debug-signed installation
cannot be upgraded to this different signing identity: moving from development
builds requires a one-time uninstall/reinstall, which removes local app data.
No workflow or installer uninstalls it automatically.

The APK uses the desktop tag's stable `major.minor.patch` version. Android's
`versionCode` is `major * 1,000,000 + minor * 1,000 + patch + 1`; major is limited
to 0–2099 and minor/patch to 0–999, keeping codes ordered and within Play's
2,100,000,000 limit. Prerelease/build-suffix versions are refused. Publishing
an APK with every stable tag does not require users to reinstall for hosted-UI
changes: those arrive on reload or reconnect. Android has no in-app APK updater,
and the APK never enters Electron's `latest*.yml` feeds. Nightly remains
desktop-only.

The Android release lane requires these repository settings:

| Setting | Type | Purpose |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | Actions secret | Base64-encoded PKCS12 release keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Actions secret | Store/key password; alias is `omp-ui-android` |
| `ANDROID_SIGNING_CERT_SHA256` | Repository variable | Pinned public certificate digest: 64 hexadecimal characters, without separators |

Release builds fail without the key, password, or explicit version. The workflow
decodes the key to an owner-only runner-temporary file, disables Gradle caching
for the signing lane, and removes the key on exit. `android/scripts/verify-release.mjs`
runs `apksigner verify` and checks the signer against the pinned digest, the
application ID, version name/code, and absence of the debuggable manifest flag
before the canonical APK can be uploaded. Pull-request jobs receive no signing
secrets and build the debug variant on a GitHub-hosted runner.

Both Android workflows explicitly select `platform-tools` for SDK setup, then install platform 36 and build-tools 36.0.0. Do not restore the setup action's default `tools` package: that retired SDK package is no longer available.

Keep a recoverable offline backup of the encrypted keystore **and its password**
in trusted backup/password-manager storage before public distribution. GitHub
secret values cannot be downloaded as a recovery mechanism. Do not generate a
replacement key for each release, commit credentials, or print them in CI logs.

For eventual Play Store distribution, keep application ID
`ai.lankford.ompui.android` and enroll the existing app-signing key in
[Play App Signing](https://developer.android.com/studio/publish/app-signing),
then use a separate upload key for Play submissions. This preserves signing
continuity between GitHub APKs and Play installs; Play uses Android App Bundles
(`.aab`) rather than the manually installed APK. No Play upload is configured yet.

To verify one downloaded file, place it beside `SHA256SUMS.txt` and select only its line. For example:

```bash
grep 'omp-ui-.*\.AppImage$' SHA256SUMS.txt | sha256sum -c -
```

On macOS, verify the Apple Silicon DMG with:

```bash
grep 'omp-ui-.*-mac-arm64\.dmg$' SHA256SUMS.txt | shasum -a 256 -c -
```

Continue only when the selected file reports `OK`.

## How application updates behave

Packaged Linux, Windows, and macOS builds check their update train in the background at launch when the omp-ui launch check is enabled: the stable train, the default, reads the latest stable GitHub release, and the nightly train checks both the rolling `nightly` prerelease and the latest stable release in parallel, following whichever is newer (Settings → Updates, *Update train*). The command palette can run the check on demand. Drafts and prereleases never qualify for the stable train. Background lookup, metadata, and download failures stay silent, as do no-update results. An on-demand check reports its staging progress and failures, including those of a download a background check already started. Development builds and builds without a valid stamped version do not check.

AppImage, NSIS, and macOS installs use `electron-updater`. A background check downloads and verifies a newer release before the update card appears:

- AppImage uses `latest-linux.yml` and its embedded blockmap.
- NSIS uses `latest.yml` and the matching `.exe.blockmap`.
- macOS uses `latest-mac.yml`; Squirrel.Mac applies the ZIP that matches the Mac's architecture.

A staged update does not install silently. `Restart now` asks for confirmation when live sessions exist, then quits, installs, and relaunches. `Install when I quit` arms the staged update for the next natural quit and can be undone. A natural quit still goes through the live-session quit guard. Once the user confirms a quit, omp-ui stops its processes; neither update choice preserves running work. After the relaunch, omp-ui reopens the tabs whose sessions were live when it quit; a session that was hibernated or had exited stays dormant in the sidebar.
On macOS, the wrapper download completes before Squirrel.Mac finishes its native preparation. After `Restart now`, omp-ui immediately displays `Applying update…` and removes the update actions. The app may remain open for several minutes while a large ZIP is prepared, then quits and relaunches automatically. A native preparation failure remains visible as an update error instead of leaving an apparently inert restart control.

`Later` on an available offer remembers that release version during background checks. After an auto-updatable package is staged, `Later` only hides the ready card; it does not remove the staged download or undo `Install when I quit`. A manual check bypasses a remembered dismissal. Switching trains clears a remembered dismissal, disarms `Install when I quit`, cancels a download still in flight on the old train, and re-checks quietly on the new train, so a switch always offers rather than reporting a false up to date.

### Legacy Linux installs

The project stopped publishing deb, rpm, and standalone Flatpak packages after v0.4.0. Those packages cannot find a same-format asset in current releases, so their old update path fails closed with `expected asset missing from release`.

Migrate once by running the canonical installer:

```bash
curl -fsSL https://raw.githubusercontent.com/LankfordAI/omp-ui/main/packaging/install.sh | bash
```

After migration, updates use the supported in-place AppImage path. The skipped bridge release and the reason it was safe to remove the three legacy formats are documented in [ADR-0011](adr/0011-appimage-only-linux-distribution.md).

### Managed omp updates

omp-ui updates its managed `omp` binary separately from the desktop application. It checks the npm registry at launch when that check is enabled, or on demand from `Check for omp updates`. A missing binary offers `Install`; an older binary offers `Update now`.

An optional update never downloads without that click. The one exception is the harness floor: when the installed binary is older than the version omp-ui requires (`MIN_SUPPORTED_OMP`, 19.8.11), the launch check downloads and installs the latest release automatically. **Auto-upgrade** on Settings → Updates opts out, and a binary pinned with `OMP_UI_OMP_PATH` is never touched. omp-ui downloads to a temporary path, verifies that the candidate runs as `omp --version`, and atomically replaces the managed copy. A failure leaves the previous binary in place. Live sessions keep the binary they already started with; only new sessions use the installed version. The omp and omp-ui launch checks have separate switches.

The managed-install root's `manager.json` declares omp-ui ownership so OMP 18.16 and newer refuse their own automatic and manual self-update paths (#1062). Pins are never stamped. An existing manifest naming a different installer, or one that cannot be read or parsed safely, is preserved and reported rather than overwritten. If a fleet download has already replaced the binary, a subsequent stamping failure is a warning on the successful installation; the owning host still refreshes its binary state.

### Nightly builds

The [Nightly workflow](../.github/workflows/nightly.yml) is manual-dispatch only:
nothing schedules it, and no push or pull request triggers it. A dispatch resolves
its `ref` input (default `main`) to one commit and refuses it unless that commit
is reachable from `main`, `develop`, or a stable `v*` tag — a fork PR head, a
feature branch, or the rolling `nightly` tag itself never reaches a lane (issue
#627). The trusted tip is then packaged for Linux x64, Windows x64, and macOS
arm64 under the version `<latest-stable>-nightly.<UTC date>T<UTC time>.<short SHA>` —
the base follows the latest stable release, never the tree version. The files
are delivered two ways: as 14-day run artifacts, and on one rolling *prerelease*
GitHub Release named `nightly`, which each run deletes and recreates at the
packaged commit. The macOS lane receives its signing and notarization secrets
by name from each caller; no workflow uses `secrets: inherit`.
The release body lists the changes since the previous nightly: each issue or
pull request the range's first-parent commit subjects cite, with its title, or
the commit subjects themselves when no cited number resolves (issue #922).

The rolling `nightly` release also carries the three Linux Host Lite assets (`omp-ui-lite-linux-x64`, `omp-ui-lite-linux-x64.sha256`, `host-lite-node-pty-linux-x64.tgz`) alongside the desktop distributables, and `container-x64` publishes `ghcr.io/lankfordai/omp-ui-lite:nightly` and `ghcr.io/lankfordai/omp-ui-lite:<nightly-version>`. This rolling release does not include an Android APK; Android publication is currently limited to stable tags and uses the same persistent release certificate.
The `nightly` release carries the update feeds a stable release carries —
`latest-linux.yml`, `latest.yml`, `latest-mac.yml`, and the NSIS blockmap — so
the nightly train's in-app check and staged installs work end to end; the
workflow asserts the feeds are present before finishing. The prerelease flag,
not feed absence, is what keeps nightlies off the stable train: the `nightly`
release stays invisible to `releases/latest`, to `packaging/install.sh`, and
to the stable train's update check. On the nightly train, the updater checks both
the rolling `nightly` prerelease and the latest stable release in parallel and
follows whichever ranks newer under nightly-train ordering (issue #1245): a
newer stable release beats an older nightly, while a same-base or newer nightly
beats stable (issue #493). On the stable train, the bare stable release outranks
a same-base nightly prerelease, so a nightly install switched back to stable is
offered the stable build and returns to it. Staging keys `setFeedURL`,
`allowDowngrade`, and `allowPrerelease` on the winning release's source
(`nightly` vs `stable`) rather than the configured train: a nightly install
promoting to a newer stable release stages from the GitHub provider with
`allowPrerelease` and `allowDowngrade` set to `false` (issue #568), because left
to itself the GitHub provider infers a release channel from the installed
prerelease version and finds no matching tag for the rolling `nightly` release.

## Publish a release

The [release workflow](../.github/workflows/release.yml) runs for every pushed `v*` tag. The [electron-builder configuration](../packages/desktop/electron-builder.yml) defines the platform targets and the explicit Windows and macOS names. `packaging/install.sh` defines the AppImage name expected by the supported Linux installer.

Before tagging, run `npm run lint && npm run typecheck && npm test` from the project root. ESLint excludes generated Android Gradle build output (`android/**/build/**`), including test-report JavaScript, while continuing to check authored verification scripts under `android/scripts/`.

The tag is the release version. Each desktop platform job strips its leading `v`, compares the result with `packages/desktop/package.json`, and runs the workspace-scoped `npm version <version> --no-git-tag-version` only when they differ. Running from the repository root updates the workspace package and its root lockfile entry together in that job's checkout. Android instead reads the version from `-PreleaseVersion=<version>` without rewriting its Gradle source. The workflow does not create another tag, commit the stamped files, or push them back to the source branch.

The jobs run in this order:

1. `prepare` runs on a GitHub-hosted runner with no checkout. It creates the GitHub release as a **draft** if it does not exist yet, with `--verify-tag`, a title equal to the version without `v`, and empty notes. A tag missing on the remote fails here and every lane is skipped. Every other job depends only on `prepare`, so the platform lanes start together once the draft exists.
2. `release-linux` runs on the org's self-hosted Linux pool (`[self-hosted, gfx1201]` — the runners register with labels `linux,rocm,gfx1201`); the container comes back warm between jobs, so the lane installs its dependencies fresh on every run. If a lane is pointed at a label no registered runner serves, it queues forever rather than failing (issue #631). It runs the repository typecheck and tests, runs the Electron-runtime `node-pty` smoke, stamps the version, builds the AppImage, and requires exactly one AppImage plus a `latest-linux.yml` that names it and contains SHA-512 metadata. It then uploads the AppImage and Linux metadata into the draft.
3. `release-notes` checks out the full history, resolves the previous tag with `git describe --tags --match "v*" --abbrev=0 <tag>^` (the `v*` match keeps the rolling `nightly` tag of issue #480 out of the range math), lists the PRs merged between the two tags, groups commits by the issue or PR their subjects reference, lifts the tag's `## Unreleased` bullets into `## Highlights`, and writes the result into the draft. The summary sentence counts keyed entries plus reference-free commits (issue #784), so it matches the row count under What's Changed even when commit subjects omit issue refs. A failure of this job never blocks publishing: a published release with no notes beats a finished release stranded in draft, where the updater cannot see it.
4. `package-macos` builds the Apple Silicon package on a `macos-15` runner; there is no Intel build (issue #908). The job installs dependencies, runs the `node-pty` smoke, stamps the version, and packages one DMG and one ZIP from the shipped `node-pty` prebuild without rebuilding it. Packaging uses the Developer ID certificate from `CSC_LINK` and `CSC_KEY_PASSWORD`. The release command disables electron-builder's built-in one-attempt notarization. A retrying `notarytool` script then submits the DMG with the Apple credentials, staples the app and DMG, and rebuilds the ZIP around the stapled app. Stapling retries transient ticket-lookup failures with the same backoff schedule (issue #856). Verification requires one thin app and `prebuilds/darwin-arm64/pty.node`, a valid Developer ID signature from `APPLE_TEAM_ID`, Gatekeeper acceptance, and a valid app staple. The validation step retries transient ticket-lookup failures with the same backoff schedule as stapling (#879). The job then uploads its DMG, ZIP, and `SHA256SUMS-macos-arm64.txt` directly into the draft; the macOS Preview and Nightly workflows call the same reusable workflow without a `release_tag` and receive the files as a `macos-package-arm64` artifact instead.
5. `test-windows` and `release-windows` run on the org's self-hosted Windows pool (`[self-hosted, windows-fleet]`, issue #1896). `test-windows` runs the core and desktop Windows test suites; `ci.yml` runs on Linux only — the self-hosted runner for same-repo events, a GitHub-hosted `ubuntu-latest` runner for fork pull requests (issue #626) — so `test-windows` (alongside Nightly's `windows-x64` job) is the project's Windows test coverage. `release-windows` runs beside it: it installs dependencies, runs the `node-pty` smoke against the `win32-x64` prebuild, stamps the version, and packages NSIS with certificate discovery disabled. No MSVC toolchain is installed and nothing is rebuilt. Verification requires the unpacked app, x64 native modules, and ConPTY support files. The job then requires exactly one installer, its matching blockmap, and a `latest.yml` that names the installer and contains SHA-512 metadata before uploading all three. It performs no Authenticode signing; this is the unsigned preview accepted by [ADR-0015](adr/0015-unsigned-windows-nsis-preview.md).
6. `release-android` uses a GitHub-hosted Ubuntu runner, JDK 21, SDK platform 36, and build-tools 36.0.0. It runs verifier regressions, builds/signs the release variant, runs release unit tests and lint, and verifies the signature, pinned certificate, package ID, non-debuggable manifest, and tag version before uploading `omp-ui-<version>-android.apk` into the draft.
6b. `release-container` builds `packages/host-lite/Dockerfile` (`linux/amd64`) on `ubuntu-latest`, runs `packages/host-lite/scripts/smoke-container.mjs` against the candidate image, and pushes the verified image with provenance and SBOM attestations to `ghcr.io/lankfordai/omp-ui-lite` (`:v<version>`, `:<version>`, `:latest`).
7. `release-manifest` depends on successful Linux, macOS, Windows, Android, and `test-windows` jobs, and waits for `release-notes` to finish without gating on its result. It downloads exactly one AppImage, one DMG, one ZIP, one Windows installer, and one Android APK. It rejects missing or duplicate artifact names, writes the sorted five-line `SHA256SUMS.txt`, and uploads it. It then calculates SHA-512 and size for both macOS files, writes `latest-mac.yml`, and uploads the feed. Before publishing it warns in the run log when the draft's body is still empty.
8. The manifest job downloads the three published update metadata files and checks their SHA-512 fields and expected distributable names. It also requires the tag version in `latest-mac.yml`. A release is complete only after this boundary check succeeds, after which the job publishes the draft (`gh release edit <tag> --draft=false`) and verifies `isDraft` is false. Until that moment the release is invisible to `releases/latest` and the releases Atom feed, so application updates and `packaging/install.sh` resolve the last completed release rather than the one still building.

Do not rename release files by hand. The updater, installer, workflow assertions, and checksum generation all depend on the names above.

### Promote develop to main

Releases ship from `main`. Land a batch of `develop` work as a pull request whose base is `main`, and merge it with a **merge commit** (`gh pr merge --merge`) — never squash or rebase. The merge commit brings `develop`'s own SHAs into `main`'s history, so right after the merge `develop` reports 0 commits ahead and 1 behind (the merge commit, later joined by the release stamps on `main`): the ahead counter then shows only work that genuinely has not landed. A squash invents a new commit that exists only on `main`, which leaves `develop` looking dozens of commits unmerged even when the trees are byte-identical, and points blame and range math at the squash instead of the real work. Merge-commit subjects carry the promote PR number, so the nightly changelog's first-parent grep resolves them as before. The PR title should still end with the issue references the promote resolves — `(#481, #507)` — for readers of `main`. When `main` carries commits `develop` lacks (version stamps, cleared highlights), merge `main` into `develop` once before opening the PR so any conflict resolves once, on `develop`.

### Write the release highlights

Each release's Highlights come verbatim from the `## Unreleased` section of this document at the tag's commit. Before cutting the tag, give every shipped change one bullet there, in [`CONTEXT.md`](../CONTEXT.md) vocabulary, citing its issue as `#N`. Clear those bullets in the same version-stamp commit that precedes the tag. The generator also drops a lifted bullet whose issues all already appear in the previous release's notes, so forgetting to clear costs a duplicate only once. A bullet may link to a document relative to this file, for example `[ADR-0026](adr/0026-glass-chrome-via-backdrop-filter.md)`; the generator rewrites each such target to `https://github.com/<owner>/<repo>/blob/<tag>/docs/<target>`, leaving absolute URLs and `#anchor` targets untouched. Keep writing them relative so the local link check in [development.md](development.md) § Documentation-only changes still applies.

Every release published before the [Release Notes](../.github/workflows/release-notes.yml) workflow existed has an empty body. Run that workflow from *Actions → Run workflow* with the release's tag and `force: true` to regenerate its notes; a run without `force` leaves human-written notes untouched.

## Related guides

- [Documentation home](README.md)
- [Getting started](getting-started.md)
- [Architecture](architecture.md)

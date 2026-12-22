# omp-ui

omp-ui is a desktop app for [Oh My Pi](https://github.com/can1357/oh-my-pi), the `omp` coding agent. It runs omp sessions in tabs and lists them all in one sidebar, across your projects and across machines. A native tab renders the session in a clean transcript with inline generative UI cards, split diff review and editor panes, and a session card for machine load, branch, commit, subagents, todos, and plans. A terminal tab runs omp's own TUI with its usual keybindings.

omp-ui runs on Linux and macOS, with a Windows preview. It can also serve itself to a browser or the signed preview Android client, and join headless `omp-ui-lite` fleet members across machines.

![A native session in omp-ui in the Charcoal theme: the session list with a Swarm tether and Plan Ready badge on the left, the Clean transcript with an inline OpenUI benchmark card and expanded edited-files card in the middle, and the inspector rail showing completed todos on the right](docs/images/readme/native-session.png)

## What it does

- **Sessions in one list.** Register a project once, then start sessions from the project quick-open (`Mod+Shift+N`) or start project-free **Chats** (`Mod+Shift+O`). The sidebar tracks every owned session across the **Attention stack**, **Pinned**, timed **Snooze** reminders, **Working**, and **Settled** sections, with customizable row layouts, linked GitHub PR chips with post-merge worktree reclamation, and Settle with `Mod+Z` undo.
- **Clean native transcript & inline UI.** The default **Clean** transcript style folds intermediate work into two-level turn outlines with preserved thinking headings, soft prompt pills, end-of-turn edited-files cards, and quiet usage receipts (switchable back to Detailed anytime). Agents can stream interactive **OpenUI** cards (charts, tables, tabs, KPI cards, forms, and clickable follow-ups) inline across desktop, web, and Android, alongside image/PDF/video attachments, `@` file references, voice dictation, and live voice.
- **Built-in Diff & Editor panes.** Open the split **Diff** review pane from any edited-files card (dual line-number gutters, expandable context, viewed checkboxes, inline review comments, and Turn/Branch scopes), or click any inline file link in the transcript to open the built-in CodeMirror 6 split **Editor** pane with theme-matched Shiki highlighting.
- **Plan mode, review, and Council.** In Plan mode omp explores read-only and proposes a self-contained HTML or Markdown plan docked directly in the session. Execute it in the same session, compacted, in a fresh session, in a dedicated worktree, or as a **Swarm**; refine it with notes or run a multi-model **Council** review.
- **Swarm orchestration.** Coordinate named worker and verifier sessions from one Build-mode coordinator over a shared durable board, with isolated worker worktrees, a dedicated **Swarm stage** (**Board**, **Lanes**, and **Constellation** graph views), spend caps, live steering, and automatic post-swarm worktree cleanup.
- **Artifacts library.** Keep HTML documents and interactive OpenUI cards in a local library with a visual **Gallery**, cached preview thumbnails, a **Full-Canvas Viewer**, structured datasets, revision history, and on-demand or routine-driven refresh.
- **Routines.** Schedule unattended background sessions per host (including headless `omp-ui-lite` members) with compiled per-tool allow/deny/ask policies, pre/post shell hooks, spend caps, wall-clock timeouts, per-project concurrency lanes, Artifact refresh bindings, and OS notifications.
- **Worktree sessions & Session card.** Run isolated git worktrees per session with merge-back and PR-merge reclamation. Each native tab's session card shows the machine's load, the branch, changes, and live subagents, asks the agent to commit, and holds Todos, background jobs, Plans, `/btw` side questions, and Session details.
- **Terminal tabs & live sharing.** Run omp's own TUI in an embedded WebGL terminal tab (switching between native and terminal mode resumes the same session), or share a running terminal tab live via Collab rooms.
- **Remote access, fleet, and headless Host Lite.** Turn on [remote access](docs/remote-access.md) to use the app from a browser or the Android client. Join other omp-ui desktops or [headless `omp-ui-lite` members](docs/remote-access.md#join-a-headless-member) as [remote instances](docs/remote-instances.md), dispatch sessions across machines, and expose scoped MCP or webhook endpoints.
- **Themes & unified Settings.** Thirteen built-in themes (including **Charcoal** and **Graphite**), a unified searchable Settings modal with Global and Project scopes, a theme editor, VS Code theme import, GitHub theme repositories, and static image, animated SVG scene, or looping MP4/WebM video backdrops across desktop, web, and phone.
- **Managed omp & ephemeral secrets.** In-app installation and updates for both omp-ui and its managed `omp` binary, OS-keychain provider credentials, and opt-in card-gated ephemeral session secrets (RAM-only until settle, never entering model context or transcripts).

The [user guide](docs/user-guide.md) covers the rest, including the shared browser pane, the Android emulator device pane, goal mode, and Obsidian knowledge vault notes.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/readme/swarm-stage.png" alt="Swarm stage in Constellation view showing the coordinator, worker, and verifier graph, speech bubbles, live ticker, and Swarm rail"></td>
    <td width="50%"><img src="docs/images/readme/plan-review.png" alt="A proposed HTML plan with a Mermaid diagram docked in Plan review alongside worktree and model execution setup"></td>
  </tr>
  <tr>
    <td><strong>Swarm stage.</strong> Coordinate named workers and verifiers across Board, Lanes, and Constellation graph views with live steering and spend caps.</td>
    <td><strong>Plan review.</strong> A proposed HTML or Markdown plan docks inside its session to execute in place, in a worktree, or as a Swarm, or send back with notes.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/readme/diffs-editor.png" alt="The split Diff review pane beside a Clean native transcript showing dual gutters, syntax-highlighted hunks, and Turn/Branch scopes"></td>
    <td width="50%"><img src="docs/images/readme/editor-pane.png" alt="The built-in CodeMirror 6 split Editor pane opened from inline transcript file links with multi-file tabs and Shiki highlighting"></td>
  </tr>
  <tr>
    <td><strong>Diff review pane.</strong> Review turn or branch changes beside the transcript with dual gutters, expandable context, viewed checkboxes, and inline comments.</td>
    <td><strong>Built-in Editor pane.</strong> Click any inline file link to open a multi-file CodeMirror 6 editor with theme-matched syntax highlighting.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/readme/artifacts-gallery.png" alt="The Artifacts library gallery displaying pinned, scheduled, managed HTML, and OpenUI artifacts with cached preview thumbnails"></td>
    <td width="50%"><img src="docs/images/readme/routines.png" alt="The Routines view listing scheduled unattended runs and an open Routine inspector drawer with schedule, hooks, tool policy, and artifact refresh binding"></td>
  </tr>
  <tr>
    <td><strong>Artifacts library.</strong> Keep managed HTML and OpenUI artifacts with cached thumbnails, pinning, structured datasets, and scheduled refresh.</td>
    <td><strong>Routines.</strong> Schedule unattended runs with compiled tool policies, pre/post hooks, spend caps, run history, and Artifact refresh bindings.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/readme/settings-appearance.png" alt="The unified searchable Settings modal on Appearance and Input showing theme mode controls and live sample cards including Autumn Ridge 4K (Pixel)"></td>
    <td width="50%"><img src="docs/images/readme/terminal-tab.png" alt="omp's TUI running inside an omp-ui terminal tab"></td>
  </tr>
  <tr>
    <td><strong>Settings &amp; Appearance.</strong> Unified searchable Settings with Global/Project scopes and live theme samples for built-in and custom backdrop themes.</td>
    <td><strong>Terminal tab.</strong> omp's own TUI in an embedded WebGL terminal with live sharing and session handoff back to native mode.</td>
  </tr>
</table>

### Custom themes on desktop and phone

**Autumn Ridge 4K (Pixel)** is a custom theme with an animated 4K pixel-art SVG scene backdrop (custom themes also support static images and looping MP4/WebM videos). The phone view is the same app opened in a phone-sized browser through remote access.

![The omp-ui desktop app in the Autumn Ridge 4K (Pixel) theme, with an animated 4K pixel-art autumn ridge behind the Clean transcript and inline OpenUI card](docs/images/readme/autumn-ridge-4k.png)

<p align="center">
  <img src="docs/images/readme/mobile-autumn-ridge-4k.png" width="560" alt="Two phone screens in the Autumn Ridge 4K (Pixel) theme: a Clean session transcript with an interactive OpenUI card and the sessions sheet">
</p>

## Install

### Linux

Install the supported Linux AppImage:

```bash
curl -fsSL https://raw.githubusercontent.com/LankfordAI/omp-ui/main/packaging/install.sh | bash
```

### macOS

Download the signed and notarized Apple Silicon (`arm64`) DMG from the
[latest release](https://github.com/LankfordAI/omp-ui/releases/latest). Intel
Macs are not supported. Open the DMG and drag **omp-ui** to **Applications**.

### Windows preview

Download the unsigned x64 `setup.exe` from the
[latest release](https://github.com/LankfordAI/omp-ui/releases/latest) and run
it. If SmartScreen warns about the unknown publisher, select **More info**,
then **Run anyway**. Do not disable SmartScreen or Defender.

### Android

Download the signed preview APK (`omp-ui-<version>-android.apk`) from the
[latest release](https://github.com/LankfordAI/omp-ui/releases/latest), verify
it against `SHA256SUMS.txt`, and connect it to your host's
[remote access](docs/remote-access.md#android-app-client). Requires Android 10
or newer and an updated System WebView. Building from [`android/`](android/) is
also documented in the [Android development instructions](docs/development.md#android-app).

### Headless fleet member (`omp-ui-lite`)

Run a headless fleet member on a Linux server using the binary installer
(`packages/host-lite/packaging/install.sh`) or the official OCI container image
at `ghcr.io/lankfordai/omp-ui-lite`. See
[Join a headless member](docs/remote-access.md#join-a-headless-member) and
[`packages/host-lite/README.md`](packages/host-lite/README.md).

See [Getting started](docs/getting-started.md) for checksums, platform details,
first launch, and uninstall instructions.

## Documentation

Start at the [documentation home](docs/README.md), or go straight to a
guide:

- [Getting started](docs/getting-started.md)
- [User guide](docs/user-guide.md)
- [Settings](docs/settings.md)
- [Remote access](docs/remote-access.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Architecture](docs/architecture.md)
- [Releases](docs/releases.md)

## Development

Development requires Node.js 22 or newer.

```bash
npm install
npm run dev
```

See the [development guide](docs/development.md) for the repository layout,
commands, testing, and contribution workflow.

## License

omp-ui is available under the [MIT License](LICENSE).

import { join } from "node:path";
import { app, BrowserWindow, dialog, screen } from "electron";
import { formatModelRole } from "@omp-ui/core/model-role";
import { dispatchRequest } from "@omp-ui/core/backend-channels";
import type { MainBackend } from "./backend";
import { appUpdateEnabledForBuild } from "./app-update-policy";
import { decideSubframeNavigation, openExternalSafe } from "./open-external";
import { setupSpellcheck } from "./spellcheck";
import type { ArtifactGuestBroker } from "./artifact-guest-broker";
import type { ArtifactThumbnailCapturer } from "./artifact-thumbnail-capturer";
import {
  fitWindowBounds,
  loadWindowState,
  saveBrowserWindowState,
  windowStatePath,
} from "./window-state";
import { installApplicationMenu } from "./application-menu";
import { startFdWatchdog } from "./fd-watchdog";
import { appendMainLog } from "./main-log";
import { createBreadcrumbRing } from "./breadcrumbs";
import { pickDevCdpPort, readPortSnapshot, writeDevCdpPortFile } from "./dev-cdp-port";
import { gateSelector, parseSpawnGate } from "./spawn-gate";
import { shouldReloadRenderer, type ProcessDeath } from "./renderer-recovery";
import { configureLinuxVideoDecode } from "./linux-gpu-flags";

// Packaged, standalone unpackaged, electron-vite, and headless verification runs
// need independent userData dirs because requestSingleInstanceLock is scoped to
// userData. A long-lived standalone run (for example, one launched by a desktop
// service) must not make `npm run dev` start its renderer server and immediately
// exit, and an agent's headless run (`npm run dev:headless`, OMP_UI_HEADLESS=1)
// must neither die on the developer's interactive dev instance nor make its
// second-instance handler steal focus. The packaged name is pinned rather than
// derived from app.name — app.name is the desktop id "ai.lankford.omp-ui"
// (desktopName in package.json), and existing installs must keep their registry,
// window state, and Chromium storage where they already are. electron-vite
// exposes ELECTRON_RENDERER_URL and gets a dedicated identity. This must precede
// requestSingleInstanceLock below.
const userDataName = app.isPackaged
  ? "@omp-ui/desktop"
  : process.env.OMP_UI_HEADLESS === "1"
    ? "@omp-ui/desktop-dev-headless"
    : process.env.ELECTRON_RENDERER_URL
      ? "@omp-ui/desktop-dev-server"
      : "@omp-ui/desktop-dev";
app.setPath("userData", join(app.getPath("appData"), userDataName));
// app.name is the desktop id; user-facing surfaces show the product name.
app.setAboutPanelOptions({ applicationName: "omp-ui" });

// Dev/test seam: opt-in CDP endpoint for programmatic renderer inspection.
// electron-vite restarts the app on a main rebuild by SIGTERM + immediate respawn;
// the old process's CDP connections leave the fixed port in TIME-WAIT for up to
// 60 s, so Chromium's bind() fails and the restarted app is uninspectable (#783).
// Unpackaged Linux runs therefore resolve the port against /proc/net/tcp{,6} and
// fall back to the next free one, recording the live port in userData so an
// observer reconnects after a restart. Must stay before app ready: the switch is
// read once by Chromium at startup.
const cdpPortEnv = process.env.OMP_UI_CDP_PORT;
if (cdpPortEnv) {
  const preferred = Number(cdpPortEnv);
  const canFallback = Number.isInteger(preferred) && !app.isPackaged;
  const port = canFallback ? pickDevCdpPort(preferred, readPortSnapshot()) : null;
  if (port !== null && port !== preferred) {
    console.warn(`omp-ui: CDP port ${preferred} is unavailable; using ${port}`);
  }
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    port !== null ? String(port) : cdpPortEnv,
  );
  if (port !== null) writeDevCdpPortFile(port, app.getPath("userData"));
}

// Enable Linux VA-API hardware video decoding for video theme backdrops
// outside headless mode; OMP_UI_DISABLE_VAAPI=1 opts out (#1413).
configureLinuxVideoDecode(app.commandLine, process.env, process.platform);

// Single-instance is mandatory: the no-double-resume rule can't see across
// two omp-ui instances (omp has no cross-process session lock).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let backend: MainBackend | null = null;
  let backendIpcRegistered = false;
  let mainWin: BrowserWindow | null = null;
  let forceQuit = false;
  let appQuitting = false;
  let quitDialogOpen = false;
  let nativeWindowReady = false;
  // Latched by AppUpdater.restart() and revoked on install failure. Electron's
  // native quitAndInstall (Squirrel.Mac / NSIS) closes all windows BEFORE any
  // before-quit fires; the darwin hide-on-close and both live-session quit
  // guards must stand down for that close or the quit silently aborts and the
  // app stays in the dock on the old version (issue #244).
  let updateQuitAuthorized = false;
  // The `before-quit` flush reads window geometry from the renderer process;
  // the closure is set once whenReady has a window (see whenReady below).
  let flushWindowState: (() => void) | null = null;
  let stopFdWatchdog: (() => void) | null = null;
  let artifactBroker: ArtifactGuestBroker | null = null;
  let artifactCapturer: ArtifactThumbnailCapturer | null = null;
  let quitDrainStarted = false;
  let quitDrainComplete = false;

  // The userData path is pinned above, so the log dir and the breadcrumb sink
  // can exist before whenReady — process-error hooks registered here still
  // land on disk (issue #413). whenReady's telemetry below shares this logDir.
  const logDir = join(app.getPath("userData"), "logs");
  const breadcrumbs = createBreadcrumbRing(logDir);
  let clearScratchOnQuit: (() => void) | null = null;
  breadcrumbs.record("launch", { detail: `v${app.getVersion()} packaged=${app.isPackaged}` });
  // No plain uncaughtException handler: that would keep the process limping
  // in undefined state. uncaughtExceptionMonitor records without changing
  // Node's default behavior. A plain unhandledRejection listener REPLACES
  // Node's printed warning (exit 1 → silent 0), so this handler re-emits it
  // to main.log itself.
  process.on("uncaughtExceptionMonitor", (error) => {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    breadcrumbs.record("main-exception", { detail: text });
    appendMainLog(logDir, "main.log", `[error] uncaught exception: ${text}`);
  });
  process.on("unhandledRejection", (reason) => {
    const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    breadcrumbs.record("main-rejection", { detail: text });
    appendMainLog(logDir, "main.log", `[error] unhandled rejection: ${text}`);
  });

  /** Awaitable quit guard used by window and application quit paths. */
  const confirmLiveQuit = async (): Promise<boolean> => {
    if (forceQuit || updateQuitAuthorized || !backend || backend.sessions.liveCount === 0)
      return true;
    if (quitDialogOpen) return false;
    quitDialogOpen = true;
    const win = mainWin && !mainWin.isDestroyed() ? mainWin : null;
    try {
      if (!win) return false;
      const r = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: ["Quit", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `${backend.sessions.liveCount} agent session(s) still running — quit?`,
      });
      if (r.response !== 0) return false;
      forceQuit = true;
      return true;
    } finally {
      quitDialogOpen = false;
    }
  };

  /**
   * Quit guard used by non-Darwin window close and every quit that starts with
   * before-quit (Ctrl+Q, app menu, app.quit()). killAll must run only when the
   * quit actually proceeds — draining `live` first would make the confirm
   * never show. Returns true when the quit may proceed.
   */
  const confirmQuitIfLive = (): boolean => {
    // A headless verification run has no human to answer the live-session quit
    // dialog; a blocked quit stalls electron-vite's SIGTERM + immediate respawn
    // and holds the CDP port into the new process (#783). Stand the guard down;
    // before-quit still reaps the sessions via backend.killAll().
    if (
      forceQuit ||
      quitDrainStarted ||
      updateQuitAuthorized ||
      process.env.OMP_UI_HEADLESS === "1" ||
      !backend ||
      backend.sessions.liveCount === 0
    )
      return true;
    void confirmLiveQuit().then((ok) => {
      if (ok) app.quit();
    });
    return false;
  };

  app.on("second-instance", () => {
    const win = mainWin && !mainWin.isDestroyed() ? mainWin : null;
    if (!nativeWindowReady) return;
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.on("activate", () => {
    const win = mainWin && !mainWin.isDestroyed() ? mainWin : null;
    if (!nativeWindowReady) return;
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  void app.whenReady().then(() => {
    installApplicationMenu();

    // Tier-3 update restore (issue #99): the window's geometry outlives an
    // update relaunch. loadWindowState guards every corruption path; a missing
    // or unusable file keeps the 1600x1000 defaults below.
    const winStateFile = windowStatePath(app.getPath("userData"));
    let savedWindowState = loadWindowState(winStateFile);
    if (savedWindowState) {
      // getDisplayMatching and workArea are only valid after whenReady.
      const fitted = fitWindowBounds(
        savedWindowState.bounds,
        screen.getDisplayMatching(savedWindowState.bounds).workArea,
      );
      if (fitted === null) savedWindowState = null;
      else savedWindowState = { ...savedWindowState, bounds: fitted };
    }
    const win = new BrowserWindow({
      ...(savedWindowState === null
        ? { width: 1600, height: 1000 }
        : savedWindowState.bounds),
      // Keep Chromium's startup geometry hidden from Mutter until the renderer
      // is ready; mapping a transient zero-area frame can crash GNOME Shell
      // (https://gitlab.gnome.org/GNOME/mutter/-/work_items/4343).
      show: false,
      title: "omp-ui",
      backgroundColor: "#0a0b0d",
      // The wordmark tile (build/icon.png). Only shipped in dev checkouts —
      // packaged builds get their icon from the .desktop/AppImage metadata,
      // and Electron treats a missing icon path as a no-op.
      icon: join(__dirname, "../../build/icon.png"),
      // The GTK frame + menu bar clash with the renderer's chrome. Hidden
      // title bar + overlay keeps native window controls (drawn in app
      // colors); the renderer supplies the drag region. Alt reveals the menu.
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#0a0b0d", symbolColor: "#a8b2bf", height: 36 },
      ...(process.platform === "darwin"
        ? { trafficLightPosition: { x: 12, y: 10 } }
        : {}),
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Interactive HTML artifacts run in <webview> guests (issue #994,
        // ADR-0082); installHtmlArtifactGuard admits only the locked artifact
        // partition and confines every guest that attaches.
        webviewTag: true,
      },
    });
    mainWin = win;
    win.on("closed", () => {
      if (mainWin === win) mainWin = null;
      artifactCapturer?.dispose();
      artifactCapturer = null;
    });
    breadcrumbs.record("window-created", { detail: `state=${savedWindowState ? "restored" : "fresh"}` });

    let revealed = false;
    const revealWindow = (): void => {
      if (revealed || win.isDestroyed()) return;
      revealed = true;
      nativeWindowReady = true;
      if (savedWindowState?.maximized) win.maximize();
      win.show();
    };
    win.once("ready-to-show", revealWindow);

    setupSpellcheck(win);

    // Debounced capture: a final drag inside the debounce window is read fresh
    // at flush, never lost. Persist neither minimized nor fullscreen state.
    let winStateTimer: ReturnType<typeof setTimeout> | undefined;
    const queueWindowStateSave = (): void => {
      clearTimeout(winStateTimer);
      winStateTimer = setTimeout(() => {
        winStateTimer = undefined;
        flushWindowState?.();
      }, 250);
    };
    flushWindowState = (): void => {
      if (winStateTimer !== undefined) {
        clearTimeout(winStateTimer);
        winStateTimer = undefined;
      }
      saveBrowserWindowState(winStateFile, win);
    };
    win.on("move", queueWindowStateSave);
    win.on("resize", queueWindowStateSave);
    win.on("maximize", queueWindowStateSave);
    win.on("unmaximize", queueWindowStateSave);

    // Hidden-window pause (#858): background polls (collab registry) stop
    // while nothing can see their results and re-arm on reveal. Minimize and
    // restore report through isVisible(), not the event name — a minimized
    // window is not visible.
    const reportVisibility = (): void => {
      if (!win.isDestroyed()) backend?.sessions.noteWindowVisible(win.isVisible());
    };
    win.on("hide", reportVisibility);
    win.on("show", reportVisibility);
    win.on("minimize", reportVisibility);
    win.on("restore", reportVisibility);

    // Renderer anchors keep calling window.open (Markdown.tsx / tool slabs);
    // every one of those lands here, denied in-window and routed to the system
    // browser via the scheme allow-list (issue #101).
    win.webContents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url);
      return { action: "deny" };
    });

    // Plan frames (PlanReview.tsx, PlanCard, plan documents in messages)
    // render agent-authored HTML with no `allow-scripts` token — the review
    // dock's frame adds only `allow-same-origin` so it can read a selection
    // (ADR-0077). A sandbox blocks only *top* navigation, so a link click
    // inside navigates the frame itself: the reviewed plan would be replaced
    // by a remote page and a request would leave the machine off a
    // model-chosen URL. The frame only ever loads its own srcdoc, so deny every
    // other subframe navigation and route web URLs to the system browser,
    // exactly like window.open above.
    win.webContents.on("will-frame-navigate", (details) => {
      const decision = decideSubframeNavigation({
        isMainFrame: details.isMainFrame,
        url: details.url,
        frameName: details.frame?.name,
      });
      if (decision === "allow") return;
      details.preventDefault();
      if (decision === "deny-open-external") openExternalSafe(details.url);
    });

    // A renderer-XSS must not replace the app document (security review,
    // finding 7): the only legitimate top navigations are the packaged
    // file:// document and the dev-server URL. Everything else is silently
    // refused, not routed out — window.open above already handles external
    // targets, and a location.assign from compromised script is exactly the
    // input we do not trust.
    win.webContents.on("will-navigate", (event, url) => {
      const devUrl = process.env.ELECTRON_RENDERER_URL;
      const allowed = url.startsWith("file://") || (devUrl !== undefined && url.startsWith(devUrl));
      if (!allowed) event.preventDefault();
    });

    // Process-death telemetry + bounded renderer recovery (issues #183, #184):
    // a dead renderer must never leave a blank window for the user to kill.
    const rendererDeaths: ProcessDeath[] = [];
    win.webContents.on("render-process-gone", (_event, details) => {
      rendererDeaths.push({ at: Date.now(), reason: details.reason });
      appendMainLog(
        logDir,
        "main.log",
        `[renderer] render-process-gone reason=${details.reason} exitCode=${details.exitCode}`,
      );
      breadcrumbs.record("renderer-gone", {
        detail: `reason=${details.reason} exitCode=${details.exitCode}`,
      });
      if (win.isDestroyed()) return;
      if (shouldReloadRenderer(details.reason, rendererDeaths, Date.now())) {
        appendMainLog(logDir, "main.log", "[renderer] reloading webContents after death");
        breadcrumbs.record("renderer-reload");
        win.webContents.reload();
      } else {
        appendMainLog(
          logDir,
          "main.log",
          "[renderer] crash loop — leaving window dead; restart the app",
        );
        breadcrumbs.record("renderer-crash-loop");
      }
    });
    win.webContents.on("unresponsive", () => {
      appendMainLog(logDir, "main.log", "[renderer] unresponsive");
      breadcrumbs.record("renderer-unresponsive");
    });
    app.on("child-process-gone", (_event, details) => {
      // GPU/utility deaths blank or freeze the UI without killing the renderer.
      appendMainLog(
        logDir,
        "main.log",
        `[process] child-process-gone type=${details.type} reason=${details.reason}`,
      );
      breadcrumbs.record("child-process-gone", {
        detail: `type=${details.type} reason=${details.reason}`,
      });
      // Phase 4: a GPU process leaving while windows are open is news either
      // way (any reason); the renderer turns it into one honest notice. The
      // handler is registered before `backend` exists, so this reads at event
      // time — an early death is still in the log, just not on screen.
      if (details.type === "GPU" && BrowserWindow.getAllWindows().some((w) => !w.isDestroyed()))
        backend?.notifyGpuCrashed(`reason=${details.reason} exitCode=${details.exitCode}`);
    });

    const registryFile =
      process.env.OMP_UI_REGISTRY_PATH ?? join(app.getPath("userData"), "registry.json");
    const appVersion = process.env.OMP_UI_APP_UPDATE_VERSION ?? app.getVersion();
    // Dev/test seam (docs/development.md): when set, every session this instance
    // spawns — fresh or resumed, terminal or native — pins its main model (and, for
    // OMP_UI_TEST_ADVISOR, its advisor model) to a cheap selector. Logged once so a
    // verification run cannot silently believe it tested the user's real model mix.
    const spawnGate = parseSpawnGate(process.env);
    if (spawnGate.model !== null || spawnGate.advisorModel !== null) {
      console.info(
        `[spawn-gate] every session pins model=${gateSelector(spawnGate) ?? "unchanged"}` +
          ` advisor=${
            spawnGate.advisorModel === null ? "unchanged" : formatModelRole(spawnGate.advisorModel)
          }`,
      );
    }

    const {
      promise: backendReady,
      resolve: resolveBackendReady,
      reject: rejectBackendReady,
    } = Promise.withResolvers<MainBackend>();
    // Start renderer navigation immediately before reading registry.json so
    // Chromium's renderer process spawns in parallel with early-boot IPC setup.
    const rendererLoad = process.env.ELECTRON_RENDERER_URL
      ? win.loadURL(process.env.ELECTRON_RENDERER_URL)
      : win.loadFile(join(__dirname, "../renderer/index.html"));
    void rendererLoad.catch((error: unknown) => {
      revealWindow();
      throw error;
    });

    // Load and register lightweight read-only boot IPC handlers right after
    // loadFile() so main/index.js stays tiny before whenReady and Chromium
    // starts spawning the renderer process in parallel.
    const asProxy = (be: MainBackend) => ({
      request: (channel: string, args: unknown[]) =>
        dispatchRequest(be.handlers(), channel, args),
    });
    const earlyIpcPromise = import("./early-boot-ipc").then(({ registerEarlyBootIpc }) =>
      registerEarlyBootIpc({
        win,
        registryFile,
        appVersion,
        spawnGate,
        getBackend: () =>
          backendIpcRegistered && backend !== null ? asProxy(backend) : null,
        waitForBackend: () => backendReady.then(asProxy),
      }),
    );

    win.on("close", (e) => {
      // updateQuitAuthorized: the close was issued by native quitAndInstall,
      // which only calls app.quit() after every window closes (issue #244).
      if (process.platform === "darwin" && !appQuitting && !updateQuitAuthorized) {
        e.preventDefault();
        win.hide();
      } else if (process.platform !== "darwin" && !confirmQuitIfLive()) {
        e.preventDefault();
      }
    });

    // Boot full MainBackend right after the renderer completes its initial
    // state:get (or after a fallback timeout). Yielding 35ms lets the renderer
    // finish its first-state commit, restoreDesktopView, and first paint with
    // zero main-thread contention before V8 evaluates the backend module graph.
    const startFullBackend = (): void => {
      if (appQuitting || win.isDestroyed()) return;
      setTimeout(() => {
        if (appQuitting || win.isDestroyed()) return;
        void Promise.all([
          earlyIpcPromise,
          import("./backend"),
          import("./artifact-thumbnail-capturer"),
          import("./artifact-guest-broker"),
          import("./html-artifact-guard"),
          import("@omp-ui/core"),
        ]).then(
          ([
            earlyIpc,
            { MainBackend },
            { ArtifactThumbnailCapturer },
            { ArtifactGuestBroker },
            { installHtmlArtifactGuard },
            core,
          ]) => {
            if (appQuitting || win.isDestroyed()) return;
            clearScratchOnQuit = () => {
              core.clearImageScratch();
              core.clearDocumentScratch();
              core.clearAllGuestUploads();
            };
            const be = new MainBackend(win, registryFile, {
              registry: earlyIpc.registry,
              setAppUpdateQuitAuthorized: (on) => {
                updateQuitAuthorized = on;
              },
              // omp-ui updates are enabled for packaged Linux, Windows, and macOS
              // builds; the env override lets a dev run exercise the real flow against
              // a release.
              appUpdateEnabled: appUpdateEnabledForBuild({
                packaged: app.isPackaged,
                platform: process.platform,
                forceEnabled: process.env.OMP_UI_APP_UPDATE_ENABLE === "1",
              }),
              appVersion,
              // Dev-only AppImage fake: APPIMAGE is never set outside a real AppImage
              // run, so without this the electron-updater path is unreachable in dev.
              appUpdateEnv:
                process.env.OMP_UI_APP_UPDATE_FORMAT === "appimage"
                  ? { APPIMAGE: "/dev/omp-ui.AppImage" }
                  : undefined,
              // __dirname is out/main in dev and packaged alike, so out/web resolves in both; inside
              // app.asar Electron's patched fs reads it normally.
              webRoot: join(__dirname, "../web"),
              spawnGate,
              logDir,
              breadcrumbs,
            });
            backend = be;
            artifactCapturer = new ArtifactThumbnailCapturer(() => be.artifacts);
            artifactBroker = new ArtifactGuestBroker({
              root: win.webContents,
              service: () => be.artifacts,
              preloadPath: join(__dirname, "../preload/artifact-runtime.js"),
              capturer: artifactCapturer,
            });
            installHtmlArtifactGuard(win.webContents, artifactBroker);
            stopFdWatchdog = startFdWatchdog({ logDir });
            earlyIpc.dispose();
            be.registerIpc();
            backendIpcRegistered = true;
            resolveBackendReady(be);
            void be.hydrateAll();
            void be.startRemote();
            be.startRemoteInstances();
            // A .desktop/AppImage/dock launch inherits the session-manager environment,
            // never ~/.zshrc — so keys the user exported from their shell are invisible
            // and omp's model catalog collapses to the providers needing no auth. Void-
            // fired: sessions spawn on user action, long after this settles, and the
            // stored keys are already applied synchronously in the constructor. The
            // council chain after it: seeding reads the model catalog, which is only
            // trustworthy once the recovered keys have landed, and only runs while the
            // council experiment is on.
            void be
              .captureShellKeys()
              .then(() => (be.isCouncilEnabled() ? be.seedCouncilRosterIfUnset() : undefined))
              .catch(() => {});
            // The fresh-spawn gate consults the subscription account cache, so prime
            // it at boot the same way the shell keys are (issue #368).
            void be.refreshProviderOAuth();
            // omp's own defaults leave durable recall off, so seed the divergent
            // memory keys once into omp's global layer (issue #570). Void-fired like
            // the pair above: the writes finish long before the user registers a
            // project and opens the first tab, and a failed pass retries next boot.
            void be.seedMemoryDefaultsOnce();

            // omp install/update check (issue #19): silent on offline/no-update,
            // void-fired so first paint never waits on the registry.
            be.checkOmpUpdateBackground();

            // omp-ui's own release check (issue #18): silent on offline/no-update,
            // void-fired so first paint never waits on GitHub.
            be.checkAppUpdateBackground();
          },
        ).catch((error: unknown) => {
          rejectBackendReady(error);
          const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
          breadcrumbs.record("main-rejection", { detail: `backend boot failed: ${text}` });
          appendMainLog(logDir, "main.log", `[error] backend boot failed: ${text}`);
        });
      }, 35);
    };
    let backendStarted = false;
    const triggerBackend = (): void => {
      if (backendStarted) return;
      backendStarted = true;
      clearTimeout(fallbackTimer);
      startFullBackend();
    };
    const fallbackTimer = setTimeout(triggerBackend, 400);
    void earlyIpcPromise
      .then((earlyIpc) => earlyIpc.hydrated)
      .then(triggerBackend, (error: unknown) => {
        const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
        appendMainLog(logDir, "main.log", `[error] early boot ipc failed: ${text}`);
        triggerBackend();
      });
  });

  // Explicit kill, never SIGHUP reliance (ConPTY has no hangup semantics) —
  // but only once the quit is confirmed; before-quit fires first on menu/Ctrl+Q.
  app.on("before-quit", (e) => {
    if (!confirmQuitIfLive()) {
      e.preventDefault();
      return;
    }
    if ((backend || artifactBroker) && !quitDrainComplete) {
      e.preventDefault();
      if (!quitDrainStarted) {
        quitDrainStarted = true;
        // Keep transports alive until owned work is fenced, stopped and durably drained.
        const agents = backend?.drainAgents();
        artifactCapturer?.dispose();
        artifactCapturer = null;
        void Promise.allSettled([agents, artifactBroker?.dispose()]).then(([owner, artifacts]) => {
          if (owner.status === "rejected") appendMainLog(logDir, "main.log", "[error] agent shutdown failed");
          if (artifacts.status === "rejected") appendMainLog(logDir, "main.log", "[error] artifact shutdown failed");
          quitDrainComplete = true;
          app.quit();
        });
      }
      return;
    }
    // Persist the window geometry while the app is still alive; the sync,
    // failure-tolerating write can never block the quit. The final drag
    // inside the debounce window is read fresh here (see whenReady).
    flushWindowState?.();
    backend?.flushRegistry();
    appQuitting = true;
    breadcrumbs.record("quit", { detail: `forced=${forceQuit}` });
    stopFdWatchdog?.();
    // Sync by contract: the quit must not wait on the release; the child git probes exit with us.
    void backend?.killAll();
    // Pasted-image scratch files are only ever needed by a live omp process.
    clearScratchOnQuit?.();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

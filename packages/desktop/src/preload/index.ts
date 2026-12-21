import { contextBridge, ipcRenderer } from "electron";
import { CH, makeBackendClient } from "@omp-ui/core/backend-channels";
import {
  DESKTOP_PANE_PORT,
  DESKTOP_PANE_PORT_REQUEST,
  DESKTOP_PANE_WINDOW_PORT,
  DESKTOP_PANE_WINDOW_REQUEST,
  type DesktopBackendBridge,
} from "../browser-pane-desktop-protocol";
import type { ArtifactHostBridge, ArtifactSurfaceNotice } from "../artifact-runtime-protocol";
import {
  FIREFOX_IPC_CHANGE,
  FIREFOX_IPC_REQUEST,
  type FirefoxBridge,
  type FirefoxCommand,
  type FirefoxReply,
} from "../firefox-protocol";

// contextIsolation stays enabled: listeners discard the Electron event and expose only typed data.
const api = makeBackendClient({
  request: (channel, args) => ipcRenderer.invoke(channel, ...args),
  notify: (channel, args) => ipcRenderer.send(channel, ...args),
  on: <Args extends unknown[]>(channel: string, cb: (...args: Args) => void) => {
    if (channel === CH.onBrowserPaneFrame || channel === CH.onDevicePaneFrame) return;
    ipcRenderer.on(channel, (_event, ...args: unknown[]) => cb(...(args as unknown as Args)));
  },
});

const { onBrowserPaneFrame: _onBrowserPaneFrame, onDevicePaneFrame: _onDevicePaneFrame, ...bridge } = api;
if (process.isMainFrame && window === window.top) {
  contextBridge.exposeInMainWorld("ompBackend", bridge satisfies DesktopBackendBridge);
  const artifactHost: ArtifactHostBridge = {
    prepareSurface: (source, theme) => ipcRenderer.invoke("artifact-host:prepare-surface", source, theme),
    updateTheme: (surfaceId, theme) => ipcRenderer.invoke("artifact-host:update-theme", surfaceId, theme),
    releaseSurface: (surfaceId) => ipcRenderer.invoke("artifact-host:release-surface", surfaceId),
    captureThumbnail: (surfaceId, dark) => ipcRenderer.invoke("artifact-host:capture-thumbnail", surfaceId, dark),
    ensureDocumentThumbnail: (artifactId, theme) => ipcRenderer.invoke("artifact-host:ensure-doc-thumbnail", artifactId, theme),
    onSurfaceNotice: (listener) => {
      const handler = (_event: unknown, notice: ArtifactSurfaceNotice): void => listener(notice);
      ipcRenderer.on("artifact-host:surface-notice", handler);
      return () => ipcRenderer.removeListener("artifact-host:surface-notice", handler);
    },
  };
  contextBridge.exposeInMainWorld("ompArtifactHost", artifactHost);
  const firefoxBridge: FirefoxBridge = {
    request: (command: FirefoxCommand) => ipcRenderer.invoke(FIREFOX_IPC_REQUEST, command) as Promise<FirefoxReply>,
    onChange: (listener: () => void) => {
      const handler = (): void => listener();
      ipcRenderer.on(FIREFOX_IPC_CHANGE, handler);
      return () => ipcRenderer.removeListener(FIREFOX_IPC_CHANGE, handler);
    },
  };
  contextBridge.exposeInMainWorld("ompFirefox", firefoxBridge);
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data !== DESKTOP_PANE_WINDOW_REQUEST) return;
    ipcRenderer.send(DESKTOP_PANE_PORT_REQUEST);
  });
  ipcRenderer.on(DESKTOP_PANE_PORT, (event) => {
    if (event.ports.length !== 1) {
      for (const port of event.ports) port.close();
      return;
    }
    window.postMessage(DESKTOP_PANE_WINDOW_PORT, "*", event.ports);
  });
}

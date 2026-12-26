import type { OmpBackend } from "@omp-ui/core/types";
import { makeBackendClient } from "@omp-ui/core/backend-channels";
import { artifactFailure } from "@omp-ui/core/artifacts";
import { createDesktopPaneFrameReceiver, type DesktopPaneMedia } from "./lib/browser-pane-desktop-stream";
import type { FirefoxBridge } from "../../firefox-protocol";
import type { DesktopBackendBridge } from "../../browser-pane-desktop-protocol";

// The only module touching window.ompBackend (ADR-0002) — components import
// this, never the global.
// contextBridge exposes window.ompBackend as a non-configurable read-only
// property. The web boot shim installs the WS backend on __ompWebBackend before
// importing the renderer, so use that when present (guest browser clients).
const webBackend = (window as Window & { __ompWebBackend?: OmpBackend }).__ompWebBackend;
const suppliedBackend: OmpBackend | DesktopBackendBridge = webBackend ?? window.ompBackend;
const hasPaneFrames = (candidate: OmpBackend | DesktopBackendBridge): candidate is OmpBackend =>
  "onBrowserPaneFrame" in candidate && "onDevicePaneFrame" in candidate;
const desktopReceiver = "onBrowserPaneFrame" in suppliedBackend ? null : createDesktopPaneFrameReceiver();
export const desktopPaneMedia: DesktopPaneMedia | null = desktopReceiver;
export const firefoxBridge: FirefoxBridge | null = window.ompFirefox ?? null;
const firefoxFrameListeners = new Set<(tabId: string, frame: Uint8Array) => void | Promise<void>>();
let firefoxFrameWired = false;

export function onFirefoxFrame(
  cb: (tabId: string, frame: Uint8Array) => void | Promise<void>,
): () => void {
  firefoxFrameListeners.add(cb);
  if (!firefoxFrameWired && desktopReceiver) {
    firefoxFrameWired = true;
    desktopReceiver.onFrame("firefox:frame", async (tabId, frame) => {
      for (const listener of firefoxFrameListeners) {
        await listener(tabId, frame);
      }
    });
  }
  return () => {
    firefoxFrameListeners.delete(cb);
  };
}
if (desktopReceiver !== null) {
  window.addEventListener("pagehide", () => desktopReceiver.dispose(), { once: true });
}
export const backend: OmpBackend = hasPaneFrames(suppliedBackend)
  ? suppliedBackend
  : {
    ...suppliedBackend,
    onBrowserPaneFrame: (cb) => {
      if ("onBrowserPaneFrame" in suppliedBackend) (suppliedBackend.onBrowserPaneFrame as OmpBackend["onBrowserPaneFrame"])(cb);
      else desktopReceiver?.onFrame("browser-pane:frame", cb);
    },
    onDevicePaneFrame: (cb) => {
      if ("onDevicePaneFrame" in suppliedBackend) (suppliedBackend.onDevicePaneFrame as OmpBackend["onDevicePaneFrame"])(cb);
      else desktopReceiver?.onFrame("device-pane:frame", cb);
    },
  };

const instanceBackends = new Map<string, OmpBackend>();

/**
 * A backend addressed to one joined remote instance (issue #416). Requests
 * and notifies ride the local backend's proxy channels; main forwards the
 * allowlisted ones to that instance. Events never come this way — the main
 * process mirrors a remote's tab events onto the local backend, so `on` is
 * a programming error, not a fallback.
 */
export function instanceBackend(instanceId: string): OmpBackend {
  let client = instanceBackends.get(instanceId);
  if (client === undefined) {
    client = makeBackendClient({
      request: <Args extends unknown[], Result>(channel: string, args: Args) =>
        backend.remoteInstanceRequest(instanceId, channel, args) as Promise<Result>,
      notify: (channel, args) => backend.remoteInstanceNotify(instanceId, channel, args),
      on: () => {
        throw new Error("events are delivered on the local backend");
      },
    });
    instanceBackends.set(instanceId, client);
  }
  return client;
}

/** The backend that owns a project path: the local one for null, else the instance's. */
export function backendFor(instanceId: string | null): OmpBackend {
  return instanceId === null ? backend : instanceBackend(instanceId);
}

/** ipcRenderer.invoke wraps main-process errors — unwrap for display (#16 precedent). */
export function displayMessage(err: unknown): string {
  const failure = artifactFailure(err);
  if (failure !== null) return failure.message;
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
}

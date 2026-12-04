import { isLoopbackHost } from "@omp-ui/core/browser-pane";
import { isSafeHref } from "./markdown";

// Control characters (NUL..US, DEL) and whitespace inside a data:/blob: URI
// are rejected so untrusted attributes cannot smuggle headers or break out of
// CSS url(...) contexts.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;
const ALLOWED_DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml)(?:;[^,]*)?,/i;
const ALLOWED_BLOB_URL = /^blob:[^\s]+$/i;

/**
 * Allow-list sanitizer for OpenUI image sources.
 * Permits ONLY inline `data:image/(png|jpeg|webp|gif|avif|svg+xml)` URIs with a
 * `,` payload and `blob:` URLs. Rejects all remote/network/file/script/relative
 * URLs (`http:`, `https:`, `//`, `file:`, `javascript:`, etc.) returning `null`.
 */
export function sanitizeOpenUiImageSrc(src: unknown): string | null {
  if (typeof src !== "string") return null;
  const trimmed = src.trim();
  if (trimmed === "" || CONTROL_CHAR.test(trimmed)) return null;
  if (ALLOWED_DATA_IMAGE.test(trimmed)) return trimmed;
  if (ALLOWED_BLOB_URL.test(trimmed)) return trimmed;
  return null;
}

export function safeHostname(href: string): string | null {
  try {
    return new URL(href).hostname;
  } catch {
    return null;
  }
}

export interface OpenOpenUiExternalUrlOptions {
  machine: string | null;
  isElectron: boolean;
  onNotice?: (message: string) => void;
}

export interface OpenOpenUiExternalUrlResult {
  ok: boolean;
  notice?: string;
}

/**
 * Safely opens an external URL from an OpenUI surface (Card sources, inline
 * citations, `@OpenUrl` actions).
 *
 * - Blocks unsafe schemes (`javascript:`, `file:`, control chars, etc.).
 * - Blocks loopback URLs when the tab belongs to a remote machine.
 * - Opens via `window.open(url, "_blank", "noopener,noreferrer")`.
 * - Reports a popup-blocked notice only outside Electron (Electron's
 *   `setWindowOpenHandler` always returns `null` after handing off to
 *   `openExternalSafe`).
 */
export function openOpenUiExternalUrl(
  url: string,
  opts: OpenOpenUiExternalUrlOptions,
): OpenOpenUiExternalUrlResult {
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (!isSafeHref(trimmed)) {
    const notice = "Blocked unsafe link scheme.";
    opts.onNotice?.(notice);
    return { ok: false, notice };
  }
  const host = safeHostname(trimmed);
  if (opts.machine !== null && host !== null && isLoopbackHost(host)) {
    const notice = `Lives on ${opts.machine}: this loopback address only resolves there, not on this computer.`;
    opts.onNotice?.(notice);
    return { ok: false, notice };
  }
  const win = typeof window !== "undefined" ? window.open(trimmed, "_blank", "noopener,noreferrer") : null;
  if (!opts.isElectron && win === null) {
    const notice = "Pop-up was blocked by the browser.";
    opts.onNotice?.(notice);
    return { ok: false, notice };
  }
  return { ok: true };
}

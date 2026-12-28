import type { IncomingHttpHeaders } from "node:http";

const HOP_BY_HOP_AND_STRIPPED_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "authorization",
  "x-omp-agent-peer",
  "x-omp-discover",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
]);

/**
 * Defense-in-depth guest HTTP route allowlist.
 * Drops every owner, admin, MCP, webhook, Fleet, and agent route before touching the tunnel.
 */
export function isAllowedGuestHttpRequest(method: string | undefined, rawUrl: string | undefined): boolean {
  if (!method || !rawUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, "https://relay.invalid");
  } catch {
    return false;
  }
  const pathname = parsed.pathname;
  const hasQuery = parsed.search !== "";

  // Never forward ?t= or any query string on guest HTTP routes.
  if (hasQuery) return false;

  if (method === "GET") {
    if (pathname.startsWith("/share/")) return true;
    if (
      pathname === "/" ||
      pathname === "/index.html" ||
      pathname.startsWith("/assets/") ||
      pathname === "/icon.png" ||
      pathname === "/manifest.webmanifest" ||
      pathname === "/healthz"
    ) {
      return true;
    }
    return false;
  }

  if (method === "POST") {
    if (
      pathname === "/share/redeem" ||
      pathname.startsWith("/share/invite/") ||
      pathname.startsWith("/share/signin/")
    ) {
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Defense-in-depth guest WebSocket upgrade allowlist.
 * Allows `/ws` (no query) and `/ws-frames` (only `?k=...` frame pair key).
 */
export function isAllowedGuestWsUpgrade(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, "https://relay.invalid");
  } catch {
    return false;
  }
  if (parsed.pathname === "/ws") {
    return parsed.search === "";
  }
  if (parsed.pathname === "/ws-frames") {
    for (const key of parsed.searchParams.keys()) {
      if (key !== "k") return false;
    }
    return parsed.searchParams.has("k");
  }
  return false;
}

/**
 * Strips untrusted/owner headers and injects authoritative `X-Forwarded-Proto: https`
 * and `X-Forwarded-Host: <publicHost>`.
 */
export function sanitizeGuestRequestHeaders(
  headers: IncomingHttpHeaders,
  publicHost: string,
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_AND_STRIPPED_HEADERS.has(key)) continue;
    if (key.startsWith("x-forwarded-")) continue;
    if (Array.isArray(rawVal)) {
      for (const v of rawVal) out.push([key, v]);
    } else {
      out.push([key, rawVal]);
    }
  }
  out.push(["x-forwarded-proto", "https"]);
  out.push(["x-forwarded-host", publicHost]);
  return out;
}

/**
 * Redacts share IDs and strips query strings for secret-free structured logs.
 */
export function redactPathForLog(rawUrl: string | undefined): string {
  if (!rawUrl) return "/";
  const qIdx = rawUrl.indexOf("?");
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  if (pathname.startsWith("/share/_probe/")) return "/share/_probe/[id]";
  if (pathname === "/share/redeem") return "/share/redeem";
  if (pathname.startsWith("/share/invite/")) return "/share/invite/[id]";
  if (pathname.startsWith("/share/signin/")) return "/share/signin/[id]";
  if (pathname.startsWith("/share/")) return "/share/[id]";
  return pathname;
}

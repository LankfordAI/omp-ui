// Fixed-host HTTP GET client for the Customizations Store (#1641).
// Node only: enforces HTTPS on a fixed host allowlist, refuses redirects,
// strips credentials, caps response bytes, and formats GitHub rate limits.

export const CUSTOMIZATIONS_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "api.mcp.github.com",
  "skills.sh",
  "api.github.com",
  "raw.githubusercontent.com",
]);

export interface CustomizationsHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: { getReader(): ReadableStreamDefaultReader<Uint8Array> } | null;
}

export type CustomizationsHttpFetch = (
  url: string,
  init: {
    method: "GET";
    signal: AbortSignal;
    redirect: "error";
    headers: Record<string, string>;
  },
) => Promise<CustomizationsHttpResponse>;

export const defaultCustomizationsHttpFetch = fetch as unknown as CustomizationsHttpFetch;

export interface CustomizationsHttpGetOptions {
  maxBytes: number;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: CustomizationsHttpFetch;
  now?: () => number;
}

export type CustomizationsHttpGetResult =
  | { ok: true; bytes: Uint8Array; status: number }
  | { ok: false; message: string; status?: number; code: "disallowed-url" | "redirect" | "network" | "rate-limit" | "not-found" | "http-error" | "too-large" };

const DEFAULT_TIMEOUT_MS = 10_000;

function sanitizeHeaders(extra?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      const lower = key.toLowerCase();
      if (lower === "authorization" || lower === "cookie" || lower === "user-agent") continue;
      out[key] = value;
    }
  }
  out["User-Agent"] = "omp-ui";
  return out;
}

/**
 * Performs a single HTTPS GET against an allowlisted host with no redirects,
 * no credentials, a strict byte cap, and a timeout.
 */
export async function customizationsHttpGet(
  url: string,
  opts: CustomizationsHttpGetOptions,
): Promise<CustomizationsHttpGetResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, code: "disallowed-url", message: "Invalid URL" };
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    !CUSTOMIZATIONS_ALLOWED_HOSTS.has(parsed.host)
  ) {
    return {
      ok: false,
      code: "disallowed-url",
      message: `Disallowed URL host or protocol: ${parsed.protocol}//${parsed.host}`,
    };
  }

  const fetchImpl = opts.fetchImpl ?? defaultCustomizationsHttpFetch;
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = sanitizeHeaders(opts.headers);

  let res: CustomizationsHttpResponse;
  try {
    res = await fetchImpl(parsed.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      headers,
    });
  } catch (err) {
    const cause = err instanceof TypeError ? (err as TypeError & { cause?: unknown }).cause : undefined;
    if (
      (cause instanceof Error && cause.message.toLowerCase().includes("redirect")) ||
      (err instanceof Error && err.message.toLowerCase().includes("redirect"))
    ) {
      return {
        ok: false,
        code: "redirect",
        message: `${parsed.host} redirected the request and omp-ui follows no redirects`,
      };
    }
    return {
      ok: false,
      code: "network",
      message: `Could not reach ${parsed.host}`,
    };
  }

  if (!res.ok) {
    await res.body?.getReader().cancel().catch(() => {});
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const minutes = Math.max(1, Math.ceil((reset * 1000 - now()) / 60_000) || 1);
      return {
        ok: false,
        code: "rate-limit",
        status: res.status,
        message: `Rate limit reached for ${parsed.host}; try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`,
      };
    }
    if (res.status === 404) {
      return { ok: false, code: "not-found", status: 404, message: `Not found on ${parsed.host}` };
    }
    return {
      ok: false,
      code: "http-error",
      status: res.status,
      message: `${parsed.host} answered HTTP ${res.status}`,
    };
  }

  if (res.body === null) {
    return { ok: true, bytes: new Uint8Array(0), status: res.status };
  }

  const reader = res.body.getReader();
  const declared = Number(res.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > opts.maxBytes) {
    await reader.cancel().catch(() => {});
    return {
      ok: false,
      code: "too-large",
      status: res.status,
      message: `Response from ${parsed.host} exceeded ${opts.maxBytes} bytes`,
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.length;
      if (total > opts.maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          code: "too-large",
          status: res.status,
          message: `Response from ${parsed.host} exceeded ${opts.maxBytes} bytes`,
        };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "network", message: `Could not read response from ${parsed.host}` };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, bytes, status: res.status };
}

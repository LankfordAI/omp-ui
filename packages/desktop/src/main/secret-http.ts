import {
  SECRET_OUTPUT_MAX_BYTES,
  type SecretHttpToolArgs,
} from "@omp-ui/core";
import { scrubSecretOutput, truncateUtf8Bytes } from "./secret-scrubber";

const BODY_CAPTURE_LIMIT_BYTES = 2 * SECRET_OUTPUT_MAX_BYTES;

export interface SecretHttpOptions {
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

export type SecretHttpOutcome =
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
      truncated: boolean;
    }
  | {
      ok: false;
      error: string;
    };

async function readBoundedBody(
  response: Response,
  secretBuf: Buffer,
): Promise<{ text: string; truncated: boolean }> {
  if (response.body === null) {
    return { text: "", truncated: false };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let collected = 0;
  let overflow = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const remaining = BODY_CAPTURE_LIMIT_BYTES - collected;
      if (remaining <= 0) {
        overflow += value.byteLength;
        await reader.cancel().catch(() => {});
        break;
      }
      if (value.byteLength <= remaining) {
        chunks.push(value);
        collected += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        collected += remaining;
        overflow += value.byteLength - remaining;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const raw = Buffer.concat(chunks, collected).toString("utf8");
  const scrubbed = scrubSecretOutput(raw, secretBuf);
  return truncateUtf8Bytes(scrubbed, SECRET_OUTPUT_MAX_BYTES, overflow);
}

function scrubErrorText(err: unknown, secretBuf: Buffer): string {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
    if (err.cause instanceof Error && err.cause.message !== err.message) {
      parts.push(err.cause.message);
    }
  } else {
    parts.push(String(err));
  }
  return scrubSecretOutput(parts.join(": "), secretBuf);
}

/**
 * Executes one HTTPS request from desktop main with a secret injected into a
 * single header (ADR-0105). Never follows redirects (`redirect: "manual"`),
 * redacts `set-cookie`, and scrubs response headers, body, and thrown error
 * messages before truncation.
 */
export async function runSecretHttp(
  args: SecretHttpToolArgs,
  secretBuf: Buffer,
  opts: SecretHttpOptions = {},
): Promise<SecretHttpOutcome> {
  if (opts.signal?.aborted) {
    return { ok: false, error: "request aborted before start" };
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(args.headers)) {
    headers.set(key, value);
  }
  headers.set(args.inject.header, `${args.inject.prefix}${secretBuf.toString("utf8")}`);

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => controller.abort();
  if (opts.signal !== undefined) {
    opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, args.timeoutMs);
  timer.unref?.();

  try {
    const fetchImpl = opts.fetchFn ?? fetch;
    const response = await fetchImpl(args.url, {
      method: args.method,
      headers,
      body: args.body ?? undefined,
      redirect: "manual",
      signal: controller.signal,
    });

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "set-cookie") {
        responseHeaders[lower] = "[REDACTED]";
      } else {
        responseHeaders[lower] = scrubSecretOutput(value, secretBuf);
      }
    });

    const body = await readBoundedBody(response, secretBuf);
    return {
      ok: true,
      status: response.status,
      statusText: scrubSecretOutput(response.statusText, secretBuf),
      headers: responseHeaders,
      body: body.text,
      truncated: body.truncated,
    };
  } catch (err) {
    if (timedOut) {
      return { ok: false, error: `HTTPS request timed out after ${args.timeoutMs} ms` };
    }
    if (opts.signal?.aborted) {
      return { ok: false, error: "HTTPS request aborted" };
    }
    return { ok: false, error: `HTTPS request failed: ${scrubErrorText(err, secretBuf)}` };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

export function formatSecretHttpOutcome(
  outcome: SecretHttpOutcome,
): { ok: true; text: string } | { ok: false; error: string } {
  if (!outcome.ok) return outcome;
  const lines: string[] = [
    `status: ${outcome.status}${outcome.statusText ? ` ${outcome.statusText}` : ""}`,
  ];
  if (outcome.status >= 300 && outcome.status < 400) {
    const location = outcome.headers["location"];
    lines.push(
      location
        ? `redirect not followed (location: ${location})`
        : "redirect not followed",
    );
  }
  const headerLines = Object.entries(outcome.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .sort();
  if (headerLines.length > 0) {
    lines.push("headers:", ...headerLines);
  }
  if (outcome.body.length > 0) {
    lines.push("body:", outcome.body);
  }
  return { ok: true, text: lines.join("\n") };
}

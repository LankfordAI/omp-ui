/**
 * Ephemeral session secrets via card-gated host tools (ADR-0105):
 * pure contracts, constants, strict argument parsers, and credential-persistence
 * heuristics shared across `@omp-ui/core`, main, and renderer.
 * Zero Node or Electron imports (ADR-0002).
 */

import { AGENT_ENV_NAME } from "./child-env";

export const SECRET_EXEC_TOOL_NAME = "omp-ui_secret_exec";
export const SECRET_HTTP_TOOL_NAME = "omp-ui_secret_http";
export const SECRET_REQUESTS_PER_RUN = 10;
export const SECRET_MAX_HELD_PER_TAB = 16;
export const SECRET_EXEC_DEFAULT_TIMEOUT_MS = 30_000;
export const SECRET_EXEC_MAX_TIMEOUT_MS = 120_000;
export const SECRET_HTTP_DEFAULT_TIMEOUT_MS = 30_000;
export const SECRET_HTTP_MAX_TIMEOUT_MS = 60_000;
export const SECRET_OUTPUT_MAX_BYTES = 64 * 1024;
export const SECRET_HTTP_BODY_MAX_BYTES = 256 * 1024;
export const SECRET_EXEC_MAX_ARGV = 64;
export const SECRET_HTTP_MAX_HEADERS = 64;
export const SECRET_REASON_MAX_CHARS = 500;
export const SECRET_INJECT_PREFIX_MAX_CHARS = 256;

/** Valid secret label: lowercase/mixed slug, no whitespace, 1..64 chars. */
export const SECRET_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** Valid POSIX env identifier. */
export const SECRET_ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,127}$/;
/** RFC 7230 HTTP header token. */
const HTTP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;

/** Loader, shell-hook, and runtime injection variables refused as env targets. */
export const DENIED_SECRET_ENV_VARS: ReadonlySet<string> = new Set([
  "PATH", "IFS", "ENV", "BASH_ENV", "CDPATH", "FPATH", "ZDOTDIR",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "LD_DEBUG",
  "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS",
  "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME",
  "RUBYOPT", "PERL5OPT", "PERL5LIB", "JAVA_TOOL_OPTIONS",
  "GIT_SSH_COMMAND", "GIT_EXEC_PATH", "GIT_CONFIG_PARAMETERS",
  "EDITOR", "VISUAL", "PAGER", "SHELL", "HOME", "USER",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_HOME",
]);

/** Transport/framing headers refused for caller headers and secret injection. */
export const DENIED_SECRET_HTTP_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "proxy-connection",
  "keep-alive",
  "te",
  "trailer",
]);

const INLINE_SECRET_KEY_HINT = /^(?:secret|value|password|passwd|passphrase|token|credential|apiKey|api_key)$/i;

export type SecretExecDelivery =
  | { kind: "stdin"; appendNewline: boolean }
  | { kind: "env"; envVar: string };

export interface SecretExecToolArgs {
  name: string;
  reason: string | null;
  argv: string[];
  cwd: string | null;
  deliver: SecretExecDelivery;
  timeoutMs: number;
}

export const SECRET_HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
export type SecretHttpMethod = (typeof SECRET_HTTP_METHODS)[number];
const SECRET_HTTP_METHOD_SET: ReadonlySet<string> = new Set(SECRET_HTTP_METHODS);

export interface SecretHttpToolArgs {
  name: string;
  reason: string | null;
  method: SecretHttpMethod;
  /** Validated https:// URL with no embedded userinfo. */
  url: string;
  /** Normalized URL.origin. */
  origin: string;
  /** Caller-supplied headers, guaranteed not to collide with inject.header. */
  headers: Record<string, string>;
  /** Header to inject, e.g. { header: "Authorization", prefix: "Bearer " }. */
  inject: { header: string; prefix: string };
  body: string | null;
  timeoutMs: number;
}

/** Non-sensitive prompt published on SessionSummary while a card is open. */
export type SecretRequestPrompt =
  | {
      promptId: string;
      kind: "exec";
      name: string;
      reason: string | null;
      /** false => card renders password input; true => 1-click Allow/Deny. */
      held: boolean;
      /** Held secret kept for the session (reused without a card); false when not held. */
      alwaysUse: boolean;
      /** Pinned HTTPS origin of the held secret; null when not held or unpinned. */
      pinnedOrigin: string | null;
      argv: string[];
      /** Resolved display cwd. */
      cwd: string;
      deliver: SecretExecDelivery;
      /** Non-null for docker/podman/npm/gh/sudo persistence heuristics. */
      persistsWarning: string | null;
      requestedAt: string;
    }
  | {
      promptId: string;
      kind: "http";
      name: string;
      reason: string | null;
      held: boolean;
      /** Held secret kept for the session (reused without a card); false when not held. */
      alwaysUse: boolean;
      /** Pinned HTTPS origin of the held secret; null when not held or unpinned. */
      pinnedOrigin: string | null;
      method: SecretHttpMethod;
      origin: string;
      pathAndQuery: string;
      injectHeader: string;
      injectPrefix: string;
      hasBody: boolean;
      requestedAt: string;
    };

/** Non-sensitive held secret metadata published on SessionSummary for SessionHud. */
export interface HeldSecretSummary {
  name: string;
  /** Pinned HTTPS origin if this secret was created or pinned for secret_http; null otherwise. */
  pinnedOrigin: string | null;
  /** True when the user kept this secret for the session; reused without a card until settled or revoked. */
  alwaysUse: boolean;
  useCount: number;
  createdAt: string;
}

/** Decision sent from the renderer to settle CardRequestGate. */
export type SecretRequestDecision =
  | { kind: "allow-new"; secret: string; keep: boolean }
  | { kind: "allow-held" }
  | { kind: "deny" };

export type SecretParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const EXEC_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "name",
  "reason",
  "argv",
  "cwd",
  "deliver",
  "timeoutMs",
]);

const HTTP_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "name",
  "reason",
  "method",
  "url",
  "headers",
  "inject",
  "body",
  "timeoutMs",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): string | null {
  for (const key of Object.keys(record)) {
    if (allowed.has(key)) continue;
    if (INLINE_SECRET_KEY_HINT.test(key)) {
      return `${context}: unexpected parameter "${key}" — secrets must never be passed as tool arguments; omp-ui collects the value on its confirmation card`;
    }
    return `${context}: unexpected parameter "${key}"`;
  }
  return null;
}

function parseName(raw: unknown): SecretParseResult<string> {
  if (typeof raw !== "string" || !SECRET_NAME_PATTERN.test(raw)) {
    return {
      ok: false,
      error: "name must be 1..64 characters matching /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/ (no whitespace)",
    };
  }
  return { ok: true, value: raw };
}

function parseReason(raw: unknown): SecretParseResult<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: "reason must be a string" };
  if (raw.includes("\0")) return { ok: false, error: "reason must not contain NUL bytes" };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (trimmed.length > SECRET_REASON_MAX_CHARS) {
    return { ok: false, error: `reason must be at most ${SECRET_REASON_MAX_CHARS} characters` };
  }
  return { ok: true, value: trimmed };
}

function parseTimeoutMs(raw: unknown, defaultMs: number, maxMs: number): SecretParseResult<number> {
  if (raw === undefined || raw === null) return { ok: true, value: defaultMs };
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: "timeoutMs must be a finite number" };
  }
  const clamped = Math.min(maxMs, Math.max(100, Math.round(raw)));
  return { ok: true, value: clamped };
}

export function isDeniedSecretEnvVar(envVar: string): boolean {
  const upper = envVar.toUpperCase();
  if (DENIED_SECRET_ENV_VARS.has(upper) || AGENT_ENV_NAME.test(upper)) return true;
  if (upper.startsWith("LD_") || upper.startsWith("DYLD_")) return true;
  return false;
}

function parseDelivery(raw: unknown): SecretParseResult<SecretExecDelivery> {
  if (raw === "stdin") {
    return { ok: true, value: { kind: "stdin", appendNewline: true } };
  }
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      error: 'deliver must be "stdin", { stdin: true, appendNewline?: boolean }, or { env: "ENV_VAR" }',
    };
  }
  const keys = Object.keys(raw);
  if (Object.hasOwn(raw, "stdin")) {
    for (const key of keys) {
      if (key !== "stdin" && key !== "appendNewline") {
        return { ok: false, error: `deliver: unexpected property "${key}"` };
      }
    }
    if (raw.stdin !== true) {
      return { ok: false, error: "deliver.stdin must be true" };
    }
    if (raw.appendNewline !== undefined && typeof raw.appendNewline !== "boolean") {
      return { ok: false, error: "deliver.appendNewline must be a boolean" };
    }
    return { ok: true, value: { kind: "stdin", appendNewline: raw.appendNewline ?? true } };
  }
  if (Object.hasOwn(raw, "env")) {
    for (const key of keys) {
      if (key !== "env") {
        return { ok: false, error: `deliver: unexpected property "${key}"` };
      }
    }
    if (typeof raw.env !== "string" || !SECRET_ENV_NAME_PATTERN.test(raw.env)) {
      return {
        ok: false,
        error: "deliver.env must be a valid POSIX env var name (/^[A-Z_][A-Z0-9_]{0,127}$/)",
      };
    }
    if (isDeniedSecretEnvVar(raw.env)) {
      return {
        ok: false,
        error: `deliver.env "${raw.env}" is refused because it is reserved for the host or controls loader, shell, proxy, or runtime injection`,
      };
    }
    return { ok: true, value: { kind: "env", envVar: raw.env } };
  }
  return {
    ok: false,
    error: 'deliver must be "stdin", { stdin: true, appendNewline?: boolean }, or { env: "ENV_VAR" }',
  };
}

export function parseSecretExecArgs(raw: unknown): SecretParseResult<SecretExecToolArgs> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "arguments must be an object" };
  }
  const unknownKey = rejectUnknownKeys(raw, EXEC_ALLOWED_KEYS, SECRET_EXEC_TOOL_NAME);
  if (unknownKey !== null) return { ok: false, error: unknownKey };

  const name = parseName(raw.name);
  if (!name.ok) return name;

  const reason = parseReason(raw.reason);
  if (!reason.ok) return reason;

  if (!Array.isArray(raw.argv) || raw.argv.length === 0) {
    return { ok: false, error: "argv must be a non-empty array of strings" };
  }
  if (raw.argv.length > SECRET_EXEC_MAX_ARGV) {
    return { ok: false, error: `argv must contain at most ${SECRET_EXEC_MAX_ARGV} items` };
  }
  const argv: string[] = [];
  for (let i = 0; i < raw.argv.length; i++) {
    const item = raw.argv[i];
    if (typeof item !== "string") {
      return { ok: false, error: `argv[${i}] must be a string` };
    }
    if (item.includes("\0")) {
      return { ok: false, error: `argv[${i}] must not contain NUL bytes` };
    }
    argv.push(item);
  }
  if (argv[0]!.trim().length === 0) {
    return { ok: false, error: "argv[0] must be a non-empty executable name or path" };
  }

  let cwd: string | null = null;
  if (raw.cwd !== undefined && raw.cwd !== null) {
    if (typeof raw.cwd !== "string" || raw.cwd.trim().length === 0) {
      return { ok: false, error: "cwd must be a non-empty string when provided" };
    }
    if (raw.cwd.includes("\0")) {
      return { ok: false, error: "cwd must not contain NUL bytes" };
    }
    cwd = raw.cwd;
  }

  const deliver = parseDelivery(raw.deliver);
  if (!deliver.ok) return deliver;

  const timeoutMs = parseTimeoutMs(raw.timeoutMs, SECRET_EXEC_DEFAULT_TIMEOUT_MS, SECRET_EXEC_MAX_TIMEOUT_MS);
  if (!timeoutMs.ok) return timeoutMs;

  return {
    ok: true,
    value: {
      name: name.value,
      reason: reason.value,
      argv,
      cwd,
      deliver: deliver.value,
      timeoutMs: timeoutMs.value,
    },
  };
}

function hasAuthorityAtSign(rawUrl: string): boolean {
  const schemeEnd = rawUrl.indexOf("://");
  if (schemeEnd === -1) return false;
  const afterScheme = rawUrl.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  return authority.includes("@");
}

export function parseSecretHttpArgs(raw: unknown): SecretParseResult<SecretHttpToolArgs> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "arguments must be an object" };
  }
  const unknownKey = rejectUnknownKeys(raw, HTTP_ALLOWED_KEYS, SECRET_HTTP_TOOL_NAME);
  if (unknownKey !== null) return { ok: false, error: unknownKey };

  const name = parseName(raw.name);
  if (!name.ok) return name;

  const reason = parseReason(raw.reason);
  if (!reason.ok) return reason;

  if (typeof raw.method !== "string") {
    return { ok: false, error: `method must be one of ${SECRET_HTTP_METHODS.join(", ")}` };
  }
  const method = raw.method.toUpperCase();
  if (!SECRET_HTTP_METHOD_SET.has(method)) {
    return { ok: false, error: `method must be one of ${SECRET_HTTP_METHODS.join(", ")}` };
  }

  if (typeof raw.url !== "string" || raw.url.trim().length === 0) {
    return { ok: false, error: "url must be a non-empty https:// URL" };
  }
  if (/[\r\n\0]/.test(raw.url)) {
    return { ok: false, error: "url must not contain control characters" };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw.url);
  } catch {
    return { ok: false, error: "url is not a valid URL" };
  }
  if (parsedUrl.protocol !== "https:") {
    return { ok: false, error: "url must use the https: protocol" };
  }
  if (parsedUrl.username !== "" || parsedUrl.password !== "" || hasAuthorityAtSign(raw.url)) {
    return { ok: false, error: "url must not contain embedded userinfo" };
  }

  if (!isPlainRecord(raw.inject)) {
    return { ok: false, error: "inject must be an object with { header, prefix? }" };
  }
  const injectUnknown = rejectUnknownKeys(raw.inject, new Set(["header", "prefix"]), "inject");
  if (injectUnknown !== null) return { ok: false, error: injectUnknown };
  if (typeof raw.inject.header !== "string" || !HTTP_HEADER_NAME_PATTERN.test(raw.inject.header)) {
    return { ok: false, error: "inject.header must be a valid RFC 7230 HTTP header name" };
  }
  const injectHeaderLower = raw.inject.header.toLowerCase();
  if (DENIED_SECRET_HTTP_HEADERS.has(injectHeaderLower)) {
    return { ok: false, error: `inject.header "${raw.inject.header}" is a restricted transport header` };
  }
  let injectPrefix = "";
  if (raw.inject.prefix !== undefined && raw.inject.prefix !== null) {
    if (typeof raw.inject.prefix !== "string") {
      return { ok: false, error: "inject.prefix must be a string" };
    }
    if (/[\r\n\0]/.test(raw.inject.prefix)) {
      return { ok: false, error: "inject.prefix must not contain CR, LF, or NUL" };
    }
    if (raw.inject.prefix.length > SECRET_INJECT_PREFIX_MAX_CHARS) {
      return { ok: false, error: `inject.prefix must be at most ${SECRET_INJECT_PREFIX_MAX_CHARS} characters` };
    }
    injectPrefix = raw.inject.prefix;
  }

  const headers: Record<string, string> = {};
  if (raw.headers !== undefined && raw.headers !== null) {
    if (!isPlainRecord(raw.headers)) {
      return { ok: false, error: "headers must be a string-to-string object" };
    }
    const entries = Object.entries(raw.headers);
    if (entries.length > SECRET_HTTP_MAX_HEADERS) {
      return { ok: false, error: `headers must contain at most ${SECRET_HTTP_MAX_HEADERS} entries` };
    }
    const seenLower = new Set<string>();
    for (const [k, v] of entries) {
      if (!HTTP_HEADER_NAME_PATTERN.test(k)) {
        return { ok: false, error: `headers key "${k}" is not a valid RFC 7230 HTTP header name` };
      }
      const lower = k.toLowerCase();
      if (DENIED_SECRET_HTTP_HEADERS.has(lower)) {
        return { ok: false, error: `headers key "${k}" is a restricted transport header` };
      }
      if (lower === injectHeaderLower) {
        return {
          ok: false,
          error: `headers key "${k}" collides with inject.header "${raw.inject.header}"`,
        };
      }
      if (seenLower.has(lower)) {
        return { ok: false, error: `headers contains duplicate case-insensitive key "${k}"` };
      }
      seenLower.add(lower);
      if (typeof v !== "string") {
        return { ok: false, error: `headers["${k}"] must be a string` };
      }
      if (/[\r\n\0]/.test(v)) {
        return { ok: false, error: `headers["${k}"] must not contain CR, LF, or NUL` };
      }
      headers[k] = v;
    }
  }

  let body: string | null = null;
  if (raw.body !== undefined && raw.body !== null) {
    if (typeof raw.body !== "string") {
      return { ok: false, error: "body must be a string" };
    }
    if (method === "GET" || method === "HEAD") {
      return { ok: false, error: `body is not allowed with HTTP ${method}` };
    }
    const byteLength = new TextEncoder().encode(raw.body).byteLength;
    if (byteLength > SECRET_HTTP_BODY_MAX_BYTES) {
      return {
        ok: false,
        error: `body exceeds maximum size of ${SECRET_HTTP_BODY_MAX_BYTES} UTF-8 bytes`,
      };
    }
    body = raw.body;
  }

  const timeoutMs = parseTimeoutMs(raw.timeoutMs, SECRET_HTTP_DEFAULT_TIMEOUT_MS, SECRET_HTTP_MAX_TIMEOUT_MS);
  if (!timeoutMs.ok) return timeoutMs;

  return {
    ok: true,
    value: {
      name: name.value,
      reason: reason.value,
      method: method as SecretHttpMethod,
      url: parsedUrl.toString(),
      origin: parsedUrl.origin,
      headers,
      inject: { header: raw.inject.header, prefix: injectPrefix },
      body,
      timeoutMs: timeoutMs.value,
    },
  };
}

function commandBasename(executable: string): string {
  const normalized = executable.replace(/\\/g, "/");
  const last = normalized.split("/").pop() ?? normalized;
  return last.toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, "");
}

function nonFlagArgs(argv: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") break;
    if (!arg.startsWith("-")) result.push(arg.toLowerCase());
  }
  return result;
}

/**
 * Surfaces an inline warning on the confirmation card when the invoked CLI is
 * known to persist credentials or authentication timestamps to disk.
 */
export function detectCredentialPersistWarning(argv: readonly string[]): string | null {
  if (argv.length === 0) return null;
  const base = commandBasename(argv[0]!);
  const sub = nonFlagArgs(argv);

  if ((base === "docker" || base === "podman") && sub[0] === "login") {
    return `${base} login may write this credential to disk (for example ~/.docker/config.json or container auth config).`;
  }
  if ((base === "npm" || base === "pnpm" || base === "yarn") && (sub[0] === "login" || sub[0] === "adduser")) {
    return `${base} ${sub[0]} may write an auth token to disk (for example ~/.npmrc).`;
  }
  if (base === "gh" && sub[0] === "auth" && sub[1] === "login") {
    return "gh auth login writes credentials to disk (~/.config/gh/hosts.yml or your OS keyring).";
  }
  if (base === "sudo") {
    const hasReset = argv.some((arg) => arg === "-k" || arg === "--reset-timestamp" || arg === "-K" || arg === "--remove-timestamp");
    return hasReset
      ? "sudo executes with elevated privileges; verify the exact command and note that sudo's timestamp policy may still cache authentication depending on sudoers."
      : "sudo may cache your authentication timestamp for subsequent commands; prefer sudo -S -k to avoid reusing cached timestamps.";
  }
  return null;
}

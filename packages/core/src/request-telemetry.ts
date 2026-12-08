/**
 * Pure request-telemetry parsing and formatting for provider retries,
 * slow first-token latency, and stream silence (issue #1625).
 *
 * Zero-import module: safe in core, host, and renderer bundles.
 */

export const REQUEST_STALL_DISPLAY_MS = 20_000;
export const REQUEST_SILENCE_NOTE_MS = 60_000;
export const REQUEST_SLOW_TTFT_NOTE_MS = 60_000;

const MAX_REASON_CHARS = 120;
const HTTP_STATUS_RE = /\b([45]\d{2})\b/;

export interface ProviderRetryEntry {
  at: number;
  attempt: number;
  maxAttempts?: number;
  status?: number;
  reason?: string;
  delayMs: number;
}

export interface LiveRetryState {
  startedAt: number;
  attempt: number;
  maxAttempts?: number;
  delayMs: number;
  status?: number;
  reason?: string;
  errorId?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function httpStatus(value: unknown): number | undefined {
  const n = finiteNumber(value);
  return n !== undefined && Number.isInteger(n) && n >= 100 && n <= 599 ? n : undefined;
}

function truncateSingleLine(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed === "") return undefined;
  if (collapsed.length <= MAX_REASON_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_REASON_CHARS - 1).trimEnd()}…`;
}

export function parseProviderRetries(raw: unknown): ProviderRetryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ProviderRetryEntry[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (rec === null) continue;
    const at = finiteNumber(rec.at);
    const attempt = finiteNumber(rec.attempt);
    const delayMs = finiteNumber(rec.delayMs);
    if (at === undefined || attempt === undefined || attempt < 1 || delayMs === undefined || delayMs < 0) {
      continue;
    }
    const maxAttemptsRaw = finiteNumber(rec.maxAttempts);
    const maxAttempts = maxAttemptsRaw !== undefined && maxAttemptsRaw >= 1 ? maxAttemptsRaw : undefined;
    const status = httpStatus(rec.status);
    const reason = truncateSingleLine(rec.reason);
    out.push({
      at,
      attempt,
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(reason !== undefined ? { reason } : {}),
      delayMs,
    });
  }
  return out;
}

export function parseLiveRetryFromAutoRetryStart(
  frame: unknown,
  now: number,
): LiveRetryState | null {
  const rec = asRecord(frame);
  if (rec === null) return null;
  const attempt = finiteNumber(rec.attempt);
  const delayMs = finiteNumber(rec.delayMs);
  if (attempt === undefined || attempt < 1 || delayMs === undefined || delayMs < 0) {
    return null;
  }
  const maxAttemptsRaw = finiteNumber(rec.maxAttempts);
  const maxAttempts = maxAttemptsRaw !== undefined && maxAttemptsRaw >= 1 ? maxAttemptsRaw : undefined;
  const errorMessage = typeof rec.errorMessage === "string" ? rec.errorMessage : undefined;
  const explicitStatus = httpStatus(rec.status);
  const matchedStatus =
    explicitStatus ??
    (errorMessage !== undefined
      ? (() => {
          const match = HTTP_STATUS_RE.exec(errorMessage);
          return match !== null ? Number(match[1]) : undefined;
        })()
      : undefined);
  const reason = truncateSingleLine(errorMessage);
  const errorId = finiteNumber(rec.errorId);
  return {
    startedAt: now,
    attempt,
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    delayMs,
    ...(matchedStatus !== undefined ? { status: matchedStatus } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(errorId !== undefined ? { errorId } : {}),
  };
}

export function formatLiveRetryStatus(retry: LiveRetryState, now: number): string {
  const remainingSec = Math.max(0, Math.ceil((retry.startedAt + retry.delayMs - now) / 1000));
  const attemptLabel =
    retry.maxAttempts !== undefined ? `${retry.attempt}/${retry.maxAttempts}` : String(retry.attempt);
  const retryPart = `retry ${attemptLabel} in ${remainingSec}s`;
  return retry.status !== undefined ? `${retry.status} · ${retryPart}` : retryPart;
}

export function formatRequestNote(
  input: {
    providerRetries?: readonly ProviderRetryEntry[];
    ttftMs?: number;
    longestSilenceMs?: number;
  },
  formatDur: (ms: number) => string,
): string | undefined {
  const parts: string[] = [];
  const retries = input.providerRetries;
  if (retries !== undefined && retries.length > 0) {
    const count = retries.length;
    const noun = count === 1 ? "provider retry" : "provider retries";
    const last = retries[count - 1];
    const detail =
      last?.status !== undefined
        ? String(last.status)
        : last?.reason !== undefined
          ? last.reason
          : undefined;
    parts.push(detail !== undefined ? `${count} ${noun} (${detail})` : `${count} ${noun}`);
  }
  if (
    input.ttftMs !== undefined &&
    Number.isFinite(input.ttftMs) &&
    input.ttftMs >= REQUEST_SLOW_TTFT_NOTE_MS
  ) {
    parts.push(`first token after ${formatDur(input.ttftMs)}`);
  }
  if (
    input.longestSilenceMs !== undefined &&
    Number.isFinite(input.longestSilenceMs) &&
    input.longestSilenceMs >= REQUEST_SILENCE_NOTE_MS
  ) {
    parts.push(`stream silent ${formatDur(input.longestSilenceMs)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

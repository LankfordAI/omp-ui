import { SECRET_MIN_SCRUB_BYTES } from "@omp-ui/core";

const REDACTED = "[REDACTED]";

/**
 * Replaces every literal occurrence of a secret (raw UTF-8, base64, base64url,
 * URI-encoded, and JSON-escaped forms) with `[REDACTED]`.
 *
 * Must always run on the full collected output BEFORE byte truncation so a
 * secret straddling the truncation boundary cannot leak partially.
 * Secrets shorter than `SECRET_MIN_SCRUB_BYTES` are skipped to avoid corrupting
 * arbitrary output or creating a short-string oracle.
 */
export function scrubSecretOutput(text: string, secretBuf: Buffer): string {
  if (text.length === 0 || secretBuf.length < SECRET_MIN_SCRUB_BYTES) return text;
  const raw = secretBuf.toString("utf8");
  const candidates = new Set<string>();
  const add = (needle: string): void => {
    if (Buffer.byteLength(needle, "utf8") >= SECRET_MIN_SCRUB_BYTES) candidates.add(needle);
  };
  add(raw);
  add(secretBuf.toString("base64"));
  add(secretBuf.toString("base64url"));
  try {
    add(encodeURIComponent(raw));
  } catch {
    // Lone surrogates cannot be URI-encoded; raw + base64 forms still apply.
  }
  const jsonInner = JSON.stringify(raw).slice(1, -1);
  add(jsonInner);

  const ordered = Array.from(candidates).sort((a, b) => b.length - a.length);
  let result = text;
  for (const needle of ordered) {
    if (result.includes(needle)) {
      result = result.split(needle).join(REDACTED);
    }
  }
  return result;
}

/**
 * UTF-8 safe byte truncation applied AFTER `scrubSecretOutput`.
 */
export function truncateUtf8Bytes(
  text: string,
  maxBytes: number,
  preDroppedBytes = 0,
): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes && preDroppedBytes === 0) {
    return { text, truncated: false };
  }
  if (buf.length <= maxBytes) {
    return {
      text: `${text}\n[output truncated: ${preDroppedBytes} additional bytes omitted]`,
      truncated: true,
    };
  }
  // Back off from any UTF-8 continuation bytes so we never split a code point.
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  const omitted = buf.length - end + preDroppedBytes;
  return {
    text: `${buf.subarray(0, end).toString("utf8")}\n[output truncated: ${omitted} bytes omitted]`,
    truncated: true,
  };
}

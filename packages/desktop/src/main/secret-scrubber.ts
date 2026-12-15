const REDACTED = "[REDACTED]";

/**
 * Replaces every literal occurrence of any non-empty secret (raw UTF-8, base64,
 * base64url, URI-encoded, and JSON-escaped forms) with `[REDACTED]`.
 *
 * Must always run on the full collected output BEFORE byte truncation so a
 * secret straddling the truncation boundary cannot leak partially.
 * Secrets of every non-empty length are included; very short values therefore
 * can redact broad spans of ordinary output. Replacement runs in one pass so
 * an inserted marker is never rescanned as a candidate.
 */
export function scrubSecretOutput(text: string, secretBuf: Buffer): string {
  if (text.length === 0 || secretBuf.length === 0) return text;
  const raw = secretBuf.toString("utf8");
  const candidates = new Set<string>();
  const add = (needle: string): void => {
    if (needle.length > 0) candidates.add(needle);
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
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let matchIndex = -1;
    let matchNeedle = "";
    for (const needle of ordered) {
      const index = text.indexOf(needle, cursor);
      if (index === -1) continue;
      if (
        matchIndex === -1 ||
        index < matchIndex ||
        (index === matchIndex && needle.length > matchNeedle.length)
      ) {
        matchIndex = index;
        matchNeedle = needle;
      }
    }
    if (matchIndex === -1) break;
    chunks.push(text.slice(cursor, matchIndex), REDACTED);
    cursor = matchIndex + matchNeedle.length;
  }
  chunks.push(text.slice(cursor));
  return chunks.join("");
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

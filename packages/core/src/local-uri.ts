/** Canonical `local://<value>` URI helpers shared by renderer and main. No Node imports. */

export const LOCAL_URI_PREFIX = "local://";
export const MAX_LOCAL_RELATIVE_LENGTH = 4096;

export function isValidLocalRelativeName(value: string): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_LOCAL_RELATIVE_LENGTH) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  if (value.includes("\\") || value.includes("\0") || value.includes("?") || value.includes("#")) {
    return false;
  }
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Canonicalizes an already validated relative value to `local://<value>`. */
export function localUriForValue(value: string): string {
  if (!isValidLocalRelativeName(value)) throw new Error("Invalid local relative file value");
  return `${LOCAL_URI_PREFIX}${value}`;
}

/** Returns the relative value for a canonical local URI, or null for every other input. */
export function localValueFromUri(uri: string): string | null {
  if (!uri.startsWith(LOCAL_URI_PREFIX)) return null;
  const value = uri.slice(LOCAL_URI_PREFIX.length);
  return isValidLocalRelativeName(value) ? value : null;
}

export function isLocalUri(value: string): value is string {
  return localValueFromUri(value) !== null;
}

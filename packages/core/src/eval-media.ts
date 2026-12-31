// Pure eval media path extraction and version gate (omp 19.9.0, issues #1989/#1991).
// Zero Node/Electron imports so both main (`eval-media-tracker.ts`, `native-share.ts`)
// and renderer (`lib/eval-media.ts`, `lib/mentions.ts`) share the exact same rules.

import type { CapabilitySnapshot } from "./capabilities";
import { compareVersions } from "./semver";

export const MEDIA_MIN_OMP = "19.9.0";

const MAX_MEDIA_PATH_LEN = 4096;

/** True when the owning tab's omp version is known to support the media prelude. */
export function supportsMedia(version: string | null): boolean {
  if (version === null) return false;
  return compareVersions(version, MEDIA_MIN_OMP) >= 0;
}

/**
 * Shared availability gate for media discovery and request drafting.
 * Requires a live snapshot with `supportsMedia`, an available enabled `eval`
 * row, and no explicit `mediaEnabled === false` gate. An unknown/missing
 * `mediaEnabled` value is allowed (omp remains authoritative at runtime).
 */
export function mediaRequestBlocker(snapshot: CapabilitySnapshot | null): string | null {
  if (snapshot === null) return "Session capabilities are not available yet.";
  if (!supportsMedia(snapshot.ompVersion)) {
    return `Requires omp ${MEDIA_MIN_OMP} or newer.`;
  }
  if (snapshot.tools.status !== "available") {
    return "Tool list is unavailable for this session.";
  }
  const evalTool = snapshot.tools.items.find((tool) => tool.name === "eval");
  if (!evalTool || !evalTool.enabled) {
    return "The eval tool is disabled in this session.";
  }
  if (snapshot.mediaEnabled === false) {
    return "Media generation is disabled (media.enabled is false).";
  }
  return null;
}

function isAcceptedMediaPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_MEDIA_PATH_LEN) return false;
  if (value.includes("\0")) return false;
  if (value.trim().length === 0) return false;
  // Reject URL schemes (but preserve Windows drive letters like C:\ or C:/).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]{1,}:/.test(value)) return false;
  // Reject UNC / network paths (\\server\share or //server/share).
  if (/^\\\\/.test(value) || /^\/\/[^/]/.test(value)) return false;
  // Reject Windows device paths (\\.\ or \\?\ already caught above) and POSIX /dev/.
  if (/^\/dev(?:\/|$)/.test(value)) return false;
  return true;
}

/**
 * Extract validated `details.mediaPaths` from an `eval` tool result.
 * Only accepts `name === "eval"` and an array of nonempty, NUL-free path
 * strings up to 4096 characters. Deduplicates exact strings in completion order.
 */
export function evalMediaPaths(name: unknown, details: unknown): string[] | undefined {
  if (name !== "eval") return undefined;
  if (details === null || typeof details !== "object") return undefined;
  const raw = (details as Record<string, unknown>).mediaPaths;
  if (!Array.isArray(raw)) return undefined;

  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (!isAcceptedMediaPath(item)) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

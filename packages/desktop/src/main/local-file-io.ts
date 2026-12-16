import * as fs from "node:fs";
import * as path from "node:path";
import {
  confirmMediaHeader,
  isMediaPreviewKind,
  isWithin,
  MAX_EDITOR_FILE_BYTES,
  PREVIEW_CAPS,
  previewKindForPath,
  type LocalFileReadResult,
  type PreviewKind,
} from "@omp-ui/core";
import { isValidLocalRelativeName, localUriForValue } from "@omp-ui/core/local-uri";
import { MAX_CHECK_PROJECT_FILES } from "@omp-ui/core/project-files-limit";

/**
 * Confined reader for one session's `local://<value>` files (#1757). The caller
 * passes the lineage-derived root; renderer input is only a validated relative
 * name. Final realpaths must land strictly inside the root — a symlink whose
 * target resolves inside is allowed, an escape is `outside`. Only regular files
 * are read; media is extension+magic confirmed and capped, SVG/Markdown and
 * unknown text cap at the Editor text limit.
 */

const OPEN_FLAGS =
  fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

async function readHandleUpTo(
  handle: fs.promises.FileHandle,
  stat: fs.Stats,
  limit: number,
): Promise<{ buf: Buffer; total: number }> {
  let buf: Buffer;
  let total = 0;
  if (stat.size > 0) {
    const firstCap = Math.min(stat.size + 1, limit);
    const first = Buffer.allocUnsafe(firstCap);
    let eof = false;
    while (total < firstCap) {
      const { bytesRead } = await handle.read(first, total, firstCap - total, null);
      if (bytesRead === 0) {
        eof = true;
        break;
      }
      total += bytesRead;
    }
    if (eof || total >= limit) {
      buf = first.subarray(0, total);
    } else {
      const chunks: Buffer[] = [first];
      while (total < limit) {
        const want = Math.min(64 * 1024, limit - total);
        const chunk = Buffer.allocUnsafe(want);
        const { bytesRead } = await handle.read(chunk, 0, want, null);
        if (bytesRead === 0) break;
        chunks.push(bytesRead === want ? chunk : chunk.subarray(0, bytesRead));
        total += bytesRead;
      }
      buf = Buffer.concat(chunks, total);
    }
  } else {
    const chunks: Buffer[] = [];
    while (total < limit) {
      const want = Math.min(total === 0 ? 4096 : 64 * 1024, limit - total);
      const chunk = Buffer.allocUnsafe(want);
      const { bytesRead } = await handle.read(chunk, 0, want, null);
      if (bytesRead === 0) break;
      chunks.push(bytesRead === want ? chunk : chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    buf =
      chunks.length === 0
        ? Buffer.alloc(0)
        : chunks.length === 1
          ? chunks[0]
          : Buffer.concat(chunks, total);
  }
  return { buf, total };
}

function fsErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function readLocalFileAtRoot(
  localRoot: string,
  value: string,
): Promise<LocalFileReadResult> {
  if (!isValidLocalRelativeName(value)) return { ok: false, reason: "outside" };

  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(localRoot);
  } catch {
    return { ok: false, reason: "not-found" };
  }

  const candidate = path.join(realRoot, ...value.split("/"));
  let resolved: string;
  try {
    resolved = await fs.promises.realpath(candidate);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "not-found" };
    if (code === "ELOOP") return { ok: false, reason: "outside" };
    return { ok: false, reason: "read-error", message: fsErrorMessage(err) };
  }
  if (!isWithin(realRoot, resolved)) return { ok: false, reason: "outside" };

  const kind = previewKindForPath(value);
  const media = isMediaPreviewKind(kind);
  const maxBytes = media ? PREVIEW_CAPS[kind] : MAX_EDITOR_FILE_BYTES;
  const capKind: PreviewKind | "text" = media ? kind : (kind ?? "text");
  const canonicalPath = localUriForValue(value);

  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(resolved, OPEN_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, reason: "not-file" };
    if (stat.size > maxBytes) {
      return { ok: false, reason: "too-large", size: stat.size, maxBytes, previewKind: capKind };
    }

    const { buf, total } = await readHandleUpTo(handle, stat, maxBytes + 1);
    if (total > maxBytes) {
      return {
        ok: false,
        reason: "too-large",
        size: Math.max(stat.size, total),
        maxBytes,
        previewKind: capKind,
      };
    }

    if (media) {
      const confirmed = confirmMediaHeader(value, buf);
      if (confirmed === null || confirmed.previewKind !== kind) {
        return { ok: false, reason: "unsupported", size: total };
      }
      return {
        ok: true,
        kind: "bytes",
        path: canonicalPath,
        metadata: {
          previewKind: confirmed.previewKind,
          mime: confirmed.mime,
          animated: confirmed.animated,
          data: buf.toString("base64"),
          size: total,
          mtimeMs: stat.mtimeMs,
        },
      };
    }

    if (kind === null && buf.includes(0)) {
      return { ok: false, reason: "unsupported", size: total };
    }
    return {
      ok: true,
      kind: "text",
      path: canonicalPath,
      content: buf.toString("utf8"),
      size: total,
      mtimeMs: stat.mtimeMs,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "not-found" };
    if (code === "ELOOP") return { ok: false, reason: "outside" };
    if (code === "EISDIR") return { ok: false, reason: "not-file" };
    return { ok: false, reason: "read-error", message: fsErrorMessage(err) };
  } finally {
    if (handle !== undefined) await handle.close().catch(() => {});
  }
}

export async function checkLocalFilesAtRoot(
  localRoot: string,
  values: readonly string[],
): Promise<string[]> {
  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(localRoot);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const raw of values) {
    if (!isValidLocalRelativeName(raw) || seen.has(raw)) continue;
    seen.add(raw);
    if (seen.size > MAX_CHECK_PROJECT_FILES) break;
    const candidate = path.join(realRoot, ...raw.split("/"));
    let resolved: string;
    try {
      resolved = await fs.promises.realpath(candidate);
    } catch {
      continue;
    }
    if (!isWithin(realRoot, resolved)) continue;
    try {
      if ((await fs.promises.stat(resolved)).isFile()) existing.push(raw);
    } catch {
      // ENOENT / EACCES: treat as non-existing.
    }
  }
  return existing;
}

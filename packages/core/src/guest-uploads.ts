/**
 * Session-scoped guest upload storage for Native Live Share (#1919).
 *
 * Node-only (zero Electron imports, ADR-0002). Writes validated guest images
 * and documents into a per-tab temp directory (`0o700`) with UUID filenames
 * (`0o600`), never exposing host paths back to guest clients.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
  GUEST_ALLOWED_FILE_MIMES,
  GUEST_ALLOWED_IMAGE_MIMES,
  GUEST_MAX_ATTACHMENT_BYTES,
  GUEST_MAX_SESSION_UPLOAD_BYTES,
  GUEST_MAX_SESSION_UPLOAD_COUNT,
  type GuestUploadHandle,
  type GuestUploadRequest,
} from "./native-share";

const UPLOAD_ROOT_PREFIX = path.join(os.tmpdir(), "omp-ui-share-uploads-");

/** Per-process private root created exclusively via `fs.mkdtempSync` (mode 0700). */
let processUploadRoot: string | null = null;

function ensureUploadRoot(): string {
  if (processUploadRoot === null) {
    processUploadRoot = fs.mkdtempSync(UPLOAD_ROOT_PREFIX);
    try {
      fs.chmodSync(processUploadRoot, 0o700);
    } catch {
      // Best-effort on platforms where chmod is a no-op (e.g. Windows).
    }
  }
  return processUploadRoot;
}

/** Text/source file extensions accepted when sent as `text/plain` or `application/octet-stream`. */
const ALLOWED_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".log",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".swift",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".sql",
  ".graphql",
  ".gql",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".less",
  ".vue",
  ".svelte",
  ".diff",
  ".patch",
]);

export interface GuestUploadDiskEntry extends GuestUploadHandle {
  tabId: string;
  guestId: string;
  absPath: string;
}

export interface GuestUploadUsage {
  bytes: number;
  count: number;
}

function safeTabDir(tabId: string): string {
  const cleaned = tabId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 96);
  return cleaned.length > 0 ? cleaned : "tab";
}

function sanitizeDisplayName(name: string): string {
  const base = path.basename(name).replace(/[\r\n\0/\\]+/g, "_").trim();
  if (base.length === 0) return "attachment";
  return base.slice(0, 128);
}

function safeExtension(name: string, kind: "image" | "file", mimeType: string): string {
  if (kind === "image") {
    if (mimeType === "image/png") return "png";
    if (mimeType === "image/jpeg") return "jpg";
    if (mimeType === "image/webp") return "webp";
    if (mimeType === "image/gif") return "gif";
  }
  if (mimeType === "application/pdf") return "pdf";
  const ext = path.extname(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  return ext.length > 0 && ext.length <= 10 ? ext : "txt";
}

function matchesImageMagic(mimeType: string, buf: Buffer): boolean {
  if (mimeType === "image/png") {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mimeType === "image/jpeg") {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === "image/gif") {
    if (buf.length < 6) return false;
    const hdr = buf.subarray(0, 6).toString("ascii");
    return hdr === "GIF87a" || hdr === "GIF89a";
  }
  if (mimeType === "image/webp") {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function matchesPdfMagic(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
}

function isValidUtf8Text(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

export function guestUploadTabDir(tabId: string): string {
  return path.join(ensureUploadRoot(), safeTabDir(tabId));
}

/**
 * Validates and persists one guest upload into the tab's scoped upload dir.
 * Throws a descriptive Error when validation or quota fails.
 */
export function writeGuestUpload(
  tabId: string,
  guestId: string,
  req: GuestUploadRequest,
  currentUsage: GuestUploadUsage,
): GuestUploadDiskEntry {
  if (currentUsage.count >= GUEST_MAX_SESSION_UPLOAD_COUNT) {
    throw new Error(`Session upload limit reached (${GUEST_MAX_SESSION_UPLOAD_COUNT} files).`);
  }

  const name = sanitizeDisplayName(req.name);
  const mimeType = req.mimeType.trim().toLowerCase();

  const buf = Buffer.from(req.dataBase64, "base64");
  if (buf.length === 0) {
    throw new Error("Attachment is empty.");
  }
  if (buf.length > GUEST_MAX_ATTACHMENT_BYTES) {
    throw new Error(`Attachment exceeds the ${Math.round(GUEST_MAX_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit.`);
  }
  if (currentUsage.bytes + buf.length > GUEST_MAX_SESSION_UPLOAD_BYTES) {
    throw new Error(`Session upload quota exceeded (${Math.round(GUEST_MAX_SESSION_UPLOAD_BYTES / (1024 * 1024))} MiB max).`);
  }

  if (req.kind === "image") {
    if (!GUEST_ALLOWED_IMAGE_MIMES.has(mimeType)) {
      throw new Error(`Unsupported image type: ${mimeType || "unknown"}`);
    }
    if (!matchesImageMagic(mimeType, buf)) {
      throw new Error(`Image content does not match ${mimeType}.`);
    }
  } else {
    const ext = path.extname(name).toLowerCase();
    const isPdf = mimeType === "application/pdf";
    const isAllowedMime = GUEST_ALLOWED_FILE_MIMES.has(mimeType);
    const isAllowedTextExt =
      (mimeType === "application/octet-stream" || mimeType === "" || mimeType === "text/plain") &&
      ALLOWED_TEXT_EXTENSIONS.has(ext);
    if (!isAllowedMime && !isAllowedTextExt) {
      throw new Error(`Unsupported file type: ${mimeType || ext || "unknown"}`);
    }
    if (isPdf) {
      if (!matchesPdfMagic(buf)) {
        throw new Error("File content does not match application/pdf.");
      }
    } else if (!isValidUtf8Text(buf)) {
      throw new Error("Text attachments must be valid NUL-free UTF-8.");
    }
  }

  const tabDir = guestUploadTabDir(tabId);
  fs.mkdirSync(tabDir, { recursive: true, mode: 0o700 });

  const uploadId = `gst_upl_${randomUUID().replace(/-/g, "")}`;
  const ext = safeExtension(name, req.kind, mimeType);
  const absPath = path.join(tabDir, `${randomUUID()}.${ext}`);
  fs.writeFileSync(absPath, buf, { mode: 0o600 });

  return {
    uploadId,
    tabId,
    guestId,
    kind: req.kind,
    name,
    mimeType: mimeType || "text/plain",
    size: buf.length,
    absPath,
  };
}

/** Reads a stored image upload back as base64 for omp RPC `images`. */
export function readGuestUploadImage(
  entry: GuestUploadDiskEntry,
): { type: "image"; data: string; mimeType: string } {
  const buf = fs.readFileSync(entry.absPath);
  return {
    type: "image",
    data: buf.toString("base64"),
    mimeType: entry.mimeType,
  };
}

/** Removes one tab's guest upload directory (best-effort). */
export function clearTabGuestUploads(tabId: string): void {
  if (processUploadRoot === null) return;
  try {
    fs.rmSync(path.join(processUploadRoot, safeTabDir(tabId)), { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

/** Removes the entire per-process guest upload root directory (best-effort, called on app quit). */
export function clearAllGuestUploads(): void {
  const root = processUploadRoot;
  processUploadRoot = null;
  if (root === null) return;
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
}

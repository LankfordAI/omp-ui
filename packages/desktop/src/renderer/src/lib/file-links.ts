import {
  isValidLocalRelativeName,
  localUriForValue,
  localValueFromUri,
} from "@omp-ui/core/local-uri";
import type { MdBlock, MdList, MdSpan, MdTableTail } from "./markdown";
import { pathFromArgs } from "./tool-groups";
import type { RenderItem, ToolItem } from "./transcript";

export type FileScope = "project" | "local";

export interface FileLinkTarget {
  scope: FileScope;
  /** project: normalized path relative to projectCwd or absolute; local: canonical local://<value>. */
  path: string;
  /** Optional 1-based start line. */
  line?: number;
  /** Optional 1-based inclusive end line. */
  endLine?: number;
}

export interface SessionFileRef {
  scope: FileScope;
  /** Canonical key: project path or `local://<value>`. */
  path: string;
  /** Basename of the file (e.g. `DiffViewer.tsx`). */
  base: string;
  /** Whether the file was edited/written or only read in the session. */
  kind: "edit" | "read";
}

export interface LinkCandidate {
  scope: FileScope;
  /** project: normalized path; local: canonical `local://<value>`. */
  path: string;
}

export interface SessionFileIndex {
  /** Unique files touched in the session, most recently touched first. */
  files: readonly SessionFileRef[];
  /** Lowercased normalized path -> canonical path. */
  byPath: ReadonlyMap<string, string>;
  /** Lowercased basename -> unique canonical paths sharing that basename. */
  byBasename: ReadonlyMap<string, readonly string[]>;
}

const VIRTUAL_URI_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const EXTENSIONLESS_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "gnumakefile",
  "procfile",
  "gemfile",
  "rakefile",
  "vagrantfile",
  "brewfile",
  "justfile",
  "caddyfile",
  "readme",
  "license",
  "changelog",
]);

/** Known file extensions for recognizing standalone relative file paths without false positives. */
const FILE_EXT_RE = /\.[a-z0-9]{1,10}$/i;

function normalizeSlashes(raw: string): string {
  return raw.replace(/\\/g, "/");
}

function stripLeadingDotSlash(p: string): string {
  let out = p;
  while (out.startsWith("./")) out = out.slice(2);
  return out;
}

/** Normalizes a file path against `projectCwd` when it lies inside it. */
export function normalizeSessionFilePath(raw: string, projectCwd?: string): string {
  const cleaned = normalizeSlashes(raw.trim()).replace(/\/+$/, "");
  if (!cleaned) return "";
  if (projectCwd) {
    const root = normalizeSlashes(projectCwd).replace(/\/+$/, "");
    if (root && cleaned.startsWith(`${root}/`)) {
      return stripLeadingDotSlash(cleaned.slice(root.length + 1));
    }
    // Case-insensitive match on Windows drive paths.
    if (
      WINDOWS_DRIVE_RE.test(root) &&
      cleaned.toLowerCase().startsWith(`${root.toLowerCase()}/`)
    ) {
      return stripLeadingDotSlash(cleaned.slice(root.length + 1));
    }
  }
  return stripLeadingDotSlash(cleaned);
}

/** True when a tool name reads or mutates files on disk. */
export function classifyFileTool(name: string): "edit" | "read" | null {
  const n = name.toLowerCase();
  if (n.includes("edit") || n.includes("write") || n.includes("patch")) return "edit";
  if (n.includes("read") || n.includes("view") || n.includes("cat")) return "read";
  return null;
}

function extractToolPaths(item: ToolItem): string[] {
  const out: string[] = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (
      VIRTUAL_URI_RE.test(trimmed) &&
      !trimmed.toLowerCase().startsWith("file://") &&
      !trimmed.toLowerCase().startsWith("local://")
    ) {
      return;
    }
    out.push(trimmed);
  };
  push(item.path);
  push(pathFromArgs(item.args));
  if (item.args && typeof item.args === "object") {
    const rec = item.args as Record<string, unknown>;
    push(rec.file_path);
    push(rec.filePath);
    push(rec.target);
    push(rec.target_file);
  }
  return out;
}

function sessionBaseName(filePath: string, scope: FileScope): string {
  if (scope === "local") {
    const value = localValueFromUri(filePath);
    if (value !== null) return value.split("/").pop() ?? filePath;
  }
  return filePath.split("/").pop() ?? filePath;
}
/**
 * Collects unique files read, edited, or written by tool calls in the native
 * transcript so inline mentions in assistant prose can auto-link to the exact
 * project file (#1436).
 */
export function collectSessionFiles(
  items: readonly RenderItem[],
  projectCwd?: string,
): SessionFileIndex {
  const byCanonical = new Map<
    string,
    { kind: "edit" | "read"; order: number; scope: FileScope }
  >();
  let seq = 0;

  for (const item of items) {
    if (item.kind !== "tool" || item.status === "error") continue;
    const toolKind = classifyFileTool(item.name);
    if (toolKind === null) continue;
    for (const raw of extractToolPaths(item)) {
      let canonical: string;
      let scope: FileScope;
      if (raw.toLowerCase().startsWith("local://")) {
        const local = parseLocalHref(raw);
        if (local === null) continue;
        canonical = local.path;
        scope = "local";
      } else {
        const unwrapped = raw.toLowerCase().startsWith("file://")
          ? decodeFileUriPath(raw) ?? raw
          : raw;
        canonical = normalizeSessionFilePath(unwrapped, projectCwd);
        scope = "project";
      }
      if (!canonical || canonical.endsWith("/")) continue;
      const existing = byCanonical.get(canonical);
      if (existing === undefined) {
        byCanonical.set(canonical, { kind: toolKind, order: ++seq, scope });
      } else {
        existing.order = ++seq;
        if (toolKind === "edit") existing.kind = "edit";
      }
    }
  }

  const files: SessionFileRef[] = [...byCanonical.entries()]
    .sort((a, b) => b[1].order - a[1].order)
    .map(([filePath, meta]) => ({
      scope: meta.scope,
      path: filePath,
      base: sessionBaseName(filePath, meta.scope),
      kind: meta.kind,
    }));

  const byPath = new Map<string, string>();
  const byBasenameMut = new Map<string, string[]>();
  for (const entry of files) {
    byPath.set(entry.path.toLowerCase(), entry.path);
    const baseLower = entry.base.toLowerCase();
    const list = byBasenameMut.get(baseLower);
    if (list === undefined) byBasenameMut.set(baseLower, [entry.path]);
    else list.push(entry.path);
  }

  return { files, byPath, byBasename: byBasenameMut };
}

export const EMPTY_SESSION_FILE_INDEX: SessionFileIndex = {
  files: [],
  byPath: new Map(),
  byBasename: new Map(),
};

/** Decodes a `file://` URI (without `#fragment`) into a local filesystem path. */
function decodeFileUriPath(uri: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.protocol !== "file:") return null;
  if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    pathname = parsed.pathname;
  }
  // Windows file URI: `/C:/path/to/file` -> `C:/path/to/file`
  if (/^\/[a-zA-Z]:\//.test(pathname)) {
    pathname = pathname.slice(1);
  }
  return pathname || null;
}

/** Parses `#L10`, `#L10-L20`, `#L10-20`, `#10`, `#10-20` fragments. */
function parseLineFragment(fragment: string): { line?: number; endLine?: number } {
  const m = /^L?(\d+)(?:-L?(\d+))?$/i.exec(fragment.trim());
  if (!m) return {};
  const line = Number.parseInt(m[1]!, 10);
  if (!Number.isFinite(line) || line < 1) return {};
  if (m[2] !== undefined) {
    const endLine = Number.parseInt(m[2], 10);
    if (Number.isFinite(endLine) && endLine >= line) return { line, endLine };
  }
  return { line };
}

interface ParsedLocalHref {
  path: string;
  line?: number;
  endLine?: number;
}

function parseLocalHref(raw: string): ParsedLocalHref | null {
  if (!raw.toLowerCase().startsWith("local://")) return null;
  const after = raw.slice("local://".length);
  const hashIdx = after.indexOf("#");
  let value = after;
  let line: number | undefined;
  let endLine: number | undefined;
  if (hashIdx >= 0) {
    const parsed = parseLineFragment(after.slice(hashIdx + 1));
    if (parsed.line === undefined) return null;
    line = parsed.line;
    endLine = parsed.endLine;
    value = after.slice(0, hashIdx);
  }
  if (!isValidLocalRelativeName(value)) return null;
  return {
    path: localUriForValue(value),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

/** Splits optional `:line`, `:line:col`, `:line-end`, or `#Lline-Lend` suffix off a path. */
export function splitPathAndLines(raw: string): {
  pathPart: string;
  line?: number;
  endLine?: number;
} {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx > 0) {
    const frag = parseLineFragment(trimmed.slice(hashIdx + 1));
    if (frag.line !== undefined) {
      return { pathPart: trimmed.slice(0, hashIdx), ...frag };
    }
  }
  // Match `:line`, `:line:col`, `:line-end`, `:line–end`, or `:l1,l2,...` (never a Windows drive `C:\`).
  const colonMatch = /^(.+?[^:\\/]):(\d+)(?:(?::\d+)|(?:[-–](\d+))|(?:,\d+)+)?$/.exec(trimmed);
  if (colonMatch) {
    const line = Number.parseInt(colonMatch[2]!, 10);
    if (Number.isFinite(line) && line >= 1) {
      const endLine =
        colonMatch[3] !== undefined ? Number.parseInt(colonMatch[3], 10) : undefined;
      return {
        pathPart: colonMatch[1]!,
        line,
        ...(endLine !== undefined && Number.isFinite(endLine) && endLine >= line ? { endLine } : {}),
      };
    }
  }
  return { pathPart: trimmed };
}

function looksLikeFilename(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") return false;
  const lower = segment.toLowerCase();
  if (EXTENSIONLESS_BASENAMES.has(lower)) return true;
  if (lower.startsWith(".") && lower.length > 1 && !lower.includes("..")) return true;
  return FILE_EXT_RE.test(lower) && !lower.startsWith(".");
}

/**
 * Parses an explicit Markdown link destination (`local://...`, `file://...`, or
 * relative project path like `src/foo.ts#L10-L20`) into a `FileLinkTarget`, or
 * `null` for non-file destinations (#1436, #1757).
 */
export function parseFileLinkHref(
  href: string,
  projectCwd?: string,
  index?: SessionFileIndex,
): FileLinkTarget | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  if (trimmed.toLowerCase().startsWith("local://")) {
    const local = parseLocalHref(trimmed);
    if (local === null) return null;
    return {
      scope: "local",
      path: local.path,
      ...(local.line !== undefined ? { line: local.line } : {}),
      ...(local.endLine !== undefined ? { endLine: local.endLine } : {}),
    };
  }

  if (trimmed.toLowerCase().startsWith("file://")) {
    const hashIdx = trimmed.indexOf("#");
    const baseUri = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
    const lines = hashIdx === -1 ? {} : parseLineFragment(trimmed.slice(hashIdx + 1));
    const decoded = decodeFileUriPath(baseUri);
    if (!decoded || decoded.endsWith("/")) return null;
    const normalized = normalizeSessionFilePath(decoded, projectCwd);
    if (!normalized) return null;
    return {
      scope: "project",
      path: normalized,
      ...(lines.line !== undefined ? { line: lines.line } : {}),
      ...(lines.endLine !== undefined ? { endLine: lines.endLine } : {}),
    };
  }

  // Reject every other URI scheme (`http:`, `https:`, `mailto:`, `obsidian:`, `omp-ui:`, `out:`, etc.).
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !WINDOWS_DRIVE_RE.test(trimmed)) {
    return null;
  }
  if (/\s/.test(trimmed) || /[*?]/.test(trimmed)) return null;

  const { pathPart, line, endLine } = splitPathAndLines(trimmed);
  const normalized = normalizeSessionFilePath(pathPart, projectCwd);
  if (!normalized || normalized.endsWith("/")) return null;

  // Resolve against session index when available (handles basename/suffix links).
  if (index) {
    const resolved = matchInSessionIndex(normalized, index, "project");
    if (resolved !== null) {
      return {
        scope: "project",
        path: resolved,
        ...(line !== undefined ? { line } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
      };
    }
  }

  const base = normalized.split("/").pop() ?? "";
  if (!looksLikeFilename(base)) return null;
  // Require a directory separator OR an explicit extension/well-known basename.
  if (!normalized.includes("/") && !FILE_EXT_RE.test(base) && !EXTENSIONLESS_BASENAMES.has(base.toLowerCase())) {
    return null;
  }

  return {
    scope: "project",
    path: normalized,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

function matchInSessionIndex(
  normalized: string,
  index: SessionFileIndex,
  scope: FileScope,
): string | null {
  const lower = normalized.toLowerCase();
  const exact = index.byPath.get(lower);
  if (
    exact !== undefined &&
    index.files.some((entry) => entry.path === exact && entry.scope === scope)
  ) {
    return exact;
  }

  if (lower.includes("/")) {
    const suffix = `/${lower}`;
    const matches: string[] = [];
    for (const entry of index.files) {
      if (entry.scope === scope && entry.path.toLowerCase().endsWith(suffix)) {
        matches.push(entry.path);
      }
    }
    if (matches.length === 1) return matches[0]!;
    return null;
  }

  const baseMatches = index.byBasename.get(lower);
  if (baseMatches !== undefined) {
    const scoped = baseMatches.filter((candidate) =>
      index.files.some((entry) => entry.path === candidate && entry.scope === scope),
    );
    if (scoped.length === 1) return scoped[0]!;
  }
  return null;
}

// Commas are permitted only in `:108,234` line lists (validated after splitPathAndLines).
const DISALLOWED_INLINE_CHARS = /[\s"'`()[\]{}<>|;&=*?$]/;

export interface InlineFileResolution {
  target: FileLinkTarget;
  /** `"session"` = matched a non-error session tool call; `"candidate"` = syntax-only, needs disk check. */
  source: "session" | "candidate";
}

/**
 * Classifies an inline code span (e.g. `` `DiffViewer.tsx` ``,
 * `` `src/foo.ts:42` ``, `` `packages/core/src/types.ts#L10-L20` ``) as either
 * a session-indexed file (`"session"`), an unindexed relative/file:// path
 * candidate (`"candidate"`) that must be verified on disk before linking, or
 * `null` for non-file code tokens (#1436, #1538).
 */
export function classifyInlineFileRef(
  codeText: string,
  index: SessionFileIndex,
  projectCwd?: string,
): InlineFileResolution | null {
  const trimmed = codeText.trim();
  if (!trimmed || trimmed.length > 260) return null;
  if (DISALLOWED_INLINE_CHARS.test(trimmed)) return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("#") || trimmed.startsWith("//")) return null;
  if (VIRTUAL_URI_RE.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    if (!lower.startsWith("file://") && !lower.startsWith("local://")) return null;
    const target = parseFileLinkHref(trimmed, projectCwd, index);
    if (target === null) return null;
    const source = index.byPath.has(target.path.toLowerCase()) ? "session" : "candidate";
    return { target, source };
  }

  const { pathPart, line, endLine } = splitPathAndLines(trimmed);
  if (!pathPart || pathPart.endsWith("/") || pathPart.includes(",")) return null;
  const normalized = normalizeSessionFilePath(pathPart, projectCwd);
  if (!normalized || normalized.endsWith("/")) return null;

  const base = normalized.split("/").pop() ?? "";
  if (!looksLikeFilename(base)) return null;

  const indexed = matchInSessionIndex(normalized, index, "project");
  if (indexed !== null) {
    return {
      target: {
        scope: "project",
        path: indexed,
        ...(line !== undefined ? { line } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
      },
      source: "session",
    };
  }

  // Outside the session-touched index, only treat paths that have a directory
  // segment AND a non-numeric file extension as disk-verifiable candidates so
  // plain words, Tailwind classes, MIME types, or bare tokens never probe disk.
  if (
    normalized.includes("/") &&
    !normalized.startsWith("..") &&
    FILE_EXT_RE.test(base) &&
    !base.startsWith(".")
  ) {
    // Reject obvious non-paths like version ratios (`v1/2.0`) where extension is all digits.
    const ext = base.slice(base.lastIndexOf(".") + 1);
    if (!/^\d+$/.test(ext)) {
      return {
        target: {
          scope: "project",
          path: normalized,
          ...(line !== undefined ? { line } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
        },
        source: "candidate",
      };
    }
  }

  return null;
}

/**
 * Resolves an inline code span into a clickable `FileLinkTarget` when it
 * matches a session-touched file, or is a syntax candidate confirmed present
 * in `existingFiles` (#1436, #1538). Unverified candidates fail closed.
 */
export function resolveInlineFileRef(
  codeText: string,
  index: SessionFileIndex,
  projectCwd?: string,
  existingFiles?: ReadonlySet<string>,
): FileLinkTarget | null {
  const res = classifyInlineFileRef(codeText, index, projectCwd);
  if (res === null) return null;
  if (res.source === "session") return res.target;
  return existingFiles?.has(res.target.path) ? res.target : null;
}

/**
 * Walks parsed Markdown blocks and returns the deduplicated list of unindexed
 * inline-code candidate paths that need disk verification on the owning host.
 * Fenced code blocks, link interiors, and already session-indexed files are skipped.
 */
export function collectCandidateFilePaths(
  blocks: readonly MdBlock[],
  index: SessionFileIndex,
  projectCwd?: string,
): LinkCandidate[] {
  const seen = new Set<string>();
  const out: LinkCandidate[] = [];

  const visitSpans = (spans: readonly MdSpan[]) => {
    for (const span of spans) {
      switch (span.kind) {
        case "code":
        case "location": {
          const res = classifyInlineFileRef(span.text, index, projectCwd);
          if (res?.source === "candidate") {
            const key = `${res.target.scope}:${res.target.path}`;
            if (!seen.has(key)) {
              seen.add(key);
              out.push({ scope: res.target.scope, path: res.target.path });
            }
          }
          break;
        }
        case "strong":
        case "em":
          visitSpans(span.spans);
          break;
        case "link":
          // Inline code inside links never auto-links.
          break;
        default:
          break;
      }
    }
  };

  const visitTable = (table: Pick<MdTableTail, "headers" | "rows">) => {
    for (const cell of table.headers) visitSpans(cell);
    for (const row of table.rows) {
      for (const cell of row) visitSpans(cell);
    }
  };

  const visitList = (list: MdList) => {
    for (const item of list.items) {
      visitBlocks(item.blocks);
      for (const child of item.children) visitList(child);
    }
  };

  const visitBlocks = (bs: readonly MdBlock[]) => {
    for (const block of bs) {
      switch (block.kind) {
        case "p":
        case "heading":
          visitSpans(block.spans);
          break;
        case "quote":
          visitSpans(block.spans);
          if (block.table) visitTable(block.table);
          break;
        case "table":
          visitTable(block);
          break;
        case "list":
          visitList(block);
          break;
        case "directive":
          visitSpans(block.title);
          visitBlocks(block.blocks);
          break;
        default:
          break;
      }
    }
  };

  visitBlocks(blocks);
  return out;
}

/** Formats an optional line or range suffix for display (e.g. `:42` or `:10–20`). */
export function formatLineRangeSuffix(line?: number, endLine?: number): string {
  if (line === undefined) return "";
  if (endLine !== undefined && endLine > line) return `:${line}–${endLine}`;
  return `:${line}`;
}

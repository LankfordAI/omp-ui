import { compareVersions } from "@omp-ui/core/semver";

/**
 * `@`-mention detection, insertion and painting for the composer, plus
 * omp 19.5.0 integration mentions (`help://eval/computer`, `help://eval/browser`,
 * and `mcp://<uri>`, issue #1720).
 *
 * The extraction rules duplicate core/mention-resolve.ts — itself a port of
 * omp v17.2.6 src/utils/file-mentions.ts — because this module must stay
 * Node-free (pure, like fuzzy.ts and magic-keywords.ts) and the shareable half
 * of core is types-only. There is deliberately no code-fence masking: omp's
 * extractor fires inside backticks, so the paint must too — paint that hides a
 * mention omp will fire is worse than paint inside a code span.
 */

/** One integration entry shown in the `@` palette (eval prelude or MCP resource). */
export interface IntegrationMention {
  readonly kind: "prelude" | "mcp";
  /** Unique row key: "prelude:computer" or "mcp:<server>:<uri>". */
  readonly id: string;
  /** Exact URL inserted into the draft: "help://eval/computer" or "mcp://<uri>". */
  readonly url: string;
  /** Display title: "Computer use", "Browser", or resource title/name. */
  readonly label: string;
  /** Short match key: "computer", "browser", or resource uri. */
  readonly key: string;
  /** Secondary text shown in the palette. */
  readonly detail: string;
  /** Owning MCP server name for MCP resources. */
  readonly server?: string;
  /** True when the integration is already loaded/active in this session (e.g. computerActive). */
  readonly active?: boolean;
}

/** Built-in eval preludes omp 19.5.0 authorizes when mentioned as help://eval/<name>. */
export const MENTIONABLE_PRELUDES: readonly IntegrationMention[] = [
  {
    kind: "prelude",
    id: "prelude:computer",
    url: "help://eval/computer",
    label: "Computer use",
    key: "computer",
    detail: "Screenshots, input and accessibility on this machine",
  },
  {
    kind: "prelude",
    id: "prelude:browser",
    url: "help://eval/browser",
    label: "Browser",
    key: "browser",
    detail: "Scripted browser automation",
  },
  {
    kind: "prelude",
    id: "prelude:media",
    url: "help://eval/media",
    label: "Media generation",
    key: "media",
    detail: "Generate and edit images, speech, video, and 3D models in eval",
  },
];

export type ForgeKind = "github" | "gitlab";
export type ForgeItemKind = "issue" | "pr" | "mr";
export type ForgeItemState = "open" | "closed" | "merged";

/** One issue, pull request, or merge request returned by omp's `get_forge_items` RPC. */
export interface ForgeMentionItem {
  forge: ForgeKind;
  repo: string;
  kind: ForgeItemKind;
  number: number;
  title: string;
  state: ForgeItemState;
  draft: boolean;
  author?: string;
}

export interface ParsedForgeItemsResponse {
  forge: ForgeKind;
  repo: string;
  items: ForgeMentionItem[];
}

function isForgeItemState(value: unknown): value is ForgeItemState {
  return value === "open" || value === "closed" || value === "merged";
}

function isForgeItemKindFor(forge: ForgeKind, value: unknown): value is ForgeItemKind {
  if (value === "issue") return true;
  return forge === "github" ? value === "pr" : value === "mr";
}

/** Validates omp's `get_forge_items` response envelope and item records. */
export function parseForgeItemsResponse(data: unknown): ParsedForgeItemsResponse | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const forge = record.forge;
  if (forge !== "github" && forge !== "gitlab") return null;
  if (typeof record.repo !== "string") return null;
  const repo = record.repo.trim();
  if (repo === "") return null;
  if (!Array.isArray(record.items)) return null;

  const items: ForgeMentionItem[] = [];
  for (const raw of record.items) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (!isForgeItemKindFor(forge, entry.kind)) continue;
    if (typeof entry.number !== "number" || !Number.isSafeInteger(entry.number) || entry.number <= 0) continue;
    if (typeof entry.title !== "string") continue;
    const title = entry.title.trim();
    if (title === "") continue;
    if (!isForgeItemState(entry.state)) continue;
    const draft = typeof entry.draft === "boolean" ? entry.draft : false;
    const item: ForgeMentionItem = {
      forge,
      repo,
      kind: entry.kind,
      number: entry.number,
      title,
      state: entry.state,
      draft,
    };
    if (typeof entry.author === "string" && entry.author.trim() !== "") {
      item.author = entry.author.trim();
    }
    items.push(item);
  }

  return { forge, repo, items };
}

/** Stable deduplication and selection identity for a forge candidate. */
export function forgeItemKey(
  item: Pick<ForgeMentionItem, "forge" | "repo" | "kind" | "number">,
): string {
  return `${item.forge}/${item.repo}/${item.kind}/${item.number}`;
}

/** Returns the omp forge URI (`issue://<n>`, `pr://<n>`, or `mr://<n>`) for a candidate. */
export function forgeMentionUri(item: Pick<ForgeMentionItem, "kind" | "number">): string {
  return `${item.kind}://${item.number}`;
}

/** Oldest omp version that authorizes help://eval/* and mcp://* integration mentions (#1720). */
export const INTEGRATION_MENTION_MIN_OMP = "19.5.0";

/** True when omp honors integration mentions (or version has not landed yet). */
export function supportsIntegrationMentions(ompVersion: string | null): boolean {
  return ompVersion === null || compareVersions(ompVersion, INTEGRATION_MENTION_MIN_OMP) >= 0;
}

/** Splits an `@`-query into integration-namespace lock state (`@int:`) and needle. */
export function parseIntegrationQuery(query: string): { locked: boolean; needle: string } {
  if (/^int:/i.test(query)) {
    return { locked: true, needle: query.slice(4) };
  }
  return { locked: false, needle: query };
}

/**
 * Replaces `@`(start)..caret with a verbatim integration token (`help://…` or
 * `mcp://…`) plus one trailing space, placing the caret after the space.
 */
export function insertRawMention(
  text: string,
  start: number,
  caret: number,
  token: string,
): { text: string; caret: number } {
  const next = text.slice(0, start) + token + " " + text.slice(caret);
  return { text: next, caret: start + token.length + 1 };
}

/**
 * Replaces `@`(start)..caret with `@int:` (no trailing space) so the mention
 * palette stays open and transitions directly into locked Integrations mode.
 */
export function insertIntegrationNamespace(
  text: string,
  start: number,
  caret: number,
  prefix = "@int:",
): { text: string; caret: number } {
  const next = text.slice(0, start) + prefix + text.slice(caret);
  return { text: next, caret: start + prefix.length };
}

const INTEGRATION_URL_BOUNDARY_RE = /[\s"'`(<=]/;
// eslint-disable-next-line no-control-regex -- excluding control characters from URL tokens is the point
const INTEGRATION_URL_RE = /\b(?:help:\/\/[^\s"'`()<>\u0000-\u001f\u007f-\u009f]+|mcp:\/\/[^\s"'`()<>\u0000-\u001f\u007f-\u009f]+)/g;
const INTEGRATION_URL_TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const MENTIONABLE_PRELUDE_URLS = new Set(MENTIONABLE_PRELUDES.map((p) => p.url));

/**
 * Ranges of omp 19.5.0 integration mention URLs in `text`: exact mentionable
 * preludes (`help://eval/computer`, `help://eval/browser`) and `mcp://<uri>`
 * tokens, boundary-preceded with trailing sentence punctuation trimmed.
 */
export function integrationMentionRanges(
  text: string,
): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  INTEGRATION_URL_RE.lastIndex = 0;
  for (const match of text.matchAll(INTEGRATION_URL_RE)) {
    const from = match.index ?? 0;
    if (from > 0 && !INTEGRATION_URL_BOUNDARY_RE.test(text[from - 1]!)) continue;
    const raw = match[0];
    const trimmed = raw.replace(INTEGRATION_URL_TRAILING_PUNCT_RE, "");
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith("help://")) {
      if (!MENTIONABLE_PRELUDE_URLS.has(trimmed)) continue;
    } else if (trimmed === "mcp://") {
      continue;
    }
    ranges.push({ from, to: from + trimmed.length });
  }
  return ranges;
}

// The same four constants as omp's file-mentions.ts (see the header).
const FILE_MENTION_REGEX = /@(?:"([^"]+)"|'([^']+)'|([^\s@]+))/g;
const LEADING_PUNCTUATION_REGEX = /^[`"'([{<]+/;
const TRAILING_PUNCTUATION_REGEX = /[)\]}>.,;:!?"'`]+$/;
const MENTION_BOUNDARY_REGEX = /[\s([{<"'`]/;

function sanitizeMentionPath(rawPath: string): string | null {
  let cleaned = rawPath.trim();
  cleaned = cleaned.replace(LEADING_PUNCTUATION_REGEX, "");
  cleaned = cleaned.replace(TRAILING_PUNCTUATION_REGEX, "");
  cleaned = cleaned.trim();
  return cleaned.length > 0 ? cleaned : null;
}

interface ParsedMention {
  path: string;
  from: number;
  to: number;
}

/** Omp-compatible mention tokens, before any known-file filtering. */
function parsedMentions(text: string): ParsedMention[] {
  const mentions: ParsedMention[] = [];
  FILE_MENTION_REGEX.lastIndex = 0; // a module-level /g regex is stateful
  for (const match of text.matchAll(FILE_MENTION_REGEX)) {
    const index = match.index ?? 0;
    if (!(index === 0 || MENTION_BOUNDARY_REGEX.test(text[index - 1] as string))) continue;
    const rawPath = match[1] ?? match[2] ?? match[3];
    if (!rawPath) continue;
    const path =
      match[1] !== undefined || match[2] !== undefined
        ? rawPath.trim()
        : sanitizeMentionPath(rawPath);
    if (!path) continue;
    mentions.push({ path, from: index, to: index + match[0].length });
  }
  return mentions;
}

/**
 * The @-word at the caret, or null. `start` is the index of the `@`.
 *
 * The word is scanned left over anything that is not an omp mention-boundary
 * character, so `(@fo` and `"@fo` trigger exactly as omp would extract them,
 * while `a@b` (email) never does — the `@` must lead its word.
 */
export function detectAtQuery(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  let start = caret;
  while (start > 0 && !MENTION_BOUNDARY_REGEX.test(text[start - 1] as string)) start--;
  if (start === caret || text[start] !== "@") return null;
  if (start > 0 && !MENTION_BOUNDARY_REGEX.test(text[start - 1] as string)) return null;
  return { start, query: text.slice(start + 1, caret) };
}

/**
 * Replaces `@`(start)..caret with the mention plus one trailing space, and
 * returns the new text and caret. Paths containing whitespace take omp's
 * quoted form (`@"…"`), which its extractor reads as one token.
 */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  relPath: string,
): { text: string; caret: number } {
  const mention = /\s/.test(relPath) ? `@"${relPath}"` : `@${relPath}`;
  const next = text.slice(0, start) + mention + " " + text.slice(caret);
  return { text: next, caret: start + mention.length + 1 };
}

/**
 * Ranges of mentions whose sanitized path is in `known` (files + derived
 * dirs). A bare dir mention (`@src` for known `src/`) counts too: omp's stat
 * resolves it to the directory, so the paint must not call it unresolved.
 * Ranges cover `@` through the token end, quotes included, and never overlap
 * (the regex is global and non-overlapping by construction).
 */
export function mentionRanges(
  text: string,
  known: ReadonlySet<string>,
): Array<{ from: number; to: number }> {
  return parsedMentions(text)
    .filter(({ path }) => known.has(path) || known.has(`${path}/`))
    .map(({ from, to }) => ({ from, to }));
}

const FILE_CONTEXT_OPEN = '\n\n<file path="';
const FILE_CONTEXT_HEADER_END = '">\n';
const FILE_CONTEXT_CLOSE = "\n</file>";

/**
 * Parses a terminal sequence of exact file blocks. A closing-tag-looking line
 * inside file content is skipped unless the remainder completes the sequence.
 */
function resolvedPathsAt(text: string, start: number): string[] | null {
  function parseBlock(blockStart: number): string[] | null {
    if (!text.startsWith(FILE_CONTEXT_OPEN, blockStart)) return null;
    const pathStart = blockStart + FILE_CONTEXT_OPEN.length;
    const headerEnd = text.indexOf(FILE_CONTEXT_HEADER_END, pathStart);
    if (headerEnd === -1) return null;
    const path = text.slice(pathStart, headerEnd);
    if (path === "") return null;

    const bodyStart = headerEnd + FILE_CONTEXT_HEADER_END.length;
    let close = text.indexOf(FILE_CONTEXT_CLOSE, bodyStart);
    while (close !== -1) {
      const afterClose = close + FILE_CONTEXT_CLOSE.length;
      if (afterClose === text.length) return [path];
      if (text.startsWith(FILE_CONTEXT_OPEN, afterClose)) {
        const rest = parseBlock(afterClose);
        if (rest !== null) return [path, ...rest];
      }
      close = text.indexOf(FILE_CONTEXT_CLOSE, close + 1);
    }
    return null;
  }

  return parseBlock(start);
}

function pathsPreserveMentionOrder(
  paths: readonly string[],
  mentionPaths: readonly string[],
): boolean {
  const seen = new Set<string>();
  let mentionStart = 0;
  for (const path of paths) {
    if (seen.has(path)) return false;
    seen.add(path);
    const mentionIndex = mentionPaths.indexOf(path, mentionStart);
    if (mentionIndex === -1) return false;
    mentionStart = mentionIndex + 1;
  }
  return true;
}

/**
 * Removes only omp-ui's proven terminal resolved-file suffix from display
 * text. The expanded payload itself remains unchanged outside derived state.
 */
export function splitResolvedMentionContext(text: string): { text: string; paths: string[] } {
  let start = text.indexOf(FILE_CONTEXT_OPEN);
  while (start !== -1) {
    const paths = resolvedPathsAt(text, start);
    if (paths !== null) {
      const prefix = text.slice(0, start);
      const mentionPaths = [...new Set(parsedMentions(prefix).map(({ path }) => path))];
      return pathsPreserveMentionOrder(paths, mentionPaths)
        ? { text: prefix, paths }
        : { text, paths: [] };
    }
    start = text.indexOf(FILE_CONTEXT_OPEN, start + 1);
  }
  return { text, paths: [] };
}

/**
 * Every ancestor dir of each file path, with a trailing "/": `a/b/c.ts`
 * yields `a/` and `a/b/`. Feeds both the highlight's known set and the
 * picker's dir rows.
 */
export function deriveDirs(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const file of files) {
    let slash = file.indexOf("/");
    while (slash !== -1) {
      dirs.add(file.slice(0, slash + 1));
      slash = file.indexOf("/", slash + 1);
    }
  }
  return [...dirs].sort();
}

/**
 * A deliberately small Markdown subset, parsed to a node tree.
 *
 * Agent text and tool output are untrusted, so there is no HTML path at all —
 * the renderer emits React elements from these nodes and nothing else. Two
 * consequences shape the whole parser: it must never throw on arbitrary bytes,
 * and every unmatched marker degrades to literal text rather than swallowing
 * the rest of the message. Streaming makes that the common case, not the edge
 * case: half a fence and a lone `**` arrive on nearly every frame.
 */

import { parseObsidianNoteUri } from "@omp-ui/core/vault-shared";

export interface MdListItem {
  /** The item's non-list content: paragraphs and fenced code, in source order. */
  blocks: MdBlock[];
  /** Nested lists directly under this item, in source order. Empty for a leaf. */
  children: MdList[];
}

export interface MdList {
  ordered: boolean;
  items: MdListItem[];
}

/** Column alignment from a delimiter cell (`:--`, `:-:`, `--:`); null is default. */
export type MdAlign = "left" | "center" | "right" | null;

/** The table payload shared by the top-level block, quoted tables (#876), and
 * any renderer that draws one. `alignments` is indexed by column. */
export interface MdTableTail {
  headers: MdSpan[][];
  rows: MdSpan[][][];
  alignments: MdAlign[];
}

export type MdDirectiveName =
  | "note"
  | "tip"
  | "important"
  | "warning"
  | "caution"
  | "insight"
  | "details"
  | "tabs"
  | "tab"
  | "columns"
  | "column"
  | "cards"
  | "card"
  | "steps"
  | "stats"
  | "tree";

export type MdBlock =
  | { kind: "p"; spans: MdSpan[] }
  | { kind: "heading"; level: number; spans: MdSpan[] }
  | { kind: "code"; lang: string | null; info?: string; text: string }
  /** Display math: `$$body$$` on one line, or a paired run of `$$`-only lines. */
  | { kind: "math"; text: string }
  | { kind: "list"; ordered: boolean; items: MdListItem[] }
  /** A blockquote stays a leaf: its prose rides `spans`; a body-tail table (#876)
   * rides `table` rather than reshaping the quote into a block container. */
  | { kind: "quote"; spans: MdSpan[]; table?: MdTableTail }
  | { kind: "table"; headers: MdSpan[][]; rows: MdSpan[][][]; alignments: MdAlign[] }
  | { kind: "rule" }
  /** Rich markdown directive (`:::name Title ... :::`), GFM alert (`> [!KIND]`), or HTML `<details>` (#1752). */
  | {
      kind: "directive";
      name: MdDirectiveName;
      title: MdSpan[];
      titleText: string;
      blocks: MdBlock[];
      /** True only for `<details open>` HTML blocks. */
      open?: boolean;
      /** False while streaming before a closing `:::` or `</details>` has landed. */
      closed: boolean;
    };

export type CitationKind = "IMG" | "VID" | "ATT" | "MDL";

export type MdSpan =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  /** Inline math: `$body$` on one line. The extracted TeX payload only. */
  | { kind: "math"; text: string }
  | { kind: "strong"; spans: MdSpan[] }
  | { kind: "em"; spans: MdSpan[] }
  | { kind: "link"; spans: MdSpan[]; href: string; isImage?: boolean }
  /** Harness claim marker: the literal `[INFERENCE]` token (issue #558). */
  | { kind: "inf"; text: string }
  /** Inline attachment citation token: `$$IMG1$$`, `$$VID1$$`, `$$ATT1$$`, `$$MDL1$$` (issue #1554). */
  | { kind: "citation"; tag: CitationKind; n: number; raw: string }
  /** Bare prose file:line location reference, verified against session/disk before linking (#1752). */
  | { kind: "location"; text: string; path: string; line: number; endLine?: number; col?: number };

/* --------------------------------------------------------------- inline */

const NOT_SPACE = /[^ \t\n]/;
const SPACE = /[ \t\n]/;
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const ASCII_PUNCTUATION = /^[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]$/;
const ASCII_DIGIT = /[0-9]/;

function runLength(src: string, i: number, ch: string): number {
  let n = 0;
  while (src[i + n] === ch) n++;
  return n;
}

/** First `ch` at or after `from`, giving up at the line end. */
function indexOnLine(src: string, ch: string, from: number): number {
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (c === "\n") return -1;
    if (c === ch) return j;
  }
  return -1;
}

/**
 * Every inline delimiter is line-bounded. A stray marker then costs one line
 * of fidelity instead of eating the remainder of a streaming message.
 */
function findClosingRun(src: string, from: number, ch: string, minLen: number): number {
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (c === "\n") return -1;
    if (c !== ch) continue;
    const n = runLength(src, j, ch);
    // A run preceded by whitespace closes nothing — that is what keeps
    // arithmetic like `a * b * c` from reading as emphasis.
    if (n >= minLen && NOT_SPACE.test(src[j - 1] ?? " ")) return j;
    j += n - 1;
  }
  return -1;
}

function findCodeClose(src: string, from: number, len: number): number {
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (c === "\n") return -1;
    if (c !== "`") continue;
    const n = runLength(src, j, "`");
    if (n === len) return j;
    j += n - 1;
  }
  return -1;
}

/** An odd run of backslashes before position `i` escapes the character there. */
function isEscaped(src: string, i: number): boolean {
  let bs = 0;
  for (let j = i - 1; j >= 0 && src[j] === "\\"; j--) bs++;
  return bs % 2 === 1;
}

/**
 * Inline math, line-bounded like every other inline delimiter: an unescaped
 * single-dollar opener and closer on the same line, with the body starting
 * and ending on a non-whitespace character. A `$` followed by an ASCII digit
 * never closes (Pandoc's tex_math_dollars rule), so prose quoting two prices
 * — `$200 … ~$300`, `$5–$10` — stays literal instead of rendering the text
 * between them as math. Null otherwise, so a stray `$` stays literal and a
 * later streaming frame can reflow it once the closer arrives. A `$$` run is
 * a display delimiter and never an inline opener — display syntax in prose
 * stays literal.
 */
function readMathInline(src: string, i: number): { span: MdSpan; next: number } | null {
  if (src[i] !== "$" || src[i + 1] === "$" || src[i - 1] === "$") return null;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\n") return null;
    if (c !== "$") continue;
    if (src[j + 1] === "$" || src[j - 1] === "$" || isEscaped(src, j)) continue;
    if (ASCII_DIGIT.test(src[j + 1] ?? "")) continue;
    const body = src.slice(i + 1, j);
    if (body === "" || SPACE.test(body[0] ?? "") || SPACE.test(body[body.length - 1] ?? "")) {
      return null;
    }
    return { span: { kind: "math", text: body }, next: j + 1 };
  }
  return null;
}

/**
 * Inline bracket math, line-bounded like dollar math: an unescaped `\(`
 * opener and the first unescaped `\)` closer on the same line. The opener's
 * own backslash must be unescaped, the body must be non-empty and bounded by
 * non-whitespace, and no newline may be crossed. Null otherwise, so a stray
 * delimiter stays literal and can reflow when a later frame closes it.
 */
function readBracketMathInline(
  src: string,
  i: number,
  bracketMath = true,
): { span: MdSpan; next: number } | null {
  if (!bracketMath || src[i] !== "\\" || src[i + 1] !== "(" || isEscaped(src, i)) return null;
  const bodyStart = i + 2;
  if (SPACE.test(src[bodyStart] ?? "")) return null;
  for (let j = bodyStart; j < src.length; j++) {
    const c = src[j];
    if (c === "\n") return null;
    if (c !== "\\" || src[j + 1] !== ")" || isEscaped(src, j)) continue;
    const body = src.slice(bodyStart, j);
    if (body === "" || SPACE.test(body[body.length - 1] ?? "")) return null;
    return { span: { kind: "math", text: body }, next: j + 2 };
  }
  return null;
}

const CITATION_TOKEN_RE = /^\$\$(IMG|VID|ATT|MDL)([1-9][0-9]*)\$\$/;

/**
 * Inline attachment citation token (`$$IMG1$$`, `$$VID1$$`, `$$ATT1$$`, `$$MDL1$$`),
 * bounded to 32 chars so long `$` runs stay linear (issue #1554).
 */
function readCitationToken(src: string, i: number): { span: MdSpan; next: number } | null {
  if (src[i] !== "$" || src[i + 1] !== "$") return null;
  const m = CITATION_TOKEN_RE.exec(src.slice(i, i + 32));
  if (!m) return null;
  const n = Number(m[2]);
  if (!Number.isSafeInteger(n)) return null;
  return {
    span: { kind: "citation", tag: m[1] as CitationKind, n, raw: m[0] },
    next: i + m[0].length,
  };
}

function fallbackImageLabel(href: string): string {
  const withoutQuery = href.split(/[?#]/)[0] ?? href;
  const slash = Math.max(withoutQuery.lastIndexOf("/"), withoutQuery.lastIndexOf("\\"));
  const base = slash >= 0 ? withoutQuery.slice(slash + 1) : withoutQuery;
  return base !== "" ? base : href;
}

function readLink(
  src: string,
  i: number,
  isImage = false,
): { span: MdSpan; next: number } | null {
  let close = indexOnLine(src, "]", i + 1);
  while (close !== -1 && isEscaped(src, close)) {
    close = indexOnLine(src, "]", close + 1);
  }
  if (close === -1 || src[close + 1] !== "(") return null;
  const paren = indexOnLine(src, ")", close + 2);
  if (paren === -1) return null;
  const text = src.slice(i + 1, close);
  if (text === "" && !isImage) return null;
  const dest = src.slice(close + 2, paren).trim();
  const href =
    dest.startsWith("<") && dest.endsWith(">") && dest.length > 1
      ? dest.slice(1, -1)
      : (dest.split(/[ \t]+/)[0] ?? "");
  if (href === "") return null;
  // A bracket-link label never nests links (issue #101): `[url](url)` renders
  // the label as plain text, so the autolinker cannot double-link it.
  // Generated Obsidian reply links escape every punctuation byte in the title,
  // so their labels are literal title carriers, not TeX: keep dollar math etc.
  // and suppress only bracket math on that canonical reply-link target path.
  const replyLink = parseObsidianNoteUri(href) !== null;
  const spans: MdSpan[] =
    text === "" ? [{ kind: "text", text: fallbackImageLabel(href) }] : parseInline(text, false, !replyLink);
  return {
    span: isImage ? { kind: "link", spans, href, isImage: true } : { kind: "link", spans, href },
    next: paren + 1,
  };
}

/**
 * Bare prose file:line location scanner (issue #1752, porting upstream
 * `packages/tui/src/text/markdown/location.ts`). Matches relative paths with
 * at least one slash (e.g. `src/foo.ts:42`, `./a/b.rs:3:7`, `src/x.ts:4-9`,
 * `src/y.rs:108,234`) or dotfile-with-ext, excluding URLs (`http://`, `www.`)
 * and anything glued to an identifier character on the left.
 */
const BARE_LOCATION_RE =
  /^((?:\.\.?\/)?(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z][A-Za-z0-9]{0,9}):([1-9]\d*)(?:(?:[-–]([1-9]\d*))|(?::([1-9]\d*))|(?:,[1-9]\d*)+)?/;

const LOCATION_LEFT_DISALLOW = /[A-Za-z0-9_/:@]/;

function readBareLocation(src: string, i: number): { span: MdSpan; next: number } | null {
  if (i > 0 && LOCATION_LEFT_DISALLOW.test(src[i - 1] ?? "")) return null;
  const slice = src.slice(i, i + 260);
  if (/^(?:https?:\/\/|www\.)/i.test(slice)) return null;
  const m = BARE_LOCATION_RE.exec(slice);
  if (!m) return null;
  const raw = m[0];
  const filePath = m[1]!;
  const line = Number.parseInt(m[2]!, 10);
  if (!Number.isSafeInteger(line) || line < 1) return null;
  const endLine = m[3] !== undefined ? Number.parseInt(m[3], 10) : undefined;
  const col = m[4] !== undefined ? Number.parseInt(m[4], 10) : undefined;
  // Trailing word char means this isn't a clean location boundary (e.g. `src/a.ts:12abc`).
  const after = src[i + raw.length];
  if (after !== undefined && /[A-Za-z0-9_/]/.test(after)) return null;
  return {
    span: {
      kind: "location",
      text: raw,
      path: filePath,
      line,
      ...(endLine !== undefined && Number.isSafeInteger(endLine) && endLine >= line ? { endLine } : {}),
      ...(col !== undefined && Number.isSafeInteger(col) ? { col } : {}),
    },
    next: i + raw.length,
  };
}

/** Harness claim marker: the literal `[INFERENCE]` (case-insensitive). */
const CLAIM_MARKER = /^\[inference\]/i;

/**
 * The claim marker at `i`, if present (issue #558). The slice is bounded so
 * the regex can never match across a newline, keeping the parser's
 * line-bounded rule. An unterminated `[INFE` matches nothing and stays
 * literal text until a later frame's full re-parse lands the `]`.
 */
function readClaimMarker(src: string, i: number): { span: MdSpan; next: number } | null {
  const m = CLAIM_MARKER.exec(src.slice(i, i + 11));
  return m ? { span: { kind: "inf", text: "[INFERENCE]" }, next: i + m[0].length } : null;
}

/**
 * `*`/`_` emphasis. The flanking checks are the whole reason this is not a
 * regex: they keep `snake_case_name` and `a * b` out of the emphasis path.
 */
function readEmphasis(
  src: string,
  i: number,
  ch: string,
  links: boolean,
): { span: MdSpan; next: number } | null {
  const open = Math.min(runLength(src, i, ch), 3);
  const start = i + open;
  if (start >= src.length || SPACE.test(src[start] ?? " ")) return null;
  if (ch === "_" && WORD_CHAR.test(src[i - 1] ?? "")) return null;

  const close = findClosingRun(src, start + 1, ch, open >= 2 ? 2 : 1);
  if (close === -1) return null;
  const next = close + Math.min(open, runLength(src, close, ch));
  if (ch === "_" && WORD_CHAR.test(src[next] ?? "")) return null;

  const text = src.slice(start, close);
  if (text === "") return null;
  return { span: { kind: open >= 2 ? "strong" : "em", spans: parseInline(text, links) }, next };
}

function parseInline(src: string, links = true, bracketMath = true): MdSpan[] {
  const out: MdSpan[] = [];
  let buf = "";
  const flush = (): void => {
    if (buf !== "") {
      out.push({ kind: "text", text: buf });
      buf = "";
    }
  };

  let i = 0;
  while (i < src.length) {
    const c = src[i] ?? "";

    if (c === "\\" && ASCII_PUNCTUATION.test(src[i + 1] ?? "")) {
      const math = readBracketMathInline(src, i, bracketMath);
      if (math) {
        flush();
        out.push(math.span);
        i = math.next;
        continue;
      }
      buf += src[i + 1];
      i += 2;
      continue;
    }

    if (c === "`") {
      const n = runLength(src, i, "`");
      const start = i + n;
      const close = findCodeClose(src, start, n);
      if (close > start) {
        const raw = src.slice(start, close);
        // CommonMark: one padding space per side is delimiter, not content —
        // it exists so a span may itself start or end with a backtick.
        const padded = raw.startsWith(" ") && raw.endsWith(" ") && raw.trim() !== "";
        flush();
        out.push({ kind: "code", text: padded ? raw.slice(1, -1) : raw });
        i = close + n;
        continue;
      }
      buf += "`".repeat(n);
      i += n;
      continue;
    }

    // Inline math (issue #191): code spans and punctuation escapes were
    // consumed above, so neither code nor escaped dollars reach this branch.
    if (c === "$") {
      const citation = readCitationToken(src, i);
      if (citation) {
        flush();
        out.push(citation.span);
        i = citation.next;
        continue;
      }
      const math = readMathInline(src, i);
      if (math) {
        flush();
        out.push(math.span);
        i = math.next;
        continue;
      }
      buf += "$";
      i++;
      continue;
    }

    // Bare-URL autolink (issue #101). Code spans were consumed above, fences
    // never reach inline parsing, and `[...](href)` targets are consumed by
    // readLink below — so "never inside code" and "never double-link the
    // target" fall out of the scan order, no state needed.
    if (links && (c === "h" || c === "H")) {
      const url = bareUrlAt(src, i);
      if (url) {
        flush();
        out.push({ kind: "link", spans: [{ kind: "text", text: url.href }], href: url.href });
        i = url.next;
        continue;
      }
    }

    // Bare prose file:line locations (issue #1752). Skipped inside links and
    // code spans; downstream renderer verifies existence before making clickable.
    if (links && ((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "." || c === "_")) {
      const loc = readBareLocation(src, i);
      if (loc) {
        flush();
        out.push(loc.span);
        i = loc.next;
        continue;
      }
    }

    if (c === "!" && src[i + 1] === "[") {
      const imageLink = readLink(src, i + 1, true);
      if (imageLink) {
        flush();
        out.push(imageLink.span);
        i = imageLink.next;
        continue;
      }
    }

    if (c === "[") {
      const link = readLink(src, i);
      if (link) {
        flush();
        out.push(link.span);
        i = link.next;
        continue;
      }
      // Claim marker after the link attempt, so a real `[INFERENCE](x)` link
      // still wins (issue #558).
      const claim = readClaimMarker(src, i);
      if (claim) {
        flush();
        out.push(claim.span);
        i = claim.next;
        continue;
      }
    }

    if (c === "*" || c === "_") {
      const em = readEmphasis(src, i, c, links);
      if (em) {
        flush();
        out.push(em.span);
        i = em.next;
        continue;
      }
      const n = runLength(src, i, c);
      buf += c.repeat(n);
      i += n;
      continue;
    }

    buf += c;
    i++;
  }

  flush();
  return out;
}

/* --------------------------------------------------------------- blocks */

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;

/** Opens a raw transcript mermaid block (issue #878): a `pre` start tag whose
 * class attribute carries the `mermaid` token and which owns its whole line.
 * Attribute order, extra attributes, quoting style, and case are all
 * tolerated; the tag must sit at 0-3 leading spaces, so mid-line prose that
 * merely mentions the tag stays literal text. The token rule mirrors
 * plan-source's `classTokens`: `wide mermaid` matches, `mermaid-x` does not. */
const MERMAID_PRE_OPEN_RE =
  /^ {0,3}<pre\b[^>]*?\sclass\s*=\s*(?:"(?:[^"\s]*\s)*mermaid(?:\s[^"]*)?"|'(?:[^'\s]*\s)*mermaid(?:\s[^']*)?')[^>]*>[ \t]*$/i;
const MERMAID_PRE_CLOSE_RE = /^ {0,3}<\/pre>[ \t]*$/i;

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const QUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;
const BULLET_RE = /^( *)[-*+](?:[ \t]+(.*))?$/;
const ORDERED_RE = /^( *)\d{1,9}[.)](?:[ \t]+(.*))?$/;
const BLANK_RE = /^[ \t]*$/;

/** Scanned rather than matched: the regex for this shape backtracks badly. */
function isRule(line: string): boolean {
  if (line.startsWith("    ")) return false;
  const compact = line.replace(/[ \t]/g, "");
  if (compact.length < 3) return false;
  const ch = compact[0];
  if (ch !== "-" && ch !== "*" && ch !== "_") return false;
  for (const c of compact) if (c !== ch) return false;
  return true;
}

function fenceCloses(line: string, ch: string, minLen: number): boolean {
  let k = 0;
  while (k < 4 && line[k] === " ") k++;
  if (k > 3) return false;
  const n = runLength(line, k, ch);
  return n >= minLen && BLANK_RE.test(line.slice(k + n));
}

/**
 * Consume a fence body, sharing byte-identical semantics between top-level
 * fences and list-item content (issue #41). An unclosed fence keeps
 * everything after it: mid-stream the closer has not arrived yet, and
 * dropping the body would flicker the view.
 */
function readFence(
  lines: string[],
  i: number,
): { lang: string | null; info?: string; text: string; next: number } {
  const fence = FENCE_RE.exec(lines[i] ?? "")!;
  const marker = fence[1] ?? "```";
  const ch = marker[0] ?? "`";
  const info = (fence[2] ?? "").trim();
  const body: string[] = [];
  let j = i + 1;
  while (j < lines.length && !fenceCloses(lines[j] ?? "", ch, marker.length)) {
    body.push(lines[j] ?? "");
    j++;
  }
  const lang = info === "" ? null : (info.split(/[ \t]+/)[0] ?? null);
  return {
    lang,
    ...(info !== "" && info !== lang ? { info } : {}),
    text: body.join("\n"),
    next: j < lines.length ? j + 1 : j,
  };
}

/* ----------------------------------------------------------- directives */

const MAX_DIRECTIVE_DEPTH = 6;

const DIRECTIVE_ALIASES: Record<string, MdDirectiveName> = {
  note: "note",
  info: "note",
  tip: "tip",
  hint: "tip",
  important: "important",
  warning: "warning",
  warn: "warning",
  caution: "caution",
  danger: "caution",
  error: "caution",
  insight: "insight",
  details: "details",
  fold: "details",
  tabs: "tabs",
  tab: "tab",
  columns: "columns",
  column: "column",
  cards: "cards",
  grid: "cards",
  card: "card",
  steps: "steps",
  timeline: "steps",
  stats: "stats",
  metrics: "stats",
  tree: "tree",
};

const CALLOUT_DIRECTIVES: Record<string, true> = {
  note: true,
  tip: true,
  important: true,
  warning: true,
  caution: true,
  insight: true,
};

const IMPLICIT_GROUP_FOR_MEMBER: Partial<Record<MdDirectiveName, MdDirectiveName>> = {
  tab: "tabs",
  column: "columns",
  card: "cards",
};

const DIRECTIVE_OPEN_RE = /^ {0,3}(:{3,})[ \t]*([A-Za-z][A-Za-z0-9-]*)(?:[ \t]+(.*?))?[ \t]*$/;
const DIRECTIVE_CLOSE_RE = /^ {0,3}(:{3,})[ \t]*$/;
const GFM_ALERT_RE = /^\[!([A-Za-z][A-Za-z0-9-]*)\](?:[ \t]+(.*))?$/;
const DETAILS_OPEN_RE = /^ {0,3}<details(\s[^>]*)?>[ \t]*(.*)$/i;
const DETAILS_CLOSE_RE = /^ {0,3}<\/details>[ \t]*$/i;
const SUMMARY_INLINE_RE = /^<summary\b[^>]*>([\s\S]*?)<\/summary>[ \t]*(.*)$/i;
const SUMMARY_LINE_RE = /^ {0,3}<summary\b[^>]*>([\s\S]*?)<\/summary>[ \t]*$/i;

function resolveDirectiveName(raw: string): MdDirectiveName | null {
  return DIRECTIVE_ALIASES[raw.toLowerCase()] ?? null;
}

function parseDirectiveOpener(
  line: string,
): { colons: number; name: MdDirectiveName; titleText: string } | null {
  const m = DIRECTIVE_OPEN_RE.exec(line);
  if (!m) return null;
  const name = resolveDirectiveName(m[2]!);
  if (name === null) return null;
  return {
    colons: m[1]!.length,
    name,
    titleText: (m[3] ?? "").trim(),
  };
}

function isDirectiveOpener(line: string): boolean {
  return parseDirectiveOpener(line) !== null;
}

/**
 * Finds the extent of a `:::name ... :::` directive starting at `start`,
 * respecting fenced code blocks and nested directives with equal or fewer colons.
 */
function readDirectiveBlock(
  lines: string[],
  start: number,
  depth: number,
): { block: Extract<MdBlock, { kind: "directive" }>; next: number } | null {
  const opener = parseDirectiveOpener(lines[start] ?? "");
  if (!opener) return null;

  let j = start + 1;
  let openFence: { ch: string; len: number } | null = null;
  const nestedColons: number[] = [];
  let closed = false;

  while (j < lines.length) {
    const cur = lines[j] ?? "";
    if (openFence !== null) {
      if (fenceCloses(cur, openFence.ch, openFence.len)) openFence = null;
      j++;
      continue;
    }
    const f = FENCE_RE.exec(cur);
    if (f) {
      const marker = f[1]!;
      openFence = { ch: marker[0]!, len: marker.length };
      j++;
      continue;
    }
    const childOpener = parseDirectiveOpener(cur);
    if (childOpener !== null) {
      nestedColons.push(childOpener.colons);
      j++;
      continue;
    }
    const closer = DIRECTIVE_CLOSE_RE.exec(cur);
    if (closer) {
      const closeLen = closer[1]!.length;
      // If a nested directive is open and can be closed by this fence, pop it.
      if (nestedColons.length > 0 && closeLen < opener.colons) {
        while (nestedColons.length > 0 && nestedColons[nestedColons.length - 1]! <= closeLen) {
          nestedColons.pop();
        }
        j++;
        continue;
      }
      if (nestedColons.length > 0 && nestedColons[nestedColons.length - 1]! <= closeLen) {
        nestedColons.pop();
        j++;
        continue;
      }
      if (closeLen >= opener.colons) {
        closed = true;
        break;
      }
    }
    j++;
  }

  const bodyLines = lines.slice(start + 1, j);
  const childBlocks =
    depth < MAX_DIRECTIVE_DEPTH
      ? parseLines(bodyLines, 0, depth + 1, opener.name).blocks
      : bodyLines.length > 0
        ? [{ kind: "p" as const, spans: parseInline(bodyLines.join("\n")) }]
        : [];

  return {
    block: {
      kind: "directive",
      name: opener.name,
      title: opener.titleText !== "" ? parseInline(opener.titleText) : [],
      titleText: opener.titleText,
      blocks: childBlocks,
      closed,
    },
    next: closed ? j + 1 : j,
  };
}

/**
 * Reads an HTML `<details [open]><summary>...</summary>...</details>` block
 * into a safe AST `directive` node (zero raw HTML).
 */
function readHtmlDetails(
  lines: string[],
  start: number,
  depth: number,
): { block: Extract<MdBlock, { kind: "directive" }>; next: number } | null {
  const first = DETAILS_OPEN_RE.exec(lines[start] ?? "");
  if (!first) return null;
  const attrs = first[1] ?? "";
  const isOpen = /(?:^|\s)open(?:\s|=|$)/i.test(attrs);
  let titleText = "";
  const bodyLines: string[] = [];

  const tail = (first[2] ?? "").trim();
  let j = start + 1;
  let closed = false;

  // Handle single-line `<details><summary>...</summary>body</details>` or inline summary.
  if (tail !== "") {
    let rest = tail;
    const inlineClose = /<\/details>[ \t]*$/i.exec(rest);
    if (inlineClose) {
      closed = true;
      rest = rest.slice(0, inlineClose.index).trim();
    }
    const sum = SUMMARY_INLINE_RE.exec(rest);
    if (sum) {
      titleText = (sum[1] ?? "").trim();
      const afterSum = (sum[2] ?? "").trim();
      if (afterSum !== "") bodyLines.push(afterSum);
    } else if (rest !== "") {
      bodyLines.push(rest);
    }
    if (closed) {
      const childBlocks =
        depth < MAX_DIRECTIVE_DEPTH
          ? parseLines(bodyLines, 0, depth + 1, "details").blocks
          : bodyLines.length > 0
            ? [{ kind: "p" as const, spans: parseInline(bodyLines.join("\n")) }]
            : [];
      return {
        block: {
          kind: "directive",
          name: "details",
          title: titleText !== "" ? parseInline(titleText) : [],
          titleText,
          blocks: childBlocks,
          ...(isOpen ? { open: true } : {}),
          closed: true,
        },
        next: start + 1,
      };
    }
  }

  let openFence: { ch: string; len: number } | null = null;
  let nestedDepth = 0;

  while (j < lines.length) {
    const cur = lines[j] ?? "";
    if (openFence !== null) {
      if (fenceCloses(cur, openFence.ch, openFence.len)) openFence = null;
      bodyLines.push(cur);
      j++;
      continue;
    }
    const f = FENCE_RE.exec(cur);
    if (f) {
      const marker = f[1]!;
      openFence = { ch: marker[0]!, len: marker.length };
      bodyLines.push(cur);
      j++;
      continue;
    }
    if (nestedDepth === 0 && titleText === "" && bodyLines.every((l) => BLANK_RE.test(l))) {
      const sumLine = SUMMARY_LINE_RE.exec(cur);
      if (sumLine) {
        titleText = (sumLine[1] ?? "").trim();
        bodyLines.length = 0;
        j++;
        continue;
      }
    }
    if (DETAILS_OPEN_RE.test(cur)) {
      if (!/<\/details>[ \t]*$/i.test(cur)) nestedDepth++;
      bodyLines.push(cur);
      j++;
      continue;
    }
    if (DETAILS_CLOSE_RE.test(cur)) {
      if (nestedDepth > 0) {
        nestedDepth--;
        bodyLines.push(cur);
        j++;
        continue;
      }
      closed = true;
      break;
    }
    bodyLines.push(cur);
    j++;
  }

  const childBlocks =
    depth < MAX_DIRECTIVE_DEPTH
      ? parseLines(bodyLines, 0, depth + 1, "details").blocks
      : bodyLines.length > 0
        ? [{ kind: "p" as const, spans: parseInline(bodyLines.join("\n")) }]
        : [];

  return {
    block: {
      kind: "directive",
      name: "details",
      title: titleText !== "" ? parseInline(titleText) : [],
      titleText,
      blocks: childBlocks,
      ...(isOpen ? { open: true } : {}),
      closed,
    },
    next: closed ? j + 1 : j,
  };
}

/**
 * Display math line forms, after at most three leading spaces: a one-line
 * `$$body$$` (trailing whitespace allowed) or a `$$`-only line that opens or
 * closes a paired block. Both need a non-empty body; a bare `$$$$` is noise,
 * not math, and stays literal.
 */
const CITATION_LINE_PREFIX_RE = /^\$\$(?:IMG|VID|ATT|MDL)[1-9][0-9]*\$\$/;

function isBracketDisplayMathLine(line: string): boolean {
  const lead = /^ {0,3}/.exec(line)?.[0].length ?? 0;
  if (!line.startsWith("\\[", lead)) return false;
  const rest = line.slice(lead + 2);
  if (rest.trim() === "") return true; // paired opener, body starts on a later line
  const trimmed = rest.replace(/\s+$/, "");
  return trimmed.length >= 2 && trimmed.endsWith("\\]"); // one-line form
}

function isDisplayMathLine(line: string): boolean {
  if (isBracketDisplayMathLine(line)) return true;
  const m = /^ {0,3}\$\$/.exec(line);
  if (!m) return false;
  const rest = line.slice(m[0].length);
  if (rest === "" || /^\s+$/.test(rest)) return true; // paired opener/closer
  if (CITATION_LINE_PREFIX_RE.test(line.trimStart())) return false;
  const trimmed = rest.replace(/\s+$/, "");
  return trimmed.length >= 3 && trimmed.endsWith("$$"); // one-line form
}

/**
 * Read a display math block starting at `lines[i]`, or null. Two source
 * forms: one-line `$$body$$`, and a paired run whose opener and closer are
 * each a `$$`-only line, with the body lines joined by `\n` (blank lines
 * retained). The paired reader returns null when no closer exists — or the
 * body is empty — so streaming or malformed source degrades to literal text
 * instead of being swallowed (issue #191).
 */
function readDisplayMath(
  lines: string[],
  i: number,
): { text: string; next: number } | null {
  const line = lines[i] ?? "";
  const bracket = readBracketDisplayMath(lines, i);
  if (bracket) return bracket;
  const m = /^ {0,3}\$\$/.exec(line);
  if (!m) return null;
  const rest = line.slice(m[0].length);
  if (rest === "" || /^\s+$/.test(rest)) {
    for (let k = i + 1; k < lines.length; k++) {
      const closer = /^ {0,3}\$\$\s*$/.exec(lines[k] ?? "");
      if (!closer) continue;
      const body = lines.slice(i + 1, k).join("\n");
      return body.trim() === "" ? null : { text: body, next: k + 1 };
    }
    return null;
  }
  if (CITATION_LINE_PREFIX_RE.test(line.trimStart())) return null;
  const trimmed = rest.replace(/\s+$/, "");
  if (!trimmed.endsWith("$$")) return null;
  const body = trimmed.slice(0, -2);
  return body === "" ? null : { text: body, next: i + 1 };
}

/**
 * Read bracket display math at `lines[i]`: one-line `\[body\]`, or a paired
 * run opened by a delimiter-only `\[` line and closed by a later `\]`-only
 * line. The screenshot form has the formula on its own line and is covered
 * by the same paired reader. No closer, or an empty body, returns null so
 * streaming and malformed source stay literal.
 */
function readBracketDisplayMath(
  lines: string[],
  i: number,
): { text: string; next: number } | null {
  const source = lines[i] ?? "";
  const lead = /^ {0,3}/.exec(source)?.[0].length ?? 0;
  if (!source.startsWith("\\[", lead)) return null;
  const rest = source.slice(lead + 2);
  if (rest.trim() !== "") {
    const trimmed = rest.replace(/\s+$/, "");
    if (!trimmed.endsWith("\\]")) return null;
    const body = trimmed.slice(0, -2);
    return body === "" ? null : { text: body, next: i + 1 };
  }
  for (let k = i + 1; k < lines.length; k++) {
    if (!/^ {0,3}\\\]\s*$/.test(lines[k] ?? "")) continue;
    const body = lines.slice(i + 1, k).join("\n").trim();
    return body === "" ? null : { text: body, next: k + 1 };
  }
  return null;
}

/** The five entities `escapeHtml` and the plan prompt emit for diagram
 * sources; decoded by single-pass alternation so `&amp;lt;` decodes once, to
 * `&lt;`, and unknown entities pass through byte-identical — they are mermaid
 * text, not markup. */
const ENTITY_RE = /&(?:lt|gt|quot|#39|amp);/g;
const ENTITY_TEXT: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

function decodeEntities(s: string): string {
  return s.replace(ENTITY_RE, (m) => ENTITY_TEXT[m]!);
}

/**
 * Read a raw mermaid pre block at `lines[i]`, or null. A settled run yields
 * its entity-decoded body and the line after the closer; the first
 * line-anchored `</pre>` wins. No closer by end of input — or an empty body —
 * returns null: streaming or malformed source degrades to literal text,
 * exactly like readDisplayMath and unlike an unclosed fence (``` is
 * unambiguous; a bare `<pre>` line must not swallow the rest of the message).
 * Only decoded plain source reaches mermaid, so #285's posture holds: message
 * text still never becomes markup (issue #878).
 */
function readMermaidPre(
  lines: string[],
  i: number,
): { text: string; next: number } | null {
  if (!MERMAID_PRE_OPEN_RE.test(lines[i] ?? "")) return null;
  for (let k = i + 1; k < lines.length; k++) {
    if (!MERMAID_PRE_CLOSE_RE.test(lines[k] ?? "")) continue;
    const body = lines.slice(i + 1, k).join("\n");
    return body.trim() === "" ? null : { text: decodeEntities(body), next: k + 1 };
  }
  return null;
}

function listMarker(
  line: string,
  maxIndent = 3,
): { ordered: boolean; indent: number; text: string; contentIndent: number } | null {
  if (isRule(line)) return null;
  for (const [re, ordered] of [
    [BULLET_RE, false],
    [ORDERED_RE, true],
  ] as const) {
    const match = re.exec(line);
    if (!match) continue;
    const indent = (match[1] ?? "").length;
    if (indent > maxIndent) return null;
    const rest = line.slice(indent);
    const sepIdx = rest.search(/[ \t]/);
    const markerLen = sepIdx === -1 ? rest.length : sepIdx;
    return {
      ordered,
      indent,
      text: match[2] ?? "",
      contentIndent: indent + markerLen + (sepIdx === -1 ? 0 : 1),
    };
  }
  return null;
}

/**
 * Split a GFM table row into its cells, or null when the line is not a table
 * row. Honors backslash-escaped pipes (`\|` is a literal pipe and does not
 * split the row), strips optional leading/trailing outer pipes without dropping
 * meaningful empty cells, and trims whitespace around each cell.
 */
function splitTableRow(line: string): string[] | null {
  // A table row needs at least one pipe: a bare paragraph line before a `---`
  // rule must stay a paragraph, never become a one-cell table header.
  if (!line.includes("|")) return null;
  let src = line.trim();
  if (src.startsWith("|")) {
    src = src.slice(1);
  }
  if (src.endsWith("|")) {
    // If the trailing pipe is preceded by an odd number of backslashes, it is
    // escaped content and not an outer syntactic delimiter.
    let bs = 0;
    for (let j = src.length - 2; j >= 0 && src[j] === "\\"; j--) bs++;
    if (bs % 2 === 0) {
      src = src.slice(0, -1);
    }
  }
  const cells: string[] = [];
  let buf = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i] ?? "";
    if (c === "|") {
      // A pipe preceded by an odd run of backslashes is escaped — collapse
      // one backslash and keep the pipe inside the cell.
      let bs = 0;
      for (let j = i - 1; j >= 0 && src[j] === "\\"; j--) bs++;
      if (bs % 2 === 1) {
        buf = buf.slice(0, -1) + "|";
        continue;
      }
      cells.push(buf);
      buf = "";
      continue;
    }
    buf += c;
  }
  cells.push(buf);
  return cells.map((c) => c.trim());
}

/** True when every cell looks like a `---` / `:--:` delimiter and one has `-`. */
function isDelimiterRow(line: string): boolean {
  const cells = splitTableRow(line);
  if (!cells || cells.length === 0) return false;
  return (
    cells.every((c) => /^:?-+:?$/.test(c)) && cells.some((c) => c.includes("-"))
  );
}

/** Delimiter cell → alignment; `/^:?-+:?$/` is validated by `isDelimiterRow`. */
function alignOf(cell: string): MdAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : left ? "left" : right ? "right" : null;
}

/** cmark-gfm's autocompletion bail: a body row is never padded past this many
 * cells; a line that would need more ends the table instead. */
const MAX_TABLE_AUTOCOMPLETE_CELLS = 10_000;

/**
 * Read the table whose header sits at `lines[i]` and whose delimiter row sits
 * at `i + 1`, or null when those two lines don't form one. Header and
 * delimiter must split to equal cell counts (cmark-gfm's
 * `try_opening_table_header` equality rule, issue #875); body rows are then
 * consumed while they split as rows at all, each truncated or padded with
 * empty cells to the header width. Delimiter alignments are captured per
 * column (issue #874). Streaming: called with the lines that exist, so an
 * absent delimiter row yields null and the header keeps rendering as a
 * paragraph until the delimiter lands.
 */
function readTableTail(
  lines: string[],
  i: number,
): { table: MdTableTail; next: number } | null {
  const headerCells = splitTableRow(lines[i] ?? "");
  const delimiterLine = lines[i + 1] ?? "";
  if (!headerCells || !isDelimiterRow(delimiterLine)) return null;
  const delimiterCells = splitTableRow(delimiterLine);
  if (!delimiterCells) return null;
  const n = headerCells.length;
  if (n === 0 || delimiterCells.length !== n) return null;
  const table: MdTableTail = {
    headers: headerCells.map((cell) => parseInline(cell)),
    rows: [],
    alignments: delimiterCells.map(alignOf),
  };
  let j = i + 2;
  while (j < lines.length) {
    const cells = splitTableRow(lines[j] ?? "");
    if (!cells || cells.length === 0) break;
    if (cells.length + MAX_TABLE_AUTOCOMPLETE_CELLS < n) break;
    const row = cells.map((cell) => parseInline(cell));
    while (row.length < n) row.push([]);
    table.rows.push(row.slice(0, n));
    j++;
  }
  return { table, next: j };
}

/**
 * Split the collected paragraph lines `[from, to)` at an interrupting table,
 * following cmark-gfm's interruption rule (#873): a pipe line only opens a
 * table when the NEXT line is a delimiter row with an equal cell count — the
 * same instant the streaming parser sees the delimiter. Scanning from `from`
 * finds exactly that line: everything before the header stays prose (a
 * soft-wrapped sentence containing two pipes never becomes a lost table
 * header), the table is read from the header via `readTableTail`, and `next`
 * points past the last consumed body row — which may run past `to`, because
 * body rows are not themselves block starts. Null when no line in the range
 * is a delimiter over a matching header; `proseEnd === from` means the prose
 * prefix is empty (emit no `p`).
 */
function splitParagraphTable(
  lines: string[],
  from: number,
  to: number,
): { proseEnd: number; table: MdTableTail; next: number } | null {
  for (let k = from + 1; k < to; k++) {
    if (!isDelimiterRow(lines[k] ?? "")) continue;
    const read = readTableTail(lines, k - 1);
    if (read) return { proseEnd: k - 1, table: read.table, next: read.next };
  }
  return null;
}

/** Lines that interrupt an open paragraph or list item rather than joining it. */
function startsBlock(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    isDisplayMathLine(line) ||
    MERMAID_PRE_OPEN_RE.test(line) ||
    isDirectiveOpener(line) ||
    DETAILS_OPEN_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    isRule(line) ||
    listMarker(line) !== null
  );
}

/**
 * Leading-space count when the dedented remainder passes `test`, else null.
 * Unbounded lead: over-indented fence/math lines land in item content, shed
 * their indent, and are judged on the remainder — the same cutoff as top
 * level (`{0,3}` on the dedented line).
 */
function leadOf(line: string, test: (rest: string) => boolean): number | null {
  const m = /^[ \t]*/.exec(line) ?? ["", ""];
  const rest = line.slice(m[0].length);
  return test(rest) ? m[0].length : null;
}

/** Leading-space count when `line` starts a fence, else null. */
function fenceLead(line: string): number | null {
  return leadOf(line, (rest) => FENCE_RE.test(rest));
}

/** Leading-space count when `line` is a display math line, else null. */
function mathLead(line: string): number | null {
  return leadOf(line, isDisplayMathLine);
}

/** Leading-space count when `line` opens a raw mermaid pre block, else null. */
function mermaidPreLead(line: string): number | null {
  return leadOf(line, (rest) => MERMAID_PRE_OPEN_RE.test(rest));
}

/**
 * The parser must never throw on adversarial input, and an unbounded indent
 * ladder would otherwise recurse the renderer thousands deep. Markers deeper
 * than the cap degrade to literal continuation text — flattening beats
 * dropping, same as every other unmatched marker here.
 */
const MAX_LIST_DEPTH = 8;

interface RawListItem {
  content: string[];
  contentIndent: number;
  children: RawList[];
}

interface RawList {
  ordered: boolean;
  items: RawListItem[];
}

function dedentTo(line: string, n: number): string {
  let lead = 0;
  while (lead < n && (line[lead] === " " || line[lead] === "\t")) lead++;
  return line.slice(lead);
}

/**
 * A list item's content, parsed after its content indent is stripped.
 * Paragraphs fold exactly like top-level ones; fences become code blocks,
 * display math blocks (issue #191), and raw mermaid pre runs (issue #878).
 * Any line that still looks like a marker
 * (only depth-cap leftovers reach here — real markers were peeled into
 * children by parseList) falls through to the paragraph: list structure is
 * never re-detected here.
 */
function parseItemBlocks(lines: string[]): MdBlock[] {
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const fence = FENCE_RE.exec(lines[i] ?? "");
    if (fence) {
      const { lang, info, text, next } = readFence(lines, i);
      blocks.push({ kind: "code", lang, ...(info !== undefined ? { info } : {}), text });
      i = next;
      continue;
    }

    const pre = readMermaidPre(lines, i);
    if (pre) {
      blocks.push({ kind: "code", lang: "mermaid", text: pre.text });
      i = pre.next;
      continue;
    }
    const math = readDisplayMath(lines, i);
    if (math) {
      blocks.push({ kind: "math", text: math.text });
      i = math.next;
      continue;
    }
    const para: string[] = [lines[i] ?? ""];
    let j = i + 1;
    while (
      j < lines.length &&
      !FENCE_RE.test(lines[j] ?? "") &&
      !MERMAID_PRE_OPEN_RE.test(lines[j] ?? "") &&
      !isDisplayMathLine(lines[j] ?? "")
    ) {
      para.push(lines[j] ?? "");
      j++;
    }
    // Item content is already dedented, so a table tail arrives at column 0;
    // the shared recognizer handles it exactly like a top-level paragraph.
    const cut = splitParagraphTable(lines, i, j);
    if (cut) {
      if (cut.proseEnd > i) {
        blocks.push({ kind: "p", spans: parseInline(lines.slice(i, cut.proseEnd).join("\n")) });
      }
      blocks.push({ kind: "table", ...cut.table });
      // Resume at the recognizer's stop, not the collector's: a plain line
      // that ended the body rows mid-paragraph re-parses as its own block.
      i = cut.next;
      continue;
    }
    blocks.push({ kind: "p", spans: parseInline(para.join("\n")) });
    i = j;
  }
  return blocks;
}

function finalizeList(raw: RawList): MdList {
  return {
    ordered: raw.ordered,
    items: raw.items.map((item) => ({
      blocks: parseItemBlocks(item.content.map((l) => dedentTo(l, item.contentIndent))),
      children: item.children.map(finalizeList),
    })),
  };
}

/**
 * Parses the list starting at `lines[start]` — which must be a list marker —
 * into one nested list, returning it with the index of the first line past
 * it. Nesting is indent-based: a marker indented past the open item's marker
 * becomes its child list, an equal-indent marker of the other kind becomes a
 * sibling child list, and a dedent closes levels. Item text accumulates raw
 * and is inline-parsed once at the end, exactly like every other block.
 */
function parseList(lines: string[], start: number): { list: MdList; next: number } {
  const first = listMarker(lines[start] ?? "", Infinity);
  // Caller guarantees `lines[start]` is a marker.
  if (!first) return { list: { ordered: false, items: [] }, next: start + 1 };
  const root: RawList = { ordered: first.ordered, items: [] };
  const stack: { indent: number; list: RawList }[] = [{ indent: first.indent, list: root }];
  let j = start;

  while (j < lines.length) {
    const current = lines[j] ?? "";

    if (BLANK_RE.test(current)) {
      // A blank ends the list unless a marker that can still belong to it
      // follows: deeper (a nested list) or root-level of the root's kind.
      const after = listMarker(lines[j + 1] ?? "", Infinity);
      if (
        after &&
        (after.indent > stack[0]!.indent ||
          (after.indent === stack[0]!.indent && after.ordered === root.ordered))
      ) {
        j++;
        continue;
      }
      break;
    }

    const m = listMarker(current, Infinity);
    if (m) {
      while (stack.length > 1 && m.indent < stack.at(-1)!.indent) stack.pop();
      const top = stack.at(-1)!;
      // A dedent past the root ends the whole list block.
      if (m.indent < top.indent) break;
      if (m.indent === top.indent && m.ordered !== top.list.ordered) {
        // A different kind at root level starts a new block; one level down
        // it is a sibling child list of the parent item.
        if (stack.length === 1) break;
        stack.pop();
        continue; // reprocess the same line against the shallower stack
      }
      if (m.indent > top.indent) {
        if (stack.length < MAX_LIST_DEPTH) {
          const child: RawList = { ordered: m.ordered, items: [] };
          top.list.items.at(-1)!.children.push(child);
          stack.push({ indent: m.indent, list: child });
        } else {
          // Depth cap: degrade to literal continuation text.
          const items = stack.at(-1)!.list.items;
          items[items.length - 1]!.content.push(current);
          j++;
          continue;
        }
      }
      // Every stack level receives an item immediately upon creation, so the
      // new top list always exists and stays non-empty from here on.
      stack.at(-1)!.list.items.push({ content: [m.text], contentIndent: m.contentIndent, children: [] });
      j++;
      continue;
    }

    // A fence indented at least as far as the open item's content belongs to
    // that item (issue #41: FENCE_RE allows only 3 gutter spaces, so an
    // item-indented fence used to fold into flat text). Other block starts
    // still end the list.
    const fl = fenceLead(current);
    if (fl !== null && fl >= stack.at(-1)!.list.items.at(-1)!.contentIndent) {
      stack.at(-1)!.list.items.at(-1)!.content.push(current);
      j++;
      continue;
    }
    // Display math indented at least as far as the open item's content
    // belongs to that item — the math mirror of the fence rule above
    // (issue #191): after dedent it either matches a math line or degrades
    // to literal text, and the item's numbering is untouched.
    const ml = mathLead(current);
    if (ml !== null && ml >= stack.at(-1)!.list.items.at(-1)!.contentIndent) {
      stack.at(-1)!.list.items.at(-1)!.content.push(current);
      j++;
      continue;
    }

    // A raw mermaid pre block indented at least as far as the open item's
    // content belongs to that item — the pre mirror of the fence and math
    // rules above (#878): after dedent it either reads as a settled diagram
    // run or degrades to literal text, and the list stays intact.
    const pl = mermaidPreLead(current);
    if (pl !== null && pl >= stack.at(-1)!.list.items.at(-1)!.contentIndent) {
      stack.at(-1)!.list.items.at(-1)!.content.push(current);
      j++;
      continue;
    }
    if (startsBlock(current)) break;

    // Wrapped or deeper-indented lines stay with the deepest open item,
    // indent and all — flattening a nested list beats dropping it.
    const items = stack.at(-1)!.list.items;
    items[items.length - 1]!.content.push(current);
    j++;
  }

  return { list: finalizeList(root), next: j };
}

interface ParseRange {
  blocks: MdBlock[];
  /** Line where the last pushed block started (0 when nothing was pushed). */
  lastStart: number;
}

/** Parses the lines from `from` on. Every block kind is context-free (no
 * reference link definitions, no cross-block state), so a tail slice parses
 * exactly as it would inside the whole document. */
function parseLines(
  lines: string[],
  from: number,
  depth = 0,
  parentDirective?: MdDirectiveName,
): ParseRange {
  const blocks: MdBlock[] = [];
  let lastStart = 0;
  let i = from;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const blockStart = i;

    if (BLANK_RE.test(line)) {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const f = readFence(lines, i);
      blocks.push({
        kind: "code",
        lang: f.lang,
        ...(f.info !== undefined ? { info: f.info } : {}),
        text: f.text,
      });
      lastStart = blockStart;
      i = f.next;
      continue;
    }

    // Rich markdown directives (`:::name Title ... :::`), grouping consecutive
    // sibling `tab`/`column`/`card` directives into an implicit container when
    // not already inside their explicit parent container (#1752).
    if (isDirectiveOpener(line)) {
      const firstDir = readDirectiveBlock(lines, i, depth);
      if (firstDir) {
        const implicitParent = IMPLICIT_GROUP_FOR_MEMBER[firstDir.block.name];
        if (implicitParent !== undefined && parentDirective !== implicitParent) {
          const members: Extract<MdBlock, { kind: "directive" }>[] = [firstDir.block];
          let nextIdx = firstDir.next;
          while (nextIdx < lines.length) {
            let scan = nextIdx;
            while (scan < lines.length && BLANK_RE.test(lines[scan] ?? "")) scan++;
            if (scan >= lines.length) break;
            const nextOpener = parseDirectiveOpener(lines[scan] ?? "");
            if (nextOpener === null || nextOpener.name !== firstDir.block.name) break;
            const more = readDirectiveBlock(lines, scan, depth);
            if (!more) break;
            members.push(more.block);
            nextIdx = more.next;
          }
          if (members.length >= 2) {
            blocks.push({
              kind: "directive",
              name: implicitParent,
              title: [],
              titleText: "",
              blocks: members,
              closed: members[members.length - 1]!.closed,
            });
            lastStart = blockStart;
            i = nextIdx;
            continue;
          }
        }
        blocks.push(firstDir.block);
        lastStart = blockStart;
        i = firstDir.next;
        continue;
      }
    }

    // HTML `<details><summary>...</summary>...</details>` parsed to a safe
    // directive AST node (zero raw HTML, #1752).
    if (DETAILS_OPEN_RE.test(line)) {
      const details = readHtmlDetails(lines, i, depth);
      if (details) {
        blocks.push(details.block);
        lastStart = blockStart;
        i = details.next;
        continue;
      }
    }

    // A raw `<pre class="mermaid">` run (issue #878): the plan prompt's
    // diagram idiom arriving in transcript prose. A settled run emits a
    // lang-mermaid code block so every downstream fence path — CodeBlock's
    // gate, useDiagramSvg, the cache — renders it; streaming or malformed
    // source keeps staying literal text.
    const pre = readMermaidPre(lines, i);
    if (pre) {
      blocks.push({ kind: "code", lang: "mermaid", text: pre.text });
      lastStart = blockStart;
      i = pre.next;
      continue;
    }

    // Display math (issue #191): a block boundary before headings, tables
    // and rules; code keeps precedence over math via the fence check above.
    const math = readDisplayMath(lines, i);
    if (math) {
      blocks.push({ kind: "math", text: math.text });
      lastStart = blockStart;
      i = math.next;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = (heading[1] ?? "#").length;
      const text = (heading[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "");
      blocks.push({ kind: "heading", level, spans: parseInline(text) });
      lastStart = blockStart;
      i++;
      continue;
    }

    // A GFM table at a block boundary: the header must be followed by a
    // delimiter row (block boundary, like fenced code). Until the delimiter
    // lands mid-stream the header keeps rendering as a paragraph and reflows
    // to a table.
    const lead = readTableTail(lines, i);
    if (lead) {
      blocks.push({ kind: "table", ...lead.table });
      lastStart = blockStart;
      i = lead.next;
      continue;
    }

    if (isRule(line)) {
      blocks.push({ kind: "rule" });
      lastStart = blockStart;
      i++;
      continue;
    }

    const quote = QUOTE_RE.exec(line);
    if (quote) {
      const body: string[] = [quote[1] ?? ""];
      let j = i + 1;
      for (;;) {
        const next = j < lines.length ? QUOTE_RE.exec(lines[j] ?? "") : null;
        if (!next) break;
        body.push(next[1] ?? "");
        j++;
      }
      // GFM alert (`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION|INSIGHT] [Title]`, #1752).
      const alertMatch = GFM_ALERT_RE.exec((body[0] ?? "").trim());
      if (alertMatch) {
        const alertName = resolveDirectiveName(alertMatch[1]!);
        if (alertName !== null && CALLOUT_DIRECTIVES[alertName] === true) {
          const titleText = (alertMatch[2] ?? "").trim();
          const alertBody = body.slice(1);
          const childBlocks =
            depth < MAX_DIRECTIVE_DEPTH
              ? parseLines(alertBody, 0, depth + 1, alertName).blocks
              : alertBody.length > 0
                ? [{ kind: "p" as const, spans: parseInline(alertBody.join("\n")) }]
                : [];
          blocks.push({
            kind: "directive",
            name: alertName,
            title: titleText !== "" ? parseInline(titleText) : [],
            titleText,
            blocks: childBlocks,
            closed: true,
          });
          lastStart = blockStart;
          i = j;
          continue;
        }
      }
      // A table at the tail of the quote body (#876): the prose before it
      // keeps riding `spans`; the table rides the optional `table` field.
      const cut = splitParagraphTable(body, 0, body.length);
      const block: MdBlock = {
        kind: "quote",
        spans: parseInline(body.slice(0, cut ? cut.proseEnd : body.length).join("\n")),
      };
      if (cut) block.table = cut.table;
      blocks.push(block);
      lastStart = blockStart;
      i = j;
      continue;
    }

    const marker = listMarker(line);
    if (marker) {
      const { list, next } = parseList(lines, i);
      blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
      lastStart = blockStart;
      i = next;
      continue;
    }

    const para: string[] = [line];
    let j = i + 1;
    while (j < lines.length) {
      const current = lines[j] ?? "";
      if (BLANK_RE.test(current) || startsBlock(current)) break;
      para.push(current);
      j++;
    }
    // #873: a table may interrupt the paragraph — cmark-gfm matches each
    // scanned line against the delimiter, so everything up to the header
    // stays prose (soft-wrapped prose with stray pipes is untouched) and
    // the recognizer reflows the rest. `startsBlock` deliberately stays
    // pipe-blind: a paragraph's FIRST pipe line must not open a table.
    const cut = splitParagraphTable(lines, i, j);
    if (cut) {
      if (cut.proseEnd > i) {
        blocks.push({ kind: "p", spans: parseInline(lines.slice(i, cut.proseEnd).join("\n")) });
      }
      blocks.push({ kind: "table", ...cut.table });
      // The last block pushed is the table, starting at its header line —
      // #858's cache replaces exactly the last block on re-parse, so it must
      // point there (proseEnd === i when the table leads with no prose).
      lastStart = cut.proseEnd;
      i = cut.next;
      continue;
    }
    blocks.push({ kind: "p", spans: parseInline(para.join("\n")) });
    lastStart = blockStart;
    i = j;
  }

  return { blocks, lastStart };
}

export function parseMarkdown(src: string): MdBlock[] {
  if (typeof src !== "string" || src === "") return [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  return parseLines(lines, 0).blocks;
}

/** Small LRU cache for append-only growth (streaming): concurrent tabs or
 * simultaneous thinking + prose streams keep their own slots without evicting
 * one another on every 100 ms flush. When the normalized text matches or merely
 * grew past a cached entry, re-parse only from that entry's last block start
 * line and reuse every block before it (#858). Any other change misses and
 * parses whole — identical output to parseMarkdown. */
interface MarkdownCacheEntry {
  rawSrc: string;
  lines: string[];
  blocks: MdBlock[];
  lastStart: number;
}
const MARKDOWN_CACHE_LIMIT = 16;
const markdownCache: MarkdownCacheEntry[] = [];

export function parseMarkdownCached(src: string): MdBlock[] {
  if (typeof src !== "string" || src === "") return [];

  // Exact hit: promote to MRU and return cached blocks without normalizing or splitting.
  for (let i = markdownCache.length - 1; i >= 0; i--) {
    const entry = markdownCache[i]!;
    if (entry.rawSrc === src) {
      if (i !== markdownCache.length - 1) {
        markdownCache.splice(i, 1);
        markdownCache.push(entry);
      }
      return entry.blocks;
    }
  }

  // Longest-prefix hit: normalize and split only the appended suffix, mutating
  // the cache-owned `lines` array in place and re-parsing from `lastStart`.
  let bestIndex = -1;
  let bestLen = -1;
  for (let i = 0; i < markdownCache.length; i++) {
    const entry = markdownCache[i]!;
    if (entry.rawSrc.length > bestLen && src.startsWith(entry.rawSrc)) {
      bestIndex = i;
      bestLen = entry.rawSrc.length;
    }
  }
  if (bestIndex !== -1) {
    const entry = markdownCache.splice(bestIndex, 1)[0]!;
    let suffix = src.slice(entry.rawSrc.length);
    // Guard CRLF split across streaming chunks: a trailing \r in rawSrc already
    // emitted one newline in entry.lines, so a leading \n in suffix completes it.
    if (entry.rawSrc.endsWith("\r") && suffix.startsWith("\n")) {
      suffix = suffix.slice(1);
    }
    const normSuffix = suffix.includes("\r") ? suffix.replace(/\r\n?/g, "\n") : suffix;
    const suffixLines = normSuffix.split("\n");
    entry.lines[entry.lines.length - 1] += suffixLines[0]!;
    for (let k = 1; k < suffixLines.length; k++) {
      entry.lines.push(suffixLines[k]!);
    }
    const tail = parseLines(entry.lines, entry.lastStart);
    entry.rawSrc = src;
    entry.blocks = [...entry.blocks.slice(0, -1), ...tail.blocks];
    entry.lastStart = tail.lastStart;
    markdownCache.push(entry);
    return entry.blocks;
  }

  const normalized = src.includes("\r") ? src.replace(/\r\n?/g, "\n") : src;
  const lines = normalized.split("\n");
  const parsed = parseLines(lines, 0);
  markdownCache.push({
    rawSrc: src,
    lines,
    blocks: parsed.blocks,
    lastStart: parsed.lastStart,
  });
  if (markdownCache.length > MARKDOWN_CACHE_LIMIT) markdownCache.shift();
  return parsed.blocks;
}

const SAFE_SCHEME = /^(?:https?:\/\/|mailto:)/i;
// Control characters are the point: a URL smuggling NUL/ESC/DEL must be rejected,
// so no-control-regex is inverted here — matching them is the security check.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;

/**
 * Link targets come from untrusted text, so this allow-list is the whole
 * policy: anything not plainly a web or mail address renders as literal text.
 */
export function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  return trimmed !== "" && !CONTROL_CHAR.test(trimmed) && SAFE_SCHEME.test(trimmed);
}

/** Trailing punctuation a bare URL sheds before linking (quotes, closers, emphasis). */
const BARE_URL_TAIL = /[.,;:!?'"\]}*_]+$/;

/**
 * Bare-URL autolink (issue #101): http(s) at i, ending at whitespace, trailing
 * punctuation and unbalanced `)` trimmed. Null when there is no host yet (the
 * streaming case) or the URL is glued to a word char.
 */
export function bareUrlAt(src: string, i: number): { href: string; next: number } | null {
  const prefix = src.slice(i, i + 8).toLowerCase();
  const schemeLen = prefix.startsWith("https://") ? 8 : prefix.startsWith("http://") ? 7 : 0;
  if (schemeLen === 0) return null;
  if (i > 0 && WORD_CHAR.test(src[i - 1] ?? "")) return null; // word-glued: no link
  let end = i + schemeLen;
  while (end < src.length && !SPACE.test(src[end] ?? "")) end++;
  let href = src.slice(i, end).replace(BARE_URL_TAIL, "");
  // Balanced-paren URLs keep their parens; only an unmatched `)` is sentence-final.
  while (href.endsWith(")") && (href.match(/\)/g)?.length ?? 0) > (href.match(/\(/g)?.length ?? 0)) {
    href = href.slice(0, -1);
  }
  if (href.length <= schemeLen) return null; // scheme only — no host yet
  return { href, next: i + href.length }; // trimmed chars stay as following text
}

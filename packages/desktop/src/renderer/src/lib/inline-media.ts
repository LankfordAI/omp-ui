import { previewKindForPath } from "@omp-ui/core/file-preview";
import { parseMarkdownCached } from "./markdown";
import type { MdBlock, MdList, MdSpan, MdTableTail } from "./markdown";
import {
  parseFileLinkHref,
  resolveInlineFileRef,
  type FileLinkTarget,
  type SessionFileIndex,
} from "./file-links";

/**
 * Walks prose spans (paragraphs, headings, quotes, lists, tables, directives;
 * fenced code skipped), collecting supported preview targets from explicit
 * Markdown links and inline code/location spans. Dedupes by canonical
 * `scope + path` in first-occurrence order. Inline candidates stay fail-closed
 * through resolveInlineFileRef / existingFiles; explicit links are allowed and
 * proved by the card loader.
 */
export function collectInlineMediaTargets(
  text: string,
  index: SessionFileIndex,
  projectCwd: string | undefined,
  existingFiles: ReadonlySet<string> | undefined,
): FileLinkTarget[] {
  const blocks = parseMarkdownCached(text);
  const seen = new Set<string>();
  const out: FileLinkTarget[] = [];

  const pushTarget = (target: FileLinkTarget | null): void => {
    if (target === null) return;
    const kind = previewKindForPath(target.path);
    if (kind === null || kind === "html") return;
    const key = `${target.scope}:${target.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(target);
  };

  const visitSpans = (spans: readonly MdSpan[]): void => {
    for (const span of spans) {
      switch (span.kind) {
        case "link":
          pushTarget(parseFileLinkHref(span.href, projectCwd, index));
          break;
        case "code":
        case "location":
          pushTarget(resolveInlineFileRef(span.text, index, projectCwd, existingFiles));
          break;
        case "strong":
        case "em":
          visitSpans(span.spans);
          break;
        default:
          break;
      }
    }
  };

  const visitTable = (table: Pick<MdTableTail, "headers" | "rows">): void => {
    for (const cell of table.headers) visitSpans(cell);
    for (const row of table.rows) {
      for (const cell of row) visitSpans(cell);
    }
  };

  const visitList = (list: MdList): void => {
    for (const item of list.items) {
      visitBlocks(item.blocks);
      for (const child of item.children) visitList(child);
    }
  };

  const visitBlocks = (bs: readonly MdBlock[]): void => {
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

import { parseMarkdown, type MdBlock, type MdListItem, type MdSpan, type MdTableTail } from "./markdown";

export function formatPlanCodeBlock(text: string, lang: string | null, diagram = false): string {
  const label = diagram ? "Diagram source (Mermaid)" : lang ? `Code (${lang})` : "Code";
  return `[${label}]\n${text}\n[/${diagram ? "Diagram source" : "Code"}]`;
}

function markdownSpans(spans: readonly MdSpan[]): string {
  return spans.map((span) => {
    switch (span.kind) {
      case "em":
      case "strong":
      case "link":
        return markdownSpans(span.spans);
      case "code":
        return `\`${span.text}\``;
      case "math":
        return `$${span.text}$`;
      case "citation":
        return span.raw;
      default:
        return span.text;
    }
  }).join("");
}

function markdownItems(items: readonly MdListItem[], ordered: boolean, depth: number): string {
  return items.map((item, index) => {
    const indent = "  ".repeat(depth);
    const content = markdownBlocks(item.blocks, depth);
    const children = item.children.map((child) => markdownItems(child.items, child.ordered, depth + 1));
    return `${indent}${ordered ? `${index + 1}.` : "-"} ${content}` +
      (children.length > 0 ? `\n${children.join("\n")}` : "");
  }).join("\n");
}

/** Row-per-line cell projection; alignment is presentation, not review text. */
function tableText(table: MdTableTail): string {
  return [table.headers, ...table.rows]
    .map((row) => row.map(markdownSpans).join(" | ")).join("\n");
}

function markdownBlocks(blocks: readonly MdBlock[], depth = 0): string {
  return blocks.map((block) => {
    switch (block.kind) {
      case "p":
        return markdownSpans(block.spans);
      case "heading":
        return `${"#".repeat(block.level)} ${markdownSpans(block.spans)}`;
      case "quote": {
        const prose = markdownSpans(block.spans).split("\n").map((line) => `> ${line}`).join("\n");
        // A quoted table (#876) projects below the quote prose, un-prefixed.
        return block.table ? (prose ? `${prose}\n\n${tableText(block.table)}` : tableText(block.table)) : prose;
      }
      case "list":
        return markdownItems(block.items, block.ordered, depth);
      case "code":
        return formatPlanCodeBlock(block.text, block.lang, block.lang?.toLowerCase() === "mermaid");
      case "math":
        return `[Math]\n${block.text}\n[/Math]`;
      case "table":
        return tableText(block);
      case "rule":
        return "---";
    }
  }).join("\n\n");
}

/** Markdown plan projection; stays independent of parse5 so it never blocks cold boot. */
export function markdownPlanReviewText(source: string): string {
  return markdownBlocks(parseMarkdown(source));
}

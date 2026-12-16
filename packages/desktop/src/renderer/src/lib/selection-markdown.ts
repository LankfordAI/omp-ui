/**
 * Serializes the user's currently highlighted DOM selection into Markdown,
 * covering only the selected range inside `[data-markdown-root]` subtrees.
 */

const CALLOUT_NAMES = new Set(["note", "tip", "important", "warning", "caution", "insight"]);

function nodeIntersectsRange(node: Node, range: Range): boolean {
  if (!range.intersectsNode(node)) return false;
  const doc = node.ownerDocument;
  if (!doc) return true;
  const nodeRange = doc.createRange();
  nodeRange.selectNode(node);
  const endsBeforeStart = range.compareBoundaryPoints(Range.START_TO_END, nodeRange) <= 0;
  const startsAfterEnd = range.compareBoundaryPoints(Range.END_TO_START, nodeRange) >= 0;
  return !endsBeforeStart && !startsAfterEnd;
}

function rangeContainedIn(range: Range, el: Element): boolean {
  return el.contains(range.startContainer) && el.contains(range.endContainer);
}

function shouldSkipElement(el: Element): boolean {
  if (el.hasAttribute("data-md-skip")) return true;
  if (el.hasAttribute("data-md-raw") || el.hasAttribute("data-md-math")) return false;
  if (el.getAttribute("aria-hidden") === "true") return true;
  const tag = el.tagName.toLowerCase();
  if (tag === "svg") return true;
  if (tag === "button" && !el.hasAttribute("data-md-href")) return true;
  return false;
}

function sliceTextNode(node: Text, range: Range): string {
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : node.data.length;
  return end > start ? node.data.slice(start, end) : "";
}

function maxBacktickRun(text: string): number {
  let max = 0;
  let cur = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 96) {
      cur++;
      if (cur > max) max = cur;
    } else {
      cur = 0;
    }
  }
  return max;
}

function formatInlineCode(text: string): string {
  if (text === "") return "";
  const ticks = "`".repeat(maxBacktickRun(text) + 1);
  const needsPad =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "");
  return needsPad ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
}

function formatFencedCode(code: string, lang: string): string {
  const fence = "`".repeat(Math.max(3, maxBacktickRun(code) + 1));
  const body = code.endsWith("\n") ? code.slice(0, -1) : code;
  return `${fence}${lang}\n${body}\n${fence}`;
}

function wrapEmphasis(text: string, marker: string): string {
  if (text.trim() === "") return text;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!m) return `${marker}${text}${marker}`;
  return `${m[1]}${marker}${m[2]}${marker}${m[3]}`;
}

function formatHref(href: string): string {
  if (/[\s<>]/.test(href) || hasUnbalancedParens(href)) {
    return `<${href}>`;
  }
  return href;
}

function hasUnbalancedParens(s: string): boolean {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) return true;
    }
  }
  return depth !== 0;
}

function escapeLinkLabel(label: string): string {
  return label.replace(/\]/g, "\\]");
}

/** Collects raw visible text of an element (respecting skip rules) without range slicing. */
function fullVisibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (shouldSkipElement(el)) return "";
  if (el.hasAttribute("data-md-raw")) return el.getAttribute("data-md-raw") ?? "";
  if (el.hasAttribute("data-md-math")) return el.getAttribute("data-md-math") ?? "";
  let out = "";
  for (let child = el.firstChild; child !== null; child = child.nextSibling) {
    out += fullVisibleText(child);
  }
  return out;
}

/** Collects selected raw text inside a subtree (no Markdown formatting). */
function selectedPlainText(node: Node, range: Range): string {
  if (!nodeIntersectsRange(node, range)) return "";
  if (node.nodeType === Node.TEXT_NODE) return sliceTextNode(node as Text, range);
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (shouldSkipElement(el)) return "";
  if (el.hasAttribute("data-md-raw")) return el.getAttribute("data-md-raw") ?? "";
  if (el.hasAttribute("data-md-math")) return el.getAttribute("data-md-math") ?? "";
  let out = "";
  for (let child = el.firstChild; child !== null; child = child.nextSibling) {
    out += selectedPlainText(child, range);
  }
  return out;
}

function isProperSubstringSelection(el: Element, range: Range): boolean {
  if (!rangeContainedIn(range, el)) return false;
  const full = fullVisibleText(el).trim();
  const sel = selectedPlainText(el, range).trim();
  return sel !== "" && sel.length < full.length;
}

function serializeInlineChildren(el: Element, range: Range): string {
  let out = "";
  for (let child = el.firstChild; child !== null; child = child.nextSibling) {
    out += serializeInlineNode(child, range);
  }
  return out;
}

function serializeInlineNode(node: Node, range: Range): string {
  if (!nodeIntersectsRange(node, range)) return "";
  if (node.nodeType === Node.TEXT_NODE) {
    return sliceTextNode(node as Text, range);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const el = node as Element;
  if (shouldSkipElement(el)) return "";

  if (el.hasAttribute("data-md-raw")) {
    return el.getAttribute("data-md-raw") ?? "";
  }

  if (el.hasAttribute("data-md-math")) {
    const tex = el.getAttribute("data-md-math") ?? "";
    if (el.hasAttribute("data-md-math-display")) {
      return `$$\n${tex}\n$$`;
    }
    return `$${tex}$`;
  }

  const tag = el.tagName.toLowerCase();

  if (el.hasAttribute("data-md-code") || tag === "code") {
    const text = selectedPlainText(el, range);
    return formatInlineCode(text);
  }

  if (tag === "strong" || tag === "b") {
    return wrapEmphasis(serializeInlineChildren(el, range), "**");
  }

  if (tag === "em" || tag === "i") {
    return wrapEmphasis(serializeInlineChildren(el, range), "*");
  }

  if (tag === "br") {
    return "\n";
  }

  if (el.hasAttribute("data-md-href")) {
    const label = serializeInlineChildren(el, range);
    if (label.trim() === "") return "";
    if (isProperSubstringSelection(el, range)) {
      return label;
    }
    const href = el.getAttribute("data-md-href") ?? "";
    if (el.hasAttribute("data-md-image")) {
      return `![${escapeLinkLabel(label)}](${formatHref(href)})`;
    }
    if (label === href) {
      return href;
    }
    return `[${escapeLinkLabel(label)}](${formatHref(href)})`;
  }

  return serializeInlineChildren(el, range);
}

function serializeCodeBlock(el: Element, range: Range): string {
  const lang = el.getAttribute("data-md-code-lang") ?? "";

  // Non-source visual containers (SVG, Mermaid diagram, HTML plan frame)
  const visual = el.querySelector("[data-md-code-source]");
  if (visual !== null && nodeIntersectsRange(visual, range)) {
    const source = visual.getAttribute("data-md-code-source") ?? "";
    return formatFencedCode(source, lang);
  }

  // DiffFenceBlock rendered rows
  const diffRows = el.querySelectorAll("[data-diff-kind]");
  if (diffRows.length > 0) {
    const lines: string[] = [];
    for (const row of diffRows) {
      if (!nodeIntersectsRange(row, range)) continue;
      const kind = row.getAttribute("data-diff-kind");
      const text = selectedPlainText(row, range);
      const prefix = kind === "add" ? "+" : kind === "del" ? "-" : kind === "ctx" ? " " : "";
      lines.push(`${prefix}${text}`);
    }
    if (lines.length === 0) return "";
    const code = lines.join("\n");
    if (
      lines.length === 1 &&
      rangeContainedIn(range, el) &&
      !code.includes("\n") &&
      isProperSubstringSelection(el, range)
    ) {
      return formatInlineCode(code);
    }
    return formatFencedCode(code, lang);
  }

  // Standard <pre> code block
  const pre = el.querySelector("pre");
  if (!pre || !nodeIntersectsRange(pre, range)) return "";
  const selected = selectedPlainText(pre, range);
  if (selected === "") return "";

  if (
    rangeContainedIn(range, el) &&
    !selected.includes("\n") &&
    selected.length < fullVisibleText(pre).length
  ) {
    return formatInlineCode(selected);
  }
  return formatFencedCode(selected, lang);
}

function escapeTableCell(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function alignDelimiter(align: string | null): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

function serializeTable(table: Element, range: Range): string {
  // Single-cell selection -> inline Markdown without table pipes
  const allCells = table.querySelectorAll("th, td");
  for (const cell of allCells) {
    if (rangeContainedIn(range, cell)) {
      return serializeInlineChildren(cell, range).trim();
    }
  }

  const headRows = Array.from(table.querySelectorAll("thead tr"));
  const bodyRows = Array.from(table.querySelectorAll("tbody tr"));

  const intersectedHead = headRows.filter((tr) => nodeIntersectsRange(tr, range));
  const intersectedBody = bodyRows.filter((tr) => nodeIntersectsRange(tr, range));

  if (intersectedHead.length === 0 && intersectedBody.length === 0) return "";

  let minCol = Infinity;
  let maxCol = -1;
  const allIntersectedRows = [...intersectedHead, ...intersectedBody];
  for (const tr of allIntersectedRows) {
    const cells = Array.from(tr.children).filter(
      (c) => c.tagName.toLowerCase() === "th" || c.tagName.toLowerCase() === "td",
    );
    cells.forEach((cell, idx) => {
      if (nodeIntersectsRange(cell, range)) {
        if (idx < minCol) minCol = idx;
        if (idx > maxCol) maxCol = idx;
      }
    });
  }

  if (maxCol < minCol) return "";

  const formatRow = (tr: Element): string => {
    const cells = Array.from(tr.children).filter(
      (c) => c.tagName.toLowerCase() === "th" || c.tagName.toLowerCase() === "td",
    );
    const cols: string[] = [];
    for (let c = minCol; c <= maxCol; c++) {
      const cell = cells[c];
      cols.push(cell && nodeIntersectsRange(cell, range) ? escapeTableCell(serializeInlineChildren(cell, range)) : "");
    }
    return `| ${cols.join(" | ")} |`;
  };

  const lines: string[] = [];
  if (intersectedHead.length > 0) {
    const headerTr = intersectedHead[0]!;
    lines.push(formatRow(headerTr));
    const ths = Array.from(headerTr.children).filter((c) => c.tagName.toLowerCase() === "th");
    const delims: string[] = [];
    for (let c = minCol; c <= maxCol; c++) {
      delims.push(alignDelimiter(ths[c]?.getAttribute("data-md-align") ?? null));
    }
    lines.push(`| ${delims.join(" | ")} |`);
  }

  for (const tr of intersectedBody) {
    lines.push(formatRow(tr));
  }

  return lines.join("\n");
}

function serializeList(ul: Element, range: Range, indent: string): string {
  const ordered = ul.getAttribute("data-md-list") === "ordered";
  const items = Array.from(ul.children).filter(
    (c) => c.tagName.toLowerCase() === "li" && nodeIntersectsRange(c, range),
  );
  if (items.length === 0) return "";

  // Single-item partial-inline guard
  if (items.length === 1 && indent === "") {
    const li = items[0]!;
    const contentDiv = Array.from(li.children).find(
      (c) => !c.hasAttribute("data-md-skip"),
    );
    if (contentDiv) {
      const firstBlock = contentDiv.firstElementChild;
      if (
        firstBlock &&
        firstBlock.tagName.toLowerCase() === "p" &&
        isProperSubstringSelection(firstBlock, range)
      ) {
        return serializeInlineChildren(firstBlock, range);
      }
    }
  }

  const renderedItems: string[] = [];
  let hasMultiBlockItem = false;

  for (let idx = 0; idx < items.length; idx++) {
    const li = items[idx]!;
    const itemIndex = li.getAttribute("data-md-item-index") ?? String(idx + 1);
    const marker = ordered ? `${itemIndex}. ` : "- ";
    const contIndent = indent + " ".repeat(marker.length);

    const contentDiv = Array.from(li.children).find((c) => !c.hasAttribute("data-md-skip"));
    if (!contentDiv) continue;

    const entries: Array<{ kind: "block"; text: string } | { kind: "list"; el: Element }> = [];
    for (let child = contentDiv.firstChild; child !== null; child = child.nextSibling) {
      if (!nodeIntersectsRange(child, range)) continue;
      if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element;
        if (shouldSkipElement(childEl)) continue;
        if (childEl.hasAttribute("data-md-list")) {
          entries.push({ kind: "list", el: childEl });
          continue;
        }
        // Nested list wrapper div (mt-1 space-y-2) containing child <ul data-md-list>
        const nestedLists = Array.from(childEl.children).filter(
          (c) => c.hasAttribute("data-md-list") && nodeIntersectsRange(c, range),
        );
        if (
          nestedLists.length > 0 &&
          childEl.tagName.toLowerCase() === "div" &&
          !childEl.hasAttribute("data-md-code-block") &&
          !childEl.hasAttribute("data-directive")
        ) {
          for (const nl of nestedLists) {
            entries.push({ kind: "list", el: nl });
          }
          continue;
        }
        const b = serializeBlockElement(childEl, range, contIndent);
        if (b !== "") entries.push({ kind: "block", text: b });
      } else if (child.nodeType === Node.TEXT_NODE) {
        const t = sliceTextNode(child as Text, range);
        if (t.trim() !== "") entries.push({ kind: "block", text: t });
      }
    }

    if (entries.length === 0) continue;

    // If this <li> has no intersected own content before its nested list(s),
    // do not emit its unselected marker; serialize the nested list(s) at `indent`.
    if (entries[0]!.kind === "list") {
      for (const entry of entries) {
        const s =
          entry.kind === "list"
            ? serializeList(entry.el, range, indent)
            : entry.text;
        if (s !== "") renderedItems.push(s);
      }
      continue;
    }

    const first = entries[0]!.text;
    const rest = entries.slice(1);
    const firstLines = first.split("\n");
    let itemStr = `${indent}${marker}${firstLines[0]}`;
    for (let l = 1; l < firstLines.length; l++) {
      itemStr += `\n${contIndent}${firstLines[l]}`;
    }

    for (const entry of rest) {
      if (entry.kind === "list") {
        const s = serializeList(entry.el, range, contIndent);
        if (s !== "") itemStr += `\n${s}`;
      } else {
        hasMultiBlockItem = true;
        const indented = entry.text
          .split("\n")
          .map((line) => (line === "" ? "" : `${contIndent}${line}`))
          .join("\n");
        itemStr += `\n\n${indented}`;
      }
    }

    renderedItems.push(itemStr);
  }

  return renderedItems.join(hasMultiBlockItem ? "\n\n" : "\n");
}

function serializeBlockquote(bq: Element, range: Range): string {
  // Single-substring inline rule inside a single quoted paragraph
  const ps = bq.querySelectorAll(":scope > p");
  if (ps.length === 1 && isProperSubstringSelection(ps[0]!, range)) {
    return serializeInlineChildren(ps[0]!, range);
  }

  const blocks = serializeContainerBlocks(bq, range, "");
  if (blocks.length === 0) return "";
  const joined = blocks.join("\n\n");
  return joined
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

function serializeDirective(el: Element, range: Range): string {
  const name = el.getAttribute("data-directive") ?? "";

  const titleEl = el.querySelector(":scope [data-md-directive-title]");
  const titleIntersected = titleEl !== null && nodeIntersectsRange(titleEl, range);
  const titleText = titleIntersected ? serializeInlineChildren(titleEl, range).trim() : "";

  if (name === "steps") {
    const ol = el.querySelector(":scope > ol");
    if (ol && nodeIntersectsRange(ol, range)) {
      const lis = Array.from(ol.children).filter(
        (c) => c.tagName.toLowerCase() === "li" && nodeIntersectsRange(c, range),
      );
      const stepLines: string[] = [];
      lis.forEach((li, i) => {
        const blocks = serializeContainerBlocks(li, range, "");
        if (blocks.length === 0) return;
        const joined = blocks.join("\n\n");
        const lines = joined.split("\n");
        const prefix = `${i + 1}. `;
        const pad = " ".repeat(prefix.length);
        stepLines.push(
          lines.map((l, liIdx) => (liIdx === 0 ? `${prefix}${l}` : `${pad}${l}`)).join("\n"),
        );
      });
      const body = stepLines.join("\n");
      if (!titleIntersected) return body;
      return titleText ? `:::steps ${titleText}\n${body}\n:::` : `:::steps\n${body}\n:::`;
    }
  }

  if (name === "tree") {
    const rows = Array.from(el.children).filter(
      (c) => !c.hasAttribute("data-md-directive-title") && nodeIntersectsRange(c, range),
    );
    const lines: string[] = [];
    for (const row of rows) {
      const text = serializeInlineChildren(row, range).trim();
      if (text !== "") lines.push(`- ${text}`);
    }
    const body = lines.join("\n");
    if (!titleIntersected) return body;
    return titleText ? `:::tree ${titleText}\n${body}\n:::` : `:::tree\n${body}\n:::`;
  }

  // Generic directive body collection (skipping only the title element, not
  // ancestor wrappers like <Disclosure> that also hold body blocks)
  const bodyBlocks: string[] = [];
  const collectBody = (container: Element): void => {
    for (let child = container.firstChild; child !== null; child = child.nextSibling) {
      if (!nodeIntersectsRange(child, range)) continue;
      if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element;
        if (shouldSkipElement(childEl)) continue;
        if (titleEl && childEl === titleEl) continue;
        if (titleEl && childEl.contains(titleEl)) {
          collectBody(childEl);
          continue;
        }
        const serialized = serializeBlockElement(childEl, range, "");
        if (serialized.trim() !== "") {
          bodyBlocks.push(serialized);
        }
      } else if (child.nodeType === Node.TEXT_NODE) {
        const text = sliceTextNode(child as Text, range);
        if (text.trim() !== "") {
          bodyBlocks.push(text);
        }
      }
    }
  };
  collectBody(el);

  const body = bodyBlocks.join("\n\n");
  if (!titleIntersected && body !== "") {
    return body;
  }

  if (CALLOUT_NAMES.has(name) || name === "details" || name !== "") {
    const header = titleText ? `:::${name} ${titleText}` : `:::${name}`;
    if (body === "") return titleText;
    return `${header}\n${body}\n:::`;
  }

  return body;
}

function serializeBlockElement(el: Element, range: Range, indent: string): string {
  if (shouldSkipElement(el)) return "";

  if (el.hasAttribute("data-md-math") && el.hasAttribute("data-md-math-display")) {
    const tex = el.getAttribute("data-md-math") ?? "";
    return `$$\n${tex}\n$$`;
  }

  if (el.hasAttribute("data-md-code-block")) {
    return serializeCodeBlock(el, range);
  }

  if (el.hasAttribute("data-directive")) {
    return serializeDirective(el, range);
  }

  if (el.hasAttribute("data-md-list")) {
    return serializeList(el, range, indent);
  }

  const tag = el.tagName.toLowerCase();

  if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") {
    const content = serializeInlineChildren(el, range).trimEnd();
    if (content.trim() === "") return "";
    if (isProperSubstringSelection(el, range)) {
      return content;
    }
    const level = Number(tag[1]);
    return `${"#".repeat(level)} ${content}`;
  }

  if (tag === "p") {
    return serializeInlineChildren(el, range);
  }

  if (tag === "blockquote") {
    return serializeBlockquote(el, range);
  }

  if (tag === "table") {
    return serializeTable(el, range);
  }

  if (tag === "hr") {
    return "---";
  }

  // Wrapper divs (e.g. table overflow wrapper, math scroll wrapper, directive inner divs)
  const inner = serializeContainerBlocks(el, range, indent);
  if (inner.length > 0) {
    return inner.join("\n\n");
  }

  // Fallback for inline-only container
  return serializeInlineChildren(el, range);
}

function serializeContainerBlocks(container: Element, range: Range, indent: string): string[] {
  const blocks: string[] = [];
  for (let child = container.firstChild; child !== null; child = child.nextSibling) {
    if (!nodeIntersectsRange(child, range)) continue;
    if (child.nodeType === Node.ELEMENT_NODE) {
      const childEl = child as Element;
      if (shouldSkipElement(childEl)) continue;
      const serialized = serializeBlockElement(childEl, range, indent);
      if (serialized.trim() !== "") {
        blocks.push(serialized);
      }
    } else if (child.nodeType === Node.TEXT_NODE) {
      const text = sliceTextNode(child as Text, range);
      if (text.trim() !== "") {
        blocks.push(text);
      }
    }
  }
  return blocks;
}

function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, "").replace(/(?:\n[ \t]*)+$/, "");
}

function collectIntersectedRoots(range: Range): Element[] {
  const ancestor = range.commonAncestorContainer;
  const ancestorEl =
    ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
  if (!ancestorEl) return [];

  const enclosing = ancestorEl.closest("[data-markdown-root]");
  if (enclosing) return [enclosing];

  const candidates = Array.from(ancestorEl.querySelectorAll("[data-markdown-root]"));
  const roots: Element[] = [];
  for (const el of candidates) {
    if (!nodeIntersectsRange(el, range)) continue;
    // Skip nested roots if an outer root is already collected
    if (roots.some((r) => r.contains(el))) continue;
    roots.push(el);
  }
  return roots;
}

/** Lower-level entrypoint for unit tests and single-range callers. */
export function markdownForRange(range: Range): string | null {
  if (range.collapsed) return null;
  const roots = collectIntersectedRoots(range);
  if (roots.length === 0) return null;

  const parts: string[] = [];
  for (const root of roots) {
    const blocks = serializeContainerBlocks(root, range, "");
    const joined = trimBlankLines(blocks.join("\n\n"));
    if (joined.trim() !== "") {
      parts.push(joined);
    }
  }

  if (parts.length === 0) return null;
  const result = trimBlankLines(parts.join("\n\n"));
  return result.trim() === "" ? null : result;
}

/**
 * Serializes the user's currently highlighted DOM selection into Markdown,
 * covering only the selected range inside `[data-markdown-root]` subtrees.
 *
 * Returns `null` when the selection is collapsed, does not intersect any
 * `[data-markdown-root]` element, or yields no selectable Markdown content.
 */
export function markdownForSelection(sel: Selection | null): string | null {
  if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return null;
  return markdownForRange(sel.getRangeAt(0));
}

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Markdown, ObsidianNoteLinkContext } from "../components/Markdown";
import { MarkdownFileLinkContext } from "../components/MarkdownFileLinkContext";
import { MarkdownCitationContext } from "../components/MarkdownCitationContext";
import { collectSessionFiles } from "./file-links";
import { buildSessionCitationIndex } from "./citations";
import { markdownForRange, markdownForSelection } from "./selection-markdown";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ el: HTMLDivElement; root: Root }> = [];

function renderNode(node: ReactNode): { container: HTMLDivElement; root: Root } {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(node);
  });
  mounted.push({ el, root });
  return { container: el, root };
}

afterEach(() => {
  while (mounted.length > 0) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.el.remove();
  }
});

function findTextNode(root: Node, substring: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if ((node as Text).data.includes(substring)) {
      return node as Text;
    }
  }
  throw new Error(
    `Text node containing ${JSON.stringify(substring)} not found in:\n${(root as Element).innerHTML ?? root.textContent}`,
  );
}

function rangeBetween(
  root: Node,
  startText: string,
  endText: string,
  opts?: { startOffset?: number; endOffset?: number },
): Range {
  const startNode = findTextNode(root, startText);
  const endNode = findTextNode(root, endText);
  const range = document.createRange();
  const sOff = opts?.startOffset ?? startNode.data.indexOf(startText);
  const eOff = opts?.endOffset ?? endNode.data.indexOf(endText) + endText.length;
  range.setStart(startNode, sOff);
  range.setEnd(endNode, eOff);
  return range;
}

function selectAllIn(el: Element): Range {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range;
}

describe("selection-markdown", () => {
  it("returns null for collapsed or empty selections", () => {
    const { container } = renderNode(<Markdown text="Hello world" />);
    const text = findTextNode(container, "Hello");
    const collapsed = document.createRange();
    collapsed.setStart(text, 2);
    collapsed.setEnd(text, 2);
    expect(markdownForRange(collapsed)).toBeNull();
    expect(markdownForSelection(null)).toBeNull();
  });

  it("returns null for selections outside [data-markdown-root]", () => {
    const { container } = renderNode(
      <div>
        <pre>plain tool output</pre>
        <Markdown text="Markdown prose" />
      </div>,
    );
    const range = rangeBetween(container, "plain tool", "output");
    expect(markdownForRange(range)).toBeNull();
  });

  it("serializes partial paragraph with bold, italic, inline code, backticks, and file links", () => {
    const md =
      "Prefix text. Check **bold** and *italic* and `desired_count` plus ``a `b` c`` in `projects/lds/ecs_service/service.tf`. Suffix text.";
    const sessionFiles = collectSessionFiles([], "/repo");
    const { container } = renderNode(
      <MarkdownFileLinkContext.Provider
        value={{
          projectCwd: "/repo",
          sessionFiles,
          existingFiles: new Set(["projects/lds/ecs_service/service.tf"]),
          openFile: vi.fn(),
        }}
      >
        <Markdown text={md} />
      </MarkdownFileLinkContext.Provider>,
    );
    const range = rangeBetween(container, "Check ", "service.tf");
    expect(markdownForRange(range)).toBe(
      "Check **bold** and *italic* and `desired_count` plus ``a `b` c`` in `projects/lds/ecs_service/service.tf`",
    );
  });

  it("serializes heading + ordered list with nested bullet list ending mid-item", () => {
    const md = [
      "Above paragraph that should be excluded.",
      "",
      "### Findings (non-blocking)",
      "",
      "1. `desired_count` drift risk — `projects/lds/ecs_service/service.tf`",
      "   - Live target has `MinCapacity: 2`.",
      "   - **Suggestion:** Add `desired_count` to ignore_changes.",
      "2. Minor module hygiene",
      "   - `projects/lds/ecs_cluster/iam.tf`: `data.aws_caller_identity.current` + extra tail",
      "",
      "Trailing paragraph that should be excluded.",
    ].join("\n");

    const sessionFiles = collectSessionFiles([], "/repo");
    const { container } = renderNode(
      <MarkdownFileLinkContext.Provider
        value={{
          projectCwd: "/repo",
          sessionFiles,
          existingFiles: new Set([
            "projects/lds/ecs_service/service.tf",
            "projects/lds/ecs_cluster/iam.tf",
          ]),
          openFile: vi.fn(),
        }}
      >
        <Markdown text={md} />
      </MarkdownFileLinkContext.Provider>,
    );

    const range = rangeBetween(container, "Findings (non-blocking)", " +");
    expect(markdownForRange(range)).toBe(
      [
        "### Findings (non-blocking)",
        "",
        "1. `desired_count` drift risk — `projects/lds/ecs_service/service.tf`",
        "   - Live target has `MinCapacity: 2`.",
        "   - **Suggestion:** Add `desired_count` to ignore_changes.",
        "2. Minor module hygiene",
        "   - `projects/lds/ecs_cluster/iam.tf`: `data.aws_caller_identity.current` +",
      ].join("\n"),
    );
  });

  it("preserves starting index when selection begins at item 2 of an ordered list", () => {
    const md = "1. First item\n2. Second item\n3. Third item";
    const { container } = renderNode(<Markdown text={md} />);
    const range = rangeBetween(container, "Second item", "Third item");
    expect(markdownForRange(range)).toBe("2. Second item\n3. Third item");
  });

  it("omits heading or list prefix when selecting a single word inside one heading or item", () => {
    const md = "## Important Heading\n\n1. `desired_count` drift risk under scaling";
    const { container } = renderNode(<Markdown text={md} />);

    const headingRange = rangeBetween(container, "Important", "Important");
    expect(markdownForRange(headingRange)).toBe("Important");

    const itemRange = rangeBetween(container, "drift", "risk");
    expect(markdownForRange(itemRange)).toBe("drift risk");
  });

  it("serializes external links, bare autolinks, image links, Obsidian links, and routine links without chrome", () => {
    const md = [
      "See [Docs](https://example.com/docs) and https://example.com/bare.",
      "",
      "Image: ![Diagram](https://example.com/pic.png)",
      "",
      "Vault: [My Note](obsidian://open?vault=Obsidian&file=Notes%2FMy%20Note)",
      "",
      "Routine: [Daily](omp-ui://routine/daily-1)",
    ].join("\n");

    const { container } = renderNode(
      <ObsidianNoteLinkContext.Provider
        value={(_target, children) => (
          <span>
            <a role="link">{children}</a>
            <span data-md-skip="">Link copied</span>
          </span>
        )}
      >
        <Markdown text={md} />
      </ObsidianNoteLinkContext.Provider>,
    );

    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe(
      [
        "See [Docs](https://example.com/docs) and https://example.com/bare.",
        "",
        "Image: ![Diagram](https://example.com/pic.png)",
        "",
        "Vault: [My Note](obsidian://open?vault=Obsidian&file=Notes%2FMy%20Note)",
        "",
        "Routine: [Daily](omp-ui://routine/daily-1)",
      ].join("\n"),
    );
  });

  it("serializes inline and display math from data-md-math without doubled KaTeX text", () => {
    const md = "Inline $x^2 + 1$ here.\n\n$$\n\\sum_{i=1}^n i\n$$";
    const { container } = renderNode(<Markdown text={md} />);
    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe(
      "Inline $x^2 + 1$ here.\n\n$$\n\\sum_{i=1}^n i\n$$",
    );
  });

  it("serializes fenced code blocks (full, multi-line, single-line partial, internal backticks) without header chrome", () => {
    const md = "```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```";
    const { container } = renderNode(<Markdown text={md} />);

    // Full block
    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe(
      "```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```",
    );

    // Multi-line slice
    const multi = rangeBetween(container, "const a = 1;", "const b = 2;");
    expect(markdownForRange(multi)).toBe("```ts\nconst a = 1;\nconst b = 2;\n```");

    // Single-line partial slice -> inline code
    const single = rangeBetween(container, "const a", "const a");
    expect(markdownForRange(single)).toBe("`const a`");
  });

  it("uses a longer fence when code contains triple backticks", () => {
    const md = "````md\n```js\n1 + 1\n```\n````";
    const { container } = renderNode(<Markdown text={md} />);
    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe("````md\n```js\n1 + 1\n```\n````");
  });

  it("reconstructs diff fence prefixes without line numbers or header chrome", () => {
    const md = "```diff\n@@ -1,2 +1,2 @@\n-old line\n+new line\n ctx line\n```";
    const { container } = renderNode(<Markdown text={md} />);
    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe(
      "```diff\n@@ -1,2 +1,2 @@\n-old line\n+new line\n ctx line\n```",
    );
  });

  it("serializes GFM tables (full with alignments, body-only, single-cell inline)", () => {
    const md = [
      "| Name | Count | Notes |",
      "| :--- | :---: | ---: |",
      "| alpha | 10 | a \\| b |",
      "| beta | 20 | ok |",
    ].join("\n");
    const { container } = renderNode(<Markdown text={md} />);
    const root = container.querySelector("[data-markdown-root]")!;

    expect(markdownForRange(selectAllIn(root))).toBe(
      [
        "| Name | Count | Notes |",
        "| :--- | :---: | ---: |",
        "| alpha | 10 | a \\| b |",
        "| beta | 20 | ok |",
      ].join("\n"),
    );

    // Body-only selection
    const bodyRange = rangeBetween(container, "alpha", "ok");
    expect(markdownForRange(bodyRange)).toBe(
      "| alpha | 10 | a \\| b |\n| beta | 20 | ok |",
    );

    // Single-cell selection
    const cellRange = rangeBetween(container, "alpha", "alpha");
    expect(markdownForRange(cellRange)).toBe("alpha");
  });

  it("serializes blockquotes, hr, [INFERENCE], CitationChip, and directives", () => {
    const citations = buildSessionCitationIndex([
      {
        kind: "user",
        id: "u1",
        text: "See attached",
        images: [{ data: "aW1nMQ==", mimeType: "image/png" }],
        citations: [{ kind: "IMG", ref: 1, imageIndex: 1, path: "/tmp/screenshot.png" }],
      },
    ]);
    const md = [
      "> Quoted **line**",
      "",
      "---",
      "",
      "Claim [INFERENCE] see $$IMG1$$.",
      "",
      ":::note Heads up",
      "Check the config.",
      ":::",
    ].join("\n");

    const { container } = renderNode(
      <MarkdownCitationContext.Provider value={citations}>
        <Markdown text={md} />
      </MarkdownCitationContext.Provider>,
    );
    const root = container.querySelector("[data-markdown-root]")!;
    expect(markdownForRange(selectAllIn(root))).toBe(
      [
        "> Quoted **line**",
        "",
        "---",
        "",
        "Claim [INFERENCE] see $$IMG1$$.",
        "",
        ":::note Heads up",
        "Check the config.",
        ":::",
      ].join("\n"),
    );
  });

  it("joins selections spanning two sibling [data-markdown-root] blocks with a blank line", () => {
    const { container } = renderNode(
      <div>
        <Markdown text="First **narration** block." />
        <Markdown text="Second `reply` block." />
      </div>,
    );
    const range = rangeBetween(container, "narration", "reply");
    expect(markdownForRange(range)).toBe("**narration** block.\n\nSecond `reply`");
  });

  it("serializes a substring inside a nested bullet without emitting the parent ordered marker", () => {
    const md = [
      "1. Outer item",
      "   - Live target has `MinCapacity: 2`.",
      "   - Another nested bullet.",
      "2. Second item",
    ].join("\n");
    const { container } = renderNode(<Markdown text={md} />);

    const inlineRange = rangeBetween(container, "MinCapacity: 2", "MinCapacity: 2");
    expect(markdownForRange(inlineRange)).toBe("`MinCapacity: 2`");

    const crossRange = rangeBetween(container, "Live target", "Second item");
    expect(markdownForRange(crossRange)).toBe(
      [
        "- Live target has `MinCapacity: 2`.",
        "- Another nested bullet.",
        "2. Second item",
      ].join("\n"),
    );
  });

  it("serializes <details open> directive for both full and body-only selections", () => {
    const md = "<details open><summary>More info</summary>\n\nHidden **body** text.\n</details>";
    const { container } = renderNode(<Markdown text={md} />);
    const root = container.querySelector("[data-markdown-root]")!;

    expect(markdownForRange(selectAllIn(root))).toBe(
      ":::details More info\nHidden **body** text.\n:::",
    );

    const bodyRange = rangeBetween(container, "Hidden ", "text.");
    expect(markdownForRange(bodyRange)).toBe("Hidden **body** text.");
  });
});

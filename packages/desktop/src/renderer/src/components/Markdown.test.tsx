// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { DiagramRenderer } from "../lib/plan-diagrams";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { linkify, Markdown, ObsidianNoteLinkContext } from "./Markdown";
import { MarkdownFileLinkContext } from "./MarkdownFileLinkContext";
import { MarkdownCitationContext } from "./MarkdownCitationContext";
import { buildSessionCitationIndex } from "../lib/citations";
import { collectSessionFiles, type LinkCandidate } from "../lib/file-links";
import { TabMachineContext } from "./MarkdownMachineContext";
import { RoutineFocusContext } from "./MarkdownRoutineContext";
import { TabPaintingContext } from "./TabPaintingContext";
import { obsidianReplyLink, type ObsidianNoteTarget } from "@omp-ui/core/vault-shared";
import { DEFAULT_THEME_ID, resolveTheme } from "../lib/themes";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function render(text: string, trailing?: ReactNode): { el: HTMLDivElement; root: Root } {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(<Markdown text={text} trailing={trailing} />);
  });
  return { el, root };
}

describe("Markdown lists", () => {
  it("renders a flat bullet list", () => {
    const { el, root } = render("- a\n- b");
    expect(el.textContent).toContain("a");
    expect(el.textContent).toContain("b");
    expect(el.querySelectorAll("li")).toHaveLength(2);
    act(() => root.unmount());
  });

  it("renders a nested list inside its parent item", () => {
    const { el, root } = render("- outer\n  - inner one\n  - inner two\n- tail");
    const items = el.querySelectorAll("li");
    expect(items).toHaveLength(4);
    expect(el.textContent).toContain("inner one");
    // The nested list lives inside the first top-level item, not as a sibling.
    const nested = items[0]!.querySelector("ul");
    expect(nested).not.toBeNull();
    expect(nested!.querySelectorAll("li")).toHaveLength(2);
    act(() => root.unmount());
  });

  it("keeps ordered markers on nested ordered lists", () => {
    const { el, root } = render("1. one\n   1. sub\n2. two");
    const nested = el.querySelectorAll("li")[0]!.querySelector("ul");
    expect(nested).not.toBeNull();
    expect(nested!.textContent).toContain("1.");
    act(() => root.unmount());
  });

  it("numbers ordered items continuously across a nested bullet section (issue #8)", () => {
    const { el, root } = render("1. First\n   - nested a\n   - nested b\n2. Second\n3. Third");
    const rootList = el.querySelector("ul");
    expect(rootList).not.toBeNull();
    const topItems = Array.from(rootList!.children);
    expect(topItems).toHaveLength(3);
    // The split-block bug restarted numbering after the nested run.
    const markers = topItems.map((li) => li.firstElementChild?.textContent);
    expect(markers).toEqual(["1.", "2.", "3."]);
    // The bullets nest inside First's item, not a separate block.
    const nested = topItems[0]!.querySelector("ul");
    expect(nested).not.toBeNull();
    expect(nested!.querySelectorAll(":scope > li")).toHaveLength(2);
    act(() => root.unmount());
  });

  it("rides the streaming caret on the deepest last node of a nested list", () => {
    // The last top-level item has a child list: the caret recurses into the
    // child's last item rather than sitting after the parent's text.
    const { el, root } = render(
      "1. First\n2. Second\n   - sub",
      <span data-testid="caret" />,
    );
    const caret = el.querySelector('[data-testid="caret"]');
    expect(caret).not.toBeNull();
    const topItems = el.querySelector("ul")!.children;
    const nested = topItems[1]!.querySelector("ul");
    expect(nested).not.toBeNull();
    expect(nested!.contains(caret)).toBe(true);
    act(() => root.unmount());

    // The last top-level item is a leaf: the caret sits after its text, and
    // never leaks into an earlier item's nested list.
    const leaf = render("1. First\n   - sub\n2. Second", <span data-testid="caret" />);
    const leafCaret = leaf.el.querySelector('[data-testid="caret"]');
    expect(leafCaret).not.toBeNull();
    const leafTop = leaf.el.querySelector("ul")!.children;
    expect(leafTop[1]!.contains(leafCaret)).toBe(true);
    expect(leafTop[0]!.querySelector("ul")!.contains(leafCaret)).toBe(false);
    act(() => leaf.root.unmount());
  });
});

// Issue #361: the transcript mermaid branch runs the real diagram hook
// against a stubbed leaf renderer — the same injection seam the plan tests use
// (issue #329) so nothing pays the real dynamic-import cost here. Real-engine
// coverage lives in lib/diagram.smoke.test.ts.
const mermaidRenders = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("../lib/plan-diagrams", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/plan-diagrams")>();
  const render: DiagramRenderer = async (id, source) => {
    mermaidRenders.calls.push(`${id}\u0000${source}`);
    // A source of "fail" models a mermaid parse rejection.
    if (source === "fail") throw new Error("Parse error on line 1");
    return `<svg data-diagram="${id}" viewBox="0 0 10 10"></svg>`;
  };
  return { ...original, renderMermaid: render };
});

/** Unique source per case: diagram.ts caches rendered SVG module-wide, so
 *  reused sources would skip the stub renderer and defeat call counting. */
let srcSeq = 0;
const uniq = (body: string) => `${body} // u${srcSeq++}`;
const callsFor = (source: string) =>
  mermaidRenders.calls.filter((c) => c.split("\u0000")[1] === source).length;

describe("Markdown mermaid blocks (issue #361)", () => {
  it("renders a settled mermaid fence to the diagram", async () => {
    const src = uniq("flowchart TD; A-->B");
    const { el, root } = render("```mermaid\n" + src + "\n```");
    await act(async () => {});
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();
    const pre = el.querySelector("pre");
    expect(pre).toBeNull();
    expect(el.textContent).not.toContain(src);
    act(() => root.unmount());
  });

  it("streams as a code block without calling mermaid", async () => {
    const src = uniq("flowchart TD; A-->B");
    const { el, root } = render("```mermaid\n" + src, <span data-testid="caret" />);
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain(src);
    expect(el.querySelector('[data-testid="caret"]')).not.toBeNull();
    expect(callsFor(src)).toBe(0);
    act(() => root.unmount());
  });

  it("failed render shows the source plus a copper failure strip, no toggle", async () => {
    // The failing stub is keyed on the exact source "fail", so this fence's
    // body must be exactly that (no uniq suffix).
    const { el, root } = render("```mermaid\nfail\n```");
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("fail");
    // Issue #878: the silent fallback is gone — the parser's own message rides
    // the strip and the full detail sits in the title.
    const strip = Array.from(el.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("Diagram failed to render"),
    );
    expect(strip).toBeDefined();
    expect(strip!.textContent).toContain("Parse error on line 1");
    expect(strip!.getAttribute("title")).toContain("Parse error on line 1");
    const buttons = Array.from(el.querySelectorAll("button"));
    // Only CopyButton chrome; no source/diagram toggle.
    expect(buttons.some((b) => b.textContent === "Source" || b.textContent === "Diagram")).toBe(
      false,
    );
    expect(buttons.length).toBeGreaterThan(0);
    act(() => root.unmount());
  });

  it("toggles between diagram and source", async () => {
    const src = uniq("flowchart TD; A-->B");
    const { el, root } = render("```mermaid\n" + src + "\n```");
    await act(async () => {});
    const toggle = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent === "Source",
    );
    expect(toggle).toBeDefined();
    await act(async () => {
      toggle!.click();
    });
    expect(el.querySelector(".md-diagram")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain(src);
    const back = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Diagram");
    expect(back).toBeDefined();
    await act(async () => {
      back!.click();
    });
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();
    act(() => root.unmount());
  });

  it("renders once per source across messages, twice across distinct sources", async () => {
    const srcA = uniq("flowchart LR; A-->B");
    const one = render("```mermaid\n" + srcA + "\n```");
    await act(async () => {});
    const two = render("```mermaid\n" + srcA + "\n```");
    await act(async () => {});
    // Cache dedupe: the identical second source never re-enters the renderer.
    expect(callsFor(srcA)).toBe(1);
    const srcB = uniq("flowchart LR; A-->B");
    const three = render("```mermaid\n" + srcB + "\n```");
    await act(async () => {});
    expect(callsFor(srcA)).toBe(1);
    expect(callsFor(srcB)).toBe(1);
    act(() => one.root.unmount());
    act(() => two.root.unmount());
    act(() => three.root.unmount());
  });

  it("leaves non-mermaid fences untouched", async () => {
    const { el, root } = render("```ts\nconst x = 1\n```");
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("const x = 1");
    act(() => root.unmount());
  });

  it("defers mermaid rendering while tab is not painting and keeps SVG across hide/show (issue #1568)", async () => {
    const src = uniq("flowchart LR; Hidden-->Shown");
    const md = "```mermaid\n" + src + "\n```";
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);

    act(() => {
      root.render(
        <TabPaintingContext.Provider value={false}>
          <Markdown text={md} />
        </TabPaintingContext.Provider>,
      );
    });
    await act(async () => {});
    expect(callsFor(src)).toBe(0);
    expect(el.querySelector(".md-diagram")).toBeNull();

    act(() => {
      root.render(
        <TabPaintingContext.Provider value={true}>
          <Markdown text={md} />
        </TabPaintingContext.Provider>,
      );
    });
    await act(async () => {});
    expect(callsFor(src)).toBe(1);
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();

    // Hiding the tab keeps the rendered SVG mounted without flashing back to source.
    act(() => {
      root.render(
        <TabPaintingContext.Provider value={false}>
          <Markdown text={md} />
        </TabPaintingContext.Provider>,
      );
    });
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();

    // Showing the tab again keeps the SVG without re-invoking renderMermaid.
    act(() => {
      root.render(
        <TabPaintingContext.Provider value={true}>
          <Markdown text={md} />
        </TabPaintingContext.Provider>,
      );
    });
    await act(async () => {});
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();
    expect(callsFor(src)).toBe(1);

    act(() => root.unmount());
    el.remove();
  });
});

// Issue #878: the plan prompt's `<pre class="mermaid">` idiom arriving in
// transcript prose. The parser classifies it as a lang-mermaid code block, so
// this exercises the same stubbed renderer seam as the fence cases above.
describe("Markdown raw pre.mermaid blocks (issue #878)", () => {
  it("renders a settled raw pre block to the diagram with the tags gone", async () => {
    const body = uniq("flowchart TD; A-->B // e&lt;");
    const decoded = body.replace("&lt;", "<");
    const { el, root } = render('<pre class="mermaid">\n' + body + "\n</pre>");
    await act(async () => {});
    expect(el.querySelector(".md-diagram svg")).not.toBeNull();
    // The stub received the entity-decoded source, not the raw bytes.
    expect(callsFor(decoded)).toBe(1);
    // No raw tag survives anywhere in the DOM text.
    expect(el.textContent).not.toContain("<pre");
    expect(el.querySelector("pre")).toBeNull();
    act(() => root.unmount());
  });

  it("failed pre render falls back to source plus the failure strip", async () => {
    const { el, root } = render('<pre class="mermaid">\nfail\n</pre>');
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    // No silent fallback: the source stays and the reason rides above it.
    expect(el.querySelector("pre")?.textContent).toContain("fail");
    const strip = Array.from(el.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("Diagram failed to render"),
    );
    expect(strip).toBeDefined();
    expect(strip!.textContent).toContain("Parse error on line 1");
    act(() => root.unmount());
  });

  it("streams a pre block as literal text without calling mermaid", async () => {
    const src = uniq("flowchart TD; A-->B");
    const { el, root } = render(
      '<pre class="mermaid">\n' + src,
      <span data-testid="caret" />,
    );
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    // The raw tag itself is visible text until the closer lands — no flash.
    expect(el.textContent).toContain('<pre class="mermaid">');
    expect(el.querySelector('[data-testid="caret"]')).not.toBeNull();
    expect(callsFor(src)).toBe(0);
    act(() => root.unmount());
  });

  it("leaves a bare pre without the mermaid class as literal text", async () => {
    const src = uniq("graph TD; A-->B");
    const { el, root } = render("<pre>\n" + src + "\n</pre>");
    await act(async () => {});
    expect(el.querySelector(".md-diagram")).toBeNull();
    expect(el.textContent).toContain("<pre>");
    expect(callsFor(src)).toBe(0);
    act(() => root.unmount());
  });
});

// Issue #780: settled `svg` fences render as img data URIs — image mode is
// the sanitizer, so the branch is pure DOMParser/XMLSerializer work with no
// engine to stub; jsdom implements both.
describe("Markdown svg blocks (issue #780)", () => {
  it("renders a settled svg fence as an image, never markup", () => {
    const { el, root } = render(
      '```svg\n<svg viewBox="0 0 10 10"><rect fill="none"/></svg>\n```',
    );
    const imgs = el.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.getAttribute("src")?.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(
      true,
    );
    // The claim itself: agent SVG text never becomes markup in this DOM.
    expect(el.querySelector("svg")).toBeNull();
    expect(el.querySelector("pre")).toBeNull();
    act(() => root.unmount());
  });

  it("rewrites currentColor to the active theme ink", () => {
    const { el, root } = render(
      '```svg\n<svg viewBox="0 0 10 10"><style>.a { fill: CurrentColor }</style>' +
        '<rect fill="currentColor" class="a"/></svg>\n```',
    );
    const img = el.querySelector("img");
    expect(img).not.toBeNull();
    const ink = resolveTheme(DEFAULT_THEME_ID).tokens["--color-ink"];
    const source = decodeURIComponent(img!.getAttribute("src")!.split(",")[1]!);
    expect(source).toContain(ink);
    expect(/currentcolor/i.test(source)).toBe(false);
    act(() => root.unmount());
  });

  it("streams as a code block with no img and no toggle", () => {
    const { el, root } = render(
      '```svg\n<svg viewBox="0 0 10 10"><rect fill="none"/></svg>',
      <span data-testid="caret" />,
    );
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("rect");
    expect(el.querySelector('[data-testid="caret"]')).not.toBeNull();
    const buttons = Array.from(el.querySelectorAll("button"));
    expect(buttons.some((b) => b.textContent === "Source" || b.textContent === "Image")).toBe(
      false,
    );
    act(() => root.unmount());
  });

  it("malformed svg falls back to code with no toggle", () => {
    const { el, root } = render("```svg\n<svg><rect></svg>\n```");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("rect");
    const buttons = Array.from(el.querySelectorAll("button"));
    expect(buttons.some((b) => b.textContent === "Source" || b.textContent === "Image")).toBe(
      false,
    );
    expect(buttons.length).toBeGreaterThan(0);
    act(() => root.unmount());
  });

  it("non-svg root falls back to code with no toggle", () => {
    const { el, root } = render("```svg\nnot markup at all\n```");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("not markup at all");
    const buttons = Array.from(el.querySelectorAll("button"));
    expect(buttons.some((b) => b.textContent === "Source" || b.textContent === "Image")).toBe(
      false,
    );
    act(() => root.unmount());
  });

  it("toggles between image and source", () => {
    const { el, root } = render(
      '```svg\n<svg viewBox="0 0 10 10"><rect fill="none"/></svg>\n```',
    );
    const toSource = Array.from(el.querySelectorAll("button")).find(
      (b) => b.textContent === "Source",
    );
    expect(toSource).toBeDefined();
    act(() => {
      toSource!.click();
    });
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("pre")?.textContent).toContain("rect");
    const back = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Image");
    expect(back).toBeDefined();
    act(() => {
      back!.click();
    });
    expect(el.querySelector("img")).not.toBeNull();
    act(() => root.unmount());
  });
});

describe("Markdown nested spans and item blocks (issues #40, #41)", () => {
  it("renders inline code inside strong without literal backticks", () => {
    const { el, root } = render("**After each `rs.add()`**");
    expect(el.querySelector("strong code")?.textContent).toBe("rs.add()");
    expect(el.textContent).not.toContain("`");
    act(() => root.unmount());
  });

  it("renders a fenced code block nested inside a list item", () => {
    // The issue-41 repro: the fence markers must not appear as literal text,
    // and the body must land in a <pre> under the "Exact member configuration"
    // item — not flattened into a paragraph.
    const { el, root } = render(
      [
        "5. **After each `rs.add()`**",
        "   - Wait for SECONDARY.",
        "   - `health: 1`.",
        "   - Exact member configuration:",
        "     ```javascript",
        "     hidden: true",
        "     priority: 0",
        "     votes: 0",
        "     ```",
      ].join("\n"),
    );
    const items = Array.from(el.querySelectorAll("li"));
    const exact = items.find((li) => li.textContent?.includes("Exact member configuration"));
    expect(exact).toBeDefined();
    const pre = exact!.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre!.textContent).toContain("hidden: true");
    expect(pre!.textContent).toContain("priority: 0");
    expect(pre!.textContent).toContain("votes: 0");
    expect(el.textContent).not.toContain("```");
    act(() => root.unmount());
  });
});

describe("bare URL autolinking (issue #101)", () => {
  it("renders a bare URL as one clickable anchor", () => {
    const { el, root } = render("see https://a.dev now");
    const anchors = el.querySelectorAll('a[role="link"]');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute("title")).toBe("https://a.dev");
    expect(anchors[0]!.textContent).toBe("https://a.dev");
    expect(el.textContent).toContain("https://a.dev");
    act(() => root.unmount());
  });

  it("leaves a URL inside a code span unlinked", () => {
    const { el, root } = render("`https://a.dev`");
    expect(el.querySelectorAll('a[role="link"]')).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("linkify (tool slabs, issue #101)", () => {
  it("turns bare URLs into anchors and keeps surrounding text", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(
        <pre>
          {linkify("run curl https://a.dev/x now")}
        </pre>,
      );
    });
    const anchors = host.querySelectorAll('a[role="link"]');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute("title")).toBe("https://a.dev/x");
    expect(host.textContent).toBe("run curl https://a.dev/x now");
    act(() => root.unmount());
    host.remove();
  });

  it("keeps trimmed punctuation as plain text in the slab", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(
        <pre>
          {linkify("see https://a.dev). done")}
        </pre>,
      );
    });
    const anchors = host.querySelectorAll('a[role="link"]');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute("title")).toBe("https://a.dev");
    expect(host.textContent).toBe("see https://a.dev). done");
    act(() => root.unmount());
    host.remove();
  });

  it("leaves scheme-only and word-glued text unlinked", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(
        <pre>
          {linkify("https:// foohttps://a.dev")}
        </pre>,
      );
    });
    expect(host.querySelectorAll('a[role="link"]')).toHaveLength(0);
    act(() => root.unmount());
    host.remove();
  });
});

describe("LaTeX math (issue #191)", () => {
  it("renders a valid inline expression as KaTeX with MathML and no source delimiters", () => {
    const { el, root } = render("the energy is $E = mc^2$ today");
    const math = el.querySelector(".katex");
    expect(math).not.toBeNull();
    // Display markup is reserved for display mode.
    expect(el.querySelector(".katex-display")).toBeNull();
    // Accessible MathML accompanies the visual HTML.
    expect(el.querySelector("math")).not.toBeNull();
    // The dollar delimiters are consumed by the parser, not echoed.
    expect(el.textContent).toContain("the energy is");
    expect(el.textContent).toContain("today");
    expect(el.textContent).not.toContain("$");
    act(() => root.unmount());
  });

  it("renders a valid display expression in its own scrollable block", () => {
    const { el, root } = render("$$\ny = y_0 + y_1\n$$");
    const display = el.querySelector(".katex-display");
    expect(display).not.toBeNull();
    expect(el.querySelector(".md-math-display")).not.toBeNull();
    expect(el.querySelector("math")).not.toBeNull();
    expect(el.textContent).not.toContain("$");
    expect(el.textContent).toContain("y");
    act(() => root.unmount());
  });

  it("keeps malformed TeX visible instead of throwing or unmounting", () => {
    const { el, root } = render("Malformed: $\\notacommand{x}$ done");
    // The render item survives with its neighbours intact.
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.textContent).toContain("Malformed:");
    expect(el.textContent).toContain("done");
    // The offending source is shown (KaTeX's error styling), not dropped.
    expect(el.textContent).toContain("\\notacommand");
    act(() => root.unmount());
  });

  it("renders an untrusted command without images, links or smuggled attributes", () => {
    const { el, root } = render(
      "Unsafe: $\\includegraphics{https://example.com/x.png}$",
    );
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("a")).toBeNull();
    expect(el.querySelector("[src]")).toBeNull();
    expect(el.querySelector("[href]")).toBeNull();
    // The command name stays visible as KaTeX error text.
    expect(el.textContent).toContain("\\includegraphics");
    act(() => root.unmount());
  });

  it("rides the streaming caret after inline math, outside KaTeX markup", () => {
    const { el, root } = render("E is $a^2$", <span data-testid="caret" />);
    const caret = el.querySelector('[data-testid="caret"]');
    expect(caret).not.toBeNull();
    const math = el.querySelector(".katex");
    expect(math).not.toBeNull();
    expect(math!.contains(caret)).toBe(false);
    expect(el.querySelector("p")!.contains(caret)).toBe(true);
    act(() => root.unmount());
  });

  it("rides the streaming caret inside the display block, after the formula", () => {
    const { el, root } = render("$$x^2$$", <span data-testid="caret" />);
    const caret = el.querySelector('[data-testid="caret"]');
    expect(caret).not.toBeNull();
    const wrapper = el.querySelector(".md-math-display");
    expect(wrapper).not.toBeNull();
    expect(wrapper!.contains(caret)).toBe(true);
    // The caret never enters KaTeX-owned markup.
    const katexHtml = el.querySelector(".katex-display")!.parentElement;
    expect(katexHtml!.contains(caret)).toBe(false);
    act(() => root.unmount());
  });

  it("keeps dollar math literal inside code spans", () => {
    const { el, root } = render("`$not_math$`");
    expect(el.querySelector(".katex")).toBeNull();
    expect(el.querySelector("code")?.textContent).toBe("$not_math$");
    act(() => root.unmount());
  });

  it("renders bracket inline math as KaTeX without delimiters", () => {
    const { el, root } = render("the energy is \\(E = mc^2\\) today");
    expect(el.querySelector(".katex")).not.toBeNull();
    expect(el.querySelector("math")).not.toBeNull();
    expect(el.querySelector(".katex-display")).toBeNull();
    expect(el.textContent).toContain("the energy is");
    expect(el.textContent).toContain("today");
    expect(el.textContent).not.toContain("\\(");
    expect(el.textContent).not.toContain("\\)");
    act(() => root.unmount());
  });

  it("renders bracket display math in the screenshot's line-broken form", () => {
    const { el, root } = render(
      "\\[\nP=\\frac{(57-1.2)^2}{27000}\\approx115\\text{ mW}\n\\]",
    );
    expect(el.querySelector(".katex-display")).not.toBeNull();
    expect(el.querySelector(".md-math-display")).not.toBeNull();
    expect(el.querySelector("math")).not.toBeNull();
    expect(el.textContent).not.toContain("\\[");
    expect(el.textContent).not.toContain("\\]");
    act(() => root.unmount());
  });

  it("keeps malformed bracket math and untrusted commands safe", () => {
    const { el, root } = render(
      "Malformed: \\(\\notacommand{x}\\) Unsafe: \\(\\includegraphics{https://example.com/x.png}\\) done",
    );
    expect(el.textContent).toContain("Malformed:");
    expect(el.textContent).toContain("done");
    expect(el.textContent).toContain("\\notacommand");
    expect(el.textContent).toContain("\\includegraphics");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("a")).toBeNull();
    expect(el.querySelector("[src]")).toBeNull();
    expect(el.querySelector("[href]")).toBeNull();
    act(() => root.unmount());
  });

  it("rides the streaming caret around bracket math", () => {
    const caret = <span data-testid="caret" />;
    const inline = render("E is \\(a^2\\)", caret);
    const inlineCaret = inline.el.querySelector('[data-testid="caret"]');
    const inlineMath = inline.el.querySelector(".katex");
    expect(inlineCaret).not.toBeNull();
    expect(inlineMath).not.toBeNull();
    expect(inlineMath!.contains(inlineCaret)).toBe(false);
    expect(inline.el.querySelector("p")!.contains(inlineCaret)).toBe(true);
    act(() => inline.root.unmount());

    const block = render("\\[x^2\\]", caret);
    const blockCaret = block.el.querySelector('[data-testid="caret"]');
    const wrapper = block.el.querySelector(".md-math-display");
    expect(blockCaret).not.toBeNull();
    expect(wrapper).not.toBeNull();
    expect(wrapper!.contains(blockCaret)).toBe(true);
    const katexHtml = block.el.querySelector(".katex-display")!.parentElement;
    expect(katexHtml!.contains(blockCaret)).toBe(false);
    act(() => block.root.unmount());
  });
});

describe("Markdown tables (issue #365)", () => {
  it("renders table with matching header and body column counts for blank leading header", () => {
    const src = "| | Model A | Model B |\n|---|---|---|\n| Label | A | B |";
    const { el, root } = render(src);
    const ths = Array.from(el.querySelectorAll("thead th"));
    expect(ths).toHaveLength(3);
    expect(ths.map((th) => th.textContent)).toEqual(["", "Model A", "Model B"]);

    const tds = Array.from(el.querySelectorAll("tbody td"));
    expect(tds).toHaveLength(3);
    expect(tds.map((td) => td.textContent)).toEqual(["Label", "A", "B"]);
    act(() => root.unmount());
  });
});

describe("table interruption and alignment (issues #873–#876)", () => {
  const caret = <span data-testid="caret" />;

  it("#873 renders a table after a bold lead-in with no blank line", () => {
    const { el, root } = render("**Issues filed**:\n| A | B |\n|---|---|\n| 1 | 2 |");
    expect(el.querySelector("table")).not.toBeNull();
    expect(el.querySelector("strong")?.textContent).toBe("Issues filed");
    expect(el.querySelectorAll("tbody td")).toHaveLength(2);
    act(() => root.unmount());
  });

  it("#874 styles only the aligned columns", () => {
    const { el, root } = render("| A | B | C |\n|--:|:-:|---|\n| 1 | 2 | 3 |");
    const ths = Array.from(el.querySelectorAll("thead th"));
    expect(ths.map((th) => th.getAttribute("style"))).toEqual([
      "text-align: right;",
      "text-align: center;",
      null,
    ]);
    const tds = Array.from(el.querySelectorAll("tbody td"));
    expect(tds.map((td) => td.getAttribute("style"))).toEqual([
      "text-align: right;",
      "text-align: center;",
      null,
    ]);
    act(() => root.unmount());
  });

  it("rides the streaming caret on the last table cell", () => {
    const { el, root } = render("| A | B |\n|---|---|\n| 1 | 2 |", caret);
    const tds = el.querySelectorAll("tbody td");
    expect(tds[tds.length - 1]?.querySelector('[data-testid="caret"]')).not.toBeNull();
    act(() => root.unmount());
  });

  it("#876 renders a list-item table inside its item", () => {
    const { el, root } = render("- lead\n  | A | B |\n  |---|---|\n  | 1 | 2 |");
    const li = el.querySelector("li");
    expect(li?.querySelector("table")).not.toBeNull();
    expect(el.querySelectorAll("tbody td")).toHaveLength(2);
    act(() => root.unmount());
  });

  it("#876 renders a quoted table and keeps the caret out of its markup", () => {
    const src = "> note\n> | A | B |\n> |---|---|\n> | 1 | 2 |";
    const settled = render(src);
    expect(settled.el.querySelector("blockquote table")).not.toBeNull();
    expect(settled.el.querySelector("blockquote p")?.textContent).toBe("note");
    act(() => settled.root.unmount());
    const streaming = render(src, caret);
    // The caret rides the quote prose, never a table cell.
    expect(streaming.el.querySelector("blockquote p [data-testid='caret']")).not.toBeNull();
    expect(streaming.el.querySelector("table [data-testid='caret']")).toBeNull();
    act(() => streaming.root.unmount());
  });
});

describe("claim marker chip (issue #558)", () => {
  it("renders [INFERENCE] as a subscript INF chip, not prose", () => {
    const { el, root } = render("a [INFERENCE] b");
    const chip = el.querySelector('[title="Model-flagged inference: not verified against sources"]');
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toBe("INF");
    // Sibling text spans survive; the raw token never reaches the screen.
    expect(chip!.previousElementSibling?.textContent).toBe("a ");
    expect(chip!.nextElementSibling?.textContent).toBe(" b");
    expect(el.textContent).not.toContain("[INFERENCE]");
    act(() => root.unmount());
  });

  it("keeps the marker literal inside inline code", () => {
    const { el, root } = render("`[INFERENCE]`");
    expect(el.querySelector("code")?.textContent).toBe("[INFERENCE]");
    expect(el.querySelector('[title="Model-flagged inference: not verified against sources"]')).toBeNull();
    act(() => root.unmount());
  });

  it("renders one chip for the marker and a link for [INFERENCE](url)", () => {
    const { el, root } = render("[INFERENCE](https://a.dev) [INFERENCE]");
    expect(el.querySelectorAll('a[role="link"]')).toHaveLength(1);
    const chips = Array.from(el.querySelectorAll("span")).filter(
      (s) => s.textContent === "INF",
    );
    expect(chips).toHaveLength(1);
    act(() => root.unmount());
  });
});

// Issue #741: a settled message that is one whole html plan document — bare or
// in an html fence — renders through the real plan pipeline into an empty
// sandbox. jsdom's layout probe is inconclusive, so a good document settles as
// `unavailable` with its prepared document; the mermaid leaf stays stubbed
// above, keeping the pipeline microtask-only.
describe("Markdown html plan documents", () => {
  const PLAN =
    "<!doctype html>\n<html><head><title>p</title></head><body><h1>Pasted</h1><p>plan-body</p></body></html>\n";
  const frameIn = (el: HTMLElement): HTMLIFrameElement | null =>
    el.querySelector<HTMLIFrameElement>('iframe[title="Html plan"]');
  const srcdocOf = (el: HTMLElement): string => frameIn(el)?.getAttribute("srcdoc") ?? "";
  const buttonIn = (el: HTMLElement, text: string): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll("button")).find((b) => b.textContent === text);

  /** Flushes act until the predicate holds; the stubbed pipeline is
   *  microtask-only, so a bounded flush count decides, never wall-clock. */
  async function until(ok: () => boolean): Promise<void> {
    for (let i = 0; i < 5 && !ok(); i += 1) {
      await act(async () => {});
    }
    expect(ok(), "the prepared plan document never settled").toBe(true);
  }

  /** Drains the pipeline fully so a negative assertion is not a race. */
  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {});
    }
  }

  function dispose({ el, root }: { el: HTMLDivElement; root: Root }): void {
    act(() => root.unmount());
    el.remove();
  }

  it("renders a whole-text document in an empty sandbox with guardrails and CSP", async () => {
    const view = render(PLAN);
    try {
      await until(() => srcdocOf(view.el) !== "");
      const frame = frameIn(view.el)!;
      expect(frame.getAttribute("sandbox")).toBe("");
      const srcdoc = srcdocOf(view.el);
      expect(srcdoc).toContain('id="omp-ui-plan-guardrails"');
      expect(srcdoc).toContain('<meta http-equiv="Content-Security-Policy"');
      expect(srcdoc).toContain("plan-body");
      expect(view.el.querySelector("pre")).toBeNull();
    } finally {
      dispose(view);
    }
  });

  it("renders a settled html fence after prose", async () => {
    const view = render("Here it is:\n\n```html\n" + PLAN + "```");
    try {
      await until(() => srcdocOf(view.el) !== "");
      expect(srcdocOf(view.el)).toContain("plan-body");
      expect(view.el.textContent).toContain("Here it is:");
    } finally {
      dispose(view);
    }
  });

  it("renders the shipped plan seed shape with prose on both sides of the fence", async () => {
    const seed =
      "A plan was approved for this project. Implement it now.\n\n" +
      "```html\n" +
      PLAN +
      "```\n\nProceed with the implementation.";
    const view = render(seed);
    try {
      await until(() => srcdocOf(view.el) !== "");
      expect(srcdocOf(view.el)).toContain("plan-body");
      expect(view.el.textContent).toContain("A plan was approved");
      expect(view.el.textContent).toContain("Proceed with the implementation.");
    } finally {
      dispose(view);
    }
  });

  it.each([
    ["a fragment html fence", "```html\n<div>frag</div>\n```", "frag"],
    ["a document followed by prose", PLAN + "\n\nthoughts?", "plan-body"],
    ["a document in a non-html fence", "```xml\n" + PLAN + "```", "plan-body"],
  ])("keeps %s as text", async (_name, text, visible) => {
    const view = render(text);
    try {
      await flush();
      expect(view.el.querySelector("iframe")).toBeNull();
      expect(view.el.textContent).toContain(visible);
    } finally {
      dispose(view);
    }
  });

  it.each([
    ["an open html fence", "```html\n" + PLAN],
    ["a bare document", PLAN],
  ])("never renders %s while streaming", async (_name, text) => {
    const view = render(text, <span data-testid="caret" />);
    try {
      await flush();
      expect(view.el.querySelector("iframe")).toBeNull();
      expect(view.el.querySelector('[data-testid="caret"]')).not.toBeNull();
    } finally {
      dispose(view);
    }
  });

  it("toggles between the document and its source", async () => {
    const view = render(PLAN);
    try {
      await until(() => srcdocOf(view.el) !== "");
      const toSource = buttonIn(view.el, "Source");
      expect(toSource).toBeDefined();
      await act(async () => toSource!.click());
      expect(view.el.querySelector("pre")?.textContent).toContain("<h1>Pasted");
      const toDocument = buttonIn(view.el, "Document");
      expect(toDocument).toBeDefined();
      await act(async () => toDocument!.click());
      expect(view.el.querySelector("pre")).toBeNull();
      expect(frameIn(view.el)).not.toBeNull();
    } finally {
      dispose(view);
    }
  });

  it("names the diagnostics and shows the source when preparation fails", async () => {
    const source = "<html><body></body></html>";
    const view = render(source);
    try {
      await until(() => view.el.textContent!.includes("could not be displayed"));
      expect(view.el.textContent).toContain("could not be displayed as a document");
      expect(view.el.textContent).toContain("No visible content after preparation");
      // A transcript message is not an artifact: no on-disk footer.
      expect(view.el.textContent).not.toContain("artifact on disk");
      expect(view.el.querySelector("pre[data-selectable]")?.textContent).toContain(source);
      expect(view.el.querySelector("iframe")).toBeNull();
    } finally {
      dispose(view);
    }
  });
});

describe("Markdown Obsidian links", () => {
  function scoped(text: string) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    const renderLink = vi.fn((target: ObsidianNoteTarget, label: ReactNode) => (
      <a role="link" data-vault={target.vaultName} data-file={target.file}>{label}</a>
    ));
    act(() => root.render(
      <ObsidianNoteLinkContext.Provider value={renderLink}>
        <Markdown text={text} />
      </ObsidianNoteLinkContext.Provider>,
    ));
    return { el, root, renderLink };
  }

  it("leaves a valid link plain without a scoped renderer", () => {
    const { el, root } = render(obsidianReplyLink("Notes", "nested/Foo.md", "Foo"));
    expect(el.textContent).toBe("Foo");
    expect(el.querySelector("a")).toBeNull();
    expect(el.querySelector("[title]")).toBeNull();
    act(() => root.unmount());
  });

  it("passes the exact target and recursively rendered label to the scoped renderer", () => {
    const { el, root, renderLink } = scoped(
      "[**Exact** *note* `code`](obsidian://open?file=nested%2FFoo.md&vault=Notes)",
    );
    expect(renderLink).toHaveBeenCalledOnce();
    expect(renderLink.mock.calls[0]![0]).toEqual({ vaultName: "Notes", file: "nested/Foo.md" });
    const link = el.querySelector('a[role="link"]')!;
    expect(link.querySelector("strong")?.textContent).toBe("Exact");
    expect(link.querySelector("em")?.textContent).toBe("note");
    expect(link.querySelector("code")?.textContent).toBe("code");
    expect(link.hasAttribute("href")).toBe(false);
    act(() => root.unmount());
  });

  it("renders the canonical escaped title literally with a parentheses path", () => {
    const title = "[Exact] *note* `code` $cost | slash\\ and (draft)";
    const { el, root, renderLink } = scoped(obsidianReplyLink("Notes", "nested/Foo (draft).md", title));
    expect(el.querySelector("a")?.textContent).toBe(title);
    expect(el.querySelector("strong, em, code, .katex")).toBeNull();
    expect(renderLink.mock.calls[0]![0]).toEqual({ vaultName: "Notes", file: "nested/Foo (draft).md" });
    act(() => root.unmount());
  });

  it.each([
    "obsidian://open?vault=Notes&file=../Foo.md",
    "obsidian://open?vault=Notes&file=.hidden%2FFoo.md",
    "obsidian://open?vault=Notes&file=%2Ftmp%2FFoo.md",
    "obsidian://open?vault=Notes&file=C%3A%2FFoo.md",
    "obsidian://open?vault=Notes&file=Foo%23heading.md",
    "obsidian://open?vault=Notes&file=Foo%5Eblock.md",
    "obsidian://open?vault=Notes&file=Foo.md&file=Other.md",
    "obsidian://open?vault=Notes&file=Foo.md&extra=1",
    "obsidian://open?vault=Notes&file=%FF.md",
    "obsidian://open?vault=Notes&file=Foo%00.md",
    "obsidian://open?vault=Notes&file=Foo.md#heading",
    "obsidian://open/path?vault=Notes&file=Foo.md",
    "obsidian://user@open?vault=Notes&file=Foo.md",
    "obsidian://open:80?vault=Notes&file=Foo.md",
    "obsidian://open?path=%2Ftmp%2FFoo.md",
    "javascript:alert%281%29",
    "file:///tmp/Foo.md",
  ])("leaves refused target %s plain without a tooltip", (href) => {
    const { el, root, renderLink } = scoped(`[Note](${href})`);
    expect(el.textContent).toBe("Note");
    expect(el.querySelector("a, [title]")).toBeNull();
    expect(renderLink).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("keeps web and email links on the existing external-link branch", () => {
    const { el, root, renderLink } = scoped(
      "[Web](https://example.com/note) [Mail](mailto:notes@example.com)",
    );
    expect(renderLink).not.toHaveBeenCalled();
    expect(Array.from(el.querySelectorAll("a")).map((a) => a.title)).toEqual([
      "https://example.com/note", "mailto:notes@example.com",
    ]);
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    act(() => el.querySelector("a")!.click());
    expect(open).toHaveBeenCalledWith("https://example.com/note", "_blank", "noopener,noreferrer");
    open.mockRestore();
    act(() => root.unmount());
  });

  it("does not activate links in code or incomplete streaming Markdown", () => {
    const link = obsidianReplyLink("Notes", "nested/Foo.md", "Foo");
    for (const text of [`\`${link}\``, `\`\`\`\n${link}\n\`\`\``, "[Foo](obsidian://open?vault=Notes&file=nested%2FFoo.md"]) {
      const { el, root, renderLink } = scoped(text);
      expect(el.querySelector("a")).toBeNull();
      expect(renderLink).not.toHaveBeenCalled();
      expect(el.textContent).toContain("obsidian://open?");
      act(() => root.unmount());
    }
  });

  it("keeps plain-text linkify HTTP-only even when scoped", () => {
    const href = "obsidian://open?vault=Notes&file=nested%2FFoo.md";
    const el = document.createElement("div");
    const root = createRoot(el);
    const renderLink = vi.fn(() => <a role="link" />);
    act(() => root.render(
      <ObsidianNoteLinkContext.Provider value={renderLink}>{linkify(href)}</ObsidianNoteLinkContext.Provider>,
    ));
    expect(el.textContent).toBe(href);
    expect(el.querySelector("a")).toBeNull();
    expect(renderLink).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});

describe("owner-loopback transcript links (#1023)", () => {
  function withMachine(text: string, machine: string | null): { el: HTMLDivElement; root: Root } {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(
        <TabMachineContext.Provider value={machine}>
          <Markdown text={text} />
        </TabMachineContext.Provider>,
      );
    });
    return { el, root };
  }

  it("labels a loopback link with the owning machine and opens nothing on click", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const { el, root } = withMachine("see [the app](http://localhost:5173/)", "box-a");
    const anchor = el.querySelector('a[role="link"]')!;
    expect(anchor.textContent).toContain("box-a");
    expect(anchor.getAttribute("title")).toContain("Lives on box-a");
    act(() => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(open).not.toHaveBeenCalled();
    // The click explains where the URL resolves instead of mis-opening.
    expect(el.textContent).toContain("This address only resolves on box-a");
    open.mockRestore();
    act(() => root.unmount());
    el.remove();
  });

  it("keeps window.open for a non-loopback link under the same remote owner", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const { el, root } = withMachine("see [the site](https://example.com/x)", "box-a");
    act(() => {
      el.querySelector('a[role="link"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(open).toHaveBeenCalledWith("https://example.com/x", "_blank", "noopener,noreferrer");
    open.mockRestore();
    act(() => root.unmount());
    el.remove();
  });

  it("keeps today's behavior for a loopback link in a local transcript", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const { el, root } = withMachine("see [the app](http://localhost:5173/)", null);
    const anchor = el.querySelector('a[role="link"]')!;
    expect(anchor.getAttribute("title")).toBe("http://localhost:5173/");
    act(() => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(open).toHaveBeenCalledWith("http://localhost:5173/", "_blank", "noopener,noreferrer");
    open.mockRestore();
    act(() => root.unmount());
    el.remove();
  });
});

describe("transcript link context menu (issue #1359)", () => {
  it("right-clicking a link opens a Copy link menu that writes the href to the clipboard", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { el, root } = render("see [the site](https://example.com/page)");
    const anchor = el.querySelector('a[role="link"]')!;
    let event!: MouseEvent;
    act(() => {
      event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      anchor.dispatchEvent(event);
    });
    // Chromium's own menu must not fire: these anchors carry no href (#101).
    expect(event.defaultPrevented).toBe(true);
    const menu = document.body.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    const item = menu!.querySelector('[role="menuitem"]')!;
    expect(item.textContent).toBe("Copy link");
    act(() => {
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledWith("https://example.com/page");
    // Selecting the item closes the menu.
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    act(() => root.unmount());
    el.remove();
  });

  it("a second right-click toggles the menu closed", () => {
    const { el, root } = render("see [the site](https://example.com/page)");
    const anchor = el.querySelector('a[role="link"]')!;
    act(() => {
      anchor.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    act(() => {
      anchor.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    act(() => root.unmount());
    el.remove();
  });

  it("stops propagation so a live selection elsewhere does not open the selection menu too", () => {
    // TranscriptView's selection menu lives on an ancestor's React
    // onContextMenu; the anchor must stop the synthetic event there.
    const containerMenu = vi.fn();
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(
        <div onContextMenu={containerMenu}>
          <Markdown text="see [the site](https://example.com/page)" />
        </div>,
      );
    });
    act(() => {
      el.querySelector('a[role="link"]')!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(containerMenu).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    act(() => root.unmount());
    el.remove();
  });
});

describe("Markdown routine review links (ADR-0100 amendment)", () => {
  const ID = "AbCdEfGhIjKlMnOpQrStUv";

  function scoped(text: string, focus: ((id: string) => void) | null) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => root.render(
      <RoutineFocusContext.Provider value={focus}>
        <Markdown text={text} />
      </RoutineFocusContext.Provider>,
    ));
    return { el, root };
  }

  it("renders the review link clickable and routes the click to focusRoutine", () => {
    const focus = vi.fn();
    const { el, root } = scoped(`[Review "Gmail triage" in Routines](omp-ui://routine/${ID})`, focus);
    const anchor = el.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(anchor!.getAttribute("href")).toBeNull();
    expect(anchor!.textContent).toContain("Review \"Gmail triage\" in Routines");
    act(() => {
      anchor!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(focus).toHaveBeenCalledWith(ID);
    act(() => root.unmount());
  });

  it("keeps a malformed or non-routine omp-ui href plain text", () => {
    const focus = vi.fn();
    const { el, root } = scoped(`[x](omp-ui://routine/not-an-id) [y](omp-ui://plan)`, focus);
    expect(el.querySelector("a")).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("falls back to plain text without the app-root provider", () => {
    const { el, root } = scoped(`[Review](omp-ui://routine/${ID})`, null);
    expect(el.textContent).toBe("Review");
    expect(el.querySelector("a")).toBeNull();
    act(() => root.unmount());
  });
});

describe("Markdown file links (#1436)", () => {
  function scoped(
    text: string,
    opts?: {
      existingFiles?: ReadonlySet<string>;
      requestVerify?: (candidates: readonly LinkCandidate[]) => void;
    },
  ) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    const openFile = vi.fn();
    const sessionFiles = collectSessionFiles(
      [
        {
          kind: "tool",
          id: "t1",
          toolCallId: "t1",
          name: "edit",
          args: { path: "packages/desktop/src/DiffViewer.tsx" },
          path: "packages/desktop/src/DiffViewer.tsx",
          status: "done",
        },
      ],
      "/repo",
    );
    act(() =>
      root.render(
        <MarkdownFileLinkContext.Provider
          value={{
            projectCwd: "/repo",
            sessionFiles,
            existingFiles: opts?.existingFiles,
            requestVerify: opts?.requestVerify,
            openFile,
          }}
        >
          <Markdown text={text} />
        </MarkdownFileLinkContext.Provider>,
      ),
    );
    return { el, root, openFile };
  }

  it("renders explicit file:// and relative markdown links with icons and opens the target line range", () => {
    const { el, root, openFile } = scoped(
      "Updated [DiffViewer.tsx](file:///repo/packages/desktop/src/DiffViewer.tsx#L10-L24) and [types.ts](packages/core/src/types.ts#L5).",
    );
    const links = Array.from(el.querySelectorAll('a[data-file-link]'));
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBeNull();
    expect(links[0]!.textContent).toContain("DiffViewer.tsx");
    expect(links[0]!.querySelector("img, svg")).not.toBeNull();

    act(() => {
      links[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(openFile).toHaveBeenCalledWith({
      scope: "project",
      path: "packages/desktop/src/DiffViewer.tsx",
      line: 10,
      endLine: 24,
    });

    act(() => {
      links[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(openFile).toHaveBeenCalledWith({
      scope: "project",
      path: "packages/core/src/types.ts",
      line: 5,
    });

    act(() => root.unmount());
    el.remove();
  });

  it("auto-links session-touched inline code file mentions while leaving non-file code as <code>", () => {
    const { el, root, openFile } = scoped(
      "Fixed `DiffViewer.tsx:42` by removing `shrink-0` and running `npm run lint`.",
    );
    const links = Array.from(el.querySelectorAll('a[data-file-link]'));
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toContain("DiffViewer.tsx:42");

    const codes = Array.from(el.querySelectorAll("code")).map((c) => c.textContent);
    expect(codes).toEqual(["shrink-0", "npm run lint"]);

    act(() => {
      links[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(openFile).toHaveBeenCalledWith({
      scope: "project",
      path: "packages/desktop/src/DiffViewer.tsx",
      line: 42,
    });

    act(() => root.unmount());
    el.remove();
  });

  it("keeps unverified candidate inline code as <code>, calls requestVerify, and upgrades candidates in existingFiles", () => {
    const requestVerify = vi.fn();
    const text =
      "Check `src/unseen.ts:12`, `assets/icon@2x.png`, and `AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com`.";

    const first = scoped(text, { requestVerify });
    expect(first.el.querySelectorAll("a[data-file-link]")).toHaveLength(0);
    expect(Array.from(first.el.querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "src/unseen.ts:12",
      "assets/icon@2x.png",
      "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
    ]);
    expect(requestVerify).toHaveBeenCalledWith([
      { scope: "project", path: "src/unseen.ts" },
      { scope: "project", path: "assets/icon@2x.png" },
      {
        scope: "project",
        path: "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
      },
    ]);
    act(() => first.root.unmount());
    first.el.remove();

    const second = scoped(text, {
      existingFiles: new Set(["src/unseen.ts", "assets/icon@2x.png"]),
      requestVerify,
    });
    const links = Array.from(second.el.querySelectorAll("a[data-file-link]"));
    expect(links).toHaveLength(2);
    expect(links[0]!.textContent).toContain("src/unseen.ts:12");
    expect(links[1]!.textContent).toContain("assets/icon@2x.png");
    expect(Array.from(second.el.querySelectorAll("code")).map((c) => c.textContent)).toEqual([
      "AWSReservedSSO_TechOPS_769b38b516a4f502/alankford@insiderealestate.com",
    ]);

    act(() => {
      links[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(second.openFile).toHaveBeenCalledWith({
      scope: "project",
      path: "src/unseen.ts",
      line: 12,
    });

    act(() => second.root.unmount());
    second.el.remove();
  });
});

describe("Markdown citation chips (#1554)", () => {
  const citationIndex = buildSessionCitationIndex([
    {
      kind: "user",
      id: "u1",
      text: "check",
      images: [
        { data: "aW1nMQ==", mimeType: "image/png" },
        { data: "aW1nMg==", mimeType: "image/webp" },
      ],
      citations: [
        { kind: "IMG", ref: 1, imageIndex: 1, path: "/tmp/one.png", dims: { w: 400, h: 300 } },
        { kind: "IMG", ref: 2, imageIndex: 2, path: "/tmp/two.webp" },
        { kind: "VID", ref: 1, path: "/tmp/clip.mp4", dims: { w: 1280, h: 720 } },
        { kind: "ATT", ref: 1, content: "first line\nsecond line" },
        { kind: "MDL", ref: 1, label: "Claude Opus", agent: "m1", selector: "anthropic/claude-opus" },
      ],
    },
  ]);

  function renderWithCitations(text: string, index = citationIndex) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(
        <MarkdownCitationContext.Provider value={index}>
          <Markdown text={text} />
        </MarkdownCitationContext.Provider>,
      );
    });
    return { el, root };
  }

  it("renders clickable IMG chip, shows hover preview card, and dispatches omp-ui:image-viewer on click", () => {
    vi.useFakeTimers();
    try {
      const { el, root } = renderWithCitations("Look at $$IMG2$$ right here.");
      const chip = el.querySelector<HTMLButtonElement>('button[data-citation-chip="IMG"][data-citation-ref="2"]');
      expect(chip).not.toBeNull();
      expect(chip!.textContent).toContain("Image #2");

      act(() => {
        chip!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(160);
      });
      const card = document.body.querySelector('[data-citation-preview="IMG"]');
      expect(card).not.toBeNull();
      expect(card!.textContent).toContain("Click to enlarge");

      const viewerSpy = vi.fn();
      window.addEventListener("omp-ui:image-viewer", viewerSpy as EventListener);
      act(() => {
        chip!.click();
      });
      window.removeEventListener("omp-ui:image-viewer", viewerSpy as EventListener);

      expect(viewerSpy).toHaveBeenCalledTimes(1);
      const detail = (viewerSpy.mock.calls[0]![0] as CustomEvent).detail;
      expect(detail.index).toBe(1);
      expect(detail.images).toHaveLength(2);
      expect(detail.images[1].label).toBe("Image #2");
      expect(document.body.querySelector('[data-citation-preview="IMG"]')).toBeNull();

      act(() => root.unmount());
      el.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders VID, ATT, and MDL chips with focusable preview cards", () => {
    vi.useFakeTimers();
    try {
      const { el, root } = renderWithCitations("Compare $$VID1$$, $$ATT1$$, and $$MDL1$$.");
      const vid = el.querySelector<HTMLElement>('span[data-citation-chip="VID"]');
      const att = el.querySelector<HTMLElement>('span[data-citation-chip="ATT"]');
      const mdl = el.querySelector<HTMLElement>('span[data-citation-chip="MDL"]');
      expect(vid?.textContent).toContain("Video #1");
      expect(att?.textContent).toContain("Attachment #1");
      expect(mdl?.textContent).toContain("Claude Opus");

      act(() => {
        att!.focus();
        vi.advanceTimersByTime(160);
      });
      const attCard = document.body.querySelector('[data-citation-preview="ATT"]');
      expect(attCard?.textContent).toContain("2 lines");
      expect(attCard?.textContent).toContain("first line");

      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      });
      expect(document.body.querySelector('[data-citation-preview="ATT"]')).toBeNull();

      act(() => root.unmount());
      el.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps unresolved citations and citations without a provider verbatim", () => {
    const { el: withCtx, root: r1 } = renderWithCitations("Missing $$IMG99$$ here.");
    expect(withCtx.querySelector("[data-citation-chip]")).toBeNull();
    expect(withCtx.textContent).toContain("$$IMG99$$");
    act(() => r1.unmount());
    withCtx.remove();

    const { el: noCtx, root: r2 } = render("No provider $$IMG1$$ here.");
    expect(noCtx.querySelector("[data-citation-chip]")).toBeNull();
    expect(noCtx.textContent).toContain("$$IMG1$$");
    act(() => r2.unmount());
    noCtx.remove();
  });

  it("renders a non-button span when an IMG citation appears inside a link", () => {
    const { el, root } = renderWithCitations("[see $$IMG1$$](https://example.com)");
    const link = el.querySelector("a");
    expect(link).not.toBeNull();
    expect(link!.querySelector("button")).toBeNull();
    expect(link!.querySelector('span[data-citation-chip="IMG"]')).not.toBeNull();
    act(() => root.unmount());
    el.remove();
  });
});

describe("rich markdown replies (#1752)", () => {
  it("renders callouts, collapsible details, interactive tabs, columns, cards, steps, stats, and trees", () => {
    const doc = [
      ":::warning Mind the gap",
      "Watch out for stale caches.",
      ":::",
      "",
      ":::details Raw stack trace",
      "Frame 0: boom",
      ":::",
      "",
      "::::tabs",
      ":::tab TypeScript",
      "const x = 1;",
      ":::",
      ":::tab Rust",
      "let x = 1;",
      ":::",
      "::::",
      "",
      ":::steps",
      "- ✓ Parsed AST",
      "- ✗ Lint failed",
      "- ○ Deploy",
      ":::",
      "",
      ":::stats",
      "- 100ms → 58ms · P95 latency",
      "- 42 · Tests",
      ":::",
      "",
      ":::tree",
      "- src/",
      "  - index.ts",
      ":::",
    ].join("\n");

    const { el, root } = render(doc);

    // Callout
    expect(el.querySelector('[data-directive="warning"]')?.textContent).toContain("Mind the gap");

    // Details (collapsed by default, opens on click)
    const detailsBtn = el.querySelector<HTMLButtonElement>('[data-directive="details"] button[aria-expanded]');
    expect(detailsBtn).not.toBeNull();
    expect(detailsBtn!.getAttribute("aria-expanded")).toBe("false");
    act(() => detailsBtn!.click());
    expect(detailsBtn!.getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelector('[data-directive="details"]')?.textContent).toContain("Frame 0: boom");

    // Interactive tabs
    const tabBtns = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabBtns.map((b) => b.textContent)).toEqual(["TypeScript", "Rust"]);
    expect(el.querySelector('[role="tabpanel"]')?.textContent).toContain("const x = 1;");
    act(() => tabBtns[1]!.click());
    expect(el.querySelector('[role="tabpanel"]')?.textContent).toContain("let x = 1;");

    // Steps statuses
    const statuses = [...el.querySelectorAll<HTMLElement>("[data-step-status]")].map(
      (n) => n.dataset.stepStatus,
    );
    expect(statuses).toEqual(["done", "failed", "pending"]);

    // Stats with computed percentage delta
    const statsEl = el.querySelector('[data-directive="stats"]');
    expect(statsEl?.textContent).toContain("100ms →");
    expect(statsEl?.textContent).toContain("58ms");
    expect(statsEl?.textContent).toContain("−42%");
    expect(statsEl?.textContent).toContain("P95 latency");

    // Tree guides
    const treeEl = el.querySelector('[data-directive="tree"]');
    expect(treeEl?.textContent).toContain("src/");
    expect(treeEl?.textContent).toContain("index.ts");

    act(() => root.unmount());
    el.remove();
  });

  it("renders ```diff fences with add/del styling and a Source toggle", () => {
    const md = "```diff src/foo.ts\n@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n```";
    const { el, root } = render(md);
    const diff = el.querySelector("[data-diff-fence]")!;
    expect(diff).not.toBeNull();
    expect(diff.textContent).toContain("src/foo.ts");
    expect(diff.textContent).toContain("+1");
    expect(diff.textContent).toContain("−1");
    expect(diff.querySelector('[data-diff-kind="add"]')).not.toBeNull();
    expect(diff.querySelector('[data-diff-kind="del"]')).not.toBeNull();

    const toggle = [...diff.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Source",
    )!;
    act(() => toggle.click());
    expect(toggle.textContent).toBe("Diff");
    expect(diff.querySelector("pre")).not.toBeNull();

    act(() => root.unmount());
    el.remove();
  });

  it("links verified bare prose path:line locations and leaves unverified ones as plain text", () => {
    const openFile = vi.fn();
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() =>
      root.render(
        <MarkdownFileLinkContext.Provider
          value={{
            projectCwd: "/repo",
            sessionFiles: collectSessionFiles([], "/repo"),
            existingFiles: new Set(["src/verified.ts"]),
            openFile,
          }}
        >
          <Markdown text="Edit src/verified.ts:42 and ignore src/missing.ts:9." />
        </MarkdownFileLinkContext.Provider>,
      ),
    );
    const links = [...el.querySelectorAll<HTMLElement>("[data-file-link]")];
    expect(links).toHaveLength(1);
    expect(links[0]!.dataset.fileLink).toBe("src/verified.ts");
    act(() => links[0]!.click());
    expect(openFile).toHaveBeenCalledWith({ scope: "project", path: "src/verified.ts", line: 42 });
    expect(el.textContent).toContain("src/missing.ts:9");

    act(() => root.unmount());
    el.remove();
  });

  it("renders ![alt](https://...) without a stray ! or <img> tag and keeps prose file links non-monospace", () => {
    const openFile = vi.fn();
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() =>
      root.render(
        <MarkdownFileLinkContext.Provider
          value={{
            projectCwd: "/repo",
            sessionFiles: collectSessionFiles([], "/repo"),
            openFile,
          }}
        >
          <Markdown
            text={[
              "### Prototypes",
              "",
              "**[Open the interactive prototypes](local://atlas-workspace.html)**",
              "",
              "[DiffViewer.tsx](file:///repo/packages/desktop/src/DiffViewer.tsx#L10)",
              "",
              "![Orca Bots](https://orca.dev/docs/bots/needs-you.webp)",
            ].join("\n")}
          />
        </MarkdownFileLinkContext.Provider>,
      ),
    );
    expect(el.querySelector('img[src^="https://"]')).toBeNull();
    expect(el.textContent).not.toContain("!Orca Bots");
    expect(el.textContent).toContain("Orca Bots");

    const fileLinks = [...el.querySelectorAll<HTMLElement>("[data-file-link]")];
    expect(fileLinks).toHaveLength(2);
    expect(fileLinks[0]!.className).not.toContain("font-mono");
    expect(fileLinks[1]!.className).toContain("font-mono");

    const h3 = el.querySelector("h3");
    expect(h3?.className).toContain("mt-5");
    expect(h3?.className).toContain("[&+p]:!mt-1.5");

    act(() => root.unmount());
    el.remove();
  });
});

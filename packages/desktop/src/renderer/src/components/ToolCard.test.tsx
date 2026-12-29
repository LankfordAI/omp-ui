// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
// The spill viewer (RawOutputViewer) shares this module; the card tests that
// never open it still need its two names to exist on the mock.
vi.mock("../backend", () => ({
  backend: { setWindowChrome: vi.fn(async () => {}), readSpill: vi.fn(async () => ({ status: "missing" as const })) },
  displayMessage: (error: unknown) => String(error),
}));
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ToolItem } from "../lib/transcript";
import { formatBytes } from "../lib/format";
import { useStore } from "../store";
import type { RpcTabState } from "../store/types";
// The spread keeps the real cap constants, resolveLang, and the incremental
// eligibility predicate; both hooks are stubbed so no wasm/dynamic grammar
// loads run under jsdom. The incremental stub mirrors the real hook's
// null-contract (unknown lang, ineligible source → null → plain) and hands
// out content-keyed row arrays so stable-line identity is observable.
// splitReadResult is NOT mocked here — it lives in ./ToolCard, so the parser
// units below run the production code.
import {
  HIGHLIGHT_CHAR_CAP,
  STREAM_HIGHLIGHT_CHAR_CAP,
  STREAM_HIGHLIGHT_LINE_CAP,
} from "../lib/highlight";
import { splitReadResult, ToolCard } from "./ToolCard";

const highlightCalls = vi.hoisted(
  () => [] as Array<{ code: string; lang?: string; enabled: boolean }>,
);
const incrementalCalls = vi.hoisted(
  () => [] as Array<{ code: string; lang?: string; enabled: boolean }>,
);
vi.mock(import("../lib/highlight"), async (importOriginal) => {
  const actual = await importOriginal();
  const rows = new Map<string, Array<{ content: string; offset: number; color: string }>>();
  const rowFor = (line: string) => {
    let row = rows.get(line);
    if (!row) {
      row = [{ content: line, offset: 0, color: "#aabbcc" }];
      rows.set(line, row);
    }
    return row;
  };
  return {
    ...actual,
    useHighlightTokens: (code: string, lang?: string, enabled = false) => {
      highlightCalls.push({ code, lang, enabled });
      return enabled
        ? [[{ content: code.split("\n")[0] ?? "", offset: 0, color: "#aabbcc" }]]
        : null;
    },
    useIncrementalHighlightTokens: (code: string, lang?: string, enabled = false) => {
      incrementalCalls.push({ code, lang, enabled });
      if (!enabled || !lang || actual.resolveLang(lang) === null) return null;
      if (!actual.streamHighlightEligible(code)) return null;
      return code.split("\n").map(rowFor);
    },
  };
});

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// Defensive parity with TranscriptView.test.tsx: nothing under ToolCard builds
// one today, but the stub keeps that true even if an inner component grows one.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;

function tool(over: Partial<ToolItem>): ToolItem {
  return {
    kind: "tool",
    id: "t1",
    toolCallId: "call-1",
    name: "Generic",
    args: {},
    status: "done",
    ...over,
  };
}

function renderCard(item: ToolItem): { el: HTMLDivElement; root: Root } {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => {
    root.render(<ToolCard item={item} />);
  });
  return { el, root };
}

beforeEach(() => {
  highlightCalls.length = 0;
  incrementalCalls.length = 0;
});

/** Seed the tab's harness version the way a capabilities snapshot publishes it. */
function setHarness(ompVersion: string | null): void {
  useStore.setState((s) => ({
    rpc: {
      ...s.rpc,
      [SPILL_TAB]: { ...(s.rpc[SPILL_TAB] ?? {}), capabilities: { ompVersion } } as unknown as RpcTabState,
    },
  }));
}
const SPILL_TAB = "spill-tab";

describe("ToolCard View raw output (issue #1236)", () => {
  function renderWithTab(item: ToolItem): { el: HTMLDivElement; root: Root } {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(<ToolCard item={item} tabId={SPILL_TAB} />);
    });
    return { el, root };
  }

  beforeEach(() => {
    setHarness("19.0.0");
  });

  it("offers the action when an omp 19 result names a spill", () => {
    const { el, root } = renderWithTab(tool({ name: "bash", resultText: "preview", spillRef: { id: 0, sample: false } }));
    expect(el.textContent).toContain("View raw output");
    act(() => root.unmount());
  });

  it("keeps today's card shape below the harness gate and without a tab", () => {
    setHarness("18.22.2");
    const gated = renderWithTab(tool({ name: "bash", resultText: "preview", spillRef: { id: 0, sample: false } }));
    expect(gated.el.textContent).not.toContain("View raw output");
    act(() => gated.root.unmount());
    const noTab = renderCard(tool({ name: "bash", resultText: "preview", spillRef: { id: 0, sample: false } }));
    expect(noTab.el.textContent).not.toContain("View raw output");
    act(() => noTab.root.unmount());
  });

  it("stays silent when the result names no spill", () => {
    const { el, root } = renderWithTab(tool({
      name: "bash",
      resultText: "preview",
      toolTruncation: { truncation: { direction: "middle", truncatedBy: "middle", elidedBytes: 10 } },
    }));
    expect(el.textContent).not.toContain("View raw output");
    act(() => root.unmount());
  });

  it("opens a read-only viewer naming the spill reference and carries the text", async () => {
    const { el, root } = renderWithTab(tool({ name: "bash", resultText: "preview", spillRef: { id: 7, sample: false } }));
    const action = [...el.querySelectorAll("button")].find((b) => b.textContent === "View raw output")!;
    await act(async () => {
      action.click();
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("local://7.log");
    // The confined read answered missing (the mock); say so plainly.
    expect(dialog?.textContent).toContain("spill file was pruned or never saved");
    act(() => root.unmount());
  });
});

describe("splitReadResult", () => {
  it("splits the bracketed header from N:-guttered body rows", () => {
    const parts = splitReadResult("[src/app.ts#A1B2]\n1:const a = 1;\n2:\n3:// tail");
    expect(parts.header).toBe("[src/app.ts#A1B2]");
    expect(parts.rows).toEqual([
      { num: "1", text: "const a = 1;" },
      { num: "2", text: "" },
      { num: "3", text: "// tail" },
    ]);
  });

  it("keeps every row gutterless when there is no header", () => {
    const parts = splitReadResult("just prose\nsee https://example.com/a:1");
    expect(parts.header).toBeNull();
    expect(parts.rows).toEqual([
      { num: null, text: "just prose" },
      { num: null, text: "see https://example.com/a:1" },
    ]);
  });

  it("treats mid-body elision markers as ordinary gutterless lines", () => {
    const parts = splitReadResult("[big.txt]\n1:a\n… 96 lines elided …\n98:c");
    expect(parts.rows[1]).toEqual({ num: null, text: "… 96 lines elided …" });
    expect(parts.rows[2]).toEqual({ num: "98", text: "c" });
  });

  it("a trailing newline yields a final empty row, untrimmed", () => {
    const parts = splitReadResult("[f.txt]\n1:a\n");
    expect(parts.rows).toEqual([
      { num: "1", text: "a" },
      { num: null, text: "" },
    ]);
  });

  it("header-only input produces no rows", () => {
    expect(splitReadResult("[f.txt]")).toEqual({ header: "[f.txt]", rows: [] });
  });

  it("leaves :transcript timestamp lines as plain text (#1927)", () => {
    const parts = splitReadResult("[00:12.3] hello world\n[00:15.0] second line");
    expect(parts).toEqual({
      header: null,
      rows: [
        { num: null, text: "[00:12.3] hello world" },
        { num: null, text: "[00:15.0] second line" },
      ],
    });
  });
});

describe("ToolCard read-result slab", () => {
  it("tokenizes the body beside faint select-none gutters and skips autolink", () => {
    const { el, root } = renderCard(
      tool({
        name: "Read",
        path: "src/app.ts",
        resultText: "[src/app.ts#A1B2]\n1:see https://example.com/x now\n2:\n",
      }),
    );

    expect(highlightCalls.at(-1)).toEqual({
      code: "see https://example.com/x now\n\n",
      lang: "ts",
      enabled: true,
    });

    const gutters = [...el.querySelectorAll("pre .tabular-nums")];
    expect(gutters.map((g) => g.textContent)).toEqual(["1:", "2:"]);
    for (const g of gutters) {
      expect(g.classList.contains("select-none")).toBe(true);
      expect(g.classList.contains("text-ink-faint")).toBe(true);
    }

    const faint = [...el.querySelectorAll("span.text-ink-faint")].map((s) => s.textContent ?? "");
    expect(faint.some((t) => t.startsWith("[src/app.ts#A1B2]"))).toBe(true);

    const tokened = [...el.querySelectorAll("span")].find(
      (s) => s.style.color === "rgb(170, 187, 204)", // #aabbcc as jsdom serializes it
    );
    expect(tokened?.textContent).toBe("see https://example.com/x now");

    // Read slabs never autolink — the URL stays plain text inside the token.
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toContain("https://example.com/x");
    act(() => root.unmount());
  });

  it("an errored read (no bracketed header) stays on the legacy rose slab", () => {
    const { el, root } = renderCard(
      tool({
        name: "Read",
        path: "src/app.ts",
        status: "error",
        resultText: "read failed: see https://example.com/docs",
      }),
    );

    const anchor = el.querySelector<HTMLAnchorElement>('a[role="link"]');
    expect(anchor?.getAttribute("title")).toBe("https://example.com/docs");
    const slab = el.querySelector("pre.text-rose");
    expect(slab?.textContent).toContain("read failed");
    expect(highlightCalls).toHaveLength(0);
    act(() => root.unmount());
  });

  it("a bash result keeps the plain slab and its autolinks", () => {
    const { el, root } = renderCard(
      tool({ name: "Bash", resultText: "pong from https://example.com/a" }),
    );

    expect(el.querySelector('a[role="link"]')).not.toBeNull();
    expect(highlightCalls).toHaveLength(0);
    expect(el.querySelector("pre .tabular-nums")).toBeNull();
    act(() => root.unmount());
  });
});

describe("ToolCard diff", () => {
  it("shows an edit diff open without any header click (issue #785)", () => {
    const { el, root } = renderCard(
      tool({
        name: "Edit",
        path: "src/app.ts",
        op: "update",
        diff: [
          { kind: "ctx", lineNum: 1, text: "keep" },
          { kind: "del", lineNum: 2, text: "old" },
          { kind: "add", lineNum: 2, text: "new" },
        ],
      }),
    );

    const rows = [...el.querySelectorAll(".border-l-2")];
    expect(rows).toHaveLength(3);
    expect(el.textContent).toContain("old");
    expect(el.textContent).toContain("new");
    act(() => root.unmount());
  });
});

describe("ToolCard arguments dump", () => {
  it("tokenizes as json only once the disclosure opens", () => {
    const args = { config: { retries: 2 }, url: "https://example.com" };
    const { el, root } = renderCard(tool({ name: "DoThing", args }));

    // Closed by default: the tokenize cost must not be paid unseen.
    expect(highlightCalls).toHaveLength(0);

    const btn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("all arguments"),
    );
    expect(btn).toBeDefined();
    act(() => btn!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(highlightCalls).toHaveLength(1);
    expect(highlightCalls[0]).toEqual({
      code: JSON.stringify(args, null, 2),
      lang: "json",
      enabled: true,
    });
    act(() => root.unmount());
  });
});

describe("ToolCard search args", () => {
  it("bounds a long unbroken pattern and keeps the full text in title", () => {
    const pattern =
      "\b(shellExitCb|windowStub|emptyOmpSettings|mockBackend|idleAppUpdate|idleOmpUpdate|idleRemoteState|deferred|flushMicrotasks|driveBoot|stateWithRecord|openedUrls|registerShellWriter|deriveSidebarSessionState|RpcCommandTimeoutError)\b";
    const { el, root } = renderCard(
      tool({ name: "Grep", args: { pattern, path: "src" } }),
    );

    const chip = [...el.querySelectorAll("span")].find((s) =>
      s.className.includes("max-w-full"),
    );
    expect(chip).toBeDefined();
    // Full pattern survives in the DOM (selectable) and in the hover title.
    expect(chip!.querySelector(".truncate")?.textContent).toBe(pattern);
    expect(chip!.getAttribute("data-tip")).toBe(pattern);
    act(() => root.unmount());
  });
});

describe("ToolCard path chip", () => {
  it("clips a long slash-free basename instead of widening the card (#934)", () => {
    const base =
      'x.json?q={a:[.A[]|select(.name|test("Credential|Password"))],b:[.B[]|select(.name|test("UserName|Password"))]}';
    const value = `schema/${base}`;
    const { el, root } = renderCard(
      tool({ name: "Read", args: { path: value }, resultText: "ok" }),
    );

    const chip = [...el.querySelectorAll<HTMLElement>("span[title]")].find(
      (s) => s.getAttribute("title") === value,
    );
    expect(chip).toBeDefined();
    const [dir, basename] = [...chip!.children] as HTMLElement[];
    expect(dir!.textContent).toBe("schema/");
    expect(basename!.textContent).toBe(base);
    // The basename may never exceed the chip: capped at its width and ellipsized.
    expect(basename!.classList.contains("max-w-full")).toBe(true);
    expect(basename!.classList.contains("truncate")).toBe(true);
    act(() => root.unmount());
  });
});

describe("ToolCard streaming partials", () => {
  it("a write partial highlights through the incremental hook", () => {
    const partialText = "<html><body>streaming…";
    const { root } = renderCard(
      tool({
        name: "Write",
        status: "running",
        args: { content: "<p>hi</p>", file_path: "index.html" },
        partialText,
      }),
    );

    // Two live surfaces (the write draft and the partial) now take the
    // incremental path; the one-shot hook must see neither.
    expect(incrementalCalls.length).toBe(2);
    expect(highlightCalls).toHaveLength(0);
    expect(incrementalCalls.every((c) => c.lang === "html")).toBe(true);
    expect(incrementalCalls.at(-1)).toMatchObject({ code: partialText, enabled: true });
    act(() => root.unmount());
  });

  it("a bash partial stays on the pinned plain slab with autolinks", () => {
    const { el, root } = renderCard(
      tool({ name: "Bash", status: "running", partialText: "PING https://example.com" }),
    );

    expect(el.querySelector('a[role="link"]')).not.toBeNull();
    expect(el.textContent).toContain("streaming");
    expect(highlightCalls).toHaveLength(0);
    expect(incrementalCalls).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("ToolCard incremental stream budgets", () => {
  // Multiline content: the plan screenshot case (issue #369). Lines stay
  // under the physical-line guard so only the char budget decides.
  const multiline = (chars: number) => `${"a".repeat(40)}\n`.repeat(Math.ceil(chars / 41)).slice(0, chars);

  it("an html draft above the one-shot cap and under the stream cap renders token spans", () => {
    const code = multiline(HIGHLIGHT_CHAR_CAP + 1);
    const { el, root } = renderCard(
      tool({ name: "Write", status: "running", args: { content: code, file_path: "plan.html" } }),
    );

    expect(incrementalCalls.at(-1)).toMatchObject({ code, lang: "html", enabled: true });
    const tokened = [...el.querySelectorAll<HTMLElement>("pre span")].find(
      (s) => s.style.color === "rgb(170, 187, 204)",
    );
    expect(tokened?.textContent).toBe("a".repeat(40));
    act(() => root.unmount());
  });

  it("exactly the stream cap renders plain", () => {
    const code = multiline(STREAM_HIGHLIGHT_CHAR_CAP);
    const { el, root } = renderCard(
      tool({ name: "Write", status: "running", args: { content: code, file_path: "plan.html" } }),
    );

    expect(incrementalCalls.at(-1)?.enabled).toBe(true);
    expect(el.querySelector("pre span[style]")).toBeNull();
    expect(el.textContent).toContain(code.slice(0, 100));
    act(() => root.unmount());
  });

  it("a physical line at the line cap renders plain even under the char cap", () => {
    const code = `ok\n${"z".repeat(STREAM_HIGHLIGHT_LINE_CAP)}`;
    const { el, root } = renderCard(
      tool({ name: "Write", status: "running", args: { content: code, file_path: "plan.html" } }),
    );

    expect(el.querySelector("pre span[style]")).toBeNull();
    expect(el.textContent).toContain("ok");
    act(() => root.unmount());
  });

  it("an unknown extension stays plain through the incremental hook", () => {
    const { el, root } = renderCard(
      tool({
        name: "Write",
        status: "running",
        args: { content: "hello\nworld", file_path: "notes.xyz123" },
      }),
    );

    expect(incrementalCalls.at(-1)?.lang).toBe("xyz123");
    expect(el.querySelector("pre span[style]")).toBeNull();
    expect(el.textContent).toContain("hello");
    act(() => root.unmount());
  });

  it("an unchanged stable row's DOM node survives a tail update", () => {
    const first = tool({
      name: "Write",
      status: "running",
      args: { content: "aaa\nbbb", file_path: "p.html" },
    });
    const { el, root } = renderCard(first);
    const stableNode = el.querySelector("pre")!.firstElementChild!;

    act(() =>
      root.render(
        <ToolCard
          item={tool({
            name: "Write",
            status: "running",
            args: { content: "aaa\nccc", file_path: "p.html" },
          })}
        />,
      ),
    );

    expect(el.querySelector("pre")!.firstElementChild).toBe(stableNode);
    expect(el.textContent).toContain("ccc");
    act(() => root.unmount());
  });
});

describe("tool result images (issue #520)", () => {
  it("renders an image-only result as an expanded body with a data-URI img", () => {
    const { el, root } = renderCard(
      tool({ resultText: "", images: [{ data: "AAAB", mimeType: "image/png" }] }),
    );
    // Chevron present (hasBody) and body open by default (not long output).
    expect(el.querySelector("button svg")).not.toBeNull();
    const imgs = [...el.querySelectorAll("img")];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute("src")).toBe("data:image/png;base64,AAAB");
    expect(imgs[0]?.getAttribute("alt")).toBe("Tool result image 1");
    act(() => root.unmount());
  });

  it("renders the prose slab and the image strip together", () => {
    const { el, root } = renderCard(
      tool({
        resultText: "captured two frames",
        images: [
          { data: "AAAB", mimeType: "image/jpeg" },
          { data: "BBAC", mimeType: "image/png" },
        ],
      }),
    );
    expect(el.textContent).toContain("captured two frames");
    const imgs = [...el.querySelectorAll("img")];
    expect(imgs).toHaveLength(2);
    // The title moved onto the enlarge button around the img.
    const triggers = [...el.querySelectorAll("button")].filter(
      (b) => b.querySelector("img") !== null,
    );
    expect(triggers[1]?.getAttribute("title")).toContain("2 of 2");
    act(() => root.unmount());
  });

  it("dispatches the viewer event with every image in order and the clicked index (issue #645)", () => {
    const seen: Array<{ detail?: { images: { src: string }[]; index: number } }> = [];
    const onOpen = (e: Event): void => {
      seen.push({ detail: (e as CustomEvent).detail });
    };
    window.addEventListener("omp-ui:image-viewer", onOpen);
    try {
      const { el, root } = renderCard(
        tool({
          resultText: "captured two frames",
          images: [
            { data: "AAAB", mimeType: "image/png" },
            { data: "BBAC", mimeType: "image/jpeg" },
          ],
        }),
      );
      const triggers = [...el.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => b.querySelector("img") !== null,
      );
      expect(triggers).toHaveLength(2);
      act(() => triggers[0]!.click());
      expect(seen).toHaveLength(1);
      expect(seen[0]!.detail?.index).toBe(0);
      expect(seen[0]!.detail?.images.map((i) => i.src)).toEqual([
        "data:image/png;base64,AAAB",
        "data:image/jpeg;base64,BBAC",
      ]);
      act(() => root.unmount());
    } finally {
      window.removeEventListener("omp-ui:image-viewer", onOpen);
    }
  });
});

describe("generate_image captions (issue #672)", () => {
  it("renders model, dimensions, and quality under the thumbnail", () => {
    const { el, root } = renderCard(
      tool({
        resultText: "Generated 1 image(s)",
        imageModel: "gpt-image-1",
        images: [
          { data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" },
        ],
      }),
    );
    const caption = [...el.querySelectorAll("span")].find((s) =>
      s.textContent?.includes("gpt-image-1"),
    );
    expect(caption?.textContent).toBe("gpt-image-1 · 1024 × 1536 px · high");
    act(() => root.unmount());
  });

  it("renders no caption when provenance is absent (strip identical to today)", () => {
    const { el, root } = renderCard(
      tool({ resultText: "", images: [{ data: "AAAB", mimeType: "image/png" }] }),
    );
    const imgs = [...el.querySelectorAll("img")];
    expect(imgs).toHaveLength(1);
    // No caption span rides under the thumbnail's column wrapper.
    expect(imgs[0]!.parentElement!.parentElement!.textContent).toBe("");
    act(() => root.unmount());
  });

  it("degrades an unparseable size to the raw provider string", () => {
    const { el, root } = renderCard(
      tool({
        imageModel: "dall-e-3",
        images: [{ data: "AAAB", mimeType: "image/png", size: "hd-portrait" }],
      }),
    );
    expect(el.textContent).toContain("dall-e-3 · hd-portrait");
    act(() => root.unmount());
  });

  it("dispatches the viewer event with model and quality on each image", () => {
    const seen: Array<{
      detail?: { images: Array<{ src: string; model?: string; quality?: string }>; index: number };
    }> = [];
    const onOpen = (e: Event): void => {
      seen.push({ detail: (e as CustomEvent).detail });
    };
    window.addEventListener("omp-ui:image-viewer", onOpen);
    try {
      const { el, root } = renderCard(
        tool({
          imageModel: "gpt-image-1",
          images: [
            { data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" },
          ],
        }),
      );
      const trigger = [...el.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.querySelector("img") !== null,
      )!;
      act(() => trigger.click());
      expect(seen).toHaveLength(1);
      expect(seen[0]!.detail?.images[0]).toMatchObject({
        src: "data:image/webp;base64,AAAB",
        model: "gpt-image-1",
        quality: "high",
      });
      act(() => root.unmount());
    } finally {
      window.removeEventListener("omp-ui:image-viewer", onOpen);
    }
  });
});

describe("ToolCard edit rejection reason (issue #953)", () => {
  const reasonChip = (el: HTMLElement) =>
    el.querySelector<HTMLElement>('span[data-tip^="Why omp refused this edit"]');

  it("labels a failed edit with omp's reason, humanizing an unknown kind", () => {
    for (const [kind, label] of [["stale_tag", "stale tag"], ["future_kind", "future kind"]] as const) {
      const { el, root } = renderCard(tool({ name: "edit", status: "error", errorKind: kind, resultText: "rejected" }));
      expect(reasonChip(el)?.textContent).toBe(label);
      expect(reasonChip(el)?.getAttribute("data-tip")).toBe(`Why omp refused this edit: ${kind}`);
      act(() => root.unmount());
    }
  });

  it("shows no reason on a card that did not fail", () => {
    const { el, root } = renderCard(tool({ name: "edit", status: "done", errorKind: "stale_tag", resultText: "ok" }));
    expect(reasonChip(el)).toBeNull();
    act(() => root.unmount());
  });
});

describe("ToolCard task files (issue #975)", () => {
  it("shows each file-backed item's path with the SHA-256 recorded for that item", () => {
    const sha = "1d2bba0563c367e5b113bdb150f48bfabd28f03abd6f66236a5f80fe1f848cd8";
    const { el, root } = renderCard(
      tool({
        name: "task",
        args: {
          context: "smoke",
          tasks: [
            { name: "Inline", task: "do the inline thing" },
            { name: "Pine", agent: "task", taskFile: "/tmp/briefs/pine.md" },
          ],
        },
        // Recorded for item 1 only; item 0 has no file.
        taskFiles: [{ index: 1, path: "/tmp/briefs/pine.md", sha256: sha }],
      }),
    );
    const text = el.textContent ?? "";
    expect(text).toContain("task file");
    expect(text).toContain("Pine");
    expect(el.querySelector('[title="/tmp/briefs/pine.md"]')).not.toBeNull();
    const hash = el.querySelector<HTMLElement>(`[data-tip$="${sha}"]`);
    expect(hash?.textContent).toBe(`sha256 ${sha.slice(0, 12)}`);
    act(() => root.unmount());
  });

  it("shows a flat taskFile before omp has recorded a hash", () => {
    const { el, root } = renderCard(
      tool({ name: "task", status: "running", args: { agent: "task", taskFile: "local://brief.md" } }),
    );
    expect(el.querySelector('[title="local://brief.md"]')).not.toBeNull();
    expect(el.textContent).not.toContain("sha256");
    act(() => root.unmount());
  });
});

describe("ToolCard task stages (issue #1201)", () => {
  it("renders a flat steps spawn as one numbered ordered list", () => {
    const { el, root } = renderCard(
      tool({
        name: "task",
        status: "running",
        args: { agent: "scout", steps: ["read the failing test", "fix the parser", "run the suite"] },
      }),
    );
    const list = el.querySelector("ol");
    expect(list).not.toBeNull();
    expect([...list!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "1read the failing test",
      "2fix the parser",
      "3run the suite",
    ]);
    expect(el.textContent).toContain("stages");
    expect(el.textContent).toContain("scout");
    act(() => root.unmount());
  });

  it("renders each batch item's steps under its name chip, unlabelled items as #N", () => {
    const { el, root } = renderCard(
      tool({
        name: "task",
        args: {
          context: "shared goal",
          tasks: [
            { name: "Recon", agent: "scout", steps: ["map the module", "list callers"] },
            { agent: "task", steps: ["only stage"] },
          ],
        },
      }),
    );
    const text = el.textContent ?? "";
    expect(text).toContain("Recon");
    expect(text).toContain("#2");
    expect(text).toContain("map the module");
    expect(text).toContain("list callers");
    expect(text).toContain("only stage");
    act(() => root.unmount());
  });

  it("drops stage entries still streaming in as non-strings", () => {
    const { el, root } = renderCard(
      tool({ name: "task", status: "running", args: { agent: "task", steps: ["first stage", null] } }),
    );
    const items = [...el.querySelectorAll("ol li")];
    expect(items.map((li) => li.textContent)).toEqual(["1first stage"]);
    act(() => root.unmount());
  });

  it("a legacy task spawn renders its prompt slab exactly as before, with no stages block", () => {
    const { el, root } = renderCard(
      tool({ name: "task", args: { agent: "task", task: "fix the flaky retry" } }),
    );
    expect(el.querySelector("ol")).toBeNull();
    expect(el.textContent).not.toContain("stages");
    expect(el.textContent).toContain("fix the flaky retry");
    act(() => root.unmount());
  });

  it("a call with neither task nor steps keeps the generic arguments disclosure", () => {
    const { el, root } = renderCard(
      tool({ name: "task", args: { tasks: [{ agent: "task" }] } }),
    );
    expect(el.querySelector("ol")).toBeNull();
    expect(el.textContent).not.toContain("stages");
    act(() => root.unmount());
  });
});

describe("ToolCard bash minimizer provenance", () => {
  it("renders the filter and humanized byte counts when omp minimized the output", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "git log" },
        resultText: "trimmed",
        minimized: { filter: "git", inputBytes: 123_290, outputBytes: 3_277 },
      }),
    );
    expect(el.textContent).toContain("Minimized: git 120.4KB → 3.2KB");
    act(() => root.unmount());
  });

  it("renders no minimizer line when omp recorded none", () => {
    const { el, root } = renderCard(
      tool({ name: "bash", args: { command: "git log" }, resultText: "raw" }),
    );
    expect(el.textContent).not.toContain("Minimized");
    act(() => root.unmount());
  });
});

describe("ToolCard bash execution directory (issue #1093)", () => {
  it("shows the resolved directory omp reported beside the untouched command", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "pwd" },
        cwd: "/repo/packages/core",
        resultText: "/repo/packages/core",
      }),
    );
    expect(el.textContent).toContain("cwd");
    expect(el.textContent).toContain("/repo/packages/core");
    expect(el.textContent).not.toContain("requested");
    // The slab keeps the model's raw command; no reconstructed `cd` prefix.
    const slab = el.querySelector("pre")!;
    expect(slab.textContent).toBe("pwd");
    act(() => root.unmount());
  });

  it("labels an args-only directory as requested, not resolved", () => {
    const { el, root } = renderCard(
      tool({ name: "bash", args: { command: "pwd", cwd: "/other" }, resultText: "/other" }),
    );
    expect(el.textContent).toContain("cwd (requested)");
    expect(el.textContent).toContain("/other");
    act(() => root.unmount());
  });

  it("prefers the resolved directory over the request when omp reports both", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "pwd", cwd: "/requested" },
        cwd: "/resolved/deeper",
        resultText: "/resolved/deeper",
      }),
    );
    expect(el.textContent).toContain("cwd");
    expect(el.textContent).not.toContain("requested");
    expect(el.textContent).toContain("/resolved/deeper");
    expect(el.textContent).not.toContain("/requested");
    act(() => root.unmount());
  });

  it("never duplicates a hoisted cd onto a command that already carries one", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "cd /other && pwd" },
        cwd: "/other",
        resultText: "/other",
      }),
    );
    const slab = el.querySelector("pre")!;
    expect(slab.textContent).toBe("cd /other && pwd");
    // The directory appears once, as its own row — not woven into the command.
    expect(el.textContent.match(/\/other/g)!.length).toBeGreaterThanOrEqual(2);
    expect(slab.textContent.match(/cd /g)!.length).toBe(1);
    act(() => root.unmount());
  });

  it("shows no directory row for older results without cwd metadata", () => {
    const { el, root } = renderCard(
      tool({ name: "bash", args: { command: "git log" }, resultText: "raw" }),
    );
    expect(el.textContent).not.toContain("cwd");
    act(() => root.unmount());
  });

  it("invents nothing from a malformed args cwd", () => {
    const { el, root } = renderCard(
      tool({ name: "bash", args: { command: "git log", cwd: "   " }, resultText: "raw" }),
    );
    expect(el.textContent).not.toContain("cwd");
    act(() => root.unmount());
  });

  it("renders a running card whose only content is the streamed directory", () => {
    const { el, root } = renderCard(
      tool({ name: "bash", args: undefined, status: "running", cwd: "/work/tree" }),
    );
    // A metadata-only update on an args-less card still earns a body: the
    // disclosure chevron exists and the row is reachable after expansion.
    const header = el.querySelector("button")!;
    if (!el.textContent!.includes("/work/tree")) act(() => header.click());
    expect(el.textContent).toContain("/work/tree");
    act(() => root.unmount());
  });

});

describe("ToolCard tool-result truncation", () => {
  it("keeps a truncation-only update accessible after collapsing and expanding", () => {
    const { el, root } = renderCard(tool({
      name: "bash", status: "running", args: undefined,
      toolTruncation: { truncation: { direction: "middle", truncatedBy: "middle", elidedLines: 40 } },
    }));
    const header = el.querySelector("button")!;
    expect(el.textContent).toContain("Middle elided: 40 lines");
    act(() => header.click());
    expect(el.textContent).not.toContain("Middle elided: 40 lines");
    act(() => header.click());
    expect(el.textContent).toContain("Middle elided: 40 lines");
    act(() => root.unmount());
  });

  it("shows middle elision and column limits without removing recovery instructions", () => {
    const notice = "[Some lines truncated. Use artifact://a1:raw:17 to recover.]";
    const { el, root } = renderCard(tool({
      name: "bash",
      resultText: notice,
      minimized: { filter: "git", inputBytes: 123_290, outputBytes: 3_277 },
      toolTruncation: {
        truncation: { direction: "middle", truncatedBy: "middle", elidedLines: 4120, elidedBytes: 319488 },
        columnTruncated: { maxColumn: 2000, unit: "bytes" },
      },
    }));
    expect(el.textContent).toContain(`Middle elided: 4,120 lines (${formatBytes(319488)})`);
    expect(el.textContent).toContain("Column cut: maxColumn 2,000 · UTF-8 bytes per line");
    expect(el.textContent).toContain("Minimized: git 120.4KB → 3.2KB");
    expect(el.textContent).toContain(notice);
    act(() => root.unmount());
  });

  it.each([
    ["head", "Tail elided"],
    ["tail", "Head elided"],
  ] as const)("labels the omitted side when omp retained the %s", (direction, label) => {
    const { el, root } = renderCard(tool({
      name: "bash",
      resultText: "preview",
      toolTruncation: { truncation: { direction, truncatedBy: "bytes", elidedBytes: 2048 } },
    }));
    expect(el.textContent).toContain(`${label}: ${formatBytes(2048)}`);
    expect(el.textContent).not.toContain("Column cut");
    act(() => root.unmount());
  });

  it.each([
    [undefined, "Column cut: maxColumn 80"],
    ["chars", "Column cut: maxColumn 80 · UTF-16 characters per line"],
  ] as const)("does not invent a byte unit for %s column metadata", (unit, expected) => {
    const { el, root } = renderCard(tool({
      name: "bash",
      resultText: "preview",
      toolTruncation: { columnTruncated: { maxColumn: 80, ...(unit ? { unit } : {}) } },
    }));
    expect(el.textContent).toContain(expected);
    expect(el.textContent).not.toContain("UTF-8");
    expect(el.textContent).not.toContain("elided");
    act(() => root.unmount());
  });


  it("adds no truncation facts without metadata", () => {
    const { el, root } = renderCard(tool({ name: "bash", resultText: "original output" }));
    expect(el.textContent).not.toContain("elided");
    expect(el.textContent).not.toContain("Column cut");
    act(() => root.unmount());
  });
});

describe("ToolCard web-search provider failures", () => {
  it("keeps fallback failures visible with a successful check and collapsed body/output", () => {
    const reason = `request failed: ${"x".repeat(200)}`;
    const { el, root } = renderCard(tool({
      name: "web_search",
      resultText: Array.from({ length: 13 }, (_, i) => `result ${i}`).join("\n"),
      providerFailures: [{ provider: "exa", label: "Exa", reason, status: 429 }],
    }));
    const expected = `Exa — ${reason} (status 429)`;
    const header = el.querySelector("button")!;
    expect(header.querySelector("svg.text-signal")).not.toBeNull();
    expect(header.textContent).not.toContain("Error");
    expect(el.querySelector("pre")).toBeNull();
    expect(el.textContent).toContain(expected);
    const chip = [...el.querySelectorAll("span.text-rose")].find((span) => span.textContent === expected)!;
    expect(chip).toBeDefined();
    expect(chip.classList.contains("max-w-full")).toBe(true);
    expect(chip.classList.contains("whitespace-normal")).toBe(true);
    expect(chip.firstElementChild?.classList.contains("[overflow-wrap:anywhere]")).toBe(true);

    act(() => header.click());
    expect(el.textContent).toContain("Show output · 13 lines");
    expect(el.querySelector("pre")).toBeNull();
    expect(el.textContent).toContain(expected);
    act(() => header.click());
    expect(el.textContent).not.toContain("Show output");
    expect(el.textContent).toContain(expected);
    act(() => root.unmount());
  });

  it("preserves the all-failed error verdict and shows each provider's reason", () => {
    const { el, root } = renderCard(tool({
      name: "web_search",
      status: "error",
      resultText: "All providers failed",
      providerFailures: [
        { provider: "exa", label: "Exa", reason: "rate limited", status: 429 },
        { provider: "brave", label: "Brave", reason: "credential missing" },
      ],
    }));
    const header = el.querySelector("button")!;
    expect(header.textContent).toContain("Error");
    expect(header.querySelector("svg.text-signal")).toBeNull();
    expect(el.textContent).toContain("Exa — rate limited (status 429)");
    expect(el.textContent).toContain("Brave — credential missing");
    expect(el.querySelector("pre.text-rose")?.textContent).toBe("All providers failed");
    act(() => root.unmount());
  });

  it.each([
    [undefined, "Exa — empty response"],
    [204, "Exa — empty response (status 204)"],
  ] as const)("renders a failure with status %s without reclassifying success", (status, expected) => {
    const { el, root } = renderCard(tool({
      name: "web_search",
      providerFailures: [{ provider: "exa", label: "Exa", reason: "empty response", ...(status === undefined ? {} : { status }) }],
    }));
    expect(el.textContent).toContain(expected);
    expect(el.querySelector("button svg.text-signal")).not.toBeNull();
    if (status === undefined) expect(el.textContent).not.toContain("(status");
    act(() => root.unmount());
  });

  it.each([undefined, []])("leaves legacy searches without failure metadata unchanged (%s)", (providerFailures) => {
    const { el, root } = renderCard(tool({ name: "web_search", resultText: "Search results", providerFailures }));
    expect(el.querySelector("span.text-rose")).toBeNull();
    expect(el.querySelector("button svg.text-signal")).not.toBeNull();
    expect(el.textContent).toContain("Search results");
    act(() => root.unmount());
  });

  it("does not decorate other tools with provider failures", () => {
    const { el, root } = renderCard(tool({
      name: "bash",
      providerFailures: [{ provider: "exa", label: "Exa", reason: "unavailable" }],
    }));
    expect(el.textContent).not.toContain("Exa");
    expect(el.querySelector("span.text-rose")).toBeNull();
    act(() => root.unmount());
  });

});

describe("ToolCard ask answers (issue #1203)", () => {
  const html = '<form><fieldset><legend>Session store</legend><input name="db"></fieldset></form>';

  it("renders each question over its submitted answer and hides the raw form source", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        args: { html },
        resultText: "User answers:\n{\n  \"db\": \"sqlite\"\n}",
        askFacts: { answers: [{ name: "db", question: "Session store", answer: "SQLite" }], timedOut: false },
      }),
    );
    const text = el.textContent ?? "";
    expect(text).toContain("Session store");
    expect(text).toContain("SQLite");
    // The form markup never reads inline; it lives only behind the disclosure.
    expect(text).not.toContain("<form>");
    expect(text).not.toContain("fieldset");
    expect(text).toContain("all arguments");
    // The answered body replaces omp's model-facing restatement.
    expect(text).not.toContain("User answers:");
    act(() => root.unmount());
  });

  it("renders a multi-select answer as a list and marks skipped fields", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        args: { html },
        askFacts: {
          answers: [
            { name: "tags", question: "Tags", answer: ["retry", "cache"] },
            { name: "notes", question: "Anything else?", answer: "" },
          ],
          timedOut: false,
        },
      }),
    );
    const items = [...el.querySelectorAll("ul li")].map((li) => li.textContent);
    expect(items).toEqual(["retry", "cache"]);
    expect(el.textContent).toContain("Anything else?");
    expect(el.textContent).toContain("(no answer)");
    act(() => root.unmount());
  });

  it("shows option notes under their answer and a timed-out chip on the header", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        args: { html },
        askFacts: {
          answers: [{ name: "db", question: "Session store", answer: "SQLite" }],
          notes: [{ name: "db", option: "SQLite", text: "one file, no service" }],
          timedOut: true,
        },
      }),
    );
    const text = el.textContent ?? "";
    expect(text).toContain("SQLite: one file, no service");
    expect(text).toContain("Timed out");
    expect(text).toContain("Auto-selected after timeout — not a user choice");
    act(() => root.unmount());
  });

  it("a running ask waits with a pending line instead of the form source", () => {
    const { el, root } = renderCard(
      tool({ name: "ask", status: "running", executionStarted: true, args: { html } }),
    );
    expect(el.textContent).toContain("Waiting for your answer…");
    // The form source stays behind the disclosure, never inline.
    expect(el.textContent).not.toContain("<form>");
    expect(el.textContent).toContain("all arguments");
    act(() => root.unmount());
  });

  it("a legacy ask without parsed facts keeps the ordinary argument views", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        args: { questions: [{ id: "q1", question: "Which?", options: [{ label: "A" }] }] },
        resultText: "User answers:\nA",
      }),
    );
    // questions[] is a complex arg: the disclosure carries it, no raw row dump.
    expect(el.textContent).toContain("all arguments");
    expect(el.textContent).not.toContain("Which?");
    // With no parsed facts the result text still shows.
    expect(el.textContent).toContain("User answers:");
    act(() => root.unmount());
  });
});

describe("ToolCard tool-command nesting and brief labels (issue #1274)", () => {
  it("renders one row per command dispatch with its exit status under the bash card", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        resultText: "done",
        toolCommands: [
          { tool: "lsp", mode: "help", exitCode: 0 },
          { tool: "read", mode: "execute", exitCode: 1, args: { path: "a.ts" } },
        ],
      }),
    );
    const rows = [...el.querySelectorAll("[data-tool-command]")];
    expect(rows.map((row) => row.getAttribute("data-tool-command"))).toEqual(["lsp", "read"]);
    expect(rows[0]?.textContent).toContain("help");
    expect(rows[1]?.textContent).toContain("exit 1");
    act(() => root.unmount());
  });

  it("keeps a run with no dispatches row-free, exactly the pre-19.1 card", () => {
    const { el, root } = renderCard(tool({ name: "bash", resultText: "done" }));
    expect(el.querySelector("[data-tool-command]")).toBeNull();
    expect(el.textContent).not.toContain("tool commands");
    act(() => root.unmount());
  });

  it("shows the brief intent label while running and the full intent once settled", () => {
    const running = renderCard(
      tool({ name: "read", status: "running", intent: "Reading config.json: 3 top-level keys" }),
    );
    const headerText = running.el.querySelector("button")?.textContent ?? "";
    expect(headerText).toContain("Reading config.json");
    expect(headerText).not.toContain("3 top-level keys");
    expect(running.el.querySelector("span[title]")?.getAttribute("title")).toBe(
      "Reading config.json: 3 top-level keys",
    );
    act(() => running.root.unmount());

    // Before tool_execution_start, streamed intent arrives in args.i.
    const streamedArgs = renderCard(
      tool({
        name: "read",
        status: "running",
        args: { i: "Reading config.json: 3 top-level keys", path: "config.json" },
      }),
    );
    const streamedHeader = streamedArgs.el.querySelector("button")?.textContent ?? "";
    expect(streamedHeader).toContain("Reading config.json");
    expect(streamedHeader).not.toContain("3 top-level keys");
    expect(streamedArgs.el.querySelector("span[title]")?.getAttribute("title")).toBe(
      "Reading config.json: 3 top-level keys",
    );
    act(() => streamedArgs.root.unmount());

    const longIntent = `Reading config.json: ${"detail ".repeat(20)}end`;
    const settled = renderCard(
      tool({ name: "read", status: "done", args: { i: longIntent, path: "config.json" } }),
    );
    expect(settled.el.textContent).toContain(longIntent);
    act(() => settled.root.unmount());
  });

  it("does not render toolCommands rows on non-bash tools", () => {
    const { el, root } = renderCard(
      tool({
        name: "write",
        resultText: "done",
        toolCommands: [{ tool: "lsp", mode: "help", exitCode: 0 }],
      }),
    );
    expect(el.querySelector("[data-tool-command]")).toBeNull();
    act(() => root.unmount());
  });
});

describe("toolIntentLabel precedence (issue #1274)", () => {
  it("prefers the explicit wire label over the derived colon split while running", () => {
    const { el, root } = renderCard(
      tool({
        name: "read",
        status: "running",
        intent: "Reading config.json: 3 top-level keys",
        toolIntentLabel: "Checking config",
      }),
    );
    const header = el.querySelector("button")?.textContent ?? "";
    expect(header).toContain("Checking config");
    expect(header).not.toContain("Reading config.json");
    // The tooltip keeps the full intent text.
    expect(el.querySelector("span[title]")?.getAttribute("title")).toBe(
      "Reading config.json: 3 top-level keys",
    );
    act(() => root.unmount());
  });

  it("falls back to the derived split when no wire label arrives (19.0.1 wire)", () => {
    const { el, root } = renderCard(
      tool({ name: "read", status: "running", intent: "Reading config.json: 3 top-level keys" }),
    );
    expect(el.querySelector("button")?.textContent).toContain("Reading config.json");
    act(() => root.unmount());
  });

  it("ignores an empty wire label — an empty slice never wins", () => {
    const { el, root } = renderCard(
      tool({ name: "read", status: "running", intent: "Reading config.json: 3 lines", toolIntentLabel: "" }),
    );
    expect(el.querySelector("button")?.textContent).toContain("Reading config.json");
    act(() => root.unmount());
  });

  it("shows the full intent once settled even with a wire label", () => {
    const { el, root } = renderCard(
      tool({
        name: "read",
        status: "done",
        intent: "Reading config.json: 3 lines",
        toolIntentLabel: "Checking config",
        resultText: "ok",
      }),
    );
    expect(el.textContent).toContain("Reading config.json: 3 lines");
    expect(el.textContent).not.toContain("Checking config");
    act(() => root.unmount());
  });

  it("exposes aria-expanded on the header when the card has a body and omits it when empty (#1423)", () => {
    const withBody = renderCard(tool({ name: "bash", status: "done", resultText: "ok" }));
    const header = withBody.el.querySelector("button")!;
    expect(header.getAttribute("aria-expanded")).toBe("true");
    act(() => header.click());
    expect(header.getAttribute("aria-expanded")).toBe("false");
    act(() => withBody.root.unmount());

    const empty = renderCard(tool({ name: "noop", args: undefined, status: "done" }));
    expect(empty.el.querySelector("button")!.getAttribute("aria-expanded")).toBeNull();
    act(() => empty.root.unmount());
  });
});

describe("ToolCard subagent model chips (issue #1513)", () => {
  it("shows the settled spawn's model with a fallback title", () => {
    const { el, root } = renderCard(
      tool({
        name: "task",
        args: { agent: "scout", task: "dig" },
        taskModels: [{ index: 0, model: "litellm/GLM-5.3-Flash", fallback: true }],
      }),
    );
    const chip = el.querySelector<HTMLElement>('[data-tip="Served by a model fallback: litellm/GLM-5.3-Flash"]');
    expect(chip?.textContent).toBe("litellm/GLM-5.3-Flash");
    act(() => root.unmount());
  });

  it("labels each chip by spawn in a batch and stays plain for the primary model", () => {
    const { el, root } = renderCard(
      tool({
        name: "task",
        args: { tasks: [{ name: "Inline", task: "a" }, { name: "Pine", task: "b" }] },
        taskModels: [
          { index: 0, model: "openrouter/anthropic/claude-opus-5.5", fallback: false },
          { index: 1, model: "litellm/Qwen3.8-Flash-Next", fallback: false },
        ],
      }),
    );
    const chip = el.querySelector<HTMLElement>('[data-tip="Model this subagent ran on: litellm/Qwen3.8-Flash-Next"]');
    expect(chip?.textContent).toBe("Pine litellm/Qwen3.8-Flash-Next");
    expect(el.textContent).toContain("Inline openrouter/anthropic/claude-opus-5.5");
    act(() => root.unmount());
  });

  it("renders no chip for an older omp result with no model rows", () => {
    const { el, root } = renderCard(tool({ name: "task", args: { agent: "scout", task: "dig" } }));
    expect(el.textContent).not.toContain("ran on");
    expect(el.querySelector("[data-tip^=\"Model this subagent\"]")).toBeNull();
    act(() => root.unmount());
  });
});

describe("ToolCard Work Tape bashPrograms (issue #1623)", () => {
  const programs = [
    { name: "rg", command: "rg foo src", startMs: 0, durationMs: 42, exitCode: 0, state: "ok" as const, runs: 2 },
    { name: "python3", command: "python3 parse.py", startMs: 50, state: "running" as const },
    { name: "sed", command: "sed -i s/a/b/ x", startMs: 100, durationMs: 15, exitCode: 2, state: "fail" as const },
  ];

  it("uses multi-program title fallback when no intent is set and preserves argSummary in title tooltip", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "rg foo src | python3 parse.py" },
        bashPrograms: programs,
      }),
    );
    const headlineSpan = el.querySelector<HTMLElement>("button span.truncate");
    expect(headlineSpan?.textContent).toBe("rg ×2 · python3 · sed");
    expect(headlineSpan?.getAttribute("title")).toBe("rg foo src | python3 parse.py");
    act(() => root.unmount());
  });

  it("keeps explicit intent headline ahead of bashPrograms title", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        intent: "Scanning source files",
        args: { command: "rg foo src | python3 parse.py" },
        bashPrograms: programs,
      }),
    );
    const headlineSpan = el.querySelector<HTMLElement>("button span.truncate");
    expect(headlineSpan?.textContent).toBe("Scanning source files");
    act(() => root.unmount());
  });

  it("renders BashProgramRows with timing, runs chip, exit code, and running state beside ToolCommandRows", () => {
    const { el, root } = renderCard(
      tool({
        name: "bash",
        args: { command: "rg foo src | python3 parse.py" },
        toolCommands: [{ tool: "grep", mode: "execute", exitCode: 0 }],
        bashPrograms: programs,
      }),
    );
    expect(el.querySelectorAll("[data-tool-command]")).toHaveLength(1);
    const rows = el.querySelectorAll<HTMLElement>("[data-bash-program]");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.getAttribute("data-bash-program")).toBe("rg");
    expect(rows[0]!.textContent).toContain("×2");
    expect(rows[0]!.textContent).toContain("42ms");
    expect(rows[1]!.querySelector('[title="Running"]')).not.toBeNull();
    expect(rows[2]!.textContent).toContain("exit 2");
    act(() => root.unmount());
  });
});

describe("ToolCard streaming ask form preview (issue #1624)", () => {
  it("renders AskDraftPreview and parsed headline while streaming before execution starts", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        status: "running",
        executionStarted: false,
        args: {
          html: '<form><fieldset><legend>Choose deployment target</legend><label><input type="radio" name="env" value="prod"> Production</label><label><input type="rad',
        },
      }),
    );
    expect(el.textContent).toContain("Choose deployment target");
    expect(el.textContent).toContain("Writing form…");
    expect(el.textContent).toContain("Production");
    expect(el.textContent).not.toContain("Waiting for your answer…");
    expect(el.querySelector("[data-ask-draft-preview]")).not.toBeNull();
    act(() => root.unmount());
  });

  it("switches to Waiting for your answer… once executionStarted is true", () => {
    const { el, root } = renderCard(
      tool({
        name: "ask",
        status: "running",
        executionStarted: true,
        args: {
          html: '<form><fieldset><legend>Choose deployment target</legend><label><input type="radio" name="env" value="prod"> Production</label></fieldset></form>',
        },
      }),
    );
    expect(el.querySelector("[data-ask-draft-preview]")).toBeNull();
    expect(el.textContent).toContain("Waiting for your answer…");
    expect(el.textContent).not.toContain("Writing form…");
    act(() => root.unmount());
  });
});

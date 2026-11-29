// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";
import {
  advanceStreamTextState,
  initStreamTextState,
  splitStreamDelta,
  STREAM_CHUNK_TTL_MS,
  STREAM_MAX_CHUNKS,
  STREAM_MAX_SEGMENTS_PER_DELTA,
  StreamText,
} from "./StreamText";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function renderNode(node: React.ReactNode): HTMLDivElement {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
});

describe("splitStreamDelta and advanceStreamTextState (#1426)", () => {
  it("splits multi-word deltas and long paths preserving exact whitespace and caps large dumps", () => {
    const parts = splitStreamDelta(" smooth streaming wave ");
    expect(parts.join("")).toBe(" smooth streaming wave ");
    expect(parts.length).toBeGreaterThan(1);

    const longPath = "packages/desktop/src/renderer/src/components/StreamText.tsx";
    const pathParts = splitStreamDelta(longPath);
    expect(pathParts.length).toBeGreaterThan(1);
    expect(pathParts.join("")).toBe(longPath);

    const many = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const capped = splitStreamDelta(many);
    expect(capped.length).toBeLessThanOrEqual(STREAM_MAX_SEGMENTS_PER_DELTA);
    expect(capped.join("")).toBe(many);
  });

  it("carries the wave cursor monotonically across adjacent flushes without lagging", () => {
    let state = initStreamTextState("Start", false, 1000, 0, true);
    state = advanceStreamTextState(state, "Start one two three four", 1100);
    const firstBatchLastStart = state.lastStartAt;
    expect(firstBatchLastStart).toBeGreaterThan(1100);

    // Next flush lands 40ms later while the previous batch's tail is still staggered ahead.
    const prevLen = state.chunks.length;
    state = advanceStreamTextState(state, "Start one two three four five six", 1140);
    const nextBatchFirst = state.chunks[prevLen]!;
    expect(nextBatchFirst.delayMs).toBeGreaterThan(0);
    expect(nextBatchFirst.delayMs).toBeLessThanOrEqual(110);
  });

  it("staggers word chunks with stable ids and folds expired chunks into settled prefix", () => {
    let state = initStreamTextState("Hello", false, 1000, 0, true);
    expect(state.settled).toBe("Hello");
    expect(state.chunks).toEqual([]);

    state = advanceStreamTextState(state, "Hello brave world", 1100);
    expect(state.settled).toBe("Hello");
    expect(state.chunks.map((c) => c.text).join("")).toBe(" brave world");
    expect(state.chunks.length).toBeGreaterThan(1);
    expect(state.chunks[0]!.delayMs).toBe(0);
    expect(state.chunks.at(-1)!.delayMs).toBeGreaterThan(0);

    const prevIds = state.chunks.map((c) => c.id);
    // Second delta preserves earlier chunk ids so active fades never restart.
    state = advanceStreamTextState(state, "Hello brave world!", 1200);
    expect(state.chunks.slice(0, prevIds.length).map((c) => c.id)).toEqual(prevIds);

    // Once the first batch passes TTL, its chunks fold into settled while the newer chunk stays live.
    state = advanceStreamTextState(state, "Hello brave world! More", 1100 + STREAM_CHUNK_TTL_MS);
    expect(state.settled).toBe("Hello brave world");
    expect(state.chunks.map((c) => c.text).join("")).toBe("! More");
  });

  it("caps concurrent chunks at STREAM_MAX_CHUNKS", () => {
    let state = initStreamTextState("", false, 0, 0, true);
    let text = "";
    for (let i = 0; i < STREAM_MAX_CHUNKS + 12; i += 1) {
      text += ` w${i}`;
      state = advanceStreamTextState(state, text, i * 10);
    }
    expect(state.chunks.length).toBeLessThanOrEqual(STREAM_MAX_CHUNKS);
    expect(state.settled + state.chunks.map((c) => c.text).join("")).toBe(text);
  });

  it("handles inline markdown restructuring gracefully without corrupting text", () => {
    let state = initStreamTextState("See **bo", false, 1000, 0, true);
    state = advanceStreamTextState(state, "See **bold", 1100);
    // Inline parser closes bold span so the plain text span shrinks to "See ".
    state = advanceStreamTextState(state, "See ", 1200);
    expect(state.settled).toBe("See ");
    expect(state.chunks).toEqual([]);
  });
});

describe("StreamText and Markdown streaming fade-in (#1426)", () => {
  it("fades appended deltas and lets in-flight and final words finish fading on settle before folding", () => {
    vi.useFakeTimers();
    const el = renderNode(<StreamText text="Initial text" active />);
    // Pre-existing text on mount does not fade when animateInitial is false.
    expect(el.querySelectorAll("[data-stream-chunk]")).toHaveLength(0);
    expect(el.textContent).toBe("Initial text");

    renderNode(<StreamText text="Initial text fades smoothly in" active />);
    const chunks = [...el.querySelectorAll<HTMLElement>("[data-stream-chunk]")];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.textContent).join("")).toBe(" fades smoothly in");
    expect(chunks.every((c) => c.className.includes("animate-stream-chunk"))).toBe(true);
    expect(chunks.some((c) => c.style.animationDelay !== "")).toBe(true);

    // Settling with a final trailing word keeps in-flight spans fading instead of snapping.
    renderNode(<StreamText text="Initial text fades smoothly in now." active={false} />);
    const settling = [...el.querySelectorAll<HTMLElement>("[data-stream-chunk]")];
    expect(settling.map((c) => c.textContent).join("")).toBe(" fades smoothly in now.");

    // Once the fade duration elapses, spans fold cleanly back to plain text.
    act(() => {
      vi.advanceTimersByTime(STREAM_CHUNK_TTL_MS + 50);
    });
    expect(el.querySelectorAll("[data-stream-chunk]")).toHaveLength(0);
    expect(el.textContent).toBe("Initial text fades smoothly in now.");
  });

  it("continues one unbroken wave across paragraphs and code blocks without mid-fade snaps", () => {
    vi.useFakeTimers();
    const el = renderNode(<Markdown text="First paragraph" streaming />);
    // Fresh short streaming reply animates its opening words smoothly.
    expect(el.querySelectorAll("[data-stream-chunk]").length).toBeGreaterThan(0);

    // Append words to paragraph 1, a code fence, and a second paragraph in the same flush.
    renderNode(
      <Markdown
        text={"First paragraph extended with words\n\n```ts\nconst ok = true;\n```\n\nSecond paragraph arrives"}
        streaming
      />,
    );
    const paragraphs = [...el.querySelectorAll("p")];
    const p1Chunks = [...paragraphs[0]!.querySelectorAll<HTMLElement>("[data-stream-chunk]")];
    const p2Chunks = [...paragraphs[1]!.querySelectorAll<HTMLElement>("[data-stream-chunk]")];
    const codeChunks = [...el.querySelectorAll<HTMLElement>("pre [data-stream-chunk]")];
    // Paragraph 1 did not snap to 0 spans when block 2 & 3 arrived, code block streamed, and
    // paragraph 2's wave picks up after paragraph 1's tail.
    expect(p1Chunks.length).toBeGreaterThan(0);
    expect(codeChunks.length).toBeGreaterThan(0);
    expect(p2Chunks.length).toBeGreaterThan(0);
    const p2FirstDelay = Number.parseInt(p2Chunks[0]!.style.animationDelay || "0", 10);
    expect(p2FirstDelay).toBeGreaterThan(0);

    // Settling lets in-flight fades complete, then folds every span away.
    renderNode(
      <Markdown
        text={"First paragraph extended with words\n\n```ts\nconst ok = true;\n```\n\nSecond paragraph arrives"}
        streaming={false}
      />,
    );
    expect(el.querySelectorAll("[data-stream-chunk]").length).toBeGreaterThan(0);
    act(() => {
      vi.advanceTimersByTime(STREAM_CHUNK_TTL_MS + 50);
    });
    expect(el.querySelectorAll("[data-stream-chunk]")).toHaveLength(0);
    expect(el.textContent).toContain("First paragraph extended with words");
    expect(el.textContent).toContain("Second paragraph arrives");

    // Remounting on an already-long mid-stream reply (e.g. tab switch) keeps existing text settled.
    act(() => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    const longExisting = "Existing settled context ".repeat(15);
    const resumed = renderNode(<Markdown text={longExisting} streaming />);
    expect(resumed.querySelectorAll("[data-stream-chunk]")).toHaveLength(0);
  });
});

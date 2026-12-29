// @vitest-environment jsdom
import { BLANK_SKETCH, type SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "./clipboard-image";
import { attachmentFromDataUri, exportSketch, exportSketchPng, sketchSourceOf } from "./sketch-image";
import { paintSketch, placeSketchText } from "./sketch-paint";

const DOC: SketchDoc = {
  width: 100,
  height: 80,
  items: [{ id: "a", z: 0, color: "red", width: "medium", kind: "box", x: 1, y: 2, w: 30, h: 20 }],
};
const PNG: ImageAttachment = { type: "image", data: "AAAB", mimeType: "image/png" };
const JPEG: ImageAttachment = { type: "image", data: "BBAC", mimeType: "image/jpeg" };

/** Encoded size per type; the bytes only need to tell the two encodings apart. */
let encodedSize: Record<string, number>;

type PaintOp = { op: string; args: unknown[]; fillStyle: string; strokeStyle: string };

/** A 2D context whose glyphs are all 10 wide. Records visible paint operations with their active colors. */
function stubContext(): CanvasRenderingContext2D & { ops: PaintOp[] } {
  const ops: PaintOp[] = [];
  let state = { fillStyle: "", strokeStyle: "" };
  const stack: Array<typeof state> = [];
  const record =
    (op: string) =>
    (...args: unknown[]): void => {
      ops.push({ op, args, ...state });
    };
  const target: Record<string, unknown> = {
    ops,
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    measureText: (text: string) => ({ width: [...text].length * 10 }),
    save: () => {
      stack.push({ ...state });
    },
    restore: () => {
      state = stack.pop() ?? state;
    },
    clearRect: record("clearRect"),
    fillRect: record("fillRect"),
    drawImage: record("drawImage"),
    fill: record("fill"),
    stroke: record("stroke"),
    fillText: record("fillText"),
    strokeText: record("strokeText"),
  };
  return new Proxy(target, {
    get: (obj, key: string) => obj[key] ?? (() => {}),
    set: (obj, key: string, value: unknown) => {
      obj[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D & { ops: PaintOp[] };
}

/** The stub context every test paints into (getContext returns this one object). */
let lastContext: CanvasRenderingContext2D & { ops: PaintOp[] };

function encodedBlob(type: string): Blob {
  const bytes = new TextEncoder().encode(type);
  return { type, size: encodedSize[type], arrayBuffer: async () => bytes.buffer } as unknown as Blob;
}

beforeEach(() => {
  encodedSize = { "image/png": 10, "image/jpeg": 10 };
  lastContext = stubContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => lastContext) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(encodedBlob(type!)));
});

afterEach(() => vi.restoreAllMocks());

const marks = (): Array<{ op: string; color: unknown }> =>
  lastContext.ops
    .filter((o) => o.op === "fill" || o.op === "stroke")
    .map((o) => ({ op: o.op, color: o.op === "fill" ? o.fillStyle : o.strokeStyle }));

describe("exportSketch", () => {
  it("keeps a JPEG base as JPEG and remembers what it was drawn from", async () => {
    const source = { base: JPEG, doc: DOC };
    const image = await exportSketch(source, new Image());

    expect(image).toEqual({ type: "image", data: btoa("image/jpeg"), mimeType: "image/jpeg" });
    expect(sketchSourceOf(image)).toEqual(source);
  });

  it("exports PNG up to the limit and falls back to JPEG over it", async () => {
    encodedSize["image/png"] = MAX_IMAGE_BYTES;
    expect((await exportSketch({ base: PNG, doc: DOC }, new Image())).mimeType).toBe("image/png");

    encodedSize["image/png"] = MAX_IMAGE_BYTES + 1;
    expect(await exportSketch({ base: null, doc: DOC }, null)).toEqual({
      type: "image",
      data: btoa("image/jpeg"),
      mimeType: "image/jpeg",
    });
  });

  it("refuses an image whose JPEG is still over the limit", async () => {
    encodedSize = { "image/png": MAX_IMAGE_BYTES + 1, "image/jpeg": MAX_IMAGE_BYTES + 1 };
    for (const base of [JPEG, PNG]) {
      await expect(exportSketch({ base, doc: DOC }, new Image())).rejects.toThrow(
        "The marked-up image is over the 20 MB limit.",
      );
    }
  });

  it("exports a blank sheet as opaque charcoal with soft white ink and no guide dots", async () => {
    const doc: SketchDoc = {
      ...BLANK_SKETCH,
      items: [
        { id: "tap", z: 0, color: "ink", width: "medium", kind: "pen", points: [40, 40, 40, 40] },
        { id: "line", z: 1, color: "blue", width: "thin", kind: "pen", points: [10, 10, 80, 60] },
      ],
    };
    const source = { base: null, doc };
    const image = await exportSketch(source, null);
    expect(image.mimeType).toBe("image/png");
    expect(sketchSourceOf(image)).toBe(source);

    // Only one full-sheet fill, opaque charcoal: no guide marks, no white underpaint.
    expect(lastContext.ops.filter((o) => o.op === "fillRect")).toHaveLength(1);
    expect(lastContext.ops.filter((o) => o.op === "fillRect")[0]).toMatchObject({
      args: [0, 0, doc.width, doc.height],
      fillStyle: "#191b20",
    });
    expect(lastContext.ops.filter((o) => o.op === "drawImage")).toHaveLength(0);
    expect(marks()).toEqual([
      { op: "stroke", color: "#ecebe5" },
      { op: "stroke", color: "#8cbcff" },
    ]);

    lastContext.ops.length = 0;
    const png = await exportSketchPng(doc, null);
    expect(png.type).toBe("image/png");
    expect(await png.arrayBuffer()).toEqual(new TextEncoder().encode("image/png").buffer);
    expect(lastContext.ops.filter((o) => o.op === "fillRect")[0]?.fillStyle).toBe("#191b20");
    expect(marks().length).toBe(2);
  });

  it("repaints a blank screen by clearing the bitmap so no stale stroke remains after erase", () => {
    const doc: SketchDoc = {
      ...BLANK_SKETCH,
      items: [{ id: "tap", z: 0, color: "ink", width: "medium", kind: "pen", points: [40, 40, 40, 40] }],
    };
    lastContext.ops.length = 0;
    paintSketch(lastContext, doc, null, "screen");
    expect(lastContext.ops.filter((o) => o.op === "clearRect")[0]).toMatchObject({
      args: [0, 0, doc.width, doc.height],
    });
    expect(lastContext.ops.filter((o) => o.op === "fillRect")).toEqual([]);
    expect(marks()).toEqual([{ op: "stroke", color: "#ecebe5" }]);

    const erased = { ...doc, items: [] };
    lastContext.ops.length = 0;
    paintSketch(lastContext, erased, null, "screen");
    expect(lastContext.ops.filter((o) => o.op === "clearRect").length).toBe(1);
    expect(marks()).toEqual([]);
  });

  it("paints white under an image, keeps dark ink and outlines, and does not tint the image", () => {
    const doc: SketchDoc = {
      ...DOC,
      items: [
        { id: "ink", z: 0, color: "ink", width: "medium", kind: "pen", points: [40, 40, 40, 40] },
        { id: "white", z: 1, color: "white", width: "medium", kind: "pen", points: [60, 40, 60, 40] },
      ],
    };
    const base = new Image();
    lastContext.ops.length = 0;
    paintSketch(lastContext, doc, base);
    const fills = lastContext.ops.filter((o) => o.op === "fillRect");
    expect(fills.map((o) => o.fillStyle)).toEqual(["#ffffff"]);
    expect(fills[0]).toMatchObject({ args: [0, 0, doc.width, doc.height] });
    expect(lastContext.ops.find((o) => o.op === "drawImage")).toMatchObject({ args: [base, 0, 0, doc.width, doc.height] });
    // Each mark gets a contrasting outline before the mark itself.
    expect(marks()).toEqual([
      { op: "stroke", color: "#ffffff" },
      { op: "stroke", color: "#16181d" },
      { op: "stroke", color: "#16181d" },
      { op: "stroke", color: "#ffffff" },
    ]);
  });
});

describe("attachmentFromDataUri", () => {
  it("reads base64 images only", () => {
    expect(attachmentFromDataUri("data:image/png;base64,AAAB")).toEqual(PNG);
    for (const src of ["https://a.test/x.png", "data:text/html;base64,AAAB", "data:image/svg+xml,<svg/>"]) {
      expect(attachmentFromDataUri(src)).toBeNull();
    }
  });
});

describe("placeSketchText", () => {
  const place = (text: string, size = { width: 50, height: 400 }, at = { x: 45, y: 395 }) =>
    placeSketchText(stubContext(), size, "medium", at, text);

  it("wraps on spaces, keeps typed line breaks and moves the block inside", () => {
    const placed = place("ab cd ef\n\ngh");
    expect(placed.text).toBe("ab cd\nef\n\ngh");
    expect(placed.x).toBe(0);
    expect(placed.y).toBeLessThan(395);
    expect(place("abcde   fg   ").text).toBe("abcde\nfg   ");
    expect(place("abcde   ").text).toBe("abcde");
  });

  it("breaks an over-wide word between code points, even in a document narrower than a glyph", () => {
    expect(place("a 😀😀😀😀😀😀😀").text).toBe("a\n😀😀😀😀😀\n😀😀");
    expect(place("😀b", { width: 5, height: 5 })).toEqual({ x: 0, y: 0, text: "😀\nb" });
  });
});

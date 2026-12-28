// @vitest-environment jsdom
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "./clipboard-image";
import { attachmentFromDataUri, exportSketch, sketchSourceOf } from "./sketch-image";
import { placeSketchText } from "./sketch-paint";

const DOC: SketchDoc = {
  width: 100,
  height: 80,
  items: [{ id: "a", z: 0, color: "red", width: "medium", kind: "box", x: 1, y: 2, w: 30, h: 20 }],
};
const PNG: ImageAttachment = { type: "image", data: "AAAB", mimeType: "image/png" };
const JPEG: ImageAttachment = { type: "image", data: "BBAC", mimeType: "image/jpeg" };

/** Encoded size per type; the bytes only need to tell the two encodings apart. */
let encodedSize: Record<string, number>;

/** A 2D context whose glyphs are all 10 wide. Every other method is a no-op. */
function stubContext(): CanvasRenderingContext2D {
  return new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) =>
      key === "measureText" ? (text: string) => ({ width: [...text].length * 10 }) : (target[key] ?? (() => {})),
  }) as unknown as CanvasRenderingContext2D;
}

function encodedBlob(type: string): Blob {
  const bytes = new TextEncoder().encode(type);
  return { type, size: encodedSize[type], arrayBuffer: async () => bytes.buffer } as unknown as Blob;
}

beforeEach(() => {
  encodedSize = { "image/png": 10, "image/jpeg": 10 };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => stubContext()) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(encodedBlob(type!)));
});

afterEach(() => vi.restoreAllMocks());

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

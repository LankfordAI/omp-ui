import { SHARED_SKETCH_BASE_MAX_BYTES } from "@omp-ui/core/native-share-sketches";
import { fitSketchSize, type SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { bytesToBase64, MAX_IMAGE_BYTES } from "./clipboard-image";
import { paintSketch, sketchFont } from "./sketch-paint";

export interface SketchSource {
  readonly base: ImageAttachment | null;
  readonly doc: SketchDoc;
}

/**
 * What each exported image was drawn from, keyed by the attachment object.
 * This keeps a saved markup editable while its draft holds that object, and
 * adds nothing to what is sent or stored.
 */
const sources = new WeakMap<ImageAttachment, SketchSource>();

const JPEG_QUALITY = 0.92;
const SAVE_FAILED = "The drawing could not be saved.";

export function sketchSourceOf(image: ImageAttachment): SketchSource | undefined {
  return sources.get(image);
}

/** The attachment in a `data:image/...;base64,...` URI, or null for any other source. */
export function attachmentFromDataUri(src: string): ImageAttachment | null {
  if (!src.startsWith("data:image/")) return null;
  // No regex over the whole string: the payload can be 20 MB and more.
  const comma = src.indexOf(",");
  if (comma === -1) return null;
  const header = src.slice("data:".length, comma);
  if (!header.endsWith(";base64")) return null;
  return {
    type: "image",
    data: src.slice(comma + 1),
    mimeType: header.slice(0, header.indexOf(";")),
  };
}

/** The decoded image. Throws if the browser cannot decode it or it has no size. */
export async function loadSketchBase(image: ImageAttachment): Promise<HTMLImageElement> {
  const element = new Image();
  element.src = `data:${image.mimeType};base64,${image.data}`;
  await element.decode();
  if (element.naturalWidth === 0 || element.naturalHeight === 0) throw new Error("The image has no size.");
  return element;
}

async function rasterizeSketch(
  doc: SketchDoc,
  base: HTMLImageElement | null,
): Promise<HTMLCanvasElement> {
  await loadTextFonts(doc);
  const canvas = document.createElement("canvas");
  canvas.width = doc.width;
  canvas.height = doc.height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error(SAVE_FAILED);
  paintSketch(ctx, doc, base);
  return canvas;
}

/** Exports a drawing as a lossless PNG Blob without attachment byte limits or base64 encoding. */
export async function exportSketchPng(
  doc: SketchDoc,
  base: HTMLImageElement | null,
): Promise<Blob> {
  const canvas = await rasterizeSketch(doc, base);
  return encode(canvas, "image/png");
}

/** Flattens a drawing to one image and remembers its source, so it can be edited again. */
export async function exportSketch(
  source: SketchSource,
  base: HTMLImageElement | null,
  maxBytes = MAX_IMAGE_BYTES,
): Promise<ImageAttachment> {
  const canvas = await rasterizeSketch(source.doc, base);

  let blob: Blob;
  if (source.base?.mimeType === "image/jpeg") {
    blob = await encode(canvas, "image/jpeg");
  } else {
    blob = await encode(canvas, "image/png");
    if (blob.size > maxBytes) blob = await encode(canvas, "image/jpeg");
  }
  if (blob.size > maxBytes) {
    throw new Error(`The marked-up image is over the ${maxBytes / 1024 / 1024} MB limit.`);
  }
  const image = await attachmentOf(blob);
  sources.set(image, source);
  return image;
}

async function attachmentOf(blob: Blob): Promise<ImageAttachment> {
  return { type: "image", data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())), mimeType: blob.type };
}

/** The picture and size for a new shared sheet. Re-encodes, and then shrinks, what the host would refuse. */
export async function sharedSketchBase(
  image: ImageAttachment,
): Promise<{ size: Pick<SketchDoc, "width" | "height">; base: ImageAttachment }> {
  const element = await loadSketchBase(image);
  let size = fitSketchSize(element.naturalWidth, element.naturalHeight);
  const fits = size.width === element.naturalWidth && size.height === element.naturalHeight;
  const small = (image.data.length * 3) / 4 <= SHARED_SKETCH_BASE_MAX_BYTES;
  if (fits && small && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(image.mimeType)) {
    return { size, base: image };
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error(SAVE_FAILED);
  for (;;) {
    canvas.width = size.width;
    canvas.height = size.height;
    paintSketch(ctx, { ...size, items: [] }, element);
    const blob = await encode(canvas, "image/jpeg");
    if (blob.size <= SHARED_SKETCH_BASE_MAX_BYTES) return { size, base: await attachmentOf(blob) };
    size = fitSketchSize(size.width / 2, size.height / 2);
  }
}

/** Canvas text paints in a fallback font until the webfont is loaded; it does not wait by itself. */
async function loadTextFonts(doc: SketchDoc): Promise<void> {
  // jsdom has no FontFaceSet.
  const fonts = document.fonts as FontFaceSet | undefined;
  if (fonts === undefined) return;
  const loads = doc.items.flatMap((item) =>
    item.kind === "text" ? [fonts.load(sketchFont(doc, item.width), item.text)] : [],
  );
  // A font that fails to load also fell back on screen, so the export still matches it.
  await Promise.allSettled(loads);
}

function encode(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg"): Promise<Blob> {
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob(
    (blob) => {
      if (blob === null) reject(new Error(SAVE_FAILED));
      else resolve(blob);
    },
    type,
    JPEG_QUALITY,
  );
  return promise;
}

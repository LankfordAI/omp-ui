/**
 * Offscreen renderer entry for `SoloCanvasPainter`.
 * Renders a clipped, scaled PNG snapshot of a solo canvas with coordinate
 * gutters/guides and enforces the 2 MiB PNG budget by halving resolution down
 * to 320px long side.
 */
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { SoloSketchRegion } from "@omp-ui/core/solo-sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import { loadSketchBase } from "./lib/sketch-image";
import { paintSketch } from "./lib/sketch-paint";

const MAX_LONG_SIDE = 1600;
const MIN_LONG_SIDE = 320;
const MAX_PNG_BYTES = 2 * 1024 * 1024;
const GUTTER_LEFT = 46;
const GUTTER_TOP = 24;
const MIN_TICK_PX = 96;

interface PainterInput {
  readonly doc: SketchDoc;
  readonly base: ImageAttachment | null;
  readonly region: SoloSketchRegion;
}

interface PainterOutput {
  readonly image: ImageAttachment;
  readonly contentRect: SoloSketchRegion;
  readonly scale: number;
  readonly origin: { readonly x: number; readonly y: number };
}

function niceStep(minDocStep: number): number {
  if (!Number.isFinite(minDocStep) || minDocStep <= 0) return 100;
  const pow = Math.pow(10, Math.floor(Math.log10(minDocStep)));
  for (const mult of [1, 2, 5, 10]) {
    if (mult * pow >= minDocStep) return mult * pow;
  }
  return 10 * pow;
}

function drawGuides(
  ctx: CanvasRenderingContext2D,
  region: SoloSketchRegion,
  scale: number,
  contentW: number,
  contentH: number,
): void {
  const step = niceStep(MIN_TICK_PX / scale);
  ctx.save();
  // Gutter backgrounds
  ctx.fillStyle = "#f4f4f5";
  ctx.fillRect(0, 0, GUTTER_LEFT + contentW, GUTTER_TOP);
  ctx.fillRect(0, 0, GUTTER_LEFT, GUTTER_TOP + contentH);

  ctx.strokeStyle = "rgba(100, 116, 139, 0.28)";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#475569";
  ctx.font = '11px "Instrument Sans", system-ui, sans-serif';

  const startX = Math.ceil(region.x / step) * step;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let x = startX; x <= region.x + region.w + 0.001; x += step) {
    const px = GUTTER_LEFT + (x - region.x) * scale;
    ctx.beginPath();
    ctx.moveTo(px + 0.5, GUTTER_TOP);
    ctx.lineTo(px + 0.5, GUTTER_TOP + contentH);
    ctx.stroke();
    ctx.fillText(String(Math.round(x)), px, GUTTER_TOP / 2);
  }

  const startY = Math.ceil(region.y / step) * step;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let y = startY; y <= region.y + region.h + 0.001; y += step) {
    const py = GUTTER_TOP + (y - region.y) * scale;
    ctx.beginPath();
    ctx.moveTo(GUTTER_LEFT, py + 0.5);
    ctx.lineTo(GUTTER_LEFT + contentW, py + 0.5);
    ctx.stroke();
    ctx.fillText(String(Math.round(y)), GUTTER_LEFT - 6, py);
  }

  // Border between gutter and content
  ctx.strokeStyle = "rgba(100, 116, 139, 0.5)";
  ctx.beginPath();
  ctx.moveTo(GUTTER_LEFT + 0.5, GUTTER_TOP);
  ctx.lineTo(GUTTER_LEFT + 0.5, GUTTER_TOP + contentH);
  ctx.moveTo(GUTTER_LEFT, GUTTER_TOP + 0.5);
  ctx.lineTo(GUTTER_LEFT + contentW, GUTTER_TOP + 0.5);
  ctx.stroke();
  ctx.restore();
}

async function renderSoloCanvas(input: PainterInput): Promise<PainterOutput> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const baseImg = input.base ? await loadSketchBase(input.base) : null;
  const { doc, region } = input;
  const longSide = Math.max(region.w, region.h);
  let scale = Math.min(1, MAX_LONG_SIDE / longSide);

  while (true) {
    const contentW = Math.max(1, Math.round(region.w * scale));
    const contentH = Math.max(1, Math.round(region.h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = GUTTER_LEFT + contentW;
    canvas.height = GUTTER_TOP + contentH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not acquire 2D canvas context.");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER_LEFT, GUTTER_TOP, contentW, contentH);
    ctx.clip();
    ctx.translate(GUTTER_LEFT - region.x * scale, GUTTER_TOP - region.y * scale);
    ctx.scale(scale, scale);
    paintSketch(ctx, doc, baseImg, "snapshot");
    ctx.restore();

    drawGuides(ctx, region, scale, contentW, contentH);

    const dataUrl = canvas.toDataURL("image/png");
    const base64 = dataUrl.slice("data:image/png;base64,".length);
    const approxBytes = Math.floor((base64.length * 3) / 4);
    if (approxBytes <= MAX_PNG_BYTES) {
      return {
        image: { type: "image", mimeType: "image/png", data: base64 },
        contentRect: { x: GUTTER_LEFT, y: GUTTER_TOP, w: contentW, h: contentH },
        scale,
        origin: { x: region.x, y: region.y },
      };
    }

    const nextScale = scale / 2;
    if (Math.max(region.w, region.h) * nextScale < MIN_LONG_SIDE) {
      throw new Error("Rendered PNG exceeds 2 MiB even at minimum resolution; request a smaller region.");
    }
    scale = nextScale;
  }
}

(window as unknown as { ompSoloCanvasPainter: { render: typeof renderSoloCanvas } }).ompSoloCanvasPainter = {
  render: renderSoloCanvas,
};

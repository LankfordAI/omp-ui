import {
  SKETCH_LINE_HEIGHT,
  SKETCH_STROKE,
  SKETCH_TEXT,
  sketchUnit,
  type SketchColor,
  type SketchDoc,
  type SketchItem,
  type SketchWidth,
} from "@omp-ui/core/sketch";

/**
 * The one painter for sketches (ADR-0116): the editor and the exported image
 * both use it, so what the agent receives is what was on screen.
 */

/** Fixed in every theme: dark paper with soft white ink, and a white sheet with near-black ink over an image. */
export const SKETCH_HEX: Record<SketchColor, string> = {
  ink: "#16181d",
  white: "#ffffff",
  red: "#e5243b",
  orange: "#f07c00",
  green: "#12924f",
  blue: "#1f6feb",
};

const SKETCH_PAPER_HEX: Readonly<Record<SketchColor, string>> = {
  ink: "#ecebe5",
  white: "#ffffff",
  red: "#ff8089",
  orange: "#ffb66e",
  green: "#82d9a4",
  blue: "#8cbcff",
};

const SKETCH_CHARCOAL = "#191b20";
const DOT = "#41454d";

/** Editor guide layer only: the dots are never painted into an exported bitmap. */
export const SKETCH_PAPER_BACKGROUND =
  `${SKETCH_CHARCOAL} radial-gradient(circle, ${DOT} 1px, transparent 1.25px) 0 0 / 20px 20px repeat`;
export const SKETCH_PREVIEW_BACKGROUND =
  `${SKETCH_CHARCOAL} radial-gradient(circle, ${DOT} 0.6px, transparent 0.9px) 0 0 / 8px 8px repeat`;

/** Palette for a blank sheet (`blank`) or an image-backed sheet (`!blank`). */
export function sketchPalette(blank: boolean): Readonly<Record<SketchColor, string>> {
  return blank ? SKETCH_PAPER_HEX : SKETCH_HEX;
}

/** How far the contrasting outline reaches past a mark on each side, before `sketchUnit`. */
const OUTLINE = 2;
const HEAD_ANGLE = (28 * Math.PI) / 180;

type SketchSize = Pick<SketchDoc, "width" | "height">;

/** Draws the sheet or base image, then the items. The caller sets the transform. */
export function paintSketch(
  ctx: CanvasRenderingContext2D,
  doc: SketchDoc,
  base: HTMLImageElement | null,
  target: "screen" | "snapshot" = "snapshot",
): void {
  ctx.save();
  if (base === null) {
    if (target === "screen") {
      // Reveal the CSS dot paper and clear stale marks on undo or erase.
      ctx.clearRect(0, 0, doc.width, doc.height);
    } else {
      ctx.fillStyle = SKETCH_CHARCOAL;
      ctx.fillRect(0, 0, doc.width, doc.height);
    }
  } else {
    // White under the base too: JPEG has no alpha, so transparent areas would turn black.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, doc.width, doc.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(base, 0, 0, doc.width, doc.height);
  }
  ctx.restore();
  paintSketchItems(ctx, doc, doc.items, base === null);
}

/** Draws items only; also used for the unfinished-stroke layer. */
export function paintSketchItems(
  ctx: CanvasRenderingContext2D,
  size: SketchSize,
  items: readonly SketchItem[],
  blank: boolean,
): void {
  const palette = sketchPalette(blank);
  const unit = sketchUnit(size);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.textBaseline = "top";
  for (const item of items) {
    const color = palette[item.color];
    const outline = blank ? null : palette[item.color === "white" ? "ink" : "white"];
    if (item.kind === "text") paintText(ctx, size, item, unit, color, outline);
    else paintShape(ctx, item, unit, color, outline);
  }
  ctx.restore();
}

function paintText(
  ctx: CanvasRenderingContext2D,
  size: SketchSize,
  item: Extract<SketchItem, { kind: "text" }>,
  unit: number,
  color: string,
  outline: string | null,
): void {
  const fontSize = item.size ?? SKETCH_TEXT[item.width] * unit;
  const lines = item.text.split("\n");
  const lineHeight = fontSize * SKETCH_LINE_HEIGHT;
  ctx.save();
  if (item.rotation) {
    ctx.translate(item.x, item.y);
    ctx.rotate((item.rotation * Math.PI) / 180);
    ctx.translate(-item.x, -item.y);
  }
  ctx.font = item.size !== undefined
    ? `600 ${fontSize}px "Instrument Sans Variable", system-ui, sans-serif`
    : sketchFont(size, item.width);
  if (outline !== null) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2 * OUTLINE * unit;
    lines.forEach((line, i) => ctx.strokeText(line, item.x, item.y + i * lineHeight));
  }
  ctx.fillStyle = color;
  lines.forEach((line, i) => ctx.fillText(line, item.x, item.y + i * lineHeight));
  ctx.restore();
}

function paintShape(
  ctx: CanvasRenderingContext2D,
  item: Exclude<SketchItem, { kind: "text" }>,
  unit: number,
  color: string,
  outline: string | null,
): void {
  const stroke = SKETCH_STROKE[item.width] * unit;
  if (item.kind === "pen" && item.points.length === 2) {
    const [x, y] = item.points as [number, number];
    if (outline !== null) fillDot(ctx, x, y, stroke / 2 + OUTLINE * unit, outline);
    fillDot(ctx, x, y, stroke / 2, color);
    return;
  }

  ctx.save();
  if (item.kind === "box" && item.rotation) {
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    ctx.translate(cx, cy);
    ctx.rotate((item.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  ctx.beginPath();
  switch (item.kind) {
    case "pen":
      tracePen(ctx, item.points);
      break;
    case "arrow": {
      const heads = item.heads ?? "end";
      const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
      const head = 4 * stroke + 8 * unit;
      ctx.moveTo(item.x1, item.y1);
      ctx.lineTo(item.x2, item.y2);
      if (heads === "end" || heads === "both") {
        ctx.moveTo(
          item.x2 - head * Math.cos(angle - HEAD_ANGLE),
          item.y2 - head * Math.sin(angle - HEAD_ANGLE),
        );
        ctx.lineTo(item.x2, item.y2);
        ctx.lineTo(
          item.x2 - head * Math.cos(angle + HEAD_ANGLE),
          item.y2 - head * Math.sin(angle + HEAD_ANGLE),
        );
      }
      if (heads === "both") {
        const rev = angle + Math.PI;
        ctx.moveTo(
          item.x1 - head * Math.cos(rev - HEAD_ANGLE),
          item.y1 - head * Math.sin(rev - HEAD_ANGLE),
        );
        ctx.lineTo(item.x1, item.y1);
        ctx.lineTo(
          item.x1 - head * Math.cos(rev + HEAD_ANGLE),
          item.y1 - head * Math.sin(rev + HEAD_ANGLE),
        );
      }
      break;
    }
    case "box":
      if (item.shape === "ellipse") {
        ctx.ellipse(item.x + item.w / 2, item.y + item.h / 2, item.w / 2, item.h / 2, 0, 0, 2 * Math.PI);
      } else {
        ctx.rect(item.x, item.y, item.w, item.h);
      }
      break;
  }

  if (item.kind === "box" && (item.fill === "tint" || item.fill === "solid")) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.globalAlpha = item.fill === "tint" ? 0.15 : 1;
    ctx.fill();
    ctx.restore();
  }

  if (outline !== null) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = stroke + 2 * OUTLINE * unit;
    ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = stroke;
  ctx.stroke();
  ctx.restore();
}

function fillDot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

/** Smooths the samples: each inner point bends a curve that ends halfway to the next. */
function tracePen(ctx: CanvasRenderingContext2D, p: readonly number[]): void {
  ctx.moveTo(p[0]!, p[1]!);
  const last = p.length - 2;
  for (let i = 2; i < last; i += 2) {
    ctx.quadraticCurveTo(p[i]!, p[i + 1]!, (p[i]! + p[i + 2]!) / 2, (p[i + 1]! + p[i + 3]!) / 2);
  }
  ctx.lineTo(p[last]!, p[last + 1]!);
}

/** CSS/canvas font for a text item of this width, in document units. */
export function sketchFont(size: SketchSize, width: SketchWidth): string {
  return `600 ${SKETCH_TEXT[width] * sketchUnit(size)}px "Instrument Sans Variable", system-ui, sans-serif`;
}

/** Wraps text to the document and moves it fully inside. */
export function placeSketchText(
  ctx: CanvasRenderingContext2D,
  size: SketchSize,
  width: SketchWidth,
  at: { x: number; y: number },
  text: string,
): { x: number; y: number; text: string } {
  ctx.save();
  ctx.font = sketchFont(size, width);
  const lines = text.split("\n").flatMap((line) => wrapLine(ctx, line, size.width));
  const blockWidth = Math.max(...lines.map((line) => ctx.measureText(line).width));
  ctx.restore();
  const blockHeight = lines.length * SKETCH_TEXT[width] * sketchUnit(size) * SKETCH_LINE_HEIGHT;
  return {
    x: Math.max(0, Math.min(at.x, size.width - blockWidth)),
    y: Math.max(0, Math.min(at.y, size.height - blockHeight)),
    text: lines.join("\n"),
  };
}

function wrapLine(ctx: CanvasRenderingContext2D, line: string, max: number): string[] {
  if (ctx.measureText(line).width <= max) return [line];
  const lines: string[] = [];
  let current: string | null = null;
  for (const word of line.split(" ")) {
    // Extra spaces at a break belong to neither line.
    if (word === "" && current === null && lines.length > 0) continue;
    const joined: string = current === null ? word : `${current} ${word}`;
    if (ctx.measureText(joined).width <= max) {
      current = joined;
      continue;
    }
    const full = current?.trimEnd() ?? "";
    if (full !== "") lines.push(full);
    if (word === "") {
      current = null;
      continue;
    }
    current = "";
    // By code point, so a surrogate pair is never split. Every piece takes at
    // least one, even if that glyph alone is wider than the document.
    for (const char of word) {
      if (current !== "" && ctx.measureText(current + char).width > max) {
        lines.push(current);
        current = char;
      } else {
        current += char;
      }
    }
  }
  if (current !== null || lines.length === 0) lines.push(current ?? "");
  return lines;
}

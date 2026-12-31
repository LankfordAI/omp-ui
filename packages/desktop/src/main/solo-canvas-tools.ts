/**
 * Main-process executor for `omp-ui_canvas_*` host tools.
 * Enforces live grant checks synchronously before every read/commit and again
 * after async offscreen rendering, with structured JSON responses and compact
 * `details.soloCanvas` metadata.
 */
import type { HostToolCall, HostToolContent } from "@omp-ui/core/host-bridge";
import type { SketchItem } from "@omp-ui/core/sketch";
import {
  decodeSoloCanvasCursor,
  encodeSoloCanvasCursor,
  isSoloCanvasEditToolName,
  parseSoloCanvasChangeArgs,
  parseSoloCanvasCreateArgs,
  parseSoloCanvasDrawArgs,
  parseSoloCanvasEraseArgs,
  parseSoloCanvasHistoryArgs,
  parseSoloCanvasInspectArgs,
  parseSoloCanvasListArgs,
  parseSoloCanvasOpenArgs,
  SOLO_CANVAS_CHANGE_TOOL,
  SOLO_CANVAS_CREATE_TOOL,
  SOLO_CANVAS_DRAW_TOOL,
  SOLO_CANVAS_ERASE_TOOL,
  SOLO_CANVAS_LIST_TOOL,
  SOLO_CANVAS_MAX_ARGS_BYTES,
  SOLO_CANVAS_OPEN_TOOL,
  SOLO_CANVAS_PAGE_MAX_BYTES,
  SOLO_CANVAS_READ_TOOL,
  SOLO_CANVAS_REDO_TOOL,
  SOLO_CANVAS_UNDO_TOOL,
  SOLO_CANVAS_VIEW_TOOL,
} from "@omp-ui/core/solo-canvas-tools";
import {
  filterItemsByRegion,
  intersectRegionWithDoc,
  type SoloSketchId,
  type SoloSketchRegion,
} from "@omp-ui/core/solo-sketch";
import type { SoloCanvasPainter } from "./solo-canvas-painter";
import { SoloSketchError, type SoloSketches } from "./solo-sketches";

export type SoloCanvasGrantCheck =
  | { readonly ok: true; readonly runtimeKey: string; readonly generation: string }
  | { readonly ok: false; readonly reason: string };

export interface SoloCanvasToolExecutorDeps {
  readonly store: SoloSketches;
  readonly painter: SoloCanvasPainter;
  checkGrant(tabId: string, requiresEdit: boolean): SoloCanvasGrantCheck;
  onOpenRequested(tabId: string, sketchId: SoloSketchId, generation: string): void;
}

export interface SoloCanvasToolRunResult {
  readonly content: HostToolContent[];
  readonly details: Record<string, unknown>;
  readonly isError?: boolean;
}

function errorResult(code: string, message: string, extra?: Record<string, unknown>): SoloCanvasToolRunResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: code, message, ...(extra ?? {}) }) }],
    details: {},
    isError: true,
  };
}

function paginateItems(
  items: readonly SketchItem[],
  startIndex: number,
  startPointOffset: number,
): {
  readonly page: unknown[];
  readonly nextIndex: number;
  readonly nextPointOffset: number;
  readonly remaining: number;
} {
  const page: unknown[] = [];
  let bytes = 2; // "[]"
  let i = startIndex;
  let pointOffset = startPointOffset;

  while (i < items.length) {
    const item = items[i]!;
    if (pointOffset > 0 && item.kind === "pen") {
      const chunk = buildPenChunk(item, pointOffset, SOLO_CANVAS_PAGE_MAX_BYTES - bytes);
      if (!chunk) break;
      page.push(chunk.entry);
      bytes += chunk.bytes + 1;
      if (chunk.nextOffset >= item.points.length) {
        i += 1;
        pointOffset = 0;
      } else {
        pointOffset = chunk.nextOffset;
        break;
      }
      continue;
    }

    const serialized = JSON.stringify(item);
    const itemBytes = Buffer.byteLength(serialized, "utf8");
    if (bytes + itemBytes + 1 <= SOLO_CANVAS_PAGE_MAX_BYTES) {
      page.push(item);
      bytes += itemBytes + 1;
      i += 1;
      pointOffset = 0;
      continue;
    }

    // If this is the first item on the page and it's an over-budget pen stroke, chunk its points.
    if (page.length === 0 && item.kind === "pen") {
      const chunk = buildPenChunk(item, 0, SOLO_CANVAS_PAGE_MAX_BYTES - bytes);
      if (chunk) {
        page.push(chunk.entry);
        if (chunk.nextOffset >= item.points.length) {
          i += 1;
          pointOffset = 0;
        } else {
          pointOffset = chunk.nextOffset;
        }
        break;
      }
    }
    break;
  }

  const remaining = items.length - i;
  return { page, nextIndex: i, nextPointOffset: pointOffset, remaining };
}

function buildPenChunk(
  item: Extract<SketchItem, { kind: "pen" }>,
  offset: number,
  budgetBytes: number,
): { entry: Record<string, unknown>; bytes: number; nextOffset: number } | null {
  const totalPoints = item.points.length;
  if (offset >= totalPoints) return null;
  const points: number[] = [];
  let nextOffset = offset;
  const overhead = Buffer.byteLength(
    JSON.stringify({
      id: item.id,
      z: item.z,
      kind: "pen",
      color: item.color,
      width: item.width,
      offset,
      totalPoints,
      points: [],
    }),
    "utf8",
  );
  let used = overhead;
  while (nextOffset + 1 < totalPoints) {
    const x = item.points[nextOffset]!;
    const y = item.points[nextOffset + 1]!;
    const pairBytes = Buffer.byteLength(`${x},${y},`, "utf8");
    if (points.length >= 2 && used + pairBytes > budgetBytes) break;
    points.push(x, y);
    used += pairBytes;
    nextOffset += 2;
  }
  if (points.length === 0) return null;
  const entry = {
    id: item.id,
    z: item.z,
    kind: "pen",
    color: item.color,
    width: item.width,
    offset,
    totalPoints,
    points,
  };
  return { entry, bytes: Buffer.byteLength(JSON.stringify(entry), "utf8"), nextOffset };
}

function sameRegion(a: SoloSketchRegion, b: SoloSketchRegion): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export class SoloCanvasToolExecutor {
  constructor(private readonly deps: SoloCanvasToolExecutorDeps) {}

  async run(tabId: string, call: HostToolCall, signal: AbortSignal): Promise<SoloCanvasToolRunResult> {
    const requiresEdit = isSoloCanvasEditToolName(call.toolName);
    const grant = this.deps.checkGrant(tabId, requiresEdit);
    if (!grant.ok) {
      return errorResult("access", grant.reason);
    }

    const argsJson = JSON.stringify(call.args ?? {});
    if (Buffer.byteLength(argsJson, "utf8") > SOLO_CANVAS_MAX_ARGS_BYTES) {
      return errorResult("malformed", `Arguments exceed ${SOLO_CANVAS_MAX_ARGS_BYTES} bytes.`);
    }

    try {
      switch (call.toolName) {
        case SOLO_CANVAS_LIST_TOOL: {
          const parsed = parseSoloCanvasListArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const sheets = this.deps.store.listForAgent(tabId);
          return {
            content: [{ type: "text", text: JSON.stringify({ sheets }) }],
            details: {},
          };
        }

        case SOLO_CANVAS_OPEN_TOOL: {
          const parsed = parseSoloCanvasOpenArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const snap = this.deps.store.openForAgent(tabId, parsed.value.id);
          this.deps.onOpenRequested(tabId, parsed.value.id, grant.generation);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  id: snap.sketchId,
                  number: snap.number,
                  ...(snap.title ? { title: snap.title } : {}),
                  epoch: snap.epoch,
                  revision: snap.revision,
                  requested: true,
                }),
              },
            ],
            details: {
              soloCanvas: {
                id: snap.sketchId,
                action: "open",
                epoch: snap.epoch,
                revision: snap.revision,
                count: snap.items.length,
              },
            },
          };
        }

        case SOLO_CANVAS_READ_TOOL:
        case SOLO_CANVAS_VIEW_TOOL: {
          const isView = call.toolName === SOLO_CANVAS_VIEW_TOOL;
          const parsed = parseSoloCanvasInspectArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const snap = this.deps.store.openForAgent(tabId, parsed.value.id);
          const doc = { width: snap.width, height: snap.height, items: snap.items };
          const clippedRegion: SoloSketchRegion = parsed.value.region
            ? (() => {
                const r = intersectRegionWithDoc(doc, parsed.value.region);
                if (!r) throw new SoloSketchError("malformed", "Requested region does not intersect the canvas.");
                return r;
              })()
            : { x: 0, y: 0, w: doc.width, h: doc.height };

          let startIndex = 0;
          let startPointOffset = 0;
          if (parsed.value.after) {
            const cursor = decodeSoloCanvasCursor(parsed.value.after);
            if (!cursor) return errorResult("malformed", "Invalid pagination cursor.");
            if (cursor.id !== snap.sketchId || !sameRegion(cursor.region, clippedRegion)) {
              return errorResult("malformed", "Pagination cursor does not match the requested sheet or region.");
            }
            if (cursor.epoch !== snap.epoch || cursor.revision !== snap.revision) {
              return errorResult("stale", "Canvas changed since the cursor was issued. Read or view again.", {
                epoch: snap.epoch,
                revision: snap.revision,
              });
            }
            startIndex = cursor.index;
            startPointOffset = cursor.pointOffset;
          }

          const filtered = parsed.value.region ? filterItemsByRegion(doc, clippedRegion) : snap.items;
          if (startIndex > filtered.length) {
            return errorResult("malformed", "Pagination cursor offset is out of range.");
          }
          if (startPointOffset > 0) {
            const target = filtered[startIndex];
            if (!target || target.kind !== "pen" || startPointOffset >= target.points.length) {
              return errorResult("malformed", "Pagination cursor point offset is out of range.");
            }
          }
          const { page, nextIndex, nextPointOffset, remaining } = paginateItems(
            filtered,
            startIndex,
            startPointOffset,
          );
          const madeProgress = nextIndex > startIndex || nextPointOffset > startPointOffset;
          const nextCursor =
            madeProgress && (remaining > 0 || nextPointOffset > 0)
              ? encodeSoloCanvasCursor({
                  id: snap.sketchId,
                  epoch: snap.epoch,
                  revision: snap.revision,
                  region: clippedRegion,
                  index: nextIndex,
                  pointOffset: nextPointOffset,
                })
              : null;

          if (!isView) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    id: snap.sketchId,
                    ...(snap.title ? { title: snap.title } : {}),
                    width: snap.width,
                    height: snap.height,
                    epoch: snap.epoch,
                    revision: snap.revision,
                    region: clippedRegion,
                    items: page,
                    remaining,
                    ...(nextCursor ? { next: nextCursor } : {}),
                  }),
                },
              ],
              details: {
                soloCanvas: {
                  id: snap.sketchId,
                  action: "read",
                  epoch: snap.epoch,
                  revision: snap.revision,
                  count: page.length,
                },
              },
            };
          }

          const base = this.deps.store.baseForAgent(tabId, parsed.value.id);
          let rendered;
          try {
            rendered = await this.deps.painter.render(doc, base, clippedRegion, signal);
          } catch (err) {
            return errorResult("render", err instanceof Error ? err.message : String(err));
          }

          // Recheck grant, sheet existence, and revision after async render.
          const postGrant = this.deps.checkGrant(tabId, false);
          if (!postGrant.ok || postGrant.generation !== grant.generation) {
            return errorResult("access", "Canvas access was revoked during rendering.");
          }
          const postSnap = this.deps.store.openForAgent(tabId, parsed.value.id);
          if (postSnap.epoch !== snap.epoch || postSnap.revision !== snap.revision) {
            return errorResult("stale", "Canvas changed during rendering. Call view again.", {
              epoch: postSnap.epoch,
              revision: postSnap.revision,
            });
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  id: snap.sketchId,
                  ...(snap.title ? { title: snap.title } : {}),
                  width: snap.width,
                  height: snap.height,
                  epoch: snap.epoch,
                  revision: snap.revision,
                  region: clippedRegion,
                  imageScale: rendered.scale,
                  imageOrigin: rendered.origin,
                  contentRect: rendered.contentRect,
                  items: page,
                  remaining,
                  ...(nextCursor ? { next: nextCursor } : {}),
                }),
              },
              {
                type: "image",
                data: rendered.image.data,
                mimeType: rendered.image.mimeType,
              },
            ],
            details: {
              soloCanvas: {
                id: snap.sketchId,
                action: "view",
                epoch: snap.epoch,
                revision: snap.revision,
                count: page.length,
              },
            },
          };
        }

        case SOLO_CANVAS_CREATE_TOOL: {
          const parsed = parseSoloCanvasCreateArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const summary = this.deps.store.createForAgent(tabId, grant.generation, call.id, parsed.value.title);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  id: summary.sketchId,
                  number: summary.number,
                  title: summary.title,
                  width: 1600,
                  height: 1000,
                  epoch: summary.epoch,
                  revision: summary.revision,
                }),
              },
            ],
            details: {
              soloCanvas: {
                id: summary.sketchId,
                action: "create",
                epoch: summary.epoch,
                revision: summary.revision,
                count: 0,
              },
            },
          };
        }

        case SOLO_CANVAS_DRAW_TOOL: {
          const parsed = parseSoloCanvasDrawArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const res = this.deps.store.agentDraw(
            tabId,
            parsed.value.id,
            grant.runtimeKey,
            call.id,
            parsed.value.epoch,
            parsed.value.revision,
            parsed.value.items,
          );
          return {
            content: [{ type: "text", text: JSON.stringify({ id: parsed.value.id, ...res }) }],
            details: {
              soloCanvas: {
                id: parsed.value.id,
                action: "draw",
                epoch: res.epoch,
                revision: res.revision,
                count: res.ids.length,
              },
            },
          };
        }

        case SOLO_CANVAS_CHANGE_TOOL: {
          const parsed = parseSoloCanvasChangeArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const res = this.deps.store.agentChange(
            tabId,
            parsed.value.id,
            grant.runtimeKey,
            call.id,
            parsed.value.epoch,
            parsed.value.revision,
            parsed.value.items,
          );
          return {
            content: [{ type: "text", text: JSON.stringify({ id: parsed.value.id, ...res }) }],
            details: {
              soloCanvas: {
                id: parsed.value.id,
                action: "change",
                epoch: res.epoch,
                revision: res.revision,
                count: res.ids.length,
              },
            },
          };
        }

        case SOLO_CANVAS_ERASE_TOOL: {
          const parsed = parseSoloCanvasEraseArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const res = this.deps.store.agentErase(
            tabId,
            parsed.value.id,
            grant.runtimeKey,
            call.id,
            parsed.value.epoch,
            parsed.value.revision,
            parsed.value.ids,
          );
          return {
            content: [{ type: "text", text: JSON.stringify({ id: parsed.value.id, ...res }) }],
            details: {
              soloCanvas: {
                id: parsed.value.id,
                action: "erase",
                epoch: res.epoch,
                revision: res.revision,
                count: res.ids.length,
              },
            },
          };
        }

        case SOLO_CANVAS_UNDO_TOOL:
        case SOLO_CANVAS_REDO_TOOL: {
          const direction = call.toolName === SOLO_CANVAS_UNDO_TOOL ? "undo" : "redo";
          const parsed = parseSoloCanvasHistoryArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const res = this.deps.store.agentHistory(
            tabId,
            parsed.value.id,
            grant.runtimeKey,
            call.id,
            parsed.value.epoch,
            parsed.value.revision,
            direction,
          );
          return {
            content: [{ type: "text", text: JSON.stringify({ id: parsed.value.id, ...res }) }],
            details: {
              soloCanvas: {
                id: parsed.value.id,
                action: direction,
                epoch: res.epoch,
                revision: res.revision,
                count: res.ids.length,
              },
            },
          };
        }

        default:
          return errorResult("malformed", `Unknown canvas tool: ${call.toolName}`);
      }
    } catch (error) {
      if (error instanceof SoloSketchError) {
        return errorResult(error.code, error.message, error.details);
      }
      return errorResult("render", error instanceof Error ? error.message : String(error));
    }
  }
}

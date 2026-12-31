/**
 * Main-process executor for the agent's canvas tools, one instance per scope.
 * Checks the live grant before every read and commit, and again after the
 * offscreen render.
 */
import type { HostToolCall, HostToolContent } from "@omp-ui/core/host-bridge";
import {
  CANVAS_DETAILS_KEY,
  CANVAS_MAX_ARGS_BYTES,
  CANVAS_PAGE_MAX_BYTES,
  canvasToolOf,
  decodeCanvasCursor,
  encodeCanvasCursor,
  isCanvasEditAction,
  parseCanvasChangeArgs,
  parseCanvasCreateArgs,
  parseCanvasDrawArgs,
  parseCanvasEraseArgs,
  parseCanvasHistoryArgs,
  parseCanvasInspectArgs,
  parseCanvasListArgs,
  parseCanvasOpenArgs,
  type CanvasCursor,
  type CanvasEditTarget,
  type CanvasInspectArgs,
  type CanvasStamp,
  type CanvasToolAction,
  type CanvasToolProfile,
} from "@omp-ui/core/canvas-tools";
import { BLANK_SKETCH, compareSketchItems, type SketchItem } from "@omp-ui/core/sketch";
import { filterItemsByRegion, intersectRegionWithDoc, type SketchRegion } from "@omp-ui/core/sketch-delta";
import {
  CanvasEditError,
  type AgentCanvasStore,
  type AgentEditTarget,
  type AgentMutationResult,
} from "./agent-canvas-edits";
import type { SoloCanvasPainter } from "./solo-canvas-painter";

export type CanvasGrantCheck =
  | { readonly ok: true; readonly runtimeKey: string; readonly generation: string }
  | { readonly ok: false; readonly reason: string };

type CanvasGrant = Extract<CanvasGrantCheck, { ok: true }>;

export interface CanvasToolExecutorDeps {
  readonly profile: CanvasToolProfile;
  readonly store: AgentCanvasStore;
  readonly painter: SoloCanvasPainter;
  checkGrant(tabId: string, requiresEdit: boolean): CanvasGrantCheck;
  onOpenRequested(tabId: string, sketchId: string, generation: string): void;
}

export interface CanvasToolRunResult {
  readonly content: HostToolContent[];
  readonly details: Record<string, unknown>;
  readonly isError?: boolean;
}

function errorResult(code: string, message: string, extra?: Record<string, unknown>): CanvasToolRunResult {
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
      const chunk = buildPenChunk(item, pointOffset, CANVAS_PAGE_MAX_BYTES - bytes);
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
    if (bytes + itemBytes + 1 <= CANVAS_PAGE_MAX_BYTES) {
      page.push(item);
      bytes += itemBytes + 1;
      i += 1;
      pointOffset = 0;
      continue;
    }

    // If this is the first item on the page and it's an over-budget pen stroke, chunk its points.
    if (page.length === 0 && item.kind === "pen") {
      const chunk = buildPenChunk(item, 0, CANVAS_PAGE_MAX_BYTES - bytes);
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

function sameRegion(a: SketchRegion, b: SketchRegion): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** Where a cursor resumes in `items`. Null means its mark is gone or shorter than the cursor says. */
function resumeAt(items: readonly SketchItem[], cursor: CanvasCursor): { index: number; pointOffset: number } | null {
  const mark = { z: cursor.markZ, id: cursor.markId };
  if (cursor.pointOffset > 0) {
    const index = items.findIndex((item) => item.id === mark.id);
    const item = items[index];
    if (item?.kind !== "pen" || cursor.pointOffset >= item.points.length) return null;
    return { index, pointOffset: cursor.pointOffset };
  }
  return { index: indexAfter(items, mark), pointOffset: 0 };
}

function indexAfter(items: readonly SketchItem[], mark: Pick<SketchItem, "z" | "id">): number {
  const index = items.findIndex((item) => compareSketchItems(item, mark) > 0);
  return index === -1 ? items.length : index;
}

export class CanvasToolExecutor {
  constructor(private readonly deps: CanvasToolExecutorDeps) {}

  async run(tabId: string, call: HostToolCall, signal: AbortSignal): Promise<CanvasToolRunResult> {
    const { profile, store } = this.deps;
    const tool = canvasToolOf(call.toolName);
    if (tool === null || tool.scope !== profile.scope) {
      return errorResult("malformed", `Unknown canvas tool: ${call.toolName}`);
    }
    const { action } = tool;
    const grant = this.deps.checkGrant(tabId, isCanvasEditAction(action));
    if (!grant.ok) return errorResult("access", grant.reason);
    if (Buffer.byteLength(JSON.stringify(call.args ?? {}), "utf8") > CANVAS_MAX_ARGS_BYTES) {
      return errorResult("malformed", `Arguments exceed ${CANVAS_MAX_ARGS_BYTES} bytes.`);
    }

    const target = ({ id, stamp }: CanvasEditTarget): AgentEditTarget => ({
      tabId,
      sketchId: id,
      runtimeKey: grant.runtimeKey,
      opId: call.id,
      stamp,
    });

    try {
      switch (action) {
        case "list": {
          const parsed = parseCanvasListArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          return {
            content: [{ type: "text", text: JSON.stringify({ sheets: store.listForAgent(tabId) }) }],
            details: {},
          };
        }

        case "open": {
          const parsed = parseCanvasOpenArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const { sketchId: id, number, title, epoch, revision, items } = store.openForAgent(tabId, parsed.value.id);
          this.deps.onOpenRequested(tabId, id, grant.generation);
          return this.#result(action, id, { epoch, revision }, items.length, {
            number,
            ...(title ? { title } : {}),
            requested: true,
          });
        }

        case "read":
        case "view": {
          const parsed = parseCanvasInspectArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          return await this.#inspect(action, tabId, parsed.value, grant, signal);
        }

        case "create": {
          const parsed = parseCanvasCreateArgs(call.args);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          if (store.createForAgent === undefined) return errorResult("access", "Only the host can create this canvas.");
          const sheet = store.createForAgent(tabId, grant.generation, call.id, parsed.value.title);
          return this.#result(action, sheet.sketchId, sheet, 0, {
            number: sheet.number,
            title: sheet.title,
            width: BLANK_SKETCH.width,
            height: BLANK_SKETCH.height,
          });
        }

        case "draw": {
          const parsed = parseCanvasDrawArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const edit = { kind: action, items: parsed.value.items } as const;
          return this.#mutation(action, parsed.value.id, store.agentEdit(target(parsed.value), edit));
        }

        case "change": {
          const parsed = parseCanvasChangeArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const edit = { kind: action, items: parsed.value.items } as const;
          return this.#mutation(action, parsed.value.id, store.agentEdit(target(parsed.value), edit));
        }

        case "erase": {
          const parsed = parseCanvasEraseArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          const edit = { kind: action, ids: parsed.value.ids } as const;
          return this.#mutation(action, parsed.value.id, store.agentEdit(target(parsed.value), edit));
        }

        case "undo":
        case "redo": {
          const parsed = parseCanvasHistoryArgs(call.args, profile);
          if (!parsed.ok) return errorResult("malformed", parsed.error);
          return this.#mutation(action, parsed.value.id, store.agentHistory(target(parsed.value), action));
        }
      }
    } catch (error) {
      if (error instanceof CanvasEditError) return errorResult(error.code, error.message, error.details);
      return errorResult("render", error instanceof Error ? error.message : String(error));
    }
  }

  async #inspect(
    action: "read" | "view",
    tabId: string,
    args: CanvasInspectArgs,
    grant: CanvasGrant,
    signal: AbortSignal,
  ): Promise<CanvasToolRunResult> {
    const { profile, store, painter } = this.deps;
    const snap = store.openForAgent(tabId, args.id);
    const { sketchId: id, epoch, revision, width, height } = snap;
    const doc = { width, height, items: snap.items };
    const region = args.region ? intersectRegionWithDoc(doc, args.region) : { x: 0, y: 0, w: width, h: height };
    if (region === null) return errorResult("malformed", "Requested region does not intersect the canvas.");
    const items = args.region ? filterItemsByRegion(doc, region) : snap.items;

    let start = { index: 0, pointOffset: 0 };
    if (args.after) {
      const cursor = decodeCanvasCursor(args.after, profile);
      if (!cursor) return errorResult("malformed", "Invalid pagination cursor.");
      if (cursor.id !== id || !sameRegion(cursor.region, region)) {
        return errorResult("malformed", "Pagination cursor does not match the requested sheet or region.");
      }
      if (cursor.epoch !== epoch || (profile.stamped ? cursor.revision !== revision : cursor.revision > revision)) {
        return errorResult("stale", "Canvas changed since the cursor was issued. Read or view again.", {
          epoch,
          revision,
        });
      }
      const resumed = resumeAt(items, cursor);
      if (resumed !== null) {
        start = resumed;
      } else if (profile.stamped) {
        return errorResult("malformed", "Pagination cursor point offset is out of range.");
      } else {
        // Someone erased or changed the pen mark this page stopped in.
        start = { index: indexAfter(items, { z: cursor.markZ, id: cursor.markId }), pointOffset: 0 };
      }
    }

    const { page, nextIndex, nextPointOffset, remaining } = paginateItems(items, start.index, start.pointOffset);
    const last = items[nextPointOffset > 0 ? nextIndex : nextIndex - 1];
    const next =
      page.length > 0 && remaining > 0 && last !== undefined
        ? encodeCanvasCursor({ id, epoch, revision, region, markZ: last.z, markId: last.id, pointOffset: nextPointOffset })
        : null;
    const body = {
      ...(snap.title ? { title: snap.title } : {}),
      width,
      height,
      region,
      items: page,
      remaining,
      ...(next ? { next } : {}),
    };
    if (action === "read") {
      store.markViewed?.(tabId, id, revision);
      return this.#result(action, id, snap, page.length, body);
    }

    const base = store.baseForAgent(tabId, id);
    let rendered;
    try {
      rendered = await painter.render(doc, base, region, signal);
    } catch (error) {
      return errorResult("render", error instanceof Error ? error.message : String(error));
    }
    const after = this.deps.checkGrant(tabId, false);
    if (!after.ok || after.generation !== grant.generation) {
      return errorResult("access", "Canvas access was revoked during rendering.");
    }
    const now = store.openForAgent(tabId, id);
    if (profile.stamped && (now.epoch !== epoch || now.revision !== revision)) {
      return errorResult("stale", "Canvas changed during rendering. Call view again.", {
        epoch: now.epoch,
        revision: now.revision,
      });
    }
    store.markViewed?.(tabId, id, revision);
    const result = this.#result(action, id, snap, page.length, {
      ...body,
      imageScale: rendered.scale,
      imageOrigin: rendered.origin,
      contentRect: rendered.contentRect,
    });
    const { data, mimeType } = rendered.image;
    return { ...result, content: [...result.content, { type: "image", data, mimeType }] };
  }

  #mutation(action: CanvasToolAction, id: string, result: AgentMutationResult): CanvasToolRunResult {
    return this.#result(action, id, result, result.ids.length, { ...result });
  }

  /** The JSON answer plus the metadata the transcript's tool card reads. */
  #result(
    action: CanvasToolAction,
    id: string,
    { epoch, revision }: CanvasStamp,
    count: number,
    body: Record<string, unknown>,
  ): CanvasToolRunResult {
    return {
      content: [{ type: "text", text: JSON.stringify({ id, epoch, revision, ...body }) }],
      details: { [CANVAS_DETAILS_KEY[this.deps.profile.scope]]: { id, action, epoch, revision, count } },
    };
  }
}

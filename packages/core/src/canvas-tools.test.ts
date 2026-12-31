import { describe, expect, it } from "vitest";
import { isSharedSketchId } from "./native-share-sketches";
import { GuestRpcRedactionTracker, projectGuestRpcFrame } from "./native-share";
import {
  BLANK_SKETCH,
  sketchItemAt,
  sketchItemBounds,
  type SketchDoc,
  type SketchItem,
} from "./sketch";
import {
  buildSketchHistoryEntry,
  createSketchHistory,
  filterItemsByRegion,
  pushSketchHistory,
  redoSketchHistory,
  undoSketchHistory,
} from "./sketch-delta";
import { applySoloDelta, isSoloSketchId, SOLO_SKETCH_MAX_MARKS } from "./solo-sketch";
import {
  canvasToolName,
  canvasToolOf,
  decodeCanvasCursor,
  encodeCanvasCursor,
  parseCanvasChangeArgs,
  parseCanvasDrawArgs,
  parseCanvasHistoryArgs,
  parseCanvasToolDetails,
  SHARED_CANVAS,
  sharedCanvasApprovalEntries,
  sharedCanvasTools,
  SOLO_CANVAS,
  soloCanvasTools,
} from "./canvas-tools";

const SOLO_CANVAS_DRAW_TOOL = canvasToolName("solo", "draw");
const SOLO_CANVAS_VIEW_TOOL = canvasToolName("solo", "view");

const SA_ID = `sa_${"a".repeat(32)}`;
const SK_ID = `sk_${"a".repeat(32)}`;

describe("solo-sketch core contract", () => {
  it("keeps SoloSketchId and SharedSketchId disjoint", () => {
    expect(isSoloSketchId(SA_ID)).toBe(true);
    expect(isSoloSketchId(SK_ID)).toBe(false);
    expect(isSharedSketchId(SA_ID)).toBe(false);
    expect(isSharedSketchId(SK_ID)).toBe(true);
  });

  it("hit-tests rotated boxes, ellipses, filled interiors, hollow reach-through, and sized text", () => {
    const hollowRect: SketchItem = {
      id: "r1",
      z: 0,
      kind: "box",
      color: "ink",
      width: "medium",
      x: 100,
      y: 100,
      w: 200,
      h: 100,
    };
    const filledEllipse: SketchItem = {
      id: "e1",
      z: 1,
      kind: "box",
      shape: "ellipse",
      fill: "tint",
      color: "blue",
      width: "medium",
      x: 400,
      y: 100,
      w: 100,
      h: 60,
    };
    const sizedText: SketchItem = {
      id: "t1",
      z: 2,
      kind: "text",
      color: "red",
      width: "thin",
      x: 50,
      y: 300,
      text: "Hello",
      size: 48,
      rotation: 90,
    };
    const doc: SketchDoc = { ...BLANK_SKETCH, items: [hollowRect, filledEllipse, sizedText] };

    // Hollow box center does not hit (reach-through).
    expect(sketchItemAt(doc, 200, 150, 4)).toBeNull();
    // Hollow box edge hits.
    expect(sketchItemAt(doc, 100, 150, 4)?.id).toBe("r1");
    // Filled ellipse center hits.
    expect(sketchItemAt(doc, 450, 130, 4)?.id).toBe("e1");
    // Rotated text (90 deg clockwise from (50,300) goes downward along x <= 50).
    expect(sketchItemAt(doc, 30, 350, 4)?.id).toBe("t1");

    const bounds = sketchItemBounds(filledEllipse, 1);
    expect(bounds.x).toBeLessThanOrEqual(400);
    expect(bounds.x + bounds.w).toBeGreaterThanOrEqual(500);
    expect(filterItemsByRegion(doc, { x: 420, y: 110, w: 40, h: 40 }).map((i) => i.id)).toEqual(["e1"]);

    // Arrow bounds include full arrowhead reach (4 * stroke + 8 * unit + halfStroke).
    const thickArrow: SketchItem = {
      id: "a1",
      z: 3,
      kind: "arrow",
      color: "red",
      width: "thick",
      x1: 100,
      y1: 200,
      x2: 200,
      y2: 200,
    };
    const arrowBounds = sketchItemBounds(thickArrow, 1);
    // stroke = 8, head = 4*8 + 8 = 40, halfStroke = 4 -> reach = 44
    expect(arrowBounds.x + arrowBounds.w).toBeGreaterThanOrEqual(244);
  });

  it("enforces atomic delta invariants and limits in applySoloDelta", () => {
    const baseItem: SketchItem = {
      id: "m1",
      z: 0,
      kind: "box",
      color: "ink",
      width: "medium",
      x: 10,
      y: 10,
      w: 50,
      h: 50,
    };
    const doc: SketchDoc = { ...BLANK_SKETCH, items: [baseItem] };

    // Replacement retains ID and z.
    const replaced = applySoloDelta(doc, {
      remove: [],
      put: [{ ...baseItem, color: "red" }],
    });
    expect(replaced.items).toHaveLength(1);
    expect(replaced.items[0]!.color).toBe("red");

    // Reject kind change.
    expect(() =>
      applySoloDelta(doc, {
        remove: [],
        put: [{ id: "m1", z: 0, kind: "text", color: "ink", width: "medium", x: 10, y: 10, text: "x" }],
      }),
    ).toThrow(/kind/);

    // Reject z change.
    expect(() =>
      applySoloDelta(doc, {
        remove: [],
        put: [{ ...baseItem, z: 1 }],
      }),
    ).toThrow(/layer z/);

    // Reject overlap between remove and put.
    expect(() =>
      applySoloDelta(doc, {
        remove: ["m1"],
        put: [{ ...baseItem, color: "blue" }],
      }),
    ).toThrow(/Overlapping/);

    // Reject missing remove target.
    expect(() => applySoloDelta(doc, { remove: ["nope"], put: [] })).toThrow(/Missing/);

    // Reject exceeding max marks.
    const many: SketchItem[] = Array.from({ length: SOLO_SKETCH_MAX_MARKS }, (_, i) => ({
      id: `x${i}`,
      z: i + 1,
      kind: "box",
      color: "ink",
      width: "thin",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
    }));
    expect(() => applySoloDelta(doc, { remove: [], put: many })).toThrow(/maximum/);
  });

  it("handles per-author undo/redo across unrelated edits and skips conflicting steps", () => {
    let doc: SketchDoc = { ...BLANK_SKETCH, items: [] };
    let ownerHist = createSketchHistory();

    const m1: SketchItem = { id: "m1", z: 0, kind: "box", color: "ink", width: "medium", x: 10, y: 10, w: 40, h: 40 };
    const d1 = { remove: [], put: [m1] };
    ownerHist = pushSketchHistory(ownerHist, buildSketchHistoryEntry(doc, d1));
    doc = applySoloDelta(doc, d1);

    // Agent adds an unrelated mark m2.
    const m2: SketchItem = { id: "m2", z: 1, kind: "text", color: "blue", width: "medium", x: 80, y: 80, text: "API" };
    doc = applySoloDelta(doc, { remove: [], put: [m2] });

    // Owner undo removes m1 while preserving agent's m2.
    const u1 = undoSketchHistory(doc, ownerHist);
    expect(u1.skippedConflicts).toBe(0);
    expect(u1.delta).toEqual({ remove: ["m1"], put: [] });
    doc = applySoloDelta(doc, u1.delta!);
    ownerHist = u1.stack;
    expect(doc.items.map((i) => i.id)).toEqual(["m2"]);

    // Owner redo restores m1 while preserving m2.
    const r1 = redoSketchHistory(doc, ownerHist);
    expect(r1.skippedConflicts).toBe(0);
    doc = applySoloDelta(doc, r1.delta!);
    ownerHist = r1.stack;
    expect(doc.items.map((i) => i.id)).toEqual(["m1", "m2"]);

    // Agent modifies m1 -> owner undo skips conflicting step instead of overwriting agent edit.
    doc = applySoloDelta(doc, { remove: [], put: [{ ...m1, color: "green" }] });
    const u2 = undoSketchHistory(doc, ownerHist);
    expect(u2.skippedConflicts).toBe(1);
    expect(u2.delta).toBeNull();
  });
});

describe("solo-canvas tools & guest redaction", () => {
  it("exposes right tool counts per level and normalizes ellipse/line aliases", () => {
    expect(soloCanvasTools("off")).toHaveLength(0);
    expect(soloCanvasTools("view")).toHaveLength(4);
    expect(soloCanvasTools("edit")).toHaveLength(10);

    const parsed = parseCanvasDrawArgs({
      i: "Drawing diagram",
      id: SA_ID,
      epoch: "ep1",
      revision: 0,
      items: [
        { kind: "ellipse", x: 10, y: 20, w: 100, h: 50, fill: "tint", rotation: 375 },
        { kind: "line", heads: "none", x1: 0, y1: 0, x2: 100, y2: 100 },
      ],
    }, SOLO_CANVAS);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.items[0]).toMatchObject({ kind: "box", shape: "ellipse", fill: "tint", rotation: 15 });
      expect(parsed.value.items[1]).toMatchObject({ kind: "arrow", heads: "none" });
    }

    // Rejects caller-supplied id/z.
    const bad = parseCanvasDrawArgs({
      id: SA_ID,
      epoch: "ep1",
      revision: 0,
      items: [{ id: "custom", kind: "box", x: 0, y: 0, w: 10, h: 10 }],
    }, SOLO_CANVAS);
    expect(bad.ok).toBe(false);

    // Rejects kind/z/id in change patch.
    const badChange = parseCanvasChangeArgs({
      id: SA_ID,
      epoch: "ep1",
      revision: 0,
      items: [{ id: "m1", patch: { kind: "text" } }],
    }, SOLO_CANVAS);
    expect(badChange.ok).toBe(false);
  });

  it("round-trips pagination cursors and parses tool details", () => {
    const cursor = {
      id: SA_ID,
      epoch: "ep-1",
      revision: 3,
      region: { x: 0, y: 0, w: 800, h: 600 },
      markZ: 5,
      markId: "m5",
      pointOffset: 100,
    };
    expect(decodeCanvasCursor(encodeCanvasCursor(cursor), SOLO_CANVAS)).toEqual(cursor);
    expect(decodeCanvasCursor(encodeCanvasCursor(cursor), SHARED_CANVAS)).toBeNull();
    expect(decodeCanvasCursor("garbage", SOLO_CANVAS)).toBeNull();

    const facts = { action: "draw", epoch: "ep-1", revision: 2, count: 3 };
    expect(parseCanvasToolDetails(SOLO_CANVAS_DRAW_TOOL, { soloCanvas: { id: SA_ID, ...facts } })).toEqual({
      scope: "solo",
      id: SA_ID,
      ...facts,
    });
    const sharedDraw = canvasToolName("shared", "draw");
    expect(parseCanvasToolDetails(sharedDraw, { sharedCanvas: { id: SK_ID, ...facts } })).toEqual({
      scope: "shared",
      id: SK_ID,
      ...facts,
    });
    expect(parseCanvasToolDetails(sharedDraw, { sharedCanvas: { id: SA_ID, ...facts } })).toBeNull();
    expect(parseCanvasToolDetails(sharedDraw, { soloCanvas: { id: SA_ID, ...facts } })).toBeNull();
  });

  it("gives the shared scope its own tools, without create and without a stamp", () => {
    expect(sharedCanvasTools("off")).toEqual([]);
    expect(sharedCanvasTools("view").map((tool) => canvasToolOf(tool.name))).toEqual(
      (["list", "open", "read", "view"] as const).map((action) => ({ scope: "shared", action })),
    );
    const edit = sharedCanvasTools("edit");
    expect(edit).toHaveLength(9);
    expect(edit.map((tool) => tool.name)).not.toContain("omp-ui_shared_canvas_create");
    expect(canvasToolOf("omp-ui_shared_canvas_create")).toBeNull();
    const soloNames = new Set(soloCanvasTools("edit").map((tool) => tool.name));
    expect(edit.some((tool) => soloNames.has(tool.name))).toBe(false);
    expect(JSON.stringify(edit.map((tool) => tool.parameters))).not.toContain("epoch");

    const items = [{ kind: "text", x: 1, y: 2, text: "API" }];
    expect(parseCanvasDrawArgs({ id: SK_ID, items }, SHARED_CANVAS)).toMatchObject({
      ok: true,
      value: { id: SK_ID, stamp: null },
    });
    expect(parseCanvasDrawArgs({ id: SK_ID, epoch: "e", revision: 0, items }, SHARED_CANVAS).ok).toBe(false);
    expect(parseCanvasDrawArgs({ id: SA_ID, items }, SHARED_CANVAS).ok).toBe(false);
    expect(parseCanvasHistoryArgs({ id: SK_ID }, SHARED_CANVAS).ok).toBe(true);
    expect(parseCanvasHistoryArgs({ id: SA_ID }, SOLO_CANVAS).ok).toBe(false);
  });

  it("registers every canvas tool for direct calls, the only kind the host accepts", () => {
    for (const tool of [...soloCanvasTools("edit"), ...sharedCanvasTools("edit")]) {
      expect(tool.loadMode, tool.name).toBe("essential");
    }
  });

  it("pre-approves exactly the shared tools, and only in write mode", () => {
    const names = sharedCanvasTools("edit").map((tool) => tool.name).sort();
    const entries = sharedCanvasApprovalEntries("write")!;
    expect(Object.keys(entries).sort()).toEqual(names);
    expect(new Set(Object.values(entries))).toEqual(new Set(["allow"]));
    for (const mode of ["always-ask", "always-ask-cached", "yolo", null] as const) {
      expect(sharedCanvasApprovalEntries(mode)).toBeUndefined();
    }
  });

  it("shows guests shared canvas calls while solo calls in the same transcript stay hidden", () => {
    const result = (scope: "solo" | "shared", text: string) => ({
      role: "toolResult",
      toolCallId: scope,
      toolName: canvasToolName(scope, "read"),
      content: [{ type: "text", text }],
    });
    const frame = {
      type: "response",
      command: "get_messages",
      data: { messages: [result("solo", "solo-mark"), result("shared", "shared-mark")] },
    };
    const json = JSON.stringify(projectGuestRpcFrame(frame, "g1", () => null, new GuestRpcRedactionTracker()));
    expect(json).toContain("shared-mark");
    expect(json).not.toContain("solo-mark");

    const tracker = new GuestRpcRedactionTracker();
    const start = { type: "tool_execution_start", toolCallId: "s1", toolName: canvasToolName("shared", "view") };
    tracker.observe(start);
    expect(projectGuestRpcFrame(start, "g1", () => null, tracker)).not.toBeNull();
  });

  it("keeps the raw provider copy of a solo call from guests in every message frame", () => {
    const message = {
      role: "assistant",
      content: [{ type: "toolCall", id: "tc", name: SOLO_CANVAS_DRAW_TOOL, arguments: { text: "secret-mark" } }],
      providerPayload: { items: [{ type: "function_call", arguments: '{"text":"secret-mark"}' }] },
    };
    for (const frame of [
      { type: "response", command: "get_messages", data: { messages: [message] } },
      { type: "message_start", message },
      { type: "message_update", message, assistantMessageEvent: { type: "text_delta", contentIndex: 1, partial: message } },
      { type: "message_end", message },
      { type: "turn_end", message, toolResults: [] },
      { type: "agent_end", messages: [message] },
    ]) {
      const json = JSON.stringify(projectGuestRpcFrame(frame, "g1", () => null, new GuestRpcRedactionTracker()));
      expect(json, frame.type).toContain(SOLO_CANVAS_DRAW_TOOL);
      expect(json, frame.type).not.toContain("secret-mark");
    }
  });

  it("redacts solo-canvas tool calls, results, images, and streaming frames from guests", () => {
    const tracker = new GuestRpcRedactionTracker();
    const rawHostCall = { type: "host_tool_call", id: "tc-1", name: SOLO_CANVAS_VIEW_TOOL, args: { id: SA_ID } };
    tracker.observe(rawHostCall);
    expect(projectGuestRpcFrame(rawHostCall, "g1", () => null, tracker)).toBeNull();

    const execStart = { type: "tool_execution_start", toolCallId: "tc-1", toolName: SOLO_CANVAS_VIEW_TOOL };
    tracker.observe(execStart);
    expect(projectGuestRpcFrame(execStart, "g1", () => null, tracker)).toBeNull();

    const historyFrame = {
      type: "response",
      command: "get_messages",
      data: {
        messages: [
          {
            role: "assistant",
            content: [
              { type: "text", text: "Normal prose" },
              { type: "toolCall", id: "tc-2", name: SOLO_CANVAS_DRAW_TOOL, arguments: { id: SA_ID, secret: "x" } },
            ],
          },
          {
            role: "toolResult",
            toolCallId: "tc-2",
            toolName: SOLO_CANVAS_VIEW_TOOL,
            content: [
              { type: "text", text: "secret-mark-text" },
              { type: "image", data: "BASE64_SECRET", mimeType: "image/png" },
            ],
            details: { soloCanvas: { id: SA_ID, action: "view", epoch: "e", revision: 1, count: 1 } },
          },
        ],
      },
    };
    const projected = projectGuestRpcFrame(historyFrame, "g1", () => null, tracker) as typeof historyFrame;
    const json = JSON.stringify(projected);
    expect(json).toContain("Normal prose");
    expect(json).toContain("You + agent canvas");
    expect(json).not.toContain("secret-mark-text");
    expect(json).not.toContain("BASE64_SECRET");
    expect(json).not.toContain(SA_ID);
  });
});

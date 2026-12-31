import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLANK_SKETCH } from "@omp-ui/core/sketch";
import {
  encodeSoloCanvasCursor,
  SOLO_CANVAS_CREATE_TOOL,
  SOLO_CANVAS_DRAW_TOOL,
  SOLO_CANVAS_READ_TOOL,
  SOLO_CANVAS_VIEW_TOOL,
} from "@omp-ui/core/solo-canvas-tools";
import { SoloCanvasPainter, type PainterPage } from "./solo-canvas-painter";
import { SoloCanvasToolExecutor } from "./solo-canvas-tools";
import { SoloSketches } from "./solo-sketches";

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "solo-canvas-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SoloSketches persistence, receipts, and concurrency", () => {
  it("persists sheets, rejects guests, deduplicates receipts, and cleans up cold files on removeTab", () => {
    const dir = makeTmpDir();
    const events: unknown[] = [];
    const tabs = new Set(["tab-1", "tab-2"]);

    const store = new SoloSketches({
      dir,
      isLocalOwnerTab: (t) => tabs.has(t),
      sessionExists: (t) => tabs.has(t),
      onEdited: (tabId, id, ev) => events.push({ tabId, id, ev }),
      onListChanged: () => {},
    });

    // Guest is forbidden.
    expect(() =>
      store.list({ kind: "guest", guestId: "g1", shareId: "s1", tabId: "tab-1", role: "participant", displayName: "G", hostLabel: "H" } as never, "tab-1"),
    ).toThrow(/Forbidden/);

    const created = store.create(null, "tab-1", { ...BLANK_SKETCH, items: [] }, null, "Flow");
    expect(created.sketchId.startsWith("sa_")).toBe(true);

    // Owner adds a mark.
    const editRes = store.ownerEdit(null, "tab-1", created.sketchId, {
      epoch: created.epoch,
      opId: "op-1",
      op: {
        type: "add",
        items: [{ id: "m1", z: 0, kind: "box", color: "blue", width: "medium", x: 10, y: 10, w: 80, h: 40 }],
      },
    });
    expect(editRes.revision).toBe(1);
    expect(editRes.canUndo).toBe(true);

    // Duplicate delivery with same opId and input returns same result without bumping revision.
    const dupRes = store.ownerEdit(null, "tab-1", created.sketchId, {
      epoch: created.epoch,
      opId: "op-1",
      op: {
        type: "add",
        items: [{ id: "m1", z: 0, kind: "box", color: "blue", width: "medium", x: 10, y: 10, w: 80, h: 40 }],
      },
    });
    expect(dupRes.revision).toBe(1);

    // Out-of-bounds owner add is rejected.
    expect(() =>
      store.ownerEdit(null, "tab-1", created.sketchId, {
        epoch: created.epoch,
        opId: "op-oob",
        op: {
          type: "add",
          items: [{ id: "m-oob", z: 0, kind: "box", color: "blue", width: "medium", x: 1550, y: 10, w: 100, h: 40 }],
        },
      }),
    ).toThrow(/bounds/);

    // Reused opId with different input is rejected.
    expect(() =>
      store.ownerEdit(null, "tab-1", created.sketchId, {
        epoch: created.epoch,
        opId: "op-1",
        op: { type: "undo" },
      }),
    ).toThrow(/reused/);

    // Flush to disk and reload in a fresh store instance (simulating restart -> new epoch).
    store.flush();
    const store2 = new SoloSketches({
      dir,
      isLocalOwnerTab: (t) => tabs.has(t),
      sessionExists: (t) => tabs.has(t),
      onEdited: () => {},
      onListChanged: () => {},
    });
    const reopened = store2.open(null, "tab-1", created.sketchId);
    expect(reopened.revision).toBe(1);
    expect(reopened.epoch).not.toBe(created.epoch);
    expect(reopened.items).toHaveLength(1);

    // Cold removeTab removes files on disk.
    const store3 = new SoloSketches({
      dir,
      isLocalOwnerTab: (t) => tabs.has(t),
      sessionExists: (t) => tabs.has(t),
      onEdited: () => {},
      onListChanged: () => {},
    });
    store3.removeTab("tab-1");
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".json"))).toHaveLength(0);
  });

  it("enforces agent preconditions, post-render grant recheck, and returns PNG on view", async () => {
    const dir = makeTmpDir();
    let granted = true;
    const store = new SoloSketches({
      dir,
      isLocalOwnerTab: () => true,
      sessionExists: () => true,
      onEdited: () => {},
      onListChanged: () => {},
    });

    const fakePage: PainterPage = {
      ready: async () => {},
      invoke: async () => ({
        image: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        contentRect: { x: 46, y: 24, w: 800, h: 500 },
        scale: 0.5,
        origin: { x: 0, y: 0 },
      }),
      dispose: vi.fn(),
    };
    const painter = new SoloCanvasPainter({ createPage: async () => fakePage });
    const executor = new SoloCanvasToolExecutor({
      store,
      painter,
      checkGrant: () => (granted ? { ok: true, runtimeKey: "rt-1", generation: "rt-1:1" } : { ok: false, reason: "Off" }),
      onOpenRequested: () => {},
    });

    const ac = new AbortController();
    const created = await executor.run(
      "tab-1",
      { id: "c1", toolCallId: "tc1", toolName: SOLO_CANVAS_CREATE_TOOL, args: { title: "Arch" } },
      ac.signal,
    );
    expect(created.isError).toBeUndefined();
    const createdBody = JSON.parse((created.content[0] as { text: string }).text);

    const drawn = await executor.run(
      "tab-1",
      {
        id: "c2",
        toolCallId: "tc2",
        toolName: SOLO_CANVAS_DRAW_TOOL,
        args: {
          id: createdBody.id,
          epoch: createdBody.epoch,
          revision: createdBody.revision,
          items: [{ kind: "ellipse", x: 50, y: 50, w: 120, h: 60, fill: "tint" }],
        },
      },
      ac.signal,
    );
    expect(drawn.isError).toBeUndefined();
    const drawnBody = JSON.parse((drawn.content[0] as { text: string }).text);
    expect(drawnBody.revision).toBe(1);

    // Stale revision fails cleanly.
    const stale = await executor.run(
      "tab-1",
      {
        id: "c3",
        toolCallId: "tc3",
        toolName: SOLO_CANVAS_DRAW_TOOL,
        args: {
          id: createdBody.id,
          epoch: createdBody.epoch,
          revision: 0,
          items: [{ kind: "line", x1: 0, y1: 0, x2: 100, y2: 100 }],
        },
      },
      ac.signal,
    );
    expect(stale.isError).toBe(true);
    expect((stale.content[0] as { text: string }).text).toContain("stale");

    // Out-of-range cursor pointOffset is rejected as malformed instead of livelocking.
    const badCursor = encodeSoloCanvasCursor({
      id: createdBody.id,
      epoch: drawnBody.epoch,
      revision: drawnBody.revision,
      region: { x: 0, y: 0, w: BLANK_SKETCH.width, h: BLANK_SKETCH.height },
      index: 0,
      pointOffset: 100,
    });
    const badRead = await executor.run(
      "tab-1",
      { id: "c3b", toolCallId: "tc3b", toolName: SOLO_CANVAS_READ_TOOL, args: { id: createdBody.id, after: badCursor } },
      ac.signal,
    );
    expect(badRead.isError).toBe(true);
    expect((badRead.content[0] as { text: string }).text).toContain("malformed");

    // View returns both JSON text and PNG image block.
    const viewed = await executor.run(
      "tab-1",
      { id: "c4", toolCallId: "tc4", toolName: SOLO_CANVAS_VIEW_TOOL, args: { id: createdBody.id } },
      ac.signal,
    );
    expect(viewed.isError).toBeUndefined();
    expect(viewed.content).toHaveLength(2);
    expect(viewed.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    // Revoked grant refuses tool call.
    granted = false;
    const denied = await executor.run(
      "tab-1",
      { id: "c5", toolCallId: "tc5", toolName: SOLO_CANVAS_VIEW_TOOL, args: { id: createdBody.id } },
      ac.signal,
    );
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as { text: string }).text).toContain("access");

    painter.dispose();
  });
});

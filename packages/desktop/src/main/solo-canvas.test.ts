import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLANK_SKETCH } from "@omp-ui/core/sketch";
import {
  canvasToolName,
  encodeCanvasCursor,
  SHARED_CANVAS,
  SOLO_CANVAS,
  type CanvasToolAction,
} from "@omp-ui/core/canvas-tools";
import { SoloCanvasPainter, type PainterPage } from "./solo-canvas-painter";
import { CanvasToolExecutor, type CanvasToolRunResult } from "./canvas-tools";
import { SharedSketches } from "./shared-sketches";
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
    const executor = new CanvasToolExecutor({
      profile: SOLO_CANVAS,
      store,
      painter,
      checkGrant: () => (granted ? { ok: true, runtimeKey: "rt-1", generation: "rt-1:1" } : { ok: false, reason: "Off" }),
      onOpenRequested: () => {},
    });

    const ac = new AbortController();
    const created = await executor.run(
      "tab-1",
      { id: "c1", toolCallId: "tc1", toolName: canvasToolName("solo", "create"), args: { title: "Arch" } },
      ac.signal,
    );
    expect(created.isError).toBeUndefined();
    const createdBody = JSON.parse((created.content[0] as { text: string }).text);

    const drawn = await executor.run(
      "tab-1",
      {
        id: "c2",
        toolCallId: "tc2",
        toolName: canvasToolName("solo", "draw"),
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
        toolName: canvasToolName("solo", "draw"),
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
    const badCursor = encodeCanvasCursor({
      id: createdBody.id,
      epoch: drawnBody.epoch,
      revision: drawnBody.revision,
      region: { x: 0, y: 0, w: BLANK_SKETCH.width, h: BLANK_SKETCH.height },
      markZ: 0,
      markId: drawnBody.ids[0],
      pointOffset: 100,
    });
    const badRead = await executor.run(
      "tab-1",
      { id: "c3b", toolCallId: "tc3b", toolName: canvasToolName("solo", "read"), args: { id: createdBody.id, after: badCursor } },
      ac.signal,
    );
    expect(badRead.isError).toBe(true);
    expect((badRead.content[0] as { text: string }).text).toContain("malformed");

    // View returns both JSON text and PNG image block.
    const viewed = await executor.run(
      "tab-1",
      { id: "c4", toolCallId: "tc4", toolName: canvasToolName("solo", "view"), args: { id: createdBody.id } },
      ac.signal,
    );
    expect(viewed.isError).toBeUndefined();
    expect(viewed.content).toHaveLength(2);
    expect(viewed.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    // Revoked grant refuses tool call.
    granted = false;
    const denied = await executor.run(
      "tab-1",
      { id: "c5", toolCallId: "tc5", toolName: canvasToolName("solo", "view"), args: { id: createdBody.id } },
      ac.signal,
    );
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as { text: string }).text).toContain("access");

    painter.dispose();
  });
});

describe("shared canvas tools", () => {
  const bodyOf = (result: CanvasToolRunResult) => JSON.parse((result.content[0] as { text: string }).text);

  function setup() {
    const store = new SharedSketches({
      dir: path.join(makeTmpDir(), "sheets"),
      authorize: () => ({ key: "host", name: "Host", kind: "host" }),
      ownerOf: () => null,
      sessionExists: () => true,
      onEdited: () => {},
      onListChanged: () => {},
      onPointer: () => {},
    });
    const { sketchId: id } = store.create(null, "tab-1", BLANK_SKETCH, null);
    let generation = "rt-1:1";
    let duringRender = (): void => {};
    const painter = new SoloCanvasPainter({
      createPage: async () => ({
        ready: async () => {},
        invoke: async () => {
          duringRender();
          return {
            image: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
            contentRect: { x: 0, y: 0, w: 800, h: 500 },
            scale: 0.5,
            origin: { x: 0, y: 0 },
          };
        },
        dispose: () => {},
      }),
    });
    const executor = new CanvasToolExecutor({
      profile: SHARED_CANVAS,
      store,
      painter,
      checkGrant: () => ({ ok: true, runtimeKey: "rt-1", generation }),
      onOpenRequested: () => {},
    });
    let calls = 0;
    const run = (action: CanvasToolAction, args: Record<string, unknown> = {}) => {
      calls += 1;
      const call = { id: `c${calls}`, toolCallId: `tc${calls}`, toolName: canvasToolName("shared", action), args: { id, ...args } };
      return executor.run("tab-1", call, new AbortController().signal);
    };
    const personAdds = (markId: string, z = 0, points: number[] = [1, 1]): void => {
      const items = [{ id: markId, z, color: "red", width: "thin", kind: "pen", points }] as const;
      store.edit(null, "tab-1", id, { opId: `op-${markId}`, op: { type: "add", items } });
    };
    return {
      store, id, executor, run, personAdds,
      whileRendering: (action: () => void) => { duringRender = action; },
      regrant: () => { generation = "rt-1:2"; },
    };
  }

  it("returns the picture it rendered when someone draws meanwhile", async () => {
    const f = setup();
    f.personAdds("before");
    f.whileRendering(() => f.personAdds("during", 1));
    const viewed = await f.run("view");
    expect(viewed.isError).toBeUndefined();
    expect(bodyOf(viewed)).toMatchObject({ revision: 1, items: [{ id: "before" }] });
    expect(viewed.content[1]).toMatchObject({ type: "image" });
    const drawn = bodyOf(await f.run("draw", { items: [{ kind: "text", x: 5, y: 5, text: "API" }] }));
    expect(drawn).toMatchObject({ revision: 3, othersEdited: true });
  });

  it("fails a view whose access or sheet went away during the render", async () => {
    const f = setup();
    f.whileRendering(f.regrant);
    expect(bodyOf(await f.run("view")).error).toBe("access");
    f.whileRendering(() => f.store.remove(null, "tab-1", f.id));
    expect(bodyOf(await f.run("view")).error).toBe("missing");
  });

  it("keeps paging after other edits, and past an erased mark it stopped in", async () => {
    const f = setup();
    const points = Array.from({ length: 4_000 }, (_, i) => (i % 1_000) + 0.123456789);
    for (let i = 0; i < 4; i += 1) f.personAdds(`m${i}`, i, points);
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    do {
      const page = bodyOf(await f.run("read", after ? { after } : {}));
      expect(page.error).toBeUndefined();
      seen.push(...page.items.map((item: { id: string }) => item.id));
      after = page.next;
      pages += 1;
      if (pages === 1) {
        f.store.edit(null, "tab-1", f.id, { opId: "erase", op: { type: "remove", ids: [seen.at(-1)!, "m0"] } });
        f.personAdds("late", 9);
      }
      expect(pages).toBeLessThan(20);
    } while (after);
    expect(pages).toBeGreaterThan(1);
    expect(new Set(seen)).toEqual(new Set(["m0", "m1", "m2", "m3", "late"]));
  });

  it("refuses a call from the other scope", async () => {
    const f = setup();
    const call = { id: "x", toolCallId: "x", toolName: canvasToolName("solo", "list"), args: {} };
    expect((await f.executor.run("tab-1", call, new AbortController().signal)).isError).toBe(true);
  });
});

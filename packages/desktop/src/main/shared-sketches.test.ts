import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeShareGuestAuth } from "@omp-ui/core/native-share";
import { SHARED_SKETCH_MAX_MARKS, SHARED_SKETCH_MAX_PER_SESSION, SKETCH_AGENT } from "@omp-ui/core/native-share-sketches";
import type { SketchOp } from "@omp-ui/core/sketch";
import { SharedSketches, type SharedSketchesDeps } from "./shared-sketches";

const ANN = { kind: "guest", guestId: "ann" } as NativeShareGuestAuth;
const SIZE = { width: 100, height: 100 };
const add = (id: string): SketchOp => ({
  type: "add",
  items: [{ id, z: 0, color: "red", width: "thin", kind: "pen", points: [1, 1] }],
});

let dir: string;
beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-sketches-")), "sheets");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

function boot(patch: Partial<SharedSketchesDeps> = {}) {
  const deps = {
    dir,
    authorize: vi.fn<SharedSketchesDeps["authorize"]>((auth, _tabId, action) => {
      if (auth?.kind !== "guest") return { key: "host", name: "Host", kind: "host" };
      if (action === "host") throw new Error("Forbidden");
      return { key: `guest:${auth.guestId}`, name: "Ann", kind: "guest" };
    }),
    ownerOf: () => null,
    sessionExists: () => true,
    onEdited: vi.fn(),
    onListChanged: vi.fn(),
    onPointer: vi.fn(),
    ...patch,
  } satisfies SharedSketchesDeps;
  return { deps, host: new SharedSketches(deps) };
}

describe("SharedSketches", () => {
  it("keeps the drawing and its picture across a restart", () => {
    const base = { type: "image", mimeType: "image/png", data: "AAAB" } as const;
    const { host } = boot();
    const { sketchId } = host.create(null, "t", SIZE, base);
    host.edit(ANN, "t", sketchId, { opId: "op1", op: add("a") });
    host.flush();
    const { host: restarted } = boot();
    expect(restarted.open(ANN, "t", sketchId)).toMatchObject({ number: 1, revision: 1, hasBase: true, ...SIZE });
    expect(restarted.open(ANN, "t", sketchId).items.map((item) => item.id)).toEqual(["a"]);
    expect(restarted.base(ANN, "t", sketchId)).toEqual(base);
  });

  it("counts an edit sent twice once", () => {
    const { host, deps } = boot();
    const { sketchId } = host.create(null, "t", SIZE, null);
    const edit = { opId: "op1", op: add("a") };
    const first = host.edit(ANN, "t", sketchId, edit);
    host.edit(null, "t", sketchId, { opId: "op2", op: { type: "remove", ids: ["a"] } });
    expect(host.edit(ANN, "t", sketchId, edit)).toEqual(first);
    expect(host.open(ANN, "t", sketchId).items).toEqual([]);
    expect(deps.onEdited).toHaveBeenCalledTimes(2);
  });

  it("lets only the host create and remove, and refuses a sheet of another session", () => {
    const { host } = boot();
    const { sketchId } = host.create(null, "t", SIZE, null);
    expect(() => host.create(ANN, "t", SIZE, null)).toThrow("Forbidden");
    expect(() => host.remove(ANN, "t", sketchId)).toThrow("Forbidden");
    expect(() => host.open(ANN, "other", sketchId)).toThrow("removed");
    for (let i = 1; i < SHARED_SKETCH_MAX_PER_SESSION; i += 1) host.create(null, "t", SIZE, null);
    expect(() => host.create(null, "t", SIZE, null)).toThrow("Remove one first");
  });

  it("deletes the sheets of a deleted session and keeps the rest", () => {
    const { host } = boot({ sessionExists: (tabId) => tabId === "kept" });
    host.create(null, "gone", SIZE, null);
    const kept = host.create(null, "kept", SIZE, null);
    host.sweep();
    expect(host.list(null, "gone")).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([`${kept.sketchId}.json`]);
  });

  it("skips a file it cannot read and leaves it on disk", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "sk_new.json"), '{"version":2}');
    const { host } = boot();
    expect(host.list(null, "t")).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(["sk_new.json"]);
    expect(error).toHaveBeenCalledOnce();
  });

  it("stops forwarding a pointer that floods", () => {
    vi.useFakeTimers({ now: 0 });
    const { host, deps } = boot();
    const { sketchId } = host.create(null, "t", SIZE, null);
    for (let i = 0; i < 100; i += 1) host.pointer(ANN, "t", sketchId, { x: 1, y: 1, mark: null });
    expect(deps.onPointer).toHaveBeenCalledTimes(40);
    vi.setSystemTime(1_000);
    host.pointer(ANN, "t", sketchId, null);
    expect(deps.onPointer).toHaveBeenCalledTimes(41);
    vi.useRealTimers();
  });
});

describe("SharedSketches agent edits", () => {
  const box = { kind: "box", color: "blue", width: "thin", x: 10, y: 10, w: 20, h: 10, shape: "ellipse", fill: "tint", rotation: 30 } as const;

  function agent() {
    const { host, deps } = boot();
    const { sketchId } = host.create(null, "t", SIZE, null);
    let ops = 0;
    const target = (opId = `a${(ops += 1)}`) => ({ tabId: "t", sketchId, runtimeKey: "rt", opId, stamp: null });
    return {
      host, deps, sketchId, target,
      draw: (opId?: string) => host.agentEdit(target(opId), { kind: "draw", items: [box] }),
      person: (opId: string, op: SketchOp) => host.edit(ANN, "t", sketchId, { opId, op }),
      items: () => host.open(null, "t", sketchId).items,
    };
  }

  it("draws above a person's newer mark and says others edited", () => {
    const f = agent();
    expect(f.draw()).toMatchObject({ revision: 1 });
    expect(f.draw()).not.toHaveProperty("othersEdited");
    f.person("p1", add("mine"));
    const drawn = f.draw();
    expect(drawn).toMatchObject({ revision: 4, othersEdited: true });
    expect(f.draw().othersEdited).toBe(true); // It has still not looked.
    f.host.markViewed("t", f.sketchId, 5);
    f.host.markViewed("t", f.sketchId, 1); // Never lowers.
    expect(f.draw()).not.toHaveProperty("othersEdited");
    const layers = new Map(f.items().map((item) => [item.id, item.z]));
    expect(layers.get(drawn.ids[0]!)).toBeGreaterThan(layers.get("mine")!);
    expect(f.deps.onEdited).toHaveBeenLastCalledWith("t", f.sketchId, expect.objectContaining({
      author: SKETCH_AGENT, op: expect.objectContaining({ type: "delta", remove: [] }),
    }));
  });

  it("changes nothing when a target mark is gone, and names it", () => {
    const f = agent();
    const { ids } = f.draw();
    const before = f.items();
    for (const edit of [
      { kind: "erase", ids: [ids[0]!, "gone"] },
      { kind: "change", items: [{ id: ids[0]!, patch: { color: "red" } }, { id: "gone", patch: { color: "red" } }] },
    ] as const) {
      expect(() => f.host.agentEdit(f.target(), edit)).toThrow(expect.objectContaining({ code: "missing", details: { ids: ["gone"] } }));
    }
    expect(f.items()).toEqual(before);
    expect(f.host.agentEdit(f.target(), { kind: "change", items: [{ id: ids[0]!, patch: { color: "red" } }] }).revision).toBe(2);
    expect(f.items()[0]).toMatchObject({ color: "red", shape: "ellipse" });
  });

  it("undoes only its own steps, skips erased ones once, and forgets them on revoke", () => {
    const f = agent();
    f.draw();
    const second = f.draw().ids[0]!;
    f.person("p1", { type: "remove", ids: [second] });
    f.person("p2", add("mine"));
    expect(f.host.agentHistory(f.target(), "undo")).toMatchObject({ skippedConflicts: 1, revision: 5 });
    expect(f.items().map((item) => item.id)).toEqual(["mine"]);
    expect(f.host.agentHistory(f.target(), "undo")).toMatchObject({ skippedConflicts: 0, revision: 5, ids: [] });
    expect(f.host.agentHistory(f.target(), "redo").revision).toBe(6);
    f.host.clearAgentHistory("t");
    expect(f.host.agentHistory(f.target(), "undo")).toMatchObject({ revision: 6, ids: [] });
  });

  it("counts a repeated call once and refuses its ID with other input", () => {
    const f = agent();
    const first = f.draw("same");
    expect(f.draw("same")).toEqual(first);
    expect(f.items()).toHaveLength(1);
    expect(() => f.host.agentEdit(f.target("same"), { kind: "erase", ids: first.ids })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });

  it("refuses to overfill a sheet and leaves it alone", () => {
    const f = agent();
    const items = Array.from({ length: SHARED_SKETCH_MAX_MARKS }, (_, i) => ({
      id: `m${i}`, z: i, color: "red", width: "thin", kind: "pen", points: [1, 1],
    }) as const);
    f.person("fill", { type: "add", items });
    expect(() => f.draw()).toThrow(expect.objectContaining({ code: "full" }));
    expect(f.items()).toHaveLength(SHARED_SKETCH_MAX_MARKS);
    expect(f.host.agentHistory(f.target(), "undo").ids).toEqual([]);
  });

  it("keeps the extended shapes across a restart, and reports a removed sheet as missing", () => {
    const f = agent();
    f.draw();
    f.host.flush();
    const { host: restarted } = boot();
    expect(restarted.open(null, "t", f.sketchId).items).toEqual(f.items());
    f.host.remove(null, "t", f.sketchId);
    expect(() => f.draw()).toThrow(expect.objectContaining({ code: "missing" }));
  });
});

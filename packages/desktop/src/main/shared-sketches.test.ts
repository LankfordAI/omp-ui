import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeShareGuestAuth } from "@omp-ui/core/native-share";
import { SHARED_SKETCH_MAX_PER_SESSION } from "@omp-ui/core/native-share-sketches";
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

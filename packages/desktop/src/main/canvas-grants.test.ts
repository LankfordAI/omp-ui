import { describe, expect, it, vi } from "vitest";
import { sessionToolAccess } from "@omp-ui/core";
import { CanvasGrants, type CanvasGrantsDeps } from "./canvas-grants";
import { createRpcLiveEntry, type RpcLiveEntry } from "./live-entry";
import { ownedSessionRecord } from "./test/fixtures";

const TAB = "tab-1";
const liveEntry = (): RpcLiveEntry =>
  createRpcLiveEntry(ownedSessionRecord({ sessionId: "s1" }), sessionToolAccess({ enabled: true, requestedByKind: null }));

function setup() {
  const world = {
    blocked: null as string | null,
    entry: liveEntry() as RpcLiveEntry | null,
    running: false,
  };
  const setTools = vi.fn<CanvasGrantsDeps["setTools"]>(async () => true);
  const onAccessChanged = vi.fn<CanvasGrantsDeps["onAccessChanged"]>();
  const onRevoked = vi.fn<CanvasGrantsDeps["onRevoked"]>();
  const grants = new CanvasGrants({
    blockedReason: () => world.blocked,
    liveEntry: () => world.entry,
    turnRunning: () => world.running,
    setTools,
    onAccessChanged,
    onRevoked,
  });
  return { world, grants, setTools, onAccessChanged, onRevoked };
}

describe("CanvasGrants", () => {
  it("needs an audience, ends when it is lost, and does not come back with it", async () => {
    const f = setup();
    f.world.blocked = "Share this session first.";
    expect(await f.grants.set(TAB, "edit", "")).toMatchObject({ level: "off", error: "Share this session first." });
    f.world.blocked = null;
    expect(await f.grants.set(TAB, "edit", "")).toMatchObject({ level: "edit", registered: true });
    expect(f.grants.check(TAB, true).ok).toBe(true);

    f.world.blocked = "Share this session first.";
    expect(f.grants.check(TAB, false)).toEqual({ ok: false, reason: "Share this session first." });
    f.grants.reconcile();
    expect(f.onRevoked).toHaveBeenCalledWith(TAB);
    expect(f.setTools).toHaveBeenLastCalledWith(f.world.entry, "off");
    f.world.blocked = null;
    expect(f.grants.state(TAB).level).toBe("off");
  });

  it("keeps Edit across reconcile while eligible, and View refuses edit calls", async () => {
    const f = setup();
    await f.grants.set(TAB, "edit", "");
    f.grants.reconcile();
    expect(f.grants.state(TAB)).toMatchObject({ level: "edit", blockedReason: null });
    expect(f.grants.check(TAB, true).ok).toBe(true);

    await f.grants.set(TAB, "view", "");
    expect(f.grants.check(TAB, false).ok).toBe(true);
    expect(f.grants.check(TAB, true)).toEqual({ ok: false, reason: "Agent only has View access." });
  });

  it("refuses an increase during a turn but lowers at once, before OMP confirms", async () => {
    const f = setup();
    await f.grants.set(TAB, "view", "");
    f.world.running = true;
    expect(await f.grants.set(TAB, "edit", "")).toMatchObject({ level: "view", registered: false });
    f.setTools.mockReturnValueOnce(new Promise(() => {}));
    void f.grants.set(TAB, "off", "");
    expect(f.grants.check(TAB, false).ok).toBe(false);
    expect(f.onRevoked).toHaveBeenCalledOnce();
  });

  it("does not let an increase that OMP confirms late undo a newer Off", async () => {
    const f = setup();
    const slow = Promise.withResolvers<boolean>();
    f.setTools.mockReturnValueOnce(slow.promise);
    const raising = f.grants.set(TAB, "edit", "");
    await f.grants.set(TAB, "off", "");
    slow.resolve(true);
    expect((await raising).level).toBe("off");
    expect(f.grants.check(TAB, false).ok).toBe(false);
  });

  it("stays Off when OMP refuses the tools or the caller's state is old", async () => {
    const f = setup();
    f.setTools.mockResolvedValueOnce(false);
    expect((await f.grants.set(TAB, "view", "")).error).toMatch(/register/);
    expect(await f.grants.set(TAB, "view", "old:1")).toMatchObject({ level: "off", registered: false });
  });

  it("ends when the process exits or is replaced", async () => {
    const f = setup();
    await f.grants.set(TAB, "edit", "");
    f.grants.exited(TAB, liveEntry());
    expect(f.grants.check(TAB, true).ok).toBe(true); // Another process.
    f.grants.exited(TAB, f.world.entry!);
    expect(f.grants.check(TAB, false).ok).toBe(false);
    await f.grants.set(TAB, "edit", "");
    f.world.entry = liveEntry();
    expect(f.grants.check(TAB, false).ok).toBe(false);
  });

  it("ends when the process switches to another session", async () => {
    const f = setup();
    await f.grants.set(TAB, "edit", "");
    f.grants.sessionChanged(TAB, f.world.entry!, "s1");
    expect(f.grants.check(TAB, true).ok).toBe(true);
    f.grants.sessionChanged(TAB, f.world.entry!, "s2");
    expect(f.grants.check(TAB, false).ok).toBe(false);
    expect(f.setTools).toHaveBeenLastCalledWith(f.world.entry, "off");
  });
});

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CH, Registry, type BackendState, type FleetRung } from "@omp-ui/core";
import type { FleetLegsHandle } from "./fleet-legs";
import {
  fetchLocalAccessStatus,
  LocalControlHttpError,
  requestLocalControl,
  setLocalAccessCeiling,
  setLocalAccessGrant,
  setLocalAccessTags,
  startLocalControlServer,
  updateLocalAccessRoots,
  type LocalControlServer,
} from "./local-control";
import type { LiteAccessControl, LiteAccessStatus, LiteSessions } from "./seams";
import { applyFleetEnvOverrides, startLiteFleetMember, type LiteInstance } from "./serve";

const dirs: string[] = [];
const servers: LocalControlServer[] = [];
const instances: LiteInstance[] = [];

afterEach(async () => {
  for (const instance of instances.splice(0)) await instance.stop();
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = "omp-lite-ctrl-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const noSessions: LiteSessions = {
  handlers: {},
  state: () =>
    ({
      projects: [],
      chats: [],
      spawnGate: { model: null, advisorModel: null },
      remoteInstances: [],
      fleetPending: [],
      fleetTerminals: [],
      swarms: [],
    }) as unknown as BackendState,
  on: () => () => {},
  dispose: async () => {},
};

function fakeFleetHandle(): FleetLegsHandle & { enforceCalls: number; disposed: boolean } {
  const handle: FleetLegsHandle & { enforceCalls: number; disposed: boolean } = {
    enforceCalls: 0,
    disposed: false,
    request: {} as FleetLegsHandle["request"],
    notify: {} as FleetLegsHandle["notify"],
    enforceLadder() {
      handle.enforceCalls += 1;
    },
    dispose() {
      handle.disposed = true;
    },
  };
  return handle;
}

describe("local control /access/* routes", () => {
  it("returns 501 independently when routinesControl or accessControl is absent", async () => {
    const dir = tempDir();
    const accessStub: LiteAccessControl = {
      status: () => ({
        ceiling: "dispatch",
        projectRoots: [],
        grants: {},
        remoteBind: "lan",
        remotePort: 5173,
      }),
      setCeiling: async () => accessStub.status(),
      updateRoots: async () => accessStub.status(),
      setGrant: async () => accessStub.status(),
      setTags: async () => accessStub.status(),
      createPairingInvite: () => ({
        presetRung: "dispatch",
        expiresAt: "2026-12-09T00:10:00.000Z",
        code: "test-code",
        urls: ["http://127.0.0.1:5173/?pair=test-code"],
      }),
      listPeers: () => [],
      revokePeer: async () => false,
    };
    const srv = await startLocalControlServer({ dataDir: dir, accessControl: accessStub });
    servers.push(srv);

    const status = await fetchLocalAccessStatus(dir);
    expect(status.ceiling).toBe("dispatch");

    await expect(
      requestLocalControl({ dataDir: dir, method: "GET", path: "/routines/status" }),
    ).rejects.toMatchObject({ statusCode: 501 });

    const dir2 = tempDir();
    const srv2 = await startLocalControlServer({ dataDir: dir2 });
    servers.push(srv2);
    await expect(fetchLocalAccessStatus(dir2)).rejects.toMatchObject({ statusCode: 501 });
  });

  it("handles status, ceiling, roots (add/remove/set + 400 invalid root), and grants (set/reset + 400 unsafe id)", async () => {
    const dir = tempDir();
    const reg = Registry.load(path.join(dir, "registry.json"));
    reg.setSettings({
      remoteEnabled: true,
      remoteBind: "localhost",
      remotePort: 5511,
      fleetExecCeiling: "manage",
      fleetProjectRoots: ["/srv/existing"],
      fleetGrants: {
        "disp-1": {
          rung: "dispatch",
          label: "Laptop",
          updatedAt: "2026-01-01T00:00:00.000Z",
          credentialDigest: "a".repeat(64),
        },
      },
    });
    reg.flush();

    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      sessions: noSessions,
      listen: false,
      log: () => {},
    });
    instances.push(instance);

    // GET /access/status redacts credentialDigest
    const initial: LiteAccessStatus = await fetchLocalAccessStatus(dir);
    expect(initial).toEqual({
      ceiling: "manage",
      projectRoots: ["/srv/existing"],
      grants: {
        "disp-1": {
          rung: "dispatch",
          label: "Laptop",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
      remoteBind: "localhost",
      remotePort: 5511,
      tags: [],
    });
    expect(initial.grants["disp-1"]).not.toHaveProperty("credentialDigest");

    // POST /access/ceiling
    const raised = await setLocalAccessCeiling(dir, "full");
    expect(raised.ceiling).toBe("full");
    expect(instance.registry.getSetting("fleetExecCeiling")).toBe("full");
    expect(instance.registry.getSetting("fleetExecEnabled")).toBe(true);

    const lowered = await setLocalAccessCeiling(dir, "observe");
    expect(lowered.ceiling).toBe("observe");
    expect(instance.registry.getSetting("fleetExecEnabled")).toBe(false);

    // Invalid ceiling -> 400
    await expect(
      requestLocalControl({
        dataDir: dir,
        method: "POST",
        path: "/access/ceiling",
        body: { ceiling: "root" },
      }),
    ).rejects.toMatchObject({ name: LocalControlHttpError.name, statusCode: 400 });

    // POST /access/roots add / remove / set
    const afterAdd = await updateLocalAccessRoots(dir, "add", ["/srv/work/", "/srv/existing"]);
    expect(afterAdd.projectRoots).toEqual(["/srv/existing", "/srv/work"]);

    const afterRemove = await updateLocalAccessRoots(dir, "remove", ["/srv/work/"]);
    expect(afterRemove.projectRoots).toEqual(["/srv/existing"]);

    const afterSet = await updateLocalAccessRoots(dir, "set", ["/opt/repos", "/var/builds"]);
    expect(afterSet.projectRoots).toEqual(["/opt/repos", "/var/builds"]);

    // Invalid root -> 400 without mutating existing roots
    await expect(updateLocalAccessRoots(dir, "add", ["/"])).rejects.toMatchObject({
      name: LocalControlHttpError.name,
      statusCode: 400,
    });
    await expect(updateLocalAccessRoots(dir, "set", ["relative/path"])).rejects.toMatchObject({
      name: LocalControlHttpError.name,
      statusCode: 400,
    });
    expect((await fetchLocalAccessStatus(dir)).projectRoots).toEqual(["/opt/repos", "/var/builds"]);

    // POST /access/grants set + reset + unsafe id -> 400
    const afterGrantSet = await setLocalAccessGrant(dir, "disp-1", "full");
    expect(afterGrantSet.grants["disp-1"]?.rung).toBe("full");
    expect(afterGrantSet.grants["disp-1"]?.label).toBe("Laptop");
    // Persisted credentialDigest preserved on rung change
    expect(instance.registry.getSetting("fleetGrants")["disp-1"]?.credentialDigest).toBe("a".repeat(64));

    const afterNewGrant = await setLocalAccessGrant(dir, "disp-2", "manage");
    expect(afterNewGrant.grants["disp-2"]?.rung).toBe("manage");
    expect(afterNewGrant.grants["disp-2"]?.label).toBe("disp-2");

    const afterGrantReset = await setLocalAccessGrant(dir, "disp-1", null);
    expect(afterGrantReset.grants["disp-1"]?.rung).toBeUndefined();
    expect(afterGrantReset.grants["disp-1"]?.label).toBe("Laptop");
    // Reset also drops persisted credentialDigest
    expect(instance.registry.getSetting("fleetGrants")["disp-1"]?.credentialDigest).toBeUndefined();

    await expect(setLocalAccessGrant(dir, "__proto__", "full")).rejects.toMatchObject({
      name: LocalControlHttpError.name,
      statusCode: 400,
    });
    await expect(setLocalAccessGrant(dir, "constructor", "observe")).rejects.toMatchObject({
      name: LocalControlHttpError.name,
      statusCode: 400,
    });
    await expect(setLocalAccessGrant(dir, "   ", "observe")).rejects.toMatchObject({
      name: LocalControlHttpError.name,
      statusCode: 400,
    });
    await expect(
      requestLocalControl({
        dataDir: dir,
        method: "POST",
        path: "/access/grants",
        body: { dispatcherId: "disp-1", rung: "admin" as unknown as FleetRung },
      }),
    ).rejects.toMatchObject({ name: LocalControlHttpError.name, statusCode: 400 });
  });

  it("lowering ceiling via setLocalAccessCeiling triggers enforceLadder() and broadcasts state on a live member", async () => {
    const dir = tempDir();
    const fleet = fakeFleetHandle();
    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      sessions: noSessions,
      listen: false,
      log: () => {},
      buildFleet: async () => fleet,
    });
    instances.push(instance);

    const emitted: string[] = [];
    instance.backend.addSink((channel) => emitted.push(channel));

    await setLocalAccessCeiling(dir, "terminal");
    expect(fleet.enforceCalls).toBe(1);

    await setLocalAccessCeiling(dir, "observe");
    expect(fleet.enforceCalls).toBe(2);
    expect(instance.registry.getSetting("fleetExecCeiling")).toBe("observe");

    await setLocalAccessGrant(dir, "peer-a", "manage");
    expect(fleet.enforceCalls).toBe(3);

    expect(emitted.filter((ch) => ch === CH.onStateChanged).length).toBeGreaterThanOrEqual(3);
  });

  it("handles POST /access/tags via setLocalAccessTags and rejects invalid tags with 400", async () => {
    const dir = tempDir();
    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      sessions: noSessions,
      listen: false,
      log: () => {},
    });
    instances.push(instance);

    const emitted: string[] = [];
    instance.backend.addSink((channel) => emitted.push(channel));

    const initial = await fetchLocalAccessStatus(dir);
    expect(initial.tags).toEqual([]);

    const updated = await setLocalAccessTags(dir, ["GPU-Box", "cuda", "gpu-box"]);
    expect(updated.tags).toEqual(["gpu-box", "cuda"]);
    expect(instance.registry.getSetting("fleetMachineTags")).toEqual(["gpu-box", "cuda"]);
    expect(emitted.filter((ch) => ch === CH.onStateChanged).length).toBeGreaterThanOrEqual(1);

    await expect(setLocalAccessTags(dir, ["bad tag!"])).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      requestLocalControl({ dataDir: dir, method: "POST", path: "/access/tags", body: { tags: "not-array" } }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const cleared = await setLocalAccessTags(dir, []);
    expect(cleared.tags).toEqual([]);
    expect(instance.registry.getSetting("fleetMachineTags")).toEqual([]);
  });
});

describe("applyFleetEnvOverrides", () => {
  it("leaves persisted settings untouched when env vars are unset or whitespace-only", () => {
    const dir = tempDir();
    const registry = Registry.load(path.join(dir, "registry.json"));
    registry.setSettings({
      fleetExecCeiling: "manage",
      fleetExecEnabled: false,
      fleetProjectRoots: ["/srv/keep"],
      fleetMachineTags: ["keep-tag"],
      remoteBind: "localhost",
      remotePort: 6000,
    });

    applyFleetEnvOverrides(registry, {
      OMP_UI_LITE_CEILING: "   ",
      OMP_UI_LITE_PROJECT_ROOTS: "\t ",
      OMP_UI_LITE_TAGS: "  ",
      OMP_UI_LITE_BIND: "",
      OMP_UI_LITE_PORT: "  ",
      OMP_UI_LITE_TLS: " ",
      OMP_UI_LITE_ADVERTISE_LAN: "\t",
    });

    expect(registry.getSetting("fleetExecCeiling")).toBe("manage");
    expect(registry.getSetting("fleetProjectRoots")).toEqual(["/srv/keep"]);
    expect(registry.getSetting("fleetMachineTags")).toEqual(["keep-tag"]);
    expect(registry.getSetting("remoteBind")).toBe("localhost");
    expect(registry.getSetting("remotePort")).toBe(6000);
    expect(registry.getSetting("remoteTlsMode")).toBe("self-signed");
    expect(registry.getSetting("remoteAdvertiseLan")).toBe(true);
  });

  it("applies valid ceiling, project roots, bind, and port overrides", () => {
    const dir = tempDir();
    const registry = Registry.load(path.join(dir, "registry.json"));

    const rootA = path.resolve(dir, "alpha");
    const rootB = path.resolve(dir, "beta");
    applyFleetEnvOverrides(registry, {
      OMP_UI_LITE_CEILING: "  FULL ",
      OMP_UI_LITE_PROJECT_ROOTS: ` ${rootA}${path.delimiter}${rootB}${path.delimiter}${rootA} `,
      OMP_UI_LITE_TAGS: " GPU-Box , cuda , gpu-box ",
      OMP_UI_LITE_BIND: " Localhost ",
      OMP_UI_LITE_PORT: " 7443 ",
      OMP_UI_LITE_TLS: " OFF ",
      OMP_UI_LITE_ADVERTISE_LAN: " false ",
    });

    expect(registry.getSetting("fleetExecCeiling")).toBe("full");
    expect(registry.getSetting("fleetExecEnabled")).toBe(true);
    expect(registry.getSetting("fleetProjectRoots")).toEqual([rootA, rootB]);
    expect(registry.getSetting("fleetMachineTags")).toEqual(["gpu-box", "cuda"]);
    expect(registry.getSetting("remoteBind")).toBe("localhost");
    expect(registry.getSetting("remotePort")).toBe(7443);
    expect(registry.getSetting("remoteTlsMode")).toBe("off");
    expect(registry.getSetting("remoteAdvertiseLan")).toBe(false);

    applyFleetEnvOverrides(registry, {
      OMP_UI_LITE_CEILING: "observe",
      OMP_UI_LITE_BIND: "LAN",
      OMP_UI_LITE_TLS: "custom",
      OMP_UI_LITE_ADVERTISE_LAN: "1",
    });
    expect(registry.getSetting("fleetExecCeiling")).toBe("observe");
    expect(registry.getSetting("fleetExecEnabled")).toBe(false);
    expect(registry.getSetting("remoteBind")).toBe("lan");
    expect(registry.getSetting("remoteTlsMode")).toBe("custom");
    expect(registry.getSetting("remoteAdvertiseLan")).toBe(true);
  });

  it("throws loudly on invalid env override values", () => {
    const dir = tempDir();
    const registry = Registry.load(path.join(dir, "registry.json"));

    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_CEILING: "root" })).toThrow(
      /OMP_UI_LITE_CEILING/,
    );
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_PROJECT_ROOTS: "/" })).toThrow(
      /OMP_UI_LITE_PROJECT_ROOTS/,
    );
    expect(() =>
      applyFleetEnvOverrides(registry, {
        OMP_UI_LITE_PROJECT_ROOTS: `${path.resolve(dir, "ok")}${path.delimiter}relative/bad`,
      }),
    ).toThrow(/OMP_UI_LITE_PROJECT_ROOTS/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_TAGS: "good,bad tag!" })).toThrow(/OMP_UI_LITE_TAGS/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_TAGS: "-leading-dash" })).toThrow(/OMP_UI_LITE_TAGS/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_BIND: "all" })).toThrow(/OMP_UI_LITE_BIND/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_PORT: "80" })).toThrow(/OMP_UI_LITE_PORT/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_PORT: "70000" })).toThrow(/OMP_UI_LITE_PORT/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_PORT: "5173abc" })).toThrow(/OMP_UI_LITE_PORT/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_TLS: "tls13" })).toThrow(/OMP_UI_LITE_TLS/);
    expect(() => applyFleetEnvOverrides(registry, { OMP_UI_LITE_ADVERTISE_LAN: "yes" })).toThrow(
      /OMP_UI_LITE_ADVERTISE_LAN/,
    );
  });
});

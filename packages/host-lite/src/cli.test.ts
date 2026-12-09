import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { FleetPeerStore, Registry, type BackendState, type RoutinesState } from "@omp-ui/core";
import { connectInstanceClient, ensureSelfSignedTlsCert, redeemFleetPairingCode, type InstanceClient } from "@omp-ui/server";
import { LITE_EXIT, runLiteCli, type LiteCliIo } from "./cli";
import { acquireDataDirLockAsync, dataDirFlockPath, dataDirLockPath, DataDirLockedError } from "./data-dir-lock";
import { controlSocketPath } from "./local-control";
import { PACKAGE_VERSION, resolveLitePackageVersion, startLiteFleetMember, type LiteInstance } from "./serve";
import type { LiteRoutinesControl, LiteSessions } from "./seams";
// `status` is the operator's one-line answer to "is my member reachable?" — it
// must read only persisted settings (never load processes), print bind/port/url,
// and prove reachability the way the owner does: an authenticated state:get.

const dirs: string[] = [];
const instances: LiteInstance[] = [];
const clients: InstanceClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const instance of instances.splice(0)) await instance.stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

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

function io(): LiteCliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (line) => out.push(line), stderr: (line) => err.push(line), env: {} };
}

function memberDir(enabled: boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-cli-"));
  dirs.push(dir);
  const registry = Registry.load(path.join(dir, "registry.json"));
  registry.setSettings({ remoteEnabled: enabled, remoteBind: "localhost", remotePort: 0 });
  return dir;
}

/** An OS-chosen loopback port, released before it is dialed. */
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("omp-ui-lite status (issue #1010)", () => {
  it("reports reachable with a live listener and an authenticated probe", async () => {
    // Real end to end: boot the member on a concrete persisted port, then run
    // `status` against the same data dir with the real connector.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-cli-"));
    dirs.push(dir);
    const registry = Registry.load(path.join(dir, "registry.json"));
    registry.setSettings({ remoteEnabled: true, remoteBind: "localhost", remotePort: await freePort() });
    const instance = await startLiteFleetMember({ dataDir: dir, version: "0.0.0", sessions: noSessions, log: () => {} });
    instances.push(instance);
    expect(instance.remote.state.status).toBe("listening");
    expect(instance.remote.state.tlsMode).toBe("self-signed");
    expect(instance.remote.state.tlsFingerprint).toMatch(/^sha256:[A-Za-z0-9_-]{43}$/);
    const board = io();
    const code = await runLiteCli(["status"], {
      io: board,
      serve: async () => {
        throw new Error("status must never boot the member");
      },
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    expect(code).toBe(LITE_EXIT.OK);
    expect(board.out.join("\n")).toContain(`port ${instance.remote.state.port}`);
    expect(board.out.join("\n")).toContain(`url https://127.0.0.1:${instance.remote.state.port}`);
    expect(board.out.join("\n")).toContain("reachable");
  });

  it("reports unreachable when nothing listens on the persisted port", async () => {
    const dir = memberDir(true);
    // Persist a concrete port nobody holds: an OS-granted number, released again.
    const port = await freePort();
    const registry = Registry.load(path.join(dir, "registry.json"));
    registry.setSetting("remotePort", port);
    registry.setSetting("remoteToken", "x".repeat(43));
    const board = io();
    const code = await runLiteCli(["status"], {
      io: board,
      serve: async () => {
        throw new Error("status must never boot the member");
      },
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    expect(code).toBe(LITE_EXIT.OPERATIONAL);
    expect(board.out.join("\n")).toContain("unreachable");
    expect(board.out.join("\n")).toContain(`port ${port}`);
  });

  it("reports off without probing when remoteEnabled is persisted off", async () => {
    const dir = memberDir(false);
    const board = io();
    const code = await runLiteCli(["status"], {
      io: board,
      serve: async () => {
        throw new Error("status must never boot the member");
      },
      connect: (url) => {
        void url;
        throw new Error("must not probe while off");
      },
      resolveDataDir: () => dir,
    });
    expect(code).toBe(LITE_EXIT.OPERATIONAL);
    expect(board.out.join("\n")).toContain("off");
  });

  it("unknown command exits usage with the help text", async () => {
    const board = io();
    const code = await runLiteCli(["wat"], {
      io: board,
      serve: async () => ({ stop: async () => {} }),
      connect: connectInstanceClient,
      resolveDataDir: () => "/unused",
    });
    expect(code).toBe(LITE_EXIT.USAGE);
    expect(board.err.join("\n")).toContain('unknown command "wat"');
    expect(board.out.join("\n")).toContain("Usage: omp-ui-lite");
  });

  it("serve boots through the injected pipeline and drains on signal", async () => {
    const dir = memberDir(true);
    let stopped = 0;
    const board = io();
    const signals = new EventEmitter();
    const running = runLiteCli(["serve"], {
      io: board,
      signals,
      serve: async ({ dataDir }) => {
        expect(dataDir).toBe(dir);
        return {
          stop: async () => {
            stopped += 1;
          },
        };
      },
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    // serve parks on the signal gate; SIGINT must drain and resolve OK.
    signals.emit("SIGINT");
    expect(await running).toBe(LITE_EXIT.OK);
    expect(stopped).toBe(1);
  });

  it("serve drains when the stop signal arrives mid-boot", async () => {
    const board = io();
    const signals = new EventEmitter();
    let stopped = 0;
    const running = runLiteCli(["serve"], {
      io: board,
      signals,
      serve: async () => {
        // The gate armed before boot: a signal that lands here still drains.
        signals.emit("SIGTERM");
        return {
          stop: async () => {
            stopped += 1;
          },
        };
      },
      connect: connectInstanceClient,
      resolveDataDir: () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-cli-"));
        dirs.push(dir);
        return dir;
      },
    });
    expect(await running).toBe(LITE_EXIT.OK);
    expect(stopped).toBe(1);
  });
});

function makeRoutinesControlFake(
  registry: Registry,
  overrides: Partial<Pick<RoutinesState, "activeRunTabId" | "activeRunTabIds">> = {},
): {
  sessions: LiteSessions;
  enableCalls: Array<{ warnUsd?: number; maxUsd?: number; warnAtFire: number; maxAtFire: number }>;
  setActive: (next: Partial<Pick<RoutinesState, "activeRunTabId" | "activeRunTabIds">>) => void;
} {
  const enableCalls: Array<{ warnUsd?: number; maxUsd?: number; warnAtFire: number; maxAtFire: number }> = [];
  let activeOverrides = { ...overrides };
  const state = (): RoutinesState => ({
    enabled: registry.getSetting("routinesEnabled"),
    machineLabel: "lite-box",
    routines: [],
    runs: [
      {
        id: "r1",
        routineId: "AAAAAAAAAAAAAAAAAAAAAA",
        routineName: "Inbox",
        firedAtMs: 1_000,
        scheduledForMs: 1_000,
        trigger: "clock",
        outcome: "waiting-approval",
        tabId: "tab-wait",
        reasonCode: null,
        missed: 0,
        pruned: false,
        staleCatalog: false,
      },
    ],
    activeRunTabId: activeOverrides.activeRunTabId ?? null,
    ...("activeRunTabIds" in activeOverrides ? { activeRunTabIds: activeOverrides.activeRunTabIds } : {}),
    defaultWarnCostUsd: registry.getSetting("routineWarnCostUsd"),
    defaultMaxCostUsd: registry.getSetting("routineMaxCostUsd"),
  });
  const routinesControl: LiteRoutinesControl = {
    state,
    enable: async (caps) => {
      const patch: { routinesEnabled: boolean; routineWarnCostUsd?: number; routineMaxCostUsd?: number } = {
        routinesEnabled: true,
      };
      if (caps?.warnUsd !== undefined) patch.routineWarnCostUsd = caps.warnUsd;
      if (caps?.maxUsd !== undefined) patch.routineMaxCostUsd = caps.maxUsd;
      registry.setSettings(patch);
      enableCalls.push({
        ...caps,
        warnAtFire: registry.getSetting("routineWarnCostUsd"),
        maxAtFire: registry.getSetting("routineMaxCostUsd"),
      });
      return state();
    },
    disable: async () => {
      registry.setSetting("routinesEnabled", false);
      return state();
    },
    setSpendDefaults: async (caps) => {
      if (!registry.getSetting("routinesEnabled")) {
        throw new Error("Routines is disabled in Settings → Routines");
      }
      registry.setSettings({
        routineWarnCostUsd: caps.warnUsd ?? registry.getSetting("routineWarnCostUsd"),
        routineMaxCostUsd: caps.maxUsd ?? registry.getSetting("routineMaxCostUsd"),
      });
      return state();
    },
  };
  return {
    enableCalls,
    setActive: (next) => {
      activeOverrides = { ...next };
    },
    sessions: {
      ...noSessions,
      routinesControl,
    },
  };
}

describe("omp-ui-lite routines CLI (#1368)", () => {
  it("controls a live daemon over the local control socket even when remoteEnabled is false", async () => {
    const dir = memberDir(false);
    let enableCalls: Array<{ warnUsd?: number; maxUsd?: number; warnAtFire: number; maxAtFire: number }> = [];
    let setActive: ((next: Partial<Pick<RoutinesState, "activeRunTabId" | "activeRunTabIds">>) => void) | null = null;
    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      listen: true,
      log: () => {},
      buildSessions: async ({ registry }) => {
        const fake = makeRoutinesControlFake(registry, { activeRunTabId: null, activeRunTabIds: [] });
        enableCalls = fake.enableCalls;
        setActive = fake.setActive;
        return fake.sessions;
      },
    });
    expect(instance.remote.state.status).toBe("stopped");
    if (process.platform !== "win32") {
      expect(fs.statSync(controlSocketPath(dir)).mode & 0o777).toBe(0o600);
    }

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // Status while disabled shows waiting-approval count and 0 active runs.
    const s0 = await runCli(["routines", "status"]);
    expect(s0.code).toBe(LITE_EXIT.OK);
    expect(s0.board.out.join("\n")).toContain("routines: disabled");
    expect(s0.board.out.join("\n")).toContain("active runs: none");
    expect(s0.board.out.join("\n")).toContain("waiting approval: 1");

    // Status formats 1 active run, multiple concurrent active runs, and legacy payload omitting activeRunTabIds (#1450).
    setActive!({ activeRunTabId: "tab-1", activeRunTabIds: ["tab-1"] });
    const s1 = await runCli(["routines", "status"]);
    expect(s1.code).toBe(LITE_EXIT.OK);
    expect(s1.board.out.join("\n")).toContain("active runs (1): tab-1");

    setActive!({ activeRunTabId: "tab-1", activeRunTabIds: ["tab-1", "tab-2", "tab-3"] });
    const s3 = await runCli(["routines", "status"]);
    expect(s3.code).toBe(LITE_EXIT.OK);
    expect(s3.board.out.join("\n")).toContain("active runs (3): tab-1, tab-2, tab-3");

    setActive!({ activeRunTabId: "tab-legacy" });
    const sLegacy = await runCli(["routines", "status"]);
    expect(sLegacy.code).toBe(LITE_EXIT.OK);
    expect(sLegacy.board.out.join("\n")).toContain("active runs (1): tab-legacy");

    setActive!({ activeRunTabId: null, activeRunTabIds: [] });
    const spDisabled = await runCli(["routines", "spend", "--warn", "1"]);
    expect(spDisabled.code).toBe(LITE_EXIT.OPERATIONAL);
    expect(spDisabled.board.err.join("\n")).toMatch(/disabled/i);

    // Atomic enable with --warn and --max commits caps before arming.
    const en = await runCli(["routines", "enable", "--warn", "1.5", "--max", "4"]);
    expect(en.code).toBe(LITE_EXIT.OK);
    expect(enableCalls).toEqual([{ warnUsd: 1.5, maxUsd: 4, warnAtFire: 1.5, maxAtFire: 4 }]);
    expect(instance.registry.getSetting("routinesEnabled")).toBe(true);
    expect(instance.registry.getSetting("routineWarnCostUsd")).toBe(1.5);
    expect(instance.registry.getSetting("routineMaxCostUsd")).toBe(4);

    // Spend while enabled updates live registry.
    const sp = await runCli(["routines", "spend", "--max=9"]);
    expect(sp.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("routineWarnCostUsd")).toBe(1.5);
    expect(instance.registry.getSetting("routineMaxCostUsd")).toBe(9);

    // Disable turns gate off cleanly.
    const dis = await runCli(["routines", "disable"]);
    expect(dis.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("routinesEnabled")).toBe(false);
  });

  it("offline routines status creates no files; offline enable enforces 0700 home and seeds member defaults", async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-fresh-"));
    dirs.push(parent);
    const dir = path.join(parent, "brand-new-home");

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // Side-effect-free offline status creates nothing.
    const st = await runCli(["routines"]);
    expect(st.code).toBe(LITE_EXIT.OK);
    expect(st.board.out.join("\n")).toContain("routines: disabled");
    expect(st.board.out.join("\n")).toContain("daemon offline");
    expect(fs.existsSync(dir)).toBe(false);

    // Offline spend while disabled refuses with exit 1.
    const sp0 = await runCli(["routines", "spend", "--warn", "1"]);
    expect(sp0.code).toBe(LITE_EXIT.OPERATIONAL);
    expect(sp0.board.err.join("\n")).toMatch(/disabled/i);

    // Offline enable on fresh dir creates 0700 home, seeds remoteEnabled/lan, and sets caps.
    const fresh2 = path.join(parent, "brand-new-home-2");
    const board2 = io();
    const en = await runLiteCli(["routines", "enable", "--warn", "3", "--max", "8"], {
      io: board2,
      serve: async () => ({ stop: async () => {} }),
      connect: connectInstanceClient,
      resolveDataDir: () => fresh2,
    });
    expect(en).toBe(LITE_EXIT.OK);
    if (process.platform !== "win32") {
      expect(fs.statSync(fresh2).mode & 0o777).toBe(0o700);
    }
    const reg = Registry.load(path.join(fresh2, "registry.json"));
    expect(reg.getSetting("remoteEnabled")).toBe(true);
    expect(reg.getSetting("remoteBind")).toBe("lan");
    expect(reg.getSetting("routinesEnabled")).toBe(true);
    expect(reg.getSetting("routineWarnCostUsd")).toBe(3);
    expect(reg.getSetting("routineMaxCostUsd")).toBe(8);
  });

  it("fails closed with exit 1 if a live daemon owns lite.lock with an unresponsive socket, and exits 2 on bad flags", async () => {
    const dir = memberDir(false);
    // Simulate a live daemon holding lite.lock (current PID) while control.sock is missing.
    fs.writeFileSync(
      dataDirLockPath(dir),
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
      { mode: 0o600 },
    );
    const board = io();
    const locked = await runLiteCli(["routines", "enable"], {
      io: board,
      serve: async () => ({ stop: async () => {} }),
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    expect(locked).toBe(LITE_EXIT.OPERATIONAL);
    expect(board.err.join("\n")).toContain(`pid ${process.pid}`);
    expect(Registry.load(path.join(dir, "registry.json")).getSetting("routinesEnabled")).toBe(false);

    // Bad CLI flags exit USAGE (2).
    const bad1 = io();
    expect(
      await runLiteCli(["routines", "spend"], {
        io: bad1,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }),
    ).toBe(LITE_EXIT.USAGE);

    const bad2 = io();
    expect(
      await runLiteCli(["routines", "enable", "--warn", "-5"], {
        io: bad2,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }),
    ).toBe(LITE_EXIT.USAGE);

    const bad3 = io();
    expect(
      await runLiteCli(["routines", "bogus"], {
        io: bad3,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }),
    ).toBe(LITE_EXIT.USAGE);
  });
});

describe("omp-ui-lite version, token, and kernel data-dir lock (#1372)", () => {
  it("resolves version precedence: injected define > sibling package.json > parent package.json > 0.0.0", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-lite-ver-"));
    dirs.push(root);
    const flatDir = path.join(root, "flat");
    fs.mkdirSync(flatDir, { recursive: true });
    fs.writeFileSync(path.join(flatDir, "package.json"), JSON.stringify({ version: "1.2.3" }));
    const flatUrl = `file://${path.join(flatDir, "cli.js")}`;

    expect(resolveLitePackageVersion(flatUrl, "9.9.9")).toBe("9.9.9");
    expect(resolveLitePackageVersion(flatUrl, "0.0.0")).toBe("1.2.3");
    expect(resolveLitePackageVersion(flatUrl, undefined)).toBe("1.2.3");

    const nestedDir = path.join(root, "pkg", "dist");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(root, "pkg", "package.json"), JSON.stringify({ version: "2.3.4" }));
    const nestedUrl = `file://${path.join(nestedDir, "cli.js")}`;
    expect(resolveLitePackageVersion(nestedUrl, undefined)).toBe("2.3.4");

    const emptyDir = path.join(root, "empty");
    fs.mkdirSync(emptyDir, { recursive: true });
    expect(resolveLitePackageVersion(`file://${path.join(emptyDir, "cli.js")}`, undefined)).toBe("0.0.0");
  });

  it("supports --version and token [--url] subcommands without mutating registry.json", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-lite-tok-"));
    dirs.push(dir);

    const vBoard = io();
    const vCode = await runLiteCli(["--version"], {
      io: vBoard,
      serve: async () => ({ stop: async () => {} }),
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    expect(vCode).toBe(LITE_EXIT.OK);
    expect(vBoard.out).toEqual([`omp-ui-lite ${PACKAGE_VERSION}`]);

    // Missing registry.json fails closed and creates no files.
    const tMiss = io();
    const missCode = await runLiteCli(["token"], {
      io: tMiss,
      serve: async () => ({ stop: async () => {} }),
      connect: connectInstanceClient,
      resolveDataDir: () => dir,
    });
    expect(missCode).toBe(LITE_EXIT.OPERATIONAL);
    expect(fs.existsSync(path.join(dir, "registry.json"))).toBe(false);

    // Populated registry prints raw token or --url template.
    const reg = Registry.load(path.join(dir, "registry.json"));
    reg.setSettings({ remoteToken: "tok-secret-123", remotePort: 5123 });
    reg.flush();

    const tOk = io();
    expect(
      await runLiteCli(["token"], {
        io: tOk,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }),
    ).toBe(LITE_EXIT.OK);
    expect(tOk.out).toEqual(["tok-secret-123"]);

    const tUrl = io();
    expect(
      await runLiteCli(["token", "--url"], {
        io: tUrl,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }),
    ).toBe(LITE_EXIT.OK);
    expect(tUrl.out).toEqual(["https://127.0.0.1:5123/?t=tok-secret-123"]);
  });

  it("token --url prefers non-loopback LAN/Tailscale IPv4s, appends &fp= when TLS cert exists, and falls back to 127.0.0.1", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-lite-tok-lan-"));
    dirs.push(dir);
    const reg = Registry.load(path.join(dir, "registry.json"));
    reg.setSettings({
      remoteToken: "tok-lan-456",
      remotePort: 5443,
      remoteBind: "lan",
      remoteTlsMode: "self-signed",
    });
    reg.flush();
    const { fingerprint } = ensureSelfSignedTlsCert(dir);

    const fakeIfaces = (): NodeJS.Dict<os.NetworkInterfaceInfo[]> => ({
      lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
      eth0: [
        { address: "192.168.1.42", netmask: "255.255.255.0", family: "IPv4", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: "192.168.1.42/24" },
        { address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "aa:bb:cc:dd:ee:ff", internal: false, scopeid: 2, cidr: "fe80::1/64" },
      ],
      tailscale0: [
        { address: "100.64.0.9", netmask: "255.192.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "100.64.0.9/10" },
      ],
    });

    const lanBoard = io();
    expect(
      await runLiteCli(["token", "--url"], {
        io: lanBoard,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
        networkInterfaces: fakeIfaces,
      }),
    ).toBe(LITE_EXIT.OK);
    const encodedFp = encodeURIComponent(fingerprint);
    expect(lanBoard.out).toEqual([
      `https://192.168.1.42:5443/?t=tok-lan-456&fp=${encodedFp}`,
      `https://100.64.0.9:5443/?t=tok-lan-456&fp=${encodedFp}`,
    ]);

    // No non-loopback IPv4 interfaces → falls back to 127.0.0.1.
    const loopbackOnlyBoard = io();
    expect(
      await runLiteCli(["token", "--url"], {
        io: loopbackOnlyBoard,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
        networkInterfaces: () => ({
          lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
        }),
      }),
    ).toBe(LITE_EXIT.OK);
    expect(loopbackOnlyBoard.out).toEqual([`https://127.0.0.1:5443/?t=tok-lan-456&fp=${encodedFp}`]);

    // TLS off omits &fp= and uses http://.
    reg.setSetting("remoteTlsMode", "off");
    reg.flush();
    const httpBoard = io();
    expect(
      await runLiteCli(["token", "--url"], {
        io: httpBoard,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
        networkInterfaces: fakeIfaces,
      }),
    ).toBe(LITE_EXIT.OK);
    expect(httpBoard.out).toEqual([
      "http://192.168.1.42:5443/?t=tok-lan-456",
      "http://100.64.0.9:5443/?t=tok-lan-456",
    ]);
  });

  it("acquires kernel flock on Linux, blocks concurrent callers, and recovers from leftover kernelLock metadata", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-lite-flock-"));
    dirs.push(dir);

    const lock = await acquireDataDirLockAsync(dir);
    try {
      if (process.platform === "linux") {
        expect(fs.existsSync(dataDirFlockPath(dir))).toBe(true);
      }
      await expect(acquireDataDirLockAsync(dir)).rejects.toThrow(DataDirLockedError);
    } finally {
      await lock.releaseAsync?.();
    }

    // Simulate a SIGKILL restart that left lite.lock on disk with our exact PID + kernelLock: true.
    if (process.platform === "linux") {
      fs.writeFileSync(
        dataDirLockPath(dir),
        `${JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString(), kernelLock: true })}\n`,
        { mode: 0o600 },
      );
      const recovered = await acquireDataDirLockAsync(dir);
      await recovered.releaseAsync?.();

      // Legacy lock (no kernelLock) from a DIFFERENT hostname must not spuriously block on PID collision.
      fs.writeFileSync(
        dataDirLockPath(dir),
        `${JSON.stringify({ pid: process.pid, hostname: "other-container-host", startedAt: new Date().toISOString() })}\n`,
        { mode: 0o600 },
      );
      const crossHost = await acquireDataDirLockAsync(dir);
      await crossHost.releaseAsync?.();

      // Unexpected helper death fires onLockLost so a daemon fails closed instead of running unlocked.
      const lost = Promise.withResolvers<string>();
      const monitored = await acquireDataDirLockAsync(dir, {
        onLockLost: (reason) => lost.resolve(reason),
      });
      expect(monitored.holderPid).toBeTypeOf("number");
      process.kill(monitored.holderPid!, "SIGKILL");
      const reason = await lost.promise;
      expect(reason).toMatch(/exited unexpectedly/i);
      await monitored.releaseAsync?.();
    }
  });
});

describe("omp-ui-lite init and access CLI", () => {
  it("init creates data dir idempotently, preserves token, applies flags, and rejects bad options", async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-init-"));
    dirs.push(parent);
    const dir = path.join(parent, "home");

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    const first = await runCli([
      "init",
      "--ceiling",
      "full",
      "--root",
      "/srv/repos",
      "--port",
      "4888",
      "--bind",
      "localhost",
      "--routines",
    ]);
    expect(first.code).toBe(LITE_EXIT.OK);
    expect(first.board.out).toHaveLength(1);
    expect(first.board.out[0]).toMatch(/^https:\/\/127\.0\.0\.1:4888\/\?t=.+$/);
    if (process.platform !== "win32") {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    }

    const reg1 = Registry.load(path.join(dir, "registry.json"));
    const token1 = reg1.getSetting("remoteToken");
    const instanceId1 = reg1.getSetting("instanceId");
    expect(token1).not.toBe("");
    expect(instanceId1).not.toBe("");
    expect(first.board.out[0]).toContain(`/?t=${token1}`);
    expect(reg1.getSetting("remoteEnabled")).toBe(true);
    expect(reg1.getSetting("fleetExecCeiling")).toBe("full");
    expect(reg1.getSetting("fleetExecEnabled")).toBe(true);
    expect(reg1.getSetting("fleetProjectRoots")).toEqual(["/srv/repos"]);
    expect(reg1.getSetting("remotePort")).toBe(4888);
    expect(reg1.getSetting("remoteBind")).toBe("localhost");
    expect(reg1.getSetting("remoteTlsMode")).toBe("self-signed");
    expect(reg1.getSetting("routinesEnabled")).toBe(true);

    // Second run preserves existing token, instanceId, bind, port, routines, and merges roots.
    const second = await runCli(["init", "--ceiling", "manage", "--root", "/srv/repos", "--root", "/srv/extra"]);
    expect(second.code).toBe(LITE_EXIT.OK);
    expect(second.board.out[0]).toBe(first.board.out[0]);

    const reg2 = Registry.load(path.join(dir, "registry.json"));
    expect(reg2.getSetting("remoteToken")).toBe(token1);
    expect(reg2.getSetting("instanceId")).toBe(instanceId1);
    expect(reg2.getSetting("fleetExecCeiling")).toBe("manage");
    expect(reg2.getSetting("fleetExecEnabled")).toBe(false);
    expect(reg2.getSetting("fleetProjectRoots")).toEqual(["/srv/repos", "/srv/extra"]);
    expect(reg2.getSetting("remotePort")).toBe(4888);
    expect(reg2.getSetting("remoteBind")).toBe("localhost");
    expect(reg2.getSetting("routinesEnabled")).toBe(true);

    // Optional --tls flag updates remoteTlsMode and switches scheme.
    const tlsOff = await runCli(["init", "--tls", "off"]);
    expect(tlsOff.code).toBe(LITE_EXIT.OK);
    expect(tlsOff.board.out[0]).toMatch(/^http:\/\/127\.0\.0\.1:4888\/\?t=.+$/);
    expect(Registry.load(path.join(dir, "registry.json")).getSetting("remoteTlsMode")).toBe("off");

    // Bad init flags exit USAGE (2).
    expect((await runCli(["init", "--ceiling", "admin"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--root", "/"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--root", "relative/path"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--port", "80"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--bind", "all"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--tls", "invalid"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["init", "--bogus"])).code).toBe(LITE_EXIT.USAGE);
  });

  it("supports offline access status, ceiling, roots, and grants without leaving secrets unredacted", async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-access-off-"));
    dirs.push(parent);
    const dir = path.join(parent, "fresh-home");

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // Offline status on fresh dir creates no files.
    const st0 = await runCli(["access"]);
    expect(st0.code).toBe(LITE_EXIT.OK);
    expect(st0.board.out.join("\n")).toContain("ceiling: dispatch");
    expect(st0.board.out.join("\n")).toContain("daemon offline");
    expect(fs.existsSync(dir)).toBe(false);

    // Offline roots list & grants list on fresh dir create no files.
    const rl0 = await runCli(["access", "roots", "list"]);
    expect(rl0.code).toBe(LITE_EXIT.OK);
    expect(rl0.board.out).toEqual(["(none)"]);
    const gl0 = await runCli(["access", "grants", "list"]);
    expect(gl0.code).toBe(LITE_EXIT.OK);
    expect(gl0.board.out).toEqual(["(none)"]);
    expect(fs.existsSync(dir)).toBe(false);

    // Offline ceiling mutation persists both fleetExecCeiling and fleetExecEnabled.
    const c1 = await runCli(["access", "ceiling", "full"]);
    expect(c1.code).toBe(LITE_EXIT.OK);
    expect(c1.board.out.join("\n")).toContain("full");
    expect(c1.board.out.join("\n")).toContain("daemon offline");
    let reg = Registry.load(path.join(dir, "registry.json"));
    expect(reg.getSetting("fleetExecCeiling")).toBe("full");
    expect(reg.getSetting("fleetExecEnabled")).toBe(true);
    expect(reg.getSetting("remoteEnabled")).toBe(true);
    expect(reg.getSetting("remoteBind")).toBe("lan");

    const c2 = await runCli(["access", "ceiling", "observe"]);
    expect(c2.code).toBe(LITE_EXIT.OK);
    reg = Registry.load(path.join(dir, "registry.json"));
    expect(reg.getSetting("fleetExecCeiling")).toBe("observe");
    expect(reg.getSetting("fleetExecEnabled")).toBe(false);

    // Offline roots add / list / remove.
    const ra1 = await runCli(["access", "roots", "add", "/srv/alpha/"]);
    expect(ra1.code).toBe(LITE_EXIT.OK);
    const ra2 = await runCli(["access", "roots", "add", "/srv/beta"]);
    expect(ra2.code).toBe(LITE_EXIT.OK);
    const rl1 = await runCli(["access", "roots", "list"]);
    expect(rl1.code).toBe(LITE_EXIT.OK);
    expect(rl1.board.out).toEqual(["/srv/alpha", "/srv/beta"]);

    const rr1 = await runCli(["access", "roots", "remove", "/srv/alpha/"]);
    expect(rr1.code).toBe(LITE_EXIT.OK);
    const rl2 = await runCli(["access", "roots", "list"]);
    expect(rl2.code).toBe(LITE_EXIT.OK);
    expect(rl2.board.out).toEqual(["/srv/beta"]);

    // Offline grants set / list / reset (keeping label, dropping credentialDigest on reset, never leaking digest).
    const digest = "a".repeat(64);
    reg = Registry.load(path.join(dir, "registry.json"));
    reg.setSetting("fleetGrants", {
      "disp-1": { label: "studio-mac", updatedAt: "2026-01-01T00:00:00.000Z", credentialDigest: digest },
    });
    reg.flush();

    const gs1 = await runCli(["access", "grants", "set", "disp-1", "manage"]);
    expect(gs1.code).toBe(LITE_EXIT.OK);
    const gl1 = await runCli(["access", "grants", "list"]);
    expect(gl1.code).toBe(LITE_EXIT.OK);
    expect(gl1.board.out).toEqual(["disp-1 (studio-mac): manage"]);
    expect(gl1.board.out.join("\n")).not.toContain(digest);

    const gsReset = await runCli(["access", "grants", "set", "disp-1", "reset"]);
    expect(gsReset.code).toBe(LITE_EXIT.OK);
    const gl2 = await runCli(["access", "grants", "list"]);
    expect(gl2.code).toBe(LITE_EXIT.OK);
    expect(gl2.board.out).toEqual(["disp-1 (studio-mac): dispatch (default)"]);
    reg = Registry.load(path.join(dir, "registry.json"));
    expect(reg.getSetting("fleetGrants")["disp-1"]?.rung).toBeUndefined();
    expect(reg.getSetting("fleetGrants")["disp-1"]?.credentialDigest).toBeUndefined();
    expect(reg.getSetting("fleetGrants")["disp-1"]?.label).toBe("studio-mac");

    // Usage errors exit USAGE (2).
    expect((await runCli(["access", "ceiling"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "ceiling", "root"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "roots", "add"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "roots", "add", "/"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "roots", "add", "relative"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "roots", "remove"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "grants", "set", "disp-1"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "grants", "set", "__proto__", "full"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "grants", "set", "disp-1", "superuser"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "bogus"])).code).toBe(LITE_EXIT.USAGE);
  });

  it("controls a live daemon's Fleet access settings over the local control socket", async () => {
    const dir = memberDir(false);
    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      listen: false,
      sessions: noSessions,
      log: () => {},
    });
    instances.push(instance);

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    const st0 = await runCli(["access", "status"]);
    expect(st0.code).toBe(LITE_EXIT.OK);
    expect(st0.board.out.join("\n")).toContain("ceiling: dispatch");
    expect(st0.board.out.join("\n")).not.toContain("daemon offline");

    const c1 = await runCli(["access", "ceiling", "terminal"]);
    expect(c1.code).toBe(LITE_EXIT.OK);
    expect(c1.board.out.join("\n")).toContain("ceiling: terminal");
    expect(c1.board.out.join("\n")).not.toContain("daemon offline");
    expect(instance.registry.getSetting("fleetExecCeiling")).toBe("terminal");
    expect(instance.registry.getSetting("fleetExecEnabled")).toBe(true);

    const ra1 = await runCli(["access", "roots", "add", "/srv/work"]);
    expect(ra1.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("fleetProjectRoots")).toEqual(["/srv/work"]);

    const rl1 = await runCli(["access", "roots", "list"]);
    expect(rl1.code).toBe(LITE_EXIT.OK);
    expect(rl1.board.out).toEqual(["/srv/work"]);

    const rr1 = await runCli(["access", "roots", "remove", "/srv/work"]);
    expect(rr1.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("fleetProjectRoots")).toEqual([]);

    const gs1 = await runCli(["access", "grants", "set", "mgr-42", "full"]);
    expect(gs1.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("fleetGrants")["mgr-42"]?.rung).toBe("full");

    const gl1 = await runCli(["access", "grants", "list"]);
    expect(gl1.code).toBe(LITE_EXIT.OK);
    expect(gl1.board.out).toEqual(["mgr-42 (mgr-42): full"]);

    const gsReset = await runCli(["access", "grants", "set", "mgr-42", "reset"]);
    expect(gsReset.code).toBe(LITE_EXIT.OK);
    expect(instance.registry.getSetting("fleetGrants")["mgr-42"]?.rung).toBeUndefined();

    // Live status reflects updated ceiling and grants.
    const st1 = await runCli(["access", "status"]);
    expect(st1.code).toBe(LITE_EXIT.OK);
    expect(st1.board.out.join("\n")).toContain("ceiling: terminal");
    expect(st1.board.out.join("\n")).toContain("mgr-42 (mgr-42): dispatch (default)");
  });

  it("manages Fleet machine tags via `access tags list/set` both live and offline", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-tags-cli-"));
    dirs.push(dir);

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // Offline: list empty, set tags, verify in status + list, reject invalid, clear.
    const listEmpty = await runCli(["access", "tags", "list"]);
    expect(listEmpty.code).toBe(LITE_EXIT.OK);
    expect(listEmpty.board.out).toEqual(["(none) — daemon offline"]);

    const setOff = await runCli(["access", "tags", "set", "GPU-Box,cuda,gpu-box"]);
    expect(setOff.code).toBe(LITE_EXIT.OK);
    expect(setOff.board.out).toEqual(["tags: gpu-box, cuda — daemon offline"]);

    const listOff = await runCli(["access", "tags", "list"]);
    expect(listOff.code).toBe(LITE_EXIT.OK);
    expect(listOff.board.out).toEqual(["gpu-box", "cuda"]);

    const statusOff = await runCli(["access", "status"]);
    expect(statusOff.code).toBe(LITE_EXIT.OK);
    expect(statusOff.board.out.join("\n")).toContain("tags: gpu-box, cuda");

    const badTag = await runCli(["access", "tags", "set", "bad tag!"]);
    expect(badTag.code).toBe(LITE_EXIT.USAGE);

    const clearOff = await runCli(["access", "tags", "set", "clear"]);
    expect(clearOff.code).toBe(LITE_EXIT.OK);
    expect(clearOff.board.out).toEqual(["tags: (none) — daemon offline"]);

    // Live daemon: set via local control socket, list, status, and clear via --clear.
    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      sessions: noSessions,
      listen: false,
      log: () => {},
    });
    instances.push(instance);

    const setLive = await runCli(["access", "tags", "set", "build,linux-x64"]);
    expect(setLive.code).toBe(LITE_EXIT.OK);
    expect(setLive.board.out).toEqual(["tags: build, linux-x64"]);
    expect(instance.registry.getSetting("fleetMachineTags")).toEqual(["build", "linux-x64"]);

    const listLive = await runCli(["access", "tags", "list"]);
    expect(listLive.code).toBe(LITE_EXIT.OK);
    expect(listLive.board.out).toEqual(["build", "linux-x64"]);

    const statusLive = await runCli(["access", "status"]);
    expect(statusLive.code).toBe(LITE_EXIT.OK);
    expect(statusLive.board.out.join("\n")).toContain("tags: build, linux-x64");

    const clearLive = await runCli(["access", "tags", "set", "--clear"]);
    expect(clearLive.code).toBe(LITE_EXIT.OK);
    expect(clearLive.board.out).toEqual(["tags: (none)"]);
    expect(instance.registry.getSetting("fleetMachineTags")).toEqual([]);
  });
});

describe("omp-ui-lite pair and access peers CLI", () => {
  it("creates a single-use pairing invite on a live daemon, redeems it, lists peers, and revokes the peer", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-pair-cli-"));
    dirs.push(dir);
    const port = await freePort();
    const reg = Registry.load(path.join(dir, "registry.json"));
    reg.setSettings({
      remoteEnabled: true,
      remoteBind: "localhost",
      remotePort: port,
      fleetExecCeiling: "full",
      fleetExecEnabled: true,
    });
    reg.flush();

    const instance = await startLiteFleetMember({
      dataDir: dir,
      version: "0.0.0",
      sessions: noSessions,
      log: () => {},
    });
    instances.push(instance);
    expect(instance.remote.state.status).toBe("listening");

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // Live `pair` creates an invite URL with ?pair=<code>&fp=<fp> and prints expiry.
    const pairRes = await runCli(["pair", "--rung", "full", "--ttl", "5m"]);
    expect(pairRes.code).toBe(LITE_EXIT.OK);
    const pairUrl = pairRes.board.out[0]!;
    const parsedPair = new URL(pairUrl);
    expect(parsedPair.origin).toBe(`https://127.0.0.1:${port}`);
    expect(parsedPair.searchParams.get("pair")).toBeTruthy();
    expect(parsedPair.searchParams.get("fp")).toBe(instance.remote.state.tlsFingerprint);
    expect(pairRes.board.out[1]).toContain("rung: full");
    expect(pairRes.board.out[1]).toContain("expires:");

    // Redeem the code over the live HTTPS endpoint using the pinned fingerprint to create a persisted peer.
    const pairingCode = parsedPair.searchParams.get("pair")!;
    const tlsFingerprint = parsedPair.searchParams.get("fp");
    const redeemed = await redeemFleetPairingCode(
      parsedPair.origin,
      {
        pairingCode,
        instanceId: "peer-disp-1",
        label: "Workstation",
      },
      { tlsFingerprint },
    );
    expect(redeemed.peerToken.startsWith("ompui_peer_")).toBe(true);
    expect(redeemed.effectiveRung).toBe("full");

    // Connect over WSS using the minted peer token and pinned fingerprint.
    const client = await connectInstanceClient(parsedPair.origin, redeemed.peerToken, { tlsFingerprint });
    clients.push(client);
    await expect(client.request("state:get", [])).resolves.toBeTruthy();

    // `access peers list` shows the newly paired peer (and never leaks tokenHash or peerToken).
    const listRes = await runCli(["access", "peers", "list"]);
    expect(listRes.code).toBe(LITE_EXIT.OK);
    expect(listRes.board.out.join("\n")).toContain(redeemed.peerId);
    expect(listRes.board.out.join("\n")).toContain("Workstation");
    expect(listRes.board.out.join("\n")).toContain("full");
    expect(listRes.board.out.join("\n")).not.toContain(redeemed.peerToken);

    // `access peers revoke <peerId>` revokes the peer and drops it from active peers.
    const revokeRes = await runCli(["access", "peers", "revoke", redeemed.peerId]);
    expect(revokeRes.code).toBe(LITE_EXIT.OK);
    expect(revokeRes.board.out.join("\n")).toContain(`revoked peer ${redeemed.peerId}`);

    const listAfter = await runCli(["access", "peers", "list"]);
    expect(listAfter.code).toBe(LITE_EXIT.OK);
    expect(listAfter.board.out).toEqual(["(none)"]);

    // Revoked peer token can no longer reconnect.
    await expect(connectInstanceClient(parsedPair.origin, redeemed.peerToken, { tlsFingerprint })).rejects.toThrow();

    // Revoking an unknown peer fails cleanly with operational exit code.
    const revokeUnknown = await runCli(["access", "peers", "revoke", "nonexistent-peer-id"]);
    expect(revokeUnknown.code).toBe(LITE_EXIT.OPERATIONAL);

    // Usage errors for `pair` and `access peers`.
    expect((await runCli(["pair", "--rung", "admin"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["pair", "--ttl", "5s"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["pair", "--ttl", "bogus"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["pair", "--bogus"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "peers", "revoke"])).code).toBe(LITE_EXIT.USAGE);
    expect((await runCli(["access", "peers", "bogus"])).code).toBe(LITE_EXIT.USAGE);
  });

  it("refuses `pair` when offline and supports offline `access peers list` / `revoke`", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-lite-pair-off-"));
    dirs.push(dir);

    const runCli = (args: string[]) => {
      const board = io();
      return runLiteCli(args, {
        io: board,
        serve: async () => ({ stop: async () => {} }),
        connect: connectInstanceClient,
        resolveDataDir: () => dir,
      }).then((code) => ({ code, board }));
    };

    // `pair` requires a live daemon because invites are in-memory only.
    const pairOffline = await runCli(["pair"]);
    expect(pairOffline.code).toBe(LITE_EXIT.OPERATIONAL);
    expect(pairOffline.board.err.join("\n")).toContain("daemon is not running");

    // Offline `access peers list` and `revoke` operate against fleet-peers.json under data-dir lock.
    const store = new FleetPeerStore(path.join(dir, "fleet-peers.json"));
    const { peer } = store.createPeer({ instanceId: "off-disp", label: "OfflineHost", rung: "manage" });

    const listOffline = await runCli(["access", "peers", "list"]);
    expect(listOffline.code).toBe(LITE_EXIT.OK);
    expect(listOffline.board.out.join("\n")).toContain(peer.peerId);
    expect(listOffline.board.out.join("\n")).toContain("OfflineHost");

    const revokeOffline = await runCli(["access", "peers", "revoke", peer.peerId]);
    expect(revokeOffline.code).toBe(LITE_EXIT.OK);
    expect(revokeOffline.board.out.join("\n")).toContain("daemon offline");

    const listAfter = await runCli(["access", "peers", "list"]);
    expect(listAfter.code).toBe(LITE_EXIT.OK);
    expect(listAfter.board.out).toEqual(["(none) — daemon offline"]);
  });
});

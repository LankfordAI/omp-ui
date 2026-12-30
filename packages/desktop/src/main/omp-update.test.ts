import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { DownloadFetchLike, FetchLike, OmpUpdateState } from "@omp-ui/core";
import { MIN_SUPPORTED_OMP } from "@omp-ui/core/harness-floor";
import { OmpUpdater, type OmpUpdaterDeps } from "./omp-update";

// No vi.mock("electron") here: omp-update.ts imports only @omp-ui/core and
// Node — that absence is the structural proof the dialogs are gone (issue #19).

const INSTALLED = MIN_SUPPORTED_OMP;
const [maj, min, pat] = INSTALLED.split(".").map(Number);
const OFFER = `${maj}.${min}.${pat + 2}`;

const tmpDirs: string[] = [];
function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-omp-updater-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const sent: { channel: string; state: OmpUpdateState }[] = [];
const statuses = (): OmpUpdateState["status"][] => sent.map((s) => s.state.status);

/** npm registry latest-version JSON double. */
function registryFetch(body: unknown): FetchLike {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
}

/** Multi-chunk streaming binary double carrying a content-length. */
function streamFetch(chunks: Buffer[]): DownloadFetchLike {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (name === "content-length" ? String(total) : null) },
    body: {
      getReader: () => {
        let i = 0;
        return {
          read: async () =>
            i < chunks.length ? { done: false, value: chunks[i++] } : { done: true },
        };
      },
    },
    arrayBuffer: async () => new ArrayBuffer(0),
  });
}

interface MadeUpdater {
  updater: OmpUpdater;
  dismissed: { value: string | null };
  onApplied: Mock<(version: string) => void>;
  stamped: string[];
}

function makeUpdater(overrides: Partial<OmpUpdaterDeps> = {}): MadeUpdater {
  const dismissed = { value: null as string | null };
  const onApplied = vi.fn<(version: string) => void>();
  const stamped: string[] = [];
  const updater = new OmpUpdater({
    getDismissed: () => dismissed.value,
    setDismissed: (v) => {
      dismissed.value = v;
    },
    onApplied,
    send: (channel, state) => sent.push({ channel, state: { ...state } }),
    channel: "omp:updateState",
    installPath: "/managed/omp",
    autoUpgrade: () => true,
    fetchImpl: registryFetch({ version: OFFER }),
    runner: async () => `omp/${INSTALLED}`,
    targetPath: "/managed/bin/omp",
    stampManager: (p) => stamped.push(p),
    ...overrides,
  });
  return { updater, dismissed, onApplied, stamped };
}

beforeEach(() => {
  sent.length = 0;
});

describe("OmpUpdater install ownership (issue #1062)", () => {
  it("stamps the managed binary on check and after an install", async () => {
    const target = path.join(mkTmp(), "bin", "omp");
    const { updater, stamped } = makeUpdater({
      installPath: null,
      targetPath: target,
      downloadFetchImpl: streamFetch([Buffer.from("#!/bin/sh\n")]),
    });
    await updater.checkNow(false);
    expect(stamped).toEqual([target]);
    await updater.download();
    expect(updater.state.status).toBe("installed");
    expect(stamped).toEqual([target, target]);
  });

  it("never stamps while OMP_UI_OMP_PATH pins an external binary", async () => {
    const { updater, stamped } = makeUpdater({ installPath: null, pinActive: () => true });
    await updater.checkNow(true);
    expect(stamped).toEqual([]);
  });
});

describe("OmpUpdater.checkNow", () => {
  it("stays silent in the background when the registry is unreachable", async () => {
    const { updater } = makeUpdater({
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("idle");
    expect(statuses()).toEqual(["checking", "idle"]);
  });

  it("answers a manual check with the error when the registry is unreachable", async () => {
    const { updater } = makeUpdater({
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    await updater.checkNow(true);
    expect(updater.state.status).toBe("error");
    expect(updater.state.error?.message).toBe("could not reach the omp release registry");
  });

  it("announces an available update with versions and install path", async () => {
    const { updater } = makeUpdater();
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    const pushes = sent.filter((s) => s.state.status === "available");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].channel).toBe("omp:updateState");
    expect(pushes[0].state.installedVersion).toBe(INSTALLED);
    expect(pushes[0].state.latestVersion).toBe(OFFER);
    expect(pushes[0].state.installPath).toBe("/managed/omp");
  });

  it("offers an install (missing, not available) when omp is not installed", async () => {
    const { updater } = makeUpdater({ installPath: null });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("missing");
    const pushes = sent.filter((s) => s.state.status === "missing");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].state.installPath).toBeNull();
    expect(pushes[0].state.installedVersion).toBeNull();
    expect(pushes[0].state.latestVersion).toBe(OFFER);
  });

  it("stays silent in the background when already current", async () => {
    const { updater } = makeUpdater({ fetchImpl: registryFetch({ version: INSTALLED }) });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("idle");
    expect(statuses()).toEqual(["checking", "idle"]);
  });

  it("records the resolved install facts when no update is offered (issue #76)", async () => {
    const { updater } = makeUpdater({ fetchImpl: registryFetch({ version: INSTALLED }) });
    await updater.checkNow(false);
    expect(updater.state.installPath).toBe("/managed/omp");
    expect(updater.state.installedVersion).toBe(INSTALLED);
  });

  it("answers a manual same-version check with up-to-date", async () => {
    const { updater } = makeUpdater({ fetchImpl: registryFetch({ version: INSTALLED }) });
    await updater.checkNow(true);
    expect(updater.state.status).toBe("up-to-date");
    expect(updater.state.installedVersion).toBe(INSTALLED);
  });

  it("keeps the locally read version when the registry is unreachable", async () => {
    const { updater } = makeUpdater({
      fetchImpl: async () => {
        throw new Error("offline");
      },
    });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("idle");
    expect(updater.state.installedVersion).toBe(MIN_SUPPORTED_OMP);
  });

  it("stays quiet for a dismissed version in the background but answers a manual check", async () => {
    const { updater, dismissed } = makeUpdater();
    dismissed.value = OFFER;
    await updater.checkNow(false);
    expect(updater.state.status).toBe("idle");
    expect(statuses()).not.toContain("available");

    sent.length = 0;
    await updater.checkNow(true);
    expect(updater.state.status).toBe("available");
    expect(updater.state.latestVersion).toBe(OFFER);
  });

  it("re-announces when a newer-than-dismissed version exists", async () => {
    const { updater, dismissed } = makeUpdater({
      fetchImpl: registryFetch({ version: "19.10.0" }),
    });
    dismissed.value = OFFER;
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    expect(updater.state.latestVersion).toBe("19.10.0");
  });
});

describe("OmpUpdater.dismiss", () => {
  it("persists the version when remember is true", async () => {
    const { updater, dismissed } = makeUpdater();
    await updater.checkNow(false);
    updater.dismiss(OFFER, true);
    expect(dismissed.value).toBe(OFFER);
    expect(updater.state.status).toBe("idle");
    expect(updater.state.latestVersion).toBeNull();
    // Last-known install facts survive the hide.
    expect(updater.state.installPath).toBe("/managed/omp");
    expect(updater.state.installedVersion).toBe(MIN_SUPPORTED_OMP);
  });

  it("persists nothing on a transient hide", () => {
    const { updater, dismissed } = makeUpdater();
    updater.dismiss("", false);
    expect(dismissed.value).toBeNull();
    expect(updater.state.status).toBe("idle");
  });
});

describe("OmpUpdater.download", () => {
  it("is a no-op unless an offer is on the table", async () => {
    const downloadFetchImpl = vi.fn();
    const { updater, onApplied } = makeUpdater({ downloadFetchImpl });
    await updater.download(); // idle — never offered
    expect(downloadFetchImpl).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
    expect(statuses()).toEqual([]);
  });

  it("streams the download, then reports installed with the binary in place", async () => {
    const target = path.join(mkTmp(), "bin", "omp");
    const payload = Buffer.from(`#!/bin/sh\necho omp/${OFFER}\n`);
    const applied: string[] = [];
    const { updater } = makeUpdater({
      targetPath: target,
      downloadFetchImpl: streamFetch([payload.subarray(0, 5), payload.subarray(5)]),
      onApplied: (v: string) => {
        // The binary must already be in place when the callback fires.
        expect(fs.readFileSync(target)).toEqual(payload);
        applied.push(v);
      },
    });
    await updater.checkNow(false);
    await updater.download();
    expect(applied).toEqual([OFFER]);
    expect(fs.readFileSync(target)).toEqual(payload);
    const seq = statuses();
    expect(seq[0]).toBe("checking");
    expect(seq).toContain("available");
    expect(seq).toContain("downloading");
    expect(seq[seq.length - 1]).toBe("installed");
    const progress = sent
      .filter((s) => s.state.status === "downloading")
      .map((s) => s.state.progress);
    expect(progress[0]).toBeNull(); // the initial downloading push
    expect(progress).toContain(100);
    expect(updater.state.installPath).toBe(target);
    expect(updater.state.installedVersion).toBe(OFFER);
  });

  it("installs from the missing offer too", async () => {
    const target = path.join(mkTmp(), "omp");
    const payload = Buffer.from("#!/bin/sh\n");
    const { updater, onApplied } = makeUpdater({
      installPath: null,
      targetPath: target,
      downloadFetchImpl: streamFetch([payload]),
    });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("missing");
    await updater.download();
    expect(updater.state.status).toBe("installed");
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(target)).toEqual(payload);
  });

  it("surfaces a failed download as error and leaves the old binary untouched", async () => {
    const dir = mkTmp();
    const target = path.join(dir, "omp");
    fs.writeFileSync(target, "old-binary");
    const { updater, onApplied } = makeUpdater({
      installPath: target,
      targetPath: target,
      downloadFetchImpl: async () => ({
        ok: false,
        status: 500,
        arrayBuffer: async () => new ArrayBuffer(0),
      }),
    });
    await updater.checkNow(false);
    await updater.download();
    expect(updater.state.status).toBe("error");
    expect(updater.state.error?.message).toContain("500");
    expect(onApplied).not.toHaveBeenCalled();
    expect(fs.readFileSync(target, "utf8")).toBe("old-binary");
    expect(fs.readdirSync(dir)).toEqual(["omp"]);
  });

  it("rejects a downloaded body that does not run as omp", async () => {
    const dir = mkTmp();
    const target = path.join(dir, "omp");
    const installPath = "/managed/omp";
    const { updater, onApplied } = makeUpdater({
      installPath,
      targetPath: target,
      // The installed binary reads fine; the downloaded body is garbage.
      runner: async (p) => (p === installPath ? `omp/${INSTALLED}` : "garbage"),
      downloadFetchImpl: streamFetch([Buffer.from("captive-portal-html")]),
    });
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    await updater.download();
    expect(updater.state.status).toBe("error");
    expect(updater.state.error?.message).toMatch(/failed validation/);
    expect(onApplied).not.toHaveBeenCalled();
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe("OmpUpdater dismissal reaping (issue #88)", () => {
  it("drops a dismissal the installed omp has caught up to", async () => {
    const { updater, dismissed } = makeUpdater();
    dismissed.value = INSTALLED;
    await updater.checkNow(false);
    expect(dismissed.value).toBeNull();
  });

  it("keeps — and still honors — a dismissal newer than the installed omp", async () => {
    const { updater, dismissed } = makeUpdater();
    dismissed.value = OFFER; // the live offer; background checks stay quiet for it
    await updater.checkNow(false);
    expect(dismissed.value).toBe(OFFER);
    expect(updater.state.status).toBe("idle");
    expect(statuses()).not.toContain("available");
  });

  it("keeps the dismissal while omp is missing — it still suppresses that install offer", async () => {
    const { updater, dismissed } = makeUpdater({ installPath: null });
    dismissed.value = OFFER;
    await updater.checkNow(false);
    expect(dismissed.value).toBe(OFFER);
    expect(updater.state.status).toBe("idle");
  });

  it("drops a dismissal once an update past it lands via download", async () => {
    const target = path.join(mkTmp(), "omp");
    const { updater, dismissed } = makeUpdater({
      targetPath: target,
      downloadFetchImpl: streamFetch([Buffer.from("#!/bin/sh\n")]),
    });
    // Newer than the installed floor (survives the check), older than the ${OFFER} offer.
    const betweenFloorAndOffer = `${INSTALLED.split(".").slice(0, 2).join(".")}.${Number(INSTALLED.split(".")[2]) + 1}`;
    dismissed.value = betweenFloorAndOffer;
    await updater.checkNow(false);
    expect(dismissed.value).toBe(betweenFloorAndOffer);
    await updater.download();
    expect(updater.state.status).toBe("installed");
    expect(dismissed.value).toBeNull();
  });
});

// The harness floor: below MIN_SUPPORTED_OMP the launch check is a
// requirement, not an offer — it auto-installs (unless opted out or pinned),
// ignores stored dismissals, and never persists a "Later".
describe("OmpUpdater harness floor (auto-upgrade below MIN_SUPPORTED_OMP)", () => {
  /** Registry latest well above the floor; runner reports below-floor 18.0.0. */
  const belowFloor = (overrides: Partial<OmpUpdaterDeps> = {}): Partial<OmpUpdaterDeps> => ({
    fetchImpl: registryFetch({ version: OFFER }),
    runner: async () => "omp/18.0.0",
    downloadFetchImpl: streamFetch([Buffer.from(`#!/bin/sh\necho omp/${OFFER}\n`)]),
    targetPath: path.join(mkTmp(), "omp"),
    ...overrides,
  });

  it("auto-installs on the background check, walking available → downloading → installed", async () => {
    const { updater, onApplied } = makeUpdater(belowFloor());
    await updater.checkNow(false);
    // The second `downloading` is the single-chunk stream's progress event.
    expect(statuses()).toEqual(["checking", "available", "downloading", "downloading", "installed"]);
    expect(updater.state.installedVersion).toBe(OFFER);
    expect(updater.state.belowMinimum).toBe(false);
    expect(onApplied).toHaveBeenCalledWith(OFFER);
  });

  it("stays at the required available state when auto-upgrade is off", async () => {
    const { updater, onApplied } = makeUpdater(belowFloor({ autoUpgrade: () => false }));
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    expect(updater.state.belowMinimum).toBe(true);
    expect(statuses()).toEqual(["checking", "available"]);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("stays at the required available state when a dev pin outranks the managed copy", async () => {
    const { updater, onApplied } = makeUpdater(belowFloor({ pinActive: () => true }));
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    expect(updater.state.belowMinimum).toBe(true);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("re-surfaces a below-floor offer a background check would otherwise suppress", async () => {
    const { updater, dismissed } = makeUpdater(belowFloor({ autoUpgrade: () => false }));
    dismissed.value = OFFER;
    await updater.checkNow(false);
    expect(updater.state.status).toBe("available");
    expect(statuses()).toContain("available");
  });

  it("surfaces a failed auto-install as error and keeps the old install facts", async () => {
    const dir = mkTmp();
    const target = path.join(dir, "omp");
    fs.writeFileSync(target, "old-binary");
    const { updater, onApplied } = makeUpdater(
      belowFloor({
        installPath: target,
        targetPath: target,
        downloadFetchImpl: async () => ({
          ok: false,
          status: 500,
          arrayBuffer: async () => new ArrayBuffer(0),
        }),
      }),
    );
    await updater.checkNow(false);
    expect(statuses()).toContain("downloading");
    expect(updater.state.status).toBe("error");
    expect(updater.state.installedVersion).toBe("18.0.0");
    expect(updater.state.belowMinimum).toBe(true);
    expect(onApplied).not.toHaveBeenCalled();
    expect(fs.readFileSync(target, "utf8")).toBe("old-binary");
  });

  it("keeps the belowMinimum flag on offline background checks", async () => {
    const { updater } = makeUpdater(
      belowFloor({
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    );
    await updater.checkNow(false);
    expect(updater.state.status).toBe("idle");
    expect(updater.state.belowMinimum).toBe(true);
  });

  it("never persists a remembered dismissal while below the floor", async () => {
    const { updater, dismissed } = makeUpdater(belowFloor({ autoUpgrade: () => false }));
    await updater.checkNow(false);
    updater.dismiss(OFFER, true);
    expect(dismissed.value).toBeNull();
    expect(updater.state.status).toBe("idle");
    // The card-only hide resolves the flag; the next check re-raises it.
    expect(updater.state.belowMinimum).toBe(false);
  });

  it("does not re-raise belowMinimum on an up-to-date check once installed above the floor", async () => {
    const { updater } = makeUpdater(belowFloor());
    await updater.checkNow(false);
    expect(updater.state.status).toBe("installed");
    expect(updater.state.belowMinimum).toBe(false);
  });
});

describe("OmpUpdater.probeInstalled and stale-op guards", () => {
  it("probes the local binary without network calls, keeps status idle, and stamps ownership", async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const { updater, dismissed, stamped } = makeUpdater({
      installPath: "/managed/omp",
      targetPath: "/managed/bin/omp",
      runner: async () => "omp/18.0.0",
      fetchImpl,
    });
    dismissed.value = "18.0.0";

    const result = await updater.probeInstalled();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.status).toBe("idle");
    expect(result.installPath).toBe("/managed/omp");
    expect(result.installedVersion).toBe("18.0.0");
    expect(result.belowMinimum).toBe(true);
    expect(stamped).toEqual(["/managed/bin/omp"]);
    expect(dismissed.value).toBeNull();
    expect(statuses()).toEqual(["idle"]);
  });

  it("ignores a stale probeInstalled() that settles after checkNow(true) begins", async () => {
    const probeGate = Promise.withResolvers<string>();
    let runnerCalls = 0;
    const { updater } = makeUpdater({
      installPath: "/managed/omp",
      fetchImpl: registryFetch({ version: INSTALLED }),
      runner: () => {
        runnerCalls++;
        return runnerCalls === 1 ? probeGate.promise : Promise.resolve(`omp/${INSTALLED}`);
      },
    });

    const probe = updater.probeInstalled();
    await updater.checkNow(true);
    expect(updater.state.status).toBe("up-to-date");
    expect(updater.state.installedVersion).toBe(INSTALLED);
    const pushCountAfterManual = sent.length;

    probeGate.resolve("omp/18.0.0");
    await probe;

    expect(updater.state.status).toBe("up-to-date");
    expect(updater.state.installedVersion).toBe(INSTALLED);
    expect(updater.state.belowMinimum).toBe(false);
    expect(sent).toHaveLength(pushCountAfterManual);
  });

  it("ignores a slower checkNow(false) superseded by a faster checkNow(true)", async () => {
    const bgGate = Promise.withResolvers<void>();
    let fetchCalls = 0;
    const { updater } = makeUpdater({
      installPath: "/managed/omp",
      runner: async () => `omp/${INSTALLED}`,
      fetchImpl: async (url) => {
        fetchCalls++;
        if (fetchCalls === 1) {
          await bgGate.promise;
          return registryFetch({ version: OFFER })(url);
        }
        return registryFetch({ version: INSTALLED })(url);
      },
    });

    const bg = updater.checkNow(false);
    await updater.checkNow(true);
    expect(updater.state.status).toBe("up-to-date");
    expect(updater.state.installedVersion).toBe(INSTALLED);
    const pushCountAfterManual = sent.length;

    bgGate.resolve();
    await bg;

    expect(updater.state.status).toBe("up-to-date");
    expect(updater.state.latestVersion).toBeNull();
    expect(sent).toHaveLength(pushCountAfterManual);
  });
});

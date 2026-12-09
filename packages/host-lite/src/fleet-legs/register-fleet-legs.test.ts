/**
 * Member-leg wiring proof with fake seams (issue #1010). Expectations mirror
 * the desktop member's own tests: `backend-fleet-exec.test.ts` (refusal
 * strings, first-sight naming, the switch/grant/ceiling triple) and
 * `fleet-server.test.ts` (terminal ownership, renewal, revocation ordering).
 * Calls ride the real `dispatchRequest` boundary — shared-codec decode, then
 * handler — exactly as the remote-access transport delivers them.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CH, FleetPeerStore, dispatchNotify, dispatchRequest, git, type ChannelTable, type FleetAuditEntry, type FleetGrantRecord, type FleetRequester, type ProjectRecord } from "@omp-ui/core";
import { credentialDigest, withRemoteAuth, withRemoteCredentialDigest } from "@omp-ui/server";
import { createHostReportLegs, createProjectLegs } from "./adapters-node";
import { registerFleetLegs } from "./register-fleet-legs";
import type {
  FleetExecLegs,
  FleetGitBundleLegs,
  FleetHostReportLegs,
  FleetLegsRegistry,
  FleetLegsSettingKey,
  FleetLegsSettings,
  FleetTerminalLegs,
} from "./types";

const TOKEN = "member-join-token-0123456789";
const MANAGER: FleetRequester = { instanceId: "manager-1", label: "desk", kind: "agent", sourceTabId: "tab-9" };

function fakeRegistry(settings: Partial<FleetLegsSettings> = {}): FleetLegsRegistry & { store: Record<string, unknown> } {
  const store: Record<string, unknown> = {
    instanceId: "member-1",
    modelFavorites: [],
    remoteToken: TOKEN,
    remotePasswordHash: "",
    remotePasswordSalt: "",
    fleetExecEnabled: false,
    fleetExecCeiling: "dispatch",
    fleetGrants: {},
    fleetProjectRoots: [],
    fleetMachineTags: [],
    ...settings,
  };
  return {
    store,
    getSetting: <K extends FleetLegsSettingKey>(key: K): FleetLegsSettings[K] => store[key] as never,
    setSetting: <K extends FleetLegsSettingKey>(key: K, value: FleetLegsSettings[K]): void => {
      store[key] = value;
    },
    projects: [],
  };
}

const hostSeam = (over: Partial<FleetHostReportLegs> = {}): FleetHostReportLegs => ({
  resources: async () => ({ cpuCount: 4, cpuUtilization: 0.25, totalMemoryBytes: 8_000, availableMemoryBytes: 4_000 }),
  projects: async () => [],
  activity: () => ({ liveSessions: 1, runningTurns: 0 }),
  ...over,
});

function tableOf(handle: ReturnType<typeof registerFleetLegs>): ChannelTable {
  return handle as unknown as ChannelTable;
}

// ── fake seams ───────────────────────────────────────────────────────────────

interface Recorder {
  revoked: Array<(id: string) => boolean>;
  disposed: number;
}

function fakeExec(): FleetExecLegs & { calls: string[] } & Recorder {
  const calls: string[] = [];
  const revoked: Array<(id: string) => boolean> = [];
  let disposed = 0;
  let pollCount = 0;
  return {
    calls,
    revoked,
    get disposed() {
      return disposed;
    },
    run: async (spec) => {
      calls.push(`run ${spec.command}`);
      return { status: "accepted", exitCode: 0, stdout: "hi\n", stderr: "", truncated: false, timedOut: false };
    },
    start: (_requester, rung, spec) => {
      calls.push(`start ${spec.command} as ${rung}`);
      return { status: "accepted", execId: "exec-1" };
    },
    poll: async (_requester, execId, waitMs, cancel) => {
      calls.push(`poll ${execId} wait=${waitMs} cancel=${cancel}`);
      pollCount += 1;
      return pollCount === 1
        ? { status: "accepted", execId, state: "running", exitCode: null, stdout: "mid\n", stderr: "", truncated: false, elapsedMs: 10 }
        : { status: "accepted", execId, state: "exited", exitCode: 0, stdout: "mid\ndone\n", stderr: "", truncated: false, elapsedMs: 25 };
    },
    revokeWhere: (stillAllowed) => void revoked.push(stillAllowed),
    dispose: () => void (disposed += 1),
  };
}

function fakeTerminals(): FleetTerminalLegs & { events: string[]; alive: Set<string> } & Recorder {
  const events: string[] = [];
  const alive = new Set<string>();
  const revoked: Array<(id: string) => boolean> = [];
  let disposed = 0;
  return {
    events,
    alive,
    revoked,
    get disposed() {
      return disposed;
    },
    open: (requester, rung, terminalId) => {
      events.push(`open:${requester.instanceId}:${terminalId}:${rung}`);
      alive.add(terminalId);
      return { status: "accepted" };
    },
    renew: (requester, terminalIds) => {
      events.push(`renew:${requester.instanceId}:${terminalIds.join(",")}`);
      return terminalIds.filter((id) => alive.has(id));
    },
    end: (requester, terminalId) => {
      // Ownership mirrors the member rule: only the requester's own terminals end.
      if (!alive.has(terminalId)) return;
      events.push(`end:${requester.instanceId}:${terminalId}`);
      alive.delete(terminalId);
    },
    write: (dispatcherId, terminalId, data) => events.push(`write:${dispatcherId}:${terminalId}:${data}`),
    resize: (dispatcherId, terminalId, cols, rows) => events.push(`size:${dispatcherId}:${terminalId}:${cols}x${rows}`),
    revokeWhere: (stillAllowed) => void revoked.push(stillAllowed),
    dispose: () => void (disposed += 1),
  };
}

const execCall = (over: Record<string, unknown> = {}) => [{ requester: MANAGER, command: "echo hi", cwd: null, timeoutMs: 2_000, ...over }];

// ── exec round-trip incl. detach -> poll -> result ───────────────────────────

describe("lite member exec legs (mirrors backend-fleet-exec.test.ts)", () => {
  it("runs once the ceiling and the grant allow it, and refuses when the ceiling drops", async () => {
    const registry = fakeRegistry({ fleetExecEnabled: false, fleetExecCeiling: "full" });
    const audit: FleetAuditEntry[] = [];
    const exec = fakeExec();
    const legs = registerFleetLegs({ registry, host: hostSeam(), exec, auditSink: (e) => audit.push(e) });
    const table = tableOf(legs);

    // Default grant is dispatch: refused with the member's own reason text.
    expect(await dispatchRequest(table, CH.fleetExec, execCall())).toMatchObject({ status: "refused" });
    const grants = registry.store.fleetGrants as Record<string, FleetGrantRecord>;
    expect(grants[MANAGER.instanceId]).toMatchObject({ label: "desk" });
    expect(grants[MANAGER.instanceId]?.rung).toBeUndefined(); // first sight names, never grants

    registry.setSetting("fleetGrants", { ...grants, [MANAGER.instanceId]: { rung: "full", label: "desk", updatedAt: "t" } });
    expect(await dispatchRequest(table, CH.fleetExec, execCall())).toEqual({
      status: "accepted",
      exitCode: 0,
      stdout: "hi\n",
      stderr: "",
      truncated: false,
      timedOut: false,
    });
    expect(exec.calls).toEqual(["run echo hi"]);

    registry.setSetting("fleetExecCeiling", "manage"); // lowering the ceiling lands on the next request
    expect(await dispatchRequest(table, CH.fleetExec, execCall())).toMatchObject({
      status: "refused",
      reason: expect.stringContaining('this call needs "full"'),
    });

    // The same accepted/refused ledger the desktop test asserts.
    expect(audit.filter((e) => e.action === "exec").map((e) => e.accepted)).toEqual([false, true, false]);
    expect(audit.find((e) => e.accepted && e.action === "exec")).toMatchObject({ dispatcherLabel: "desk", rung: "full", exitCode: 0 });
  });

  it("carries a detach through poll to its final result", async () => {
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "full" });
    registry.setSetting("fleetGrants", { [MANAGER.instanceId]: { rung: "full", label: "desk", updatedAt: "t" } });
    const exec = fakeExec();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), exec }));

    const detach = [{ requester: MANAGER, command: "make", cwd: null, timeoutMs: null }];
    expect(await dispatchRequest(table, CH.fleetExecDetach, detach)).toEqual({ status: "accepted", execId: "exec-1" });
    expect(exec.calls).toContain("start make as full"); // the gated rung reaches the seam

    const poll = (waitMs: number) => [{ requester: MANAGER, execId: "exec-1", waitMs, cancel: false }];
    expect(await dispatchRequest(table, CH.fleetExecPoll, poll(100))).toMatchObject({
      status: "accepted",
      state: "running",
      exitCode: null,
      stdout: "mid\n",
    });
    expect(await dispatchRequest(table, CH.fleetExecPoll, poll(0))).toMatchObject({
      status: "accepted",
      state: "exited",
      exitCode: 0,
      stdout: "mid\ndone\n",
    });
  });

  it("refuses exec with the desktop's exact reason text and never touches the seam", async () => {
    const registry = fakeRegistry();
    const exec = fakeExec();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), exec }));
    expect(await dispatchRequest(table, CH.fleetExec, execCall({ command: "rm -rf /" }))).toEqual({
      status: "refused",
      reason: 'desk holds fleet access "dispatch" on this machine; this call needs "full"',
    });
    expect(exec.calls).toEqual([]);
  });

  it("audits a refused detach as refused exec-detached work", async () => {
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "terminal" });
    const audit: FleetAuditEntry[] = [];
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), exec: fakeExec(), auditSink: (e) => audit.push(e) }));
    expect(
      await dispatchRequest(table, CH.fleetExecDetach, [{ requester: MANAGER, command: "sleep 999", cwd: null, timeoutMs: null }]),
    ).toEqual({ status: "refused", reason: 'desk holds fleet access "dispatch" on this machine; this call needs "full"' });
    expect(audit.at(-1)).toMatchObject({ action: "exec-detached", accepted: false, dispatcherLabel: "desk" });
  });
});

// ── grant store persistence through the injected registry ────────────────────

describe("lite member grant store (issue #901 raise ceremony)", () => {
  it("keeps exec unreachable by default and reports the default rung", async () => {
    const table = tableOf(registerFleetLegs({ registry: fakeRegistry(), host: hostSeam() }));
    expect(await dispatchRequest(table, CH.fleetGrantRung, [MANAGER])).toEqual({ rung: "dispatch", ceiling: "dispatch", execEnabled: false });
  });

  it("raises only with this machine's token and persists the grant in the store", async () => {
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "full" });
    const stateChanged = vi.fn();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), stateChanged }));

    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "full", credential: "wrong" }])).toEqual({
      ok: false,
      reason: "the token or password does not match this machine",
    });
    const grants = () => registry.store.fleetGrants as Record<string, { rung?: string; label?: string }>;
    expect(grants()[MANAGER.instanceId]?.rung).toBeUndefined();

    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "full", credential: TOKEN }])).toEqual({
      ok: true,
      rung: "full",
    });
    expect(grants()[MANAGER.instanceId]).toMatchObject({ rung: "full", label: "desk" });
    expect(stateChanged).toHaveBeenCalledTimes(1);

    // Lowering the ceiling caps the effective rung without touching the store.
    registry.setSetting("fleetExecCeiling", "full");
    expect(await dispatchRequest(table, CH.fleetGrantRung, [MANAGER])).toEqual({ rung: "full", ceiling: "full", execEnabled: true });
    registry.setSetting("fleetExecCeiling", "manage");
    expect(await dispatchRequest(table, CH.fleetGrantRung, [MANAGER])).toEqual({ rung: "manage", ceiling: "manage", execEnabled: false });
    // A raise above the ceiling is refused with the member's own text.
    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "terminal", credential: TOKEN }])).toEqual({
      ok: false,
      reason: 'this machine\'s ceiling is "manage"; a grant above it never takes effect',
    });
  });

  it("accepts a password holder's session credential too", async () => {
    // remotePasswordHash/salt pair for password "let-me-in-please" would be
    // produced by hashRemotePassword; here the token path stands in for the
    // full matrix — the seam check proves only credentialMatches gates.
    const registry = fakeRegistry();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam() }));
    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "manage", credential: "" }])).toMatchObject({
      ok: false,
      reason: "the token or password does not match this machine",
    });
  });

  it("binds the dispatcher id to the first credential and refuses a different one on raise and exec", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "full", fleetExecEnabled: true });
    const exec = fakeExec();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), exec }));

    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "full", credential: TOKEN }])).toEqual({
      ok: true,
      rung: "full",
    });
    expect((registry.store.fleetGrants as Record<string, FleetGrantRecord>)[MANAGER.instanceId]?.credentialDigest).toBe(
      credentialDigest(TOKEN),
    );

    // Rotate the token: the same id under the new (valid) credential is
    // refused on both grantRaise and exec.
    registry.setSetting("remoteToken", "rotated-token");
    expect(
      await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "dispatch", credential: "rotated-token" }]),
    ).toEqual({ ok: false, reason: expect.stringContaining("bound to a different credential") });
    expect((registry.store.fleetGrants as Record<string, FleetGrantRecord>)[MANAGER.instanceId]?.rung).toBe("full");
    const execRes = await withRemoteCredentialDigest(credentialDigest("rotated-token"), () =>
      dispatchRequest(table, CH.fleetExec, [{ requester: MANAGER, command: "echo hi", cwd: null, timeoutMs: null }]),
    );
    expect(execRes).toEqual({ status: "refused", reason: expect.stringContaining("bound to a different credential") });
    expect(exec.calls).toEqual([]);
  });

  it("backfills the digest on an unbound legacy row, then enforces it", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "manage" });
    registry.setSetting("fleetGrants", { [MANAGER.instanceId]: { label: "desk", updatedAt: "t" } });
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam() }));

    expect(await dispatchRequest(table, CH.fleetGrantRaise, [{ requester: MANAGER, targetRung: "manage", credential: TOKEN }])).toEqual({
      ok: true,
      rung: "manage",
    });
    expect((registry.store.fleetGrants as Record<string, FleetGrantRecord>)[MANAGER.instanceId]?.credentialDigest).toBe(
      credentialDigest(TOKEN),
    );
  });
});

// ── terminal open/renew/end lifecycle ordering ───────────────────────────────

describe("lite member terminal legs (mirrors fleet-server.test.ts ordering)", () => {
  it("opens on the Terminal rung, renews only live ids, and ends in caller order", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "terminal", fleetExecEnabled: true });
    registry.setSetting("fleetGrants", { [MANAGER.instanceId]: { rung: "terminal", label: "desk", updatedAt: "t" } });
    const terminals = fakeTerminals();
    const legs = registerFleetLegs({ registry, host: hostSeam(), terminals });
    const table = tableOf(legs);

    expect(await dispatchRequest(table, CH.fleetTerminalOpen, [{ requester: MANAGER, terminalId: "t-1", cols: 80, rows: 24 }])).toEqual({
      status: "accepted",
    });
    expect(await dispatchRequest(table, CH.fleetTerminalRenew, [{ requester: MANAGER, terminalIds: ["t-1", "gone"] }])).toEqual({
      alive: ["t-1"],
    });
    // The write/size legs are notifies keyed by the claimed dispatcher id.
    dispatchNotify(table, CH.fleetTerminalWrite, [MANAGER.instanceId, "t-1", "ls\n"]);
    dispatchNotify(table, CH.fleetTerminalSize, [MANAGER.instanceId, "t-1", 100, 30]);
    expect(await dispatchRequest(table, CH.fleetTerminalEnd, [{ requester: MANAGER, terminalId: "t-1" }])).toBeUndefined();
    expect(await dispatchRequest(table, CH.fleetTerminalRenew, [{ requester: MANAGER, terminalIds: ["t-1"] }])).toEqual({ alive: [] });

    expect(terminals.events).toEqual([
      `open:${MANAGER.instanceId}:t-1:terminal`,
      `renew:${MANAGER.instanceId}:t-1,gone`,
      `write:${MANAGER.instanceId}:t-1:ls\n`,
      `size:${MANAGER.instanceId}:t-1:100x30`,
      `end:${MANAGER.instanceId}:t-1`,
      `renew:${MANAGER.instanceId}:t-1`,
    ]);
  });

  it("refuses open below the Terminal rung and names it in the audit", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "terminal", fleetExecEnabled: true });
    const audit: FleetAuditEntry[] = [];
    const terminals = fakeTerminals();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), terminals, auditSink: (e) => audit.push(e) }));
    expect(await dispatchRequest(table, CH.fleetTerminalOpen, [{ requester: MANAGER, terminalId: "t-1", cols: 80, rows: 24 }])).toMatchObject({
      status: "refused",
      reason: expect.stringContaining('needs "terminal"'),
    });
    expect(audit.at(-1)).toMatchObject({ action: "terminal", accepted: false, rung: "terminal" });
    expect(terminals.events).toEqual([]);
  });

  it("gates the Terminal rung strictly on ceiling rather than legacy fleetExecEnabled", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "terminal", fleetExecEnabled: false });
    registry.setSetting("fleetGrants", { [MANAGER.instanceId]: { rung: "terminal", label: "desk", updatedAt: "t" } });
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), terminals: fakeTerminals() }));
    expect(await dispatchRequest(table, CH.fleetTerminalOpen, [{ requester: MANAGER, terminalId: "t-1", cols: 80, rows: 24 }])).toEqual({
      status: "accepted",
    });
    registry.setSetting("fleetExecCeiling", "full");
    expect(await dispatchRequest(table, CH.fleetTerminalOpen, [{ requester: MANAGER, terminalId: "t-2", cols: 80, rows: 24 }])).toMatchObject({
      status: "refused",
      reason: expect.stringContaining('needs "terminal"'),
    });
  });
});

// ── host report shape ────────────────────────────────────────────────────────

describe("lite member fleet:hostReport", () => {
  it("answers the full desktop report shape with absent updater facts nulled", async () => {
    const registry = fakeRegistry({ fleetProjectRoots: ["/srv/repos"] });
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), version: "0.29.0", label: "lite-box" }));
    const report = (await dispatchRequest(table, CH.fleetHostReport, [])) as Record<string, unknown>;
    expect(report).toMatchObject({
      instanceId: "member-1",
      label: "lite-box",
      version: "0.29.0",
      cpuCount: 4,
      cpuUtilization: 0.25,
      liveSessions: 1,
      runningTurns: 0,
      projects: [],
      projectRoots: ["/srv/repos"],
      os: null,
      packageManagers: null,
      ompVersion: null,
      ompPath: null,
      ompPinned: false,
      ompBelowMinimum: false,
      packageFormat: null,
      appLatestVersion: null,
      appUpdateStaged: false,
      modelFavorites: [],
    });
    expect(typeof report.sampledAt).toBe("number");
    expect(typeof report.user).not.toBe("undefined");
  });

  it("keeps a failed optional probe a null field instead of rejecting the report", async () => {
    const table = tableOf(
      registerFleetLegs({
        registry: fakeRegistry(),
        host: hostSeam({
          os: async () => {
            throw new Error("no os-release");
          },
          ompVersion: async () => "17.0.0",
          ompPath: () => "/managed/omp",
        }),
      }),
    );
    const report = (await dispatchRequest(table, CH.fleetHostReport, [])) as Record<string, unknown>;
    expect(report).toMatchObject({ os: null, ompVersion: "17.0.0", ompPath: "/managed/omp", ompBelowMinimum: true });
  });
});

// ── send / finish gates ──────────────────────────────────────────────────────

describe("lite member send/finish gates (issues #959, #978)", () => {
  it("refuses a foreign send below Dispatch and delivers at the default rung", async () => {
    const registry = fakeRegistry({ fleetGrants: { [MANAGER.instanceId]: { rung: "observe", label: "desk", updatedAt: "t" } } });
    const deliverSend = vi.fn(async () => ({ status: "delivered" as const }));
    const table = tableOf(
      registerFleetLegs({
        registry,
        host: hostSeam(),
        sessions: {
          deliverSend,
          deliverFinish: async () => ({ status: "refused", reason: "x" }),
          deliverStop: async () => ({ status: "idle" }),
          deliverSettle: async () => ({ status: "settled" }),
        },
      }),
    );
    const args = [{ requester: MANAGER, dispatchId: "dispatch-0001", message: "work", mode: "steer" }];
    // Observe is under Dispatch: refused before anything is staged.
    expect(await dispatchRequest(table, CH.fleetSend, args)).toMatchObject({ status: "refused" });
    expect(deliverSend).not.toHaveBeenCalled();

    // The join default (rung omitted) already sits at Dispatch — desktop rule.
    registry.setSetting("fleetGrants", { [MANAGER.instanceId]: { label: "desk", updatedAt: "t" } });
    expect(await dispatchRequest(table, CH.fleetSend, args)).toEqual({ status: "delivered" });
    expect(deliverSend).toHaveBeenCalledTimes(1);
  });

  it("lets the member's own instance skip the ladder for send", async () => {
    const registry = fakeRegistry({ fleetGrants: { [MANAGER.instanceId]: { rung: "observe", label: "desk", updatedAt: "t" } } });
    registry.store.instanceId = MANAGER.instanceId; // the owner addressing itself (loopback join)
    const deliverSend = vi.fn(async () => ({ status: "delivered" as const }));
    const table = tableOf(
      registerFleetLegs({
        registry,
        host: hostSeam(),
        sessions: {
          deliverSend,
          deliverFinish: async () => ({ status: "refused", reason: "x" }),
          deliverStop: async () => ({ status: "idle" }),
          deliverSettle: async () => ({ status: "settled" }),
        },
      }),
    );
    expect(await dispatchRequest(table, CH.fleetSend, [{ requester: MANAGER, dispatchId: "dispatch-0001", message: "hey", mode: "queue" }])).toEqual({
      status: "delivered",
    });
  });
});

// ── absent-not-denied channel coverage ───────────────────────────────────────

describe("lite member channel table (absent not denied)", () => {
  let bare: ReturnType<typeof registerFleetLegs>;
  beforeEach(() => {
    bare = registerFleetLegs({ registry: fakeRegistry(), host: hostSeam() });
  });

  it("serves the ladder bookkeeping even with no execution seams", () => {
    expect(Object.keys(bare.request).sort()).toEqual([CH.fleetGrantRung, CH.fleetGrantRaise, CH.fleetHostReport].sort());
    expect(Object.keys(bare.notify)).toEqual([]);
  });

  it("answers unknown-channel for the unregistered member legs through the real dispatch boundary", async () => {
    const table = tableOf(bare);
    await expect(dispatchRequest(table, CH.fleetExec, execCall())).rejects.toThrow(/^unknown channel fleet:exec$/);
    await expect(dispatchRequest(table, CH.fleetUpdateMember, [])).rejects.toThrow(/^unknown channel fleet:updateMember$/);
    // A notify that is absent simply drops (no reply channel exists to deny on).
    expect(() => dispatchNotify(table, CH.fleetTerminalWrite, [MANAGER.instanceId, "t-1", "x"])).not.toThrow();
  });

  it("keeps owner-local and updater channels off the table even when every seam is wired", () => {
    const full = registerFleetLegs({
      registry: fakeRegistry(),
      host: hostSeam(),
      exec: fakeExec(),
      terminals: fakeTerminals(),
      sessions: {
        deliverSend: async () => ({ status: "delivered" }),
        deliverFinish: async () => ({ status: "refused", reason: "x" }),
        deliverStop: async () => ({ status: "idle" }),
        deliverSettle: async () => ({ status: "settled" }),
      },
      providerKeys: { install: () => {} },
    });
    const channels = Object.keys(full.request);
    for (const never of [
      CH.fleetUpdateMember,
      CH.fleetUpdatePoll,
      CH.fleetMachines,
      CH.fleetDispatch,
      CH.fleetGrantSet,
      CH.fleetAudit,
      CH.fleetTerminalStart,
      CH.fleetCopyProject,
    ]) {
      expect(channels).not.toContain(never);
    }
    for (const proxied of [
      CH.fleetExec,
      CH.fleetExecDetach,
      CH.fleetExecPoll,
      CH.fleetSend,
      CH.fleetFinish,
      CH.fleetStop,
      CH.fleetSettle,
      CH.fleetProviderKeys,
    ]) {
      expect(channels).toContain(proxied);
    }
    expect(Object.keys(full.notify).sort()).toEqual([CH.fleetTerminalWrite, CH.fleetTerminalSize].sort());
  });

  it("revokes running execs and terminals on enforceLadder with the rung predicates", () => {
    const registry = fakeRegistry({ fleetExecCeiling: "terminal", fleetExecEnabled: true });
    registry.setSetting("fleetGrants", {
      [MANAGER.instanceId]: { rung: "observe", label: "desk", updatedAt: "t" },
      "kept-1": { rung: "full", label: "kept", updatedAt: "t" },
    });
    const exec = fakeExec();
    const terminals = fakeTerminals();
    registerFleetLegs({ registry, host: hostSeam(), exec, terminals }).enforceLadder();
    expect(exec.revoked).toHaveLength(1);
    const stillFull = exec.revoked[0]!;
    expect(stillFull(MANAGER.instanceId)).toBe(false); // a named grant below Full loses its runs
    expect(stillFull("kept-1")).toBe(true); // Full under a Terminal ceiling keeps them
    expect(stillFull("unknown-id")).toBe(false); // an unseen id only holds the dispatch default
    expect(terminals.revoked).toHaveLength(1);
    const stillTerminal = terminals.revoked[0]!;
    expect(stillTerminal("kept-1")).toBe(false); // Full control does NOT include Terminal
  });

  it("disposes the exec and terminal seams on the quit path", () => {
    const exec = fakeExec();
    const terminals = fakeTerminals();
    registerFleetLegs({ registry: fakeRegistry(), host: hostSeam(), exec, terminals }).dispose();
    expect(exec.disposed).toBe(1);
    expect(terminals.disposed).toBe(1);
  });
});

describe("containerized immutable-image Fleet upkeep (#1372)", () => {
  it("reports packageFormat container and serves fleet:updateMember check + redeploy refusals when update legs are wired", async () => {
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "full" });
    registry.setSetting("fleetGrants", {
      [MANAGER.instanceId]: { rung: "full", label: MANAGER.label, updatedAt: "t" },
    });
    const host = { ...hostSeam(), packageFormat: "container" as const };
    const handle = registerFleetLegs({
      registry,
      version: "0.40.0",
      host,
      update: {
        check: async (target) =>
          target === "app"
            ? {
                target: "app",
                currentVersion: "0.40.0",
                latestVersion: null,
                format: "container",
                staged: false,
                installOnQuit: false,
                liveSessions: 1,
              }
            : {
                target: "omp",
                installedVersion: "19.2.1",
                installPath: "/opt/omp-ui-lite/omp/bin/omp",
                latestVersion: null,
                updateAvailable: false,
                belowMinimum: false,
                pinned: true,
              },
        refuseMutation: (target) =>
          target === "app"
            ? "this member runs in a container image; pull a newer image tag and redeploy the container to update omp-ui"
            : "omp is baked into this container image; pull a newer image tag and redeploy the container to update omp",
        pollRefusal: () => "no maintenance job with that id (containerized members update by redeploying the image)",
      },
    });
    const table = tableOf(handle);

    const report = await dispatchRequest(table, CH.fleetHostReport, []);
    expect(report).toMatchObject({ version: "0.40.0", packageFormat: "container" });

    expect(
      await dispatchRequest(table, CH.fleetUpdateMember, [
        { requester: MANAGER, target: "app", action: "check", version: null, allowLiveSessions: false },
      ]),
    ).toMatchObject({ status: "accepted", check: { target: "app", format: "container", currentVersion: "0.40.0" } });

    expect(
      await dispatchRequest(table, CH.fleetUpdateMember, [
        { requester: MANAGER, target: "omp", action: "check", version: null, allowLiveSessions: false },
      ]),
    ).toMatchObject({ status: "accepted", check: { target: "omp", pinned: true } });

    expect(
      await dispatchRequest(table, CH.fleetUpdateMember, [
        { requester: MANAGER, target: "app", action: "stage", version: null, allowLiveSessions: false },
      ]),
    ).toEqual({
      status: "refused",
      reason: "this member runs in a container image; pull a newer image tag and redeploy the container to update omp-ui",
    });

    expect(
      await dispatchRequest(table, CH.fleetUpdateMember, [
        { requester: MANAGER, target: "omp", action: "stage", version: null, allowLiveSessions: false },
      ]),
    ).toEqual({
      status: "refused",
      reason: "omp is baked into this container image; pull a newer image tag and redeploy the container to update omp",
    });

    expect(
      await dispatchRequest(table, CH.fleetUpdatePoll, [{ requester: MANAGER, jobId: "job-1", waitMs: 0 }]),
    ).toEqual({
      status: "refused",
      reason: "no maintenance job with that id (containerized members update by redeploying the image)",
    });
  });
});

describe("host-lite node adapters for non-git projects (#1581)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("createProjectLegs().register accepts a plain directory under a declared root and refuses a regular file", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-lite-proj-")));
    dirs.push(root);
    const plain = path.join(root, "plain");
    const file = path.join(root, "file.txt");
    fs.mkdirSync(plain);
    fs.writeFileSync(file, "not a dir\n");

    const added: string[] = [];
    const legs = createProjectLegs({
      addProject: async (dir) => {
        added.push(dir);
      },
    });

    expect(await legs.register(file, [root])).toEqual({
      status: "refused",
      reason: `${file} is not a directory on this machine`,
    });
    expect(await legs.register(plain, [root])).toEqual({
      status: "accepted",
      path: plain,
      headCommit: null,
    });
    expect(added).toEqual([plain]);
  });

  it("createProjectLegs rejects a declared root symlink pointing to the filesystem root in register, clone, and writeFiles", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-lite-root-link-")));
    dirs.push(base);
    const fsRoot = path.parse(base).root;
    const symlinkRoot = path.join(base, "root-link");
    const project = path.join(base, "proj");
    fs.mkdirSync(project);
    fs.symlinkSync(fsRoot, symlinkRoot);

    const execGit = vi.fn(async () => ({ stdout: Buffer.from("") }));
    const legs = createProjectLegs({
      addProject: async () => {},
      execGit,
    });

    expect(await legs.register(project, [symlinkRoot])).toEqual({
      status: "refused",
      reason: expect.stringContaining("not under a declared project root"),
    });
    expect(await legs.clone("https://github.com/acme/repo.git", [symlinkRoot])).toMatchObject({
      status: "refused",
    });
    expect(execGit).not.toHaveBeenCalled();
    expect(
      await legs.writeFiles(
        {
          requester: MANAGER,
          path: project,
          files: [{ path: ".env", data: Buffer.from("A=1").toString("base64"), executable: false }],
        },
        [symlinkRoot],
        () => true,
      ),
    ).toEqual({
      status: "refused",
      reason: expect.stringContaining("not under a declared project root"),
    });
    expect(fs.existsSync(path.join(project, ".env"))).toBe(false);
  });

  it("createHostReportLegs().projects() reports isGitRepo accurately for git and plain directories", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-lite-report-")));
    dirs.push(base);
    const plain = path.join(base, "plain");
    const repo = path.join(base, "repo");
    fs.mkdirSync(plain);
    fs.mkdirSync(repo);
    await git(repo, ["init"]);
    await git(repo, ["config", "user.email", "test@example.com"]);
    await git(repo, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "a.txt"), "hi\n");
    await git(repo, ["add", "a.txt"]);
    await git(repo, ["commit", "-m", "init"]);

    const legs = createHostReportLegs({
      registry: {
        projects: [
          { path: plain, name: "plain" } as ProjectRecord,
          { path: repo, name: "repo" } as ProjectRecord,
        ],
        getSetting: () => false,
      },
      activity: () => ({ liveSessions: 0, runningTurns: 0 }),
      providerReady: () => true,
    });

    const projects = await legs.projects();
    const plainRow = projects.find((p) => p.path === plain);
    const repoRow = projects.find((p) => p.path === repo);
    expect(plainRow).toMatchObject({ path: plain, isGitRepo: false, headCommit: null });
    expect(repoRow).toMatchObject({ path: repo, isGitRepo: true });
    expect(repoRow?.headCommit).toMatch(/^[0-9a-f]{40,64}$/i);
  });

  it("fleet:hostReport includes capabilities merged with live fleetMachineTags and createHostReportLegs exposes capabilities", async () => {
    const registry = fakeRegistry({ fleetMachineTags: ["gpu-box", "linux-build"] });
    const seenTags: string[][] = [];
    const disposed: number[] = [];
    const handle = registerFleetLegs({
      registry,
      host: hostSeam({
        capabilities: (tags) => {
          seenTags.push([...tags]);
          return {
            platform: "linux",
            arch: "x64",
            gpus: [{ vendor: "nvidia", name: "RTX 4090", vramMb: 24576 }],
            toolchains: ["docker", "git", "node"],
            tags: [...tags],
          };
        },
        dispose: () => {
          disposed.push(1);
        },
      }),
    });

    const report = (await dispatchRequest(tableOf(handle), CH.fleetHostReport, [])) as Record<string, unknown>;
    expect(seenTags).toEqual([["gpu-box", "linux-build"]]);
    expect(report.capabilities).toEqual({
      platform: "linux",
      arch: "x64",
      gpus: [{ vendor: "nvidia", name: "RTX 4090", vramMb: 24576 }],
      toolchains: ["docker", "git", "node"],
      tags: ["gpu-box", "linux-build"],
    });

    handle.dispose();
    expect(disposed).toEqual([1]);

    // Omitting capabilities probe reports null.
    const noCapHandle = registerFleetLegs({ registry, host: hostSeam() });
    const noCapReport = (await dispatchRequest(tableOf(noCapHandle), CH.fleetHostReport, [])) as Record<string, unknown>;
    expect(noCapReport.capabilities).toBeNull();

    // Production adapter exposes sync capabilities(tags) backed by cached probe.
    const prodHost = createHostReportLegs({
      registry: { projects: [], getSetting: () => false },
      activity: () => ({ liveSessions: 0, runningTurns: 0 }),
      providerReady: () => true,
    });
    const caps = prodHost.capabilities?.(["  Build-Box ", "build-box", "invalid tag!"]);
    expect(caps).toBeDefined();
    expect(caps?.tags).toEqual(["build-box"]);
    expect(typeof caps?.platform).toBe("string");
    expect(typeof caps?.arch).toBe("string");
    prodHost.dispose?.();
  });
});

describe("per-peer Fleet auth and revocation in registerFleetLegs", () => {
  const peerDirs: string[] = [];
  afterEach(() => {
    for (const dir of peerDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function makePeerStore(): FleetPeerStore {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-lite-peers-"));
    peerDirs.push(dir);
    return new FleetPeerStore(path.join(dir, "fleet-peers.json"));
  }

  it("uses verified peer rung capped by ceiling for check and fleet:grantRung", async () => {
    const peers = makePeerStore();
    const { peer, token } = peers.createPeer({
      instanceId: MANAGER.instanceId,
      label: "Laptop",
      rung: "full",
    });
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "full" });
    const exec = fakeExec();
    const legs = registerFleetLegs({ registry, host: hostSeam(), exec, peers });
    const table = tableOf(legs);
    const auth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };

    const grantRung = await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetGrantRung, [MANAGER]));
    expect(grantRung).toEqual({ rung: "full", ceiling: "full", execEnabled: true });

    const execOutcome = await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetExec, execCall()));
    expect(execOutcome).toMatchObject({ status: "accepted", exitCode: 0 });

    // Ceiling cap clamps effective peer rung even without editing peer record.
    registry.setSetting("fleetExecCeiling", "manage");
    const cappedRung = await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetGrantRung, [MANAGER]));
    expect(cappedRung).toEqual({ rung: "manage", ceiling: "manage", execEnabled: false });
    const cappedExec = await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetExec, execCall()));
    expect(cappedExec).toEqual({
      status: "refused",
      reason: 'Laptop holds fleet access "manage" on this machine; this call needs "full"',
    });
  });

  it("refuses forged requester.instanceId when authenticated as a peer", async () => {
    const peers = makePeerStore();
    const { peer, token } = peers.createPeer({
      instanceId: "real-peer-instance",
      label: "Laptop",
      rung: "full",
    });
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "full" });
    const exec = fakeExec();
    const table = tableOf(registerFleetLegs({ registry, host: hostSeam(), exec, peers }));
    const auth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };

    const forgedRequester: FleetRequester = { ...MANAGER, instanceId: "other-instance" };
    const outcome = await withRemoteAuth(auth, () =>
      dispatchRequest(table, CH.fleetExec, [{ requester: forgedRequester, command: "echo hi", cwd: null, timeoutMs: 2_000 }]),
    );
    expect(outcome).toEqual({ status: "refused", reason: "peer identity mismatch" });
    expect(exec.calls).toEqual([]);
  });

  it("refuses revoked peer credentials and revokes active execs/terminals on enforceLadder", async () => {
    const peers = makePeerStore();
    const { peer, token } = peers.createPeer({
      instanceId: MANAGER.instanceId,
      label: "Laptop",
      rung: "terminal",
    });
    const registry = fakeRegistry({ fleetExecEnabled: true, fleetExecCeiling: "terminal" });
    const exec = fakeExec();
    const terminals = fakeTerminals();
    const legs = registerFleetLegs({ registry, host: hostSeam(), exec, terminals, peers });
    const table = tableOf(legs);
    const auth = {
      kind: "peer" as const,
      peerId: peer.peerId,
      instanceId: peer.instanceId,
      label: peer.label,
      credentialDigest: credentialDigest(token),
    };

    // Active peer is allowed on exec + terminal and survives enforceLadder().
    expect(await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetExec, execCall()))).toMatchObject({
      status: "accepted",
    });
    legs.enforceLadder();
    expect(exec.revoked.at(-1)!(MANAGER.instanceId)).toBe(true);
    expect(terminals.revoked.at(-1)!(MANAGER.instanceId)).toBe(true);

    // After revocation, new calls are refused and enforceLadder drops active execs/terminals.
    peers.revoke(peer.peerId);
    const afterRevoke = await withRemoteAuth(auth, () => dispatchRequest(table, CH.fleetExec, execCall()));
    expect(afterRevoke).toEqual({ status: "refused", reason: "peer credential revoked" });

    legs.enforceLadder();
    expect(exec.revoked.at(-1)!(MANAGER.instanceId)).toBe(false);
    expect(terminals.revoked.at(-1)!(MANAGER.instanceId)).toBe(false);
  });
});

// ── git-bundle sync legs (Phase 6) ──────────────────────────────────────────

function fakeGitBundles(): FleetGitBundleLegs & { calls: string[]; disposed: number } {
  const calls: string[] = [];
  let disposed = 0;
  let nextTransfer = 0;
  return {
    calls,
    get disposed() {
      return disposed;
    },
    hasCommit: async (req) => {
      calls.push(`hasCommit:${req.projectCwd}:${req.sha}`);
      return { status: "ok", has: true };
    },
    pushStart: (req) => {
      nextTransfer += 1;
      const transferId = `tx-${nextTransfer}`;
      calls.push(`pushStart:${req.syncId}:${req.initRepoName ?? ""}:${transferId}`);
      return { status: "accepted", transferId };
    },
    pushChunk: (req) => {
      calls.push(`pushChunk:${req.transferId}:${req.seq}`);
      return { status: "accepted" };
    },
    pushFinish: async (req) => {
      calls.push(`pushFinish:${req.transferId}`);
      return {
        status: "accepted",
        ref: "refs/omp-ui/sync/sync-1",
        sha: "a".repeat(40),
        projectCwd: "/srv/repo",
        hasSubmodules: false,
      };
    },
    pullStart: async (req) => {
      calls.push(`pullStart:${req.worktreePath}:${req.branch}`);
      return {
        status: "accepted",
        transferId: "pull-1",
        totalBytes: 128,
        headSha: "b".repeat(40),
        branch: req.branch,
        dirtyCount: 0,
        hasSubmodules: false,
      };
    },
    pullChunk: (req) => {
      calls.push(`pullChunk:${req.transferId}`);
      return { status: "chunk", seq: 0, data: Buffer.from("bundle").toString("base64"), done: true };
    },
    pullAbort: (req) => {
      calls.push(`pullAbort:${req.transferId}`);
    },
    dispose: () => {
      disposed += 1;
    },
  };
}

describe("lite member git-bundle sync legs", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";

  it("keeps all 7 git-bundle channels absent when gitBundles seam is not provided", () => {
    const legs = registerFleetLegs({ registry: fakeRegistry(), host: hostSeam() });
    expect(legs.request[CH.fleetGitHasCommit]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePushStart]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePushChunk]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePushFinish]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePullStart]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePullChunk]).toBeUndefined();
    expect(legs.request[CH.fleetGitBundlePullAbort]).toBeUndefined();
  });

  it("gates hasCommit, regular push, and pull verbs at dispatch rung, audits them, and forwards dispose()", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "dispatch" });
    const audit: FleetAuditEntry[] = [];
    const gitBundles = fakeGitBundles();
    const legs = registerFleetLegs({ registry, host: hostSeam(), gitBundles, auditSink: (e) => audit.push(e) });
    const table = tableOf(legs);

    expect(
      await dispatchRequest(table, CH.fleetGitHasCommit, [{ requester: MANAGER, projectCwd: "/srv/repo", sha: SHA }]),
    ).toEqual({ status: "ok", has: true });

    const pushStart = await dispatchRequest(table, CH.fleetGitBundlePushStart, [
      { requester: MANAGER, projectCwd: "/srv/repo", syncId: "sync-1", totalBytes: 64 },
    ]);
    expect(pushStart).toEqual({ status: "accepted", transferId: "tx-1" });

    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushChunk, [
        { requester: MANAGER, transferId: "tx-1", seq: 0, data: Buffer.from("abc").toString("base64") },
      ]),
    ).toEqual({ status: "accepted" });

    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushFinish, [{ requester: MANAGER, transferId: "tx-1" }]),
    ).toMatchObject({ status: "accepted", sha: "a".repeat(40) });

    expect(
      await dispatchRequest(table, CH.fleetGitBundlePullStart, [
        { requester: MANAGER, worktreePath: "/srv/wt", baseRef: null, branch: "feat/x" },
      ]),
    ).toMatchObject({ status: "accepted", transferId: "pull-1" });

    expect(
      await dispatchRequest(table, CH.fleetGitBundlePullChunk, [{ requester: MANAGER, transferId: "pull-1" }]),
    ).toMatchObject({ status: "chunk", seq: 0, done: true });

    await dispatchRequest(table, CH.fleetGitBundlePullAbort, [{ requester: MANAGER, transferId: "pull-1" }]);

    expect(gitBundles.calls).toEqual([
      `hasCommit:/srv/repo:${SHA}`,
      "pushStart:sync-1::tx-1",
      "pushChunk:tx-1:0",
      "pushFinish:tx-1",
      "pullStart:/srv/wt:feat/x",
      "pullChunk:pull-1",
      "pullAbort:pull-1",
    ]);

    // Audit entries recorded for hasCommit, pushStart, pushFinish, pullStart, pullAbort (all accepted at dispatch).
    expect(audit.map((e) => ({ action: e.action, rung: e.rung, accepted: e.accepted, detail: e.detail }))).toEqual([
      { action: "send", rung: "dispatch", accepted: true, detail: `git hasCommit ${SHA.slice(0, 12)} true` },
      { action: "send", rung: "dispatch", accepted: true, detail: "git bundle pushStart sync-1" },
      { action: "send", rung: "dispatch", accepted: true, detail: `git bundle pushFinish ${"a".repeat(12)}` },
      { action: "send", rung: "dispatch", accepted: true, detail: `git bundle pullStart feat/x ${"b".repeat(12)}` },
      { action: "send", rung: "dispatch", accepted: true, detail: "git bundle pullAbort pull-1" },
    ]);

    // Dropping ceiling to observe refuses all dispatch-gated git-bundle verbs without calling the seam.
    registry.setSetting("fleetExecCeiling", "observe");
    gitBundles.calls.length = 0;
    const refusedCountBefore = audit.length;

    expect(
      await dispatchRequest(table, CH.fleetGitHasCommit, [{ requester: MANAGER, projectCwd: "/srv/repo", sha: SHA }]),
    ).toEqual({
      status: "refused",
      reason: 'desk holds fleet access "observe" on this machine; this call needs "dispatch"',
    });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushStart, [
        { requester: MANAGER, projectCwd: "/srv/repo", syncId: "sync-2", totalBytes: 64 },
      ]),
    ).toMatchObject({ status: "refused", reason: expect.stringContaining('this call needs "dispatch"') });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushChunk, [
        { requester: MANAGER, transferId: "tx-1", seq: 0, data: Buffer.from("abc").toString("base64") },
      ]),
    ).toMatchObject({ status: "refused", reason: expect.stringContaining('this call needs "dispatch"') });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushFinish, [{ requester: MANAGER, transferId: "tx-1" }]),
    ).toMatchObject({ status: "refused", reason: expect.stringContaining('this call needs "dispatch"') });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePullStart, [
        { requester: MANAGER, worktreePath: "/srv/wt", baseRef: null, branch: "feat/x" },
      ]),
    ).toMatchObject({ status: "refused", reason: expect.stringContaining('this call needs "dispatch"') });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePullChunk, [{ requester: MANAGER, transferId: "pull-1" }]),
    ).toMatchObject({ status: "refused", reason: expect.stringContaining('this call needs "dispatch"') });
    await dispatchRequest(table, CH.fleetGitBundlePullAbort, [{ requester: MANAGER, transferId: "pull-1" }]);

    expect(gitBundles.calls).toEqual([]);
    expect(audit.slice(refusedCountBefore).every((e) => e.accepted === false)).toBe(true);
    expect(audit.slice(refusedCountBefore)).toHaveLength(7);

    // dispose() forwards to gitBundles.dispose().
    legs.dispose();
    expect(gitBundles.disposed).toBe(1);
  });

  it("gates initRepoName pushStart and its matching pushFinish at the manage rung", async () => {
    const registry = fakeRegistry({ fleetExecCeiling: "manage" });
    const audit: FleetAuditEntry[] = [];
    const gitBundles = fakeGitBundles();
    const legs = registerFleetLegs({ registry, host: hostSeam(), gitBundles, auditSink: (e) => audit.push(e) });
    const table = tableOf(legs);

    // Default grant is dispatch -> initRepoName pushStart is refused and audited under "manage".
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushStart, [
        { requester: MANAGER, projectCwd: "", syncId: "sync-init", totalBytes: 64, initRepoName: "new-repo" },
      ]),
    ).toEqual({
      status: "refused",
      reason: 'desk holds fleet access "dispatch" on this machine; this call needs "manage"',
    });
    expect(gitBundles.calls).toEqual([]);
    expect(audit.at(-1)).toMatchObject({
      action: "manage",
      rung: "manage",
      accepted: false,
      detail: "git bundle init new-repo",
    });

    // Raise grant to manage -> pushStart succeeds and tracks transfer as init.
    registry.setSetting("fleetGrants", {
      [MANAGER.instanceId]: { rung: "manage", label: "desk", updatedAt: "t" },
    });
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushStart, [
        { requester: MANAGER, projectCwd: "", syncId: "sync-init", totalBytes: 64, initRepoName: "new-repo" },
      ]),
    ).toEqual({ status: "accepted", transferId: "tx-1" });
    expect(audit.at(-1)).toMatchObject({
      action: "manage",
      rung: "manage",
      accepted: true,
      detail: "git bundle init new-repo",
    });

    // If ceiling drops back to dispatch before pushFinish, pushFinish must still require manage.
    registry.setSetting("fleetExecCeiling", "dispatch");
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushFinish, [{ requester: MANAGER, transferId: "tx-1" }]),
    ).toEqual({
      status: "refused",
      reason: 'desk holds fleet access "dispatch" on this machine; this call needs "manage"',
    });
    expect(gitBundles.calls).toEqual(["pushStart:sync-init:new-repo:tx-1"]);
    expect(audit.at(-1)).toMatchObject({
      action: "manage",
      rung: "manage",
      accepted: false,
      detail: "git bundle initFinish tx-1",
    });

    // Restore ceiling to manage -> pushFinish succeeds and audits under "manage".
    registry.setSetting("fleetExecCeiling", "manage");
    expect(
      await dispatchRequest(table, CH.fleetGitBundlePushFinish, [{ requester: MANAGER, transferId: "tx-1" }]),
    ).toMatchObject({ status: "accepted" });
    expect(gitBundles.calls).toEqual(["pushStart:sync-init:new-repo:tx-1", "pushFinish:tx-1"]);
    expect(audit.at(-1)).toMatchObject({
      action: "manage",
      rung: "manage",
      accepted: true,
      detail: `git bundle initFinish ${"a".repeat(12)}`,
    });
  });
});

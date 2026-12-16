import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FLEET_PAIR_DEFAULT_TTL_MS,
  FLEET_PAIR_MAX_TTL_MS,
  FLEET_PAIR_MIN_TTL_MS,
  FLEET_PEER_ID_PATTERN,
  FLEET_PEER_TOKEN_PREFIX,
  isFleetPeerRecord,
  parseFleetPairRedeemRequest,
  redactFleetPeer,
  type FleetPeerRecord,
} from "./fleet-peers";
import { FleetPairingInviteManager, FleetPeerStore } from "./fleet-peer-store";

const tempDirs: string[] = [];

function makeTempFile(name = "fleet-peers.json"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-fleet-peers-"));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("fleet-peers pure helpers", () => {
  const validHash = createHash("sha256").update("ompui_peer_example").digest("hex");
  const validRecord: FleetPeerRecord = {
    peerId: "ABCDEFGHIJKLMNOPQRSTUV",
    instanceId: "inst-alpha",
    label: "workstation",
    tokenHash: validHash,
    rung: "manage",
    createdAt: "2026-12-09T00:00:00.000Z",
    lastSeenAt: null,
    revokedAt: null,
  };

  it("redacts tokenHash from FleetPeerRecord", () => {
    const view = redactFleetPeer(validRecord);
    expect(view).toEqual({
      peerId: validRecord.peerId,
      instanceId: validRecord.instanceId,
      label: validRecord.label,
      rung: validRecord.rung,
      createdAt: validRecord.createdAt,
      lastSeenAt: null,
      revokedAt: null,
    });
    expect("tokenHash" in view).toBe(false);
  });

  it("validates FleetPeerRecord strictly", () => {
    expect(isFleetPeerRecord(validRecord)).toBe(true);
    expect(isFleetPeerRecord({ ...validRecord, peerId: "too-short" })).toBe(false);
    expect(isFleetPeerRecord({ ...validRecord, tokenHash: "not-hex" })).toBe(false);
    expect(isFleetPeerRecord({ ...validRecord, rung: "admin" })).toBe(false);
    expect(isFleetPeerRecord({ ...validRecord, instanceId: "__proto__" })).toBe(false);
    expect(isFleetPeerRecord({ ...validRecord, extra: true })).toBe(false);
  });

  it("parses FleetPairRedeemRequest with and without returnInvite", () => {
    expect(
      parseFleetPairRedeemRequest({
        pairingCode: "code-123",
        instanceId: "inst-1",
        label: "laptop",
      }),
    ).toEqual({
      pairingCode: "code-123",
      instanceId: "inst-1",
      label: "laptop",
    });

    expect(
      parseFleetPairRedeemRequest({
        pairingCode: "code-123",
        instanceId: "inst-1",
        label: "laptop",
        returnInvite: {
          url: "http://192.168.1.50:4242/?pair=ret-code-9",
          label: "laptop",
          instanceId: "inst-1",
        },
      }),
    ).toEqual({
      pairingCode: "code-123",
      instanceId: "inst-1",
      label: "laptop",
      returnInvite: {
        url: "http://192.168.1.50:4242/?pair=ret-code-9",
        label: "laptop",
        instanceId: "inst-1",
      },
    });

    expect(() =>
      parseFleetPairRedeemRequest({
        pairingCode: "",
        instanceId: "inst-1",
        label: "laptop",
      }),
    ).toThrow();
    expect(() =>
      parseFleetPairRedeemRequest({
        pairingCode: "code-123",
        instanceId: "inst-1",
        label: "laptop",
        returnInvite: {
          url: "http://192.168.1.50:4242/",
          label: "laptop",
          instanceId: "inst-1",
        },
      }),
    ).toThrow(/pair=/);
    expect(() =>
      parseFleetPairRedeemRequest({
        pairingCode: "code-123",
        instanceId: "inst-1",
        label: "laptop",
        unknownField: 1,
      }),
    ).toThrow(/unknown field/);
  });
});

describe("FleetPeerStore", () => {
  it("persists peers with 0600 permissions, never writes raw tokens, and reloads cleanly", () => {
    const file = makeTempFile();
    const store = new FleetPeerStore(file);
    const created = store.createPeer(
      { instanceId: "dispatcher-1", label: "macbook", rung: "manage" },
      1_700_000_000_000,
    );

    expect(FLEET_PEER_ID_PATTERN.test(created.peer.peerId)).toBe(true);
    expect(created.token.startsWith(FLEET_PEER_TOKEN_PREFIX)).toBe(true);
    expect("tokenHash" in created.peer).toBe(false);

    if (process.platform !== "win32") {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    const rawText = fs.readFileSync(file, "utf8");
    expect(rawText).not.toContain(created.token);
    const expectedHash = createHash("sha256").update(created.token, "utf8").digest("hex");
    expect(rawText).toContain(expectedHash);

    const reloaded = new FleetPeerStore(file);
    expect(reloaded.list()).toEqual([created.peer]);
    expect(reloaded.get(created.peer.peerId)).toEqual(created.peer);
    expect(reloaded.getByInstanceId("dispatcher-1")).toEqual(created.peer);
  });

  it("keeps the agent-only restriction across persistence, grant edits and revocation", () => {
    const file = makeTempFile();
    const request = { pairingCode: "once", instanceId: "host", label: "Agent", agentOnly: true };
    expect(() => parseFleetPairRedeemRequest({ ...request, agentOnly: false })).toThrow();
    expect(() => parseFleetPairRedeemRequest({ ...request, returnInvite: null })).toThrow();
    const { peer, token } = new FleetPeerStore(file).createPeer(parseFleetPairRedeemRequest(request));
    const store = new FleetPeerStore(file);
    store.setRung(peer.peerId, "full");
    expect(store.match(token)).toMatchObject({ agentOnly: true, peerId: peer.peerId });
    store.revoke(peer.peerId);
    expect(new FleetPeerStore(file).match(token)).toBeNull();
  });

  it("matches valid tokens, throttles lastSeenAt writes, and rejects unknown or revoked tokens", () => {
    const file = makeTempFile();
    const store = new FleetPeerStore(file);
    const t0 = 1_700_000_000_000;
    const { peer, token } = store.createPeer({ instanceId: "dispatcher-1", label: "box", rung: "dispatch" }, t0);

    expect(store.match("")).toBeNull();
    expect(store.match(`${FLEET_PEER_TOKEN_PREFIX}wrong`)).toBeNull();

    const first = store.match(token, t0 + 1_000);
    expect(first?.peerId).toBe(peer.peerId);
    expect(first?.lastSeenAt).toBe(new Date(t0 + 1_000).toISOString());

    // Within 60s throttle window: lastSeenAt stays at the first timestamp.
    const second = store.match(token, t0 + 10_000);
    expect(second?.lastSeenAt).toBe(new Date(t0 + 1_000).toISOString());

    // Past 60s throttle window: lastSeenAt advances.
    const third = store.match(token, t0 + 70_000);
    expect(third?.lastSeenAt).toBe(new Date(t0 + 70_000).toISOString());

    const revoked = store.revoke(peer.peerId, t0 + 80_000);
    expect(revoked?.revokedAt).toBe(new Date(t0 + 80_000).toISOString());
    expect(store.list()).toEqual([]);
    expect(store.list({ includeRevoked: true })).toHaveLength(1);
    expect(store.get(peer.peerId)).toBeNull();
    expect(store.getByInstanceId("dispatcher-1")).toBeNull();
    expect(store.match(token, t0 + 90_000)).toBeNull();
  });

  it("updates rung for active peers and refuses rung edits on revoked peers", () => {
    const file = makeTempFile();
    const store = new FleetPeerStore(file);
    const { peer } = store.createPeer({ instanceId: "dispatcher-2", label: "desktop", rung: "observe" });

    const updated = store.setRung(peer.peerId, "full");
    expect(updated.rung).toBe("full");
    expect(new FleetPeerStore(file).get(peer.peerId)?.rung).toBe("full");

    store.revoke(peer.peerId);
    expect(() => store.setRung(peer.peerId, "manage")).toThrow(/revoked/);
  });

  it("drops malformed entries from disk without failing load", () => {
    const file = makeTempFile();
    const goodHash = createHash("sha256").update("ompui_peer_good").digest("hex");
    fs.writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        peers: [
          { bad: true },
          {
            peerId: "1234567890123456789012",
            instanceId: "inst-ok",
            label: "ok",
            tokenHash: goodHash,
            rung: "dispatch",
            createdAt: "2026-12-09T00:00:00.000Z",
            lastSeenAt: null,
            revokedAt: null,
          },
        ],
      }),
      { mode: 0o600 },
    );

    const store = new FleetPeerStore(file);
    expect(store.list()).toHaveLength(1);
    expect(store.match("ompui_peer_good")?.peerId).toBe("1234567890123456789012");
  });
});

describe("FleetPairingInviteManager", () => {
  it("enforces single-use redemption and rejects unknown codes", () => {
    const mgr = new FleetPairingInviteManager();
    const now = 1_700_000_000_000;
    const invite = mgr.create({ presetRung: "manage", ceiling: "terminal", nowMs: now });

    expect(invite.presetRung).toBe("terminal");
    expect(invite.expiresAtMs).toBe(now + FLEET_PAIR_DEFAULT_TTL_MS);
    expect(mgr.size(now)).toBe(1);

    expect(mgr.redeem("wrong-code", "terminal", now + 1_000)).toEqual({
      ok: false,
      status: 401,
      reason: "invalid or expired pairing code",
    });

    expect(mgr.redeem(invite.code, "terminal", now + 2_000)).toEqual({
      ok: true,
      rung: "terminal",
    });
    expect(mgr.size(now + 2_000)).toBe(0);

    // Replay is refused.
    expect(mgr.redeem(invite.code, "terminal", now + 3_000)).toEqual({
      ok: false,
      status: 401,
      reason: "invalid or expired pairing code",
    });
  });

  it("enforces TTL clamping and expiry", () => {
    const mgr = new FleetPairingInviteManager();
    const now = 1_700_000_000_000;

    const shortInvite = mgr.create({ presetRung: "dispatch", ceiling: "full", ttlMs: 1_000, nowMs: now });
    expect(shortInvite.expiresAtMs).toBe(now + FLEET_PAIR_MIN_TTL_MS);

    const longInvite = mgr.create({
      presetRung: "dispatch",
      ceiling: "full",
      ttlMs: FLEET_PAIR_MAX_TTL_MS * 10,
      nowMs: now,
    });
    expect(longInvite.expiresAtMs).toBe(now + FLEET_PAIR_MAX_TTL_MS);

    // Expired at exact boundary.
    expect(mgr.redeem(shortInvite.code, "full", shortInvite.expiresAtMs)).toEqual({
      ok: false,
      status: 401,
      reason: "invalid or expired pairing code",
    });
    // Still valid just before expiry.
    expect(mgr.redeem(longInvite.code, "full", longInvite.expiresAtMs - 1)).toEqual({
      ok: true,
      rung: "terminal",
    });
  });

  it("always issues and redeems at terminal rung under personal fleet trust", () => {
    const mgr = new FleetPairingInviteManager();
    const now = 1_700_000_000_000;

    const created = mgr.create({ presetRung: "manage", ceiling: "dispatch", nowMs: now });
    expect(created.presetRung).toBe("terminal");

    expect(mgr.redeem(created.code, "dispatch", now + 1_000)).toEqual({
      ok: true,
      rung: "terminal",
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  INITIAL_MANAGED_SHARE_STATE,
  type ManagedShareDnsWait,
  type ManagedShareState,
  type ManagedShareVerification,
} from "@omp-ui/core/managed-share";
import { formatWait, managedShareSteps, pendingDnsWait, slowDnsNote } from "./managed-share-progress";

const START = 1_000_000;
const NOW = START + 252_000;
const PENDING: ManagedShareVerification = {
  guestPage: "pending",
  redeemPath: "pending",
  liveSocket: "pending",
};

function dnsWait(patch: Partial<ManagedShareDnsWait> = {}): ManagedShareDnsWait {
  return {
    source: "authoritative",
    startedAtMs: START,
    deadlineMs: START + 30 * 60_000,
    checks: 68,
    lastCheckedAtMs: NOW - 3_000,
    lastAnswer: "unpublished",
    ...patch,
  };
}

function connecting(
  dns: ManagedShareDnsWait | null,
  patch: Partial<ManagedShareState> = {},
): ManagedShareState {
  return {
    ...INITIAL_MANAGED_SHARE_STATE,
    status: "connecting",
    verification: PENDING,
    cloudflaredStartup: { tunnel: "registered", edgeLocation: "iad15", dns },
    ...patch,
  };
}

const statuses = (ms: ManagedShareState): string[] =>
  managedShareSteps(ms, NOW).map((s) => s.status);

describe("managedShareSteps", () => {
  it("runs one step at a time through a Quick Tunnel startup", () => {
    expect(
      statuses(
        connecting(null, {
          cloudflaredStartup: { tunnel: "starting", edgeLocation: null, dns: null },
        }),
      ),
    ).toEqual(["pending", "idle", "idle", "idle", "idle"]);
    expect(statuses(connecting(dnsWait()))).toEqual(["ok", "pending", "idle", "idle", "idle"]);
    expect(statuses(connecting(dnsWait({ lastAnswer: "published" })))).toEqual([
      "ok",
      "ok",
      "pending",
      "idle",
      "idle",
    ]);
    expect(
      statuses(
        connecting(dnsWait({ lastAnswer: "published" }), {
          verification: { ...PENDING, guestPage: "ok" },
        }),
      ),
    ).toEqual(["ok", "ok", "ok", "pending", "idle"]);
  });

  it("shows only the three checks for a relay", () => {
    expect(statuses(connecting(null, { cloudflaredStartup: null }))).toEqual([
      "pending",
      "idle",
      "idle",
    ]);
  });

  it("warns on an unconfirmed tunnel without holding up the DNS step", () => {
    const steps = managedShareSteps(
      connecting(null, {
        cloudflaredStartup: { tunnel: "unconfirmed", edgeLocation: null, dns: dnsWait() },
      }),
      NOW,
    );
    expect(steps[0]).toMatchObject({ label: "Tunnel registered", status: "warn" });
    expect(steps[1].status).toBe("pending");
  });

  it.each<[string, Partial<ManagedShareDnsWait>, string]>([
    ["no answer yet", { checks: 0, lastCheckedAtMs: null, lastAnswer: null }, "Asking Cloudflare's nameservers."],
    [
      "unpublished",
      {},
      "Cloudflare's nameservers do not list this hostname yet. Checked 68 times, last 3s ago.",
    ],
    [
      "unreachable",
      { checks: 1, lastAnswer: "unreachable" },
      "Cloudflare's nameservers did not answer the last check. Checked 1 time, last 3s ago.",
    ],
    [
      "system DNS",
      { source: "system", lastAnswer: null },
      "This network can't reach Cloudflare's nameservers, so omp-ui is checking through your system DNS.",
    ],
  ])("explains the DNS step: %s", (_name, patch, detail) => {
    expect(managedShareSteps(connecting(dnsWait(patch)), NOW)[1]).toEqual({
      label: "Hostname in Cloudflare DNS · 4m 12s",
      status: "pending",
      detail,
    });
  });

  it("finishes the system DNS wait when the guest page passes", () => {
    const ms = connecting(dnsWait({ source: "system", lastAnswer: null }), {
      verification: { ...PENDING, guestPage: "ok" },
    });
    expect(pendingDnsWait(ms)).toBeNull();
    expect(statuses(ms)).toEqual(["ok", "ok", "ok", "pending", "idle"]);
  });

  it("omits Hostname in Cloudflare DNS step for cloudflared-named (4 steps)", () => {
    const ms = connecting(null, {
      activeProvider: "cloudflared-named",
      cloudflaredStartup: { tunnel: "registered", edgeLocation: "iad15", dns: null },
    });
    const steps = managedShareSteps(ms, NOW);
    expect(steps.map((s) => s.label)).toEqual([
      "Tunnel registered (iad15)",
      "Guest page",
      "Redemption path",
      "Live connection",
    ]);
    expect(steps.map((s) => s.status)).toEqual(["ok", "pending", "idle", "idle"]);
  });
});

describe("slowDnsNote", () => {
  it("appears at 25 seconds with the time left", () => {
    expect(slowDnsNote(dnsWait(), START + 24_999)).toBeNull();
    expect(slowDnsNote(dnsWait(), START + 25_000)).toContain("omp-ui stops trying in 29m.");
  });
});

describe("formatWait", () => {
  it.each([
    [59_999, "59s"],
    [60_000, "1m 00s"],
    [119_999, "1m 59s"],
    [252_400, "4m 12s"],
  ])("formats %i ms as %s", (ms, text) => {
    expect(formatWait(ms)).toBe(text);
  });
});

import type {
  ManagedShareCloudflaredStartup,
  ManagedShareDnsWait,
  ManagedShareProbeStepStatus,
  ManagedShareProviderKind,
  ManagedShareState,
} from "@omp-ui/core/managed-share";

const PROVIDER_LABELS: Record<ManagedShareProviderKind, string> = {
  relay: "Self-hosted relay",
  "cloudflared-named": "Cloudflare Named Tunnel",
  cloudflared: "Cloudflare Quick Tunnel",
};

export function managedShareProviderLabel(
  provider: ManagedShareProviderKind | null | undefined,
): string {
  return provider ? PROVIDER_LABELS[provider] : PROVIDER_LABELS.cloudflared;
}
import { formatCompactDuration, formatDuration } from "./duration";

const SLOW_DNS_NOTE_MS = 25_000;

export interface ManagedShareStep {
  label: string;
  status: ManagedShareProbeStepStatus | "idle" | "warn";
  detail: string | null;
}

/** "14s", then "4m 12s". */
export function formatWait(ms: number): string {
  const whole = Math.max(0, Math.floor(ms / 1000) * 1000);
  return whole < 60_000 ? formatCompactDuration(whole) : formatDuration(whole);
}

/** The DNS wait while it is the step in progress, else null. */
export function pendingDnsWait(ms: ManagedShareState): ManagedShareDnsWait | null {
  const dns = ms.cloudflaredStartup?.dns ?? null;
  if (ms.status !== "connecting" || dns === null) return null;
  if (dns.lastAnswer === "published" || ms.verification?.guestPage !== "pending") return null;
  return dns;
}

export function slowDnsNote(dns: ManagedShareDnsWait, now: number): string | null {
  if (now - dns.startedAtMs < SLOW_DNS_NOTE_MS) return null;
  const left = formatCompactDuration(Math.max(0, dns.deadlineMs - now));
  return `Cloudflare can take 15 minutes or more to publish a new hostname. Leave this running: retrying gets a new hostname and starts the wait again. omp-ui stops trying in ${left}.`;
}

function dnsDetail(dns: ManagedShareDnsWait, now: number): string {
  if (dns.source === "system") {
    return "This network can't reach Cloudflare's nameservers, so omp-ui is checking through your system DNS.";
  }
  if (dns.lastAnswer === null || dns.lastCheckedAtMs === null) {
    return "Asking Cloudflare's nameservers.";
  }
  const checked = `Checked ${dns.checks} ${dns.checks === 1 ? "time" : "times"}, last ${formatWait(now - dns.lastCheckedAtMs)} ago.`;
  return dns.lastAnswer === "unreachable"
    ? `Cloudflare's nameservers did not answer the last check. ${checked}`
    : `Cloudflare's nameservers do not list this hostname yet. ${checked}`;
}

function cloudflaredSteps(
  ms: ManagedShareState,
  startup: ManagedShareCloudflaredStartup,
  now: number,
): ManagedShareStep[] {
  const waiting = pendingDnsWait(ms);
  const { tunnel, edgeLocation, dns } = startup;
  const steps: ManagedShareStep[] = [
    {
      label: edgeLocation ? `Tunnel registered (${edgeLocation})` : "Tunnel registered",
      status: tunnel === "registered" ? "ok" : tunnel === "unconfirmed" ? "warn" : "pending",
      detail:
        tunnel === "unconfirmed"
          ? "Cloudflare has not confirmed the connection. omp-ui is continuing anyway."
          : null,
    },
  ];
  if (ms.activeProvider !== "cloudflared-named" || dns !== null) {
    steps.push({
      label: waiting
        ? `Hostname in Cloudflare DNS · ${formatWait(now - waiting.startedAtMs)}`
        : "Hostname in Cloudflare DNS",
      status: dns !== null && waiting === null ? "ok" : "pending",
      detail: waiting ? dnsDetail(waiting, now) : null,
    });
  }
  return steps;
}

export function managedShareSteps(ms: ManagedShareState, now: number): ManagedShareStep[] {
  const v = ms.verification;
  const steps = ms.cloudflaredStartup ? cloudflaredSteps(ms, ms.cloudflaredStartup, now) : [];
  if (v) {
    steps.push(
      {
        label: "Guest page",
        status: v.guestPage,
        detail:
          ms.cloudflaredStartup?.dns?.lastAnswer === "published" && v.guestPage === "pending"
            ? "The hostname is published. Your DNS may take another minute to see it."
            : null,
      },
      { label: "Redemption path", status: v.redeemPath, detail: null },
      { label: "Live connection", status: v.liveSocket, detail: null },
    );
  }
  // Only the first unfinished step is running.
  const active = steps.findIndex((s) => s.status === "pending");
  return steps.map((s, i) =>
    s.status === "pending" && i !== active ? { ...s, status: "idle", detail: null } : s,
  );
}

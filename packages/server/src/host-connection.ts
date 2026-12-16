import { setTimeout as delay } from "node:timers/promises";
import type { InstanceIdentity } from "@omp-ui/core";
import { connectInstanceClient, type InstanceClient } from "./client";
import { REMOTE_CONNECT_TIMEOUT_MS } from "./transport-core";

/** Common dial path for desktop joins and host-owned connections (including Lite). */
export function connectHost(options: {
  origin: string;
  credential: string;
  tlsFingerprint?: string | null;
  connect?: typeof connectInstanceClient;
  machine?: boolean;
  signal?: AbortSignal;
}): Promise<InstanceClient> {
  const { origin, credential, tlsFingerprint, connect = connectInstanceClient, machine, signal } = options;
  if (machine || signal) return connect(origin, credential, { tlsFingerprint, machine, signal });
  return tlsFingerprint == null ? connect(origin, credential) : connect(origin, credential, { tlsFingerprint });
}

export class HostRequestTimeout extends Error {}

/** Bound control-plane requests. Callers retire the socket on timeout so late responses cannot join. */
export async function hostRequest(
  client: InstanceClient,
  channel: string,
  args: unknown[],
  timeoutMs = REMOTE_CONNECT_TIMEOUT_MS,
): Promise<unknown> {
  const controller = new AbortController();
  try {
    return await Promise.race([
      client.request(channel, args),
      delay(timeoutMs, undefined, { signal: controller.signal }).then(() => {
        throw new HostRequestTimeout("remote host request timed out");
      }),
    ]);
  } finally {
    controller.abort();
  }
}

export async function identifyHost(client: InstanceClient): Promise<InstanceIdentity> {
  const identity = await hostRequest(client, "instance:identity", []);
  if (!identity || typeof identity !== "object" ||
      !("instanceId" in identity) || typeof identity.instanceId !== "string" || !identity.instanceId ||
      !("version" in identity) || typeof identity.version !== "string") {
    throw new Error("invalid remote instance identity");
  }
  return { instanceId: identity.instanceId, version: identity.version };
}

/** One cancellable reconnect per host; 1s doubling to 30s until a successful join. */
export class HostRetry {
  #delay = 1_000;
  #timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly setTimer: (fn: () => void, ms: number) => NodeJS.Timeout = setTimeout,
    private readonly clearTimer: (timer: NodeJS.Timeout) => void = clearTimeout,
  ) {}

  get scheduled(): boolean {
    return this.#timer !== null;
  }

  schedule(run: () => void): void {
    if (this.scheduled) return;
    this.#timer = this.setTimer(() => {
      this.#timer = null;
      run();
    }, this.#delay);
    this.#delay = Math.min(this.#delay * 2, 30_000);
  }

  cancel(): void {
    if (this.#timer === null) return;
    this.clearTimer(this.#timer);
    this.#timer = null;
  }

  reset(): void {
    this.cancel();
    this.#delay = 1_000;
  }
}

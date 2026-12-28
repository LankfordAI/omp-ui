import {
  buildManagedRelayPublicOrigin,
  scrubManagedShareLogLine,
  type ManagedShareRelayRoutingMode,
} from "@omp-ui/core/managed-share";
import { ShareRelayClient } from "@omp-ui/relay/client";
import type { ManagedShareProvider, ManagedShareProviderCallbacks } from "./provider";

export interface RelayProviderConfig {
  url: string;
  routingMode: ManagedShareRelayRoutingMode;
  subdomain: string;
  token: string;
  ca?: string | Buffer | Array<string | Buffer>;
}

export class RelayManagedShareProvider implements ManagedShareProvider {
  readonly kind = "relay" as const;
  private readonly cfg: RelayProviderConfig;
  private client: ShareRelayClient | null = null;

  constructor(cfg: RelayProviderConfig) {
    this.cfg = cfg;
  }

  async start(
    guestPort: number,
    callbacks: ManagedShareProviderCallbacks,
  ): Promise<{ publicOrigin: string }> {
    const expectedOrigin = buildManagedRelayPublicOrigin(
      this.cfg.url,
      this.cfg.routingMode,
      this.cfg.subdomain,
    );
    if (!expectedOrigin) {
      throw new Error("Self-hosted relay URL or subdomain is not configured");
    }
    callbacks.onPhase("Connecting to self-hosted relay…");
    const client = new ShareRelayClient({
      relayUrl: this.cfg.url,
      token: this.cfg.token,
      subdomain: this.cfg.routingMode === "subdomain" ? this.cfg.subdomain : undefined,
      guestPort,
      ca: this.cfg.ca,
      onInterrupted: (reason) => {
        callbacks.onInterrupted(
          scrubManagedShareLogLine(reason),
          "Check your network connection and that your relay server is running. omp-ui will reconnect automatically.",
        );
      },
      onReconnected: (publicOrigin) => {
        callbacks.onReconnected(publicOrigin);
      },
    });
    this.client = client;
    try {
      const { publicOrigin } = await client.start();
      if (!publicOrigin.startsWith("https://")) {
        await client.stop();
        throw new Error("Relay returned a non-HTTPS public origin");
      }
      callbacks.onReady(publicOrigin);
      return { publicOrigin };
    } catch (err) {
      this.client = null;
      throw new Error(scrubManagedShareLogLine(err instanceof Error ? err.message : String(err)), {
        cause: err,
      });
    }
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) {
      await client.stop();
    }
  }
}

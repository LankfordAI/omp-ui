import * as fs from "node:fs";
import * as path from "node:path";
import type { KeyCipher } from "@omp-ui/core";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import {
  parseManagedRelaySubdomain,
  parseManagedRelayUrl,
  type ManagedShareProviderKind,
  type ManagedShareRelayConfigView,
  type ManagedShareRelayConfigureInput,
  type ManagedShareRelayRoutingMode,
} from "@omp-ui/core/managed-share";

interface PersistedManagedShareConfig {
  version: 1;
  selectedProvider: ManagedShareProviderKind;
  relay: {
    url: string;
    routingMode: ManagedShareRelayRoutingMode;
    subdomain: string;
    encryptedToken: string | null;
  };
}

const DEFAULT_PERSISTED: PersistedManagedShareConfig = {
  version: 1,
  selectedProvider: "relay",
  relay: {
    url: "",
    routingMode: "single-host",
    subdomain: "",
    encryptedToken: null,
  },
};

/**
 * Persists `managed-share.json` (mode 0600) beside `registry.json` using
 * OS-keyring encryption via `KeyCipher` (ADR-0075). Never writes plaintext
 * tokens to disk; supports an explicit RAM-only session token when no keyring
 * is available.
 */
export class ManagedShareStore {
  private readonly filePath: string;
  private readonly cipher: KeyCipher;
  private data: PersistedManagedShareConfig;
  private sessionOnlyTokenValue: string | null = null;

  constructor(dataDir: string, cipher: KeyCipher) {
    this.filePath = path.join(dataDir, "managed-share.json");
    this.cipher = cipher;
    this.data = this.load();
  }

  private load(): PersistedManagedShareConfig {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedManagedShareConfig>;
      const selectedProvider: ManagedShareProviderKind =
        parsed.selectedProvider === "cloudflared" ? "cloudflared" : "relay";
      const relay = parsed.relay;
      const url = typeof relay?.url === "string" ? relay.url : "";
      const routingMode: ManagedShareRelayRoutingMode =
        relay?.routingMode === "subdomain" ? "subdomain" : "single-host";
      const subdomain = typeof relay?.subdomain === "string" ? relay.subdomain : "";
      const encryptedToken =
        typeof relay?.encryptedToken === "string" && relay.encryptedToken.length > 0
          ? relay.encryptedToken
          : null;
      return {
        version: 1,
        selectedProvider,
        relay: { url, routingMode, subdomain, encryptedToken },
      };
    } catch {
      return {
        ...DEFAULT_PERSISTED,
        relay: { ...DEFAULT_PERSISTED.relay },
      };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    writeTextAtomic(this.filePath, `${JSON.stringify(this.data, null, 2)}\n`, 0o600);
  }

  getSelectedProvider(): ManagedShareProviderKind {
    return this.data.selectedProvider;
  }

  setSelectedProvider(provider: ManagedShareProviderKind): void {
    if (this.data.selectedProvider === provider) return;
    this.data.selectedProvider = provider;
    this.save();
  }

  /** Returns the decrypted relay token (from RAM session-only or OS keyring), or null. */
  readRelayToken(): { token: string | null; readable: boolean } {
    if (this.sessionOnlyTokenValue !== null) {
      return { token: this.sessionOnlyTokenValue, readable: true };
    }
    const blob = this.data.relay.encryptedToken;
    if (!blob) return { token: null, readable: true };
    if (!this.cipher.available) return { token: null, readable: false };
    try {
      const plain = this.cipher.decrypt(Buffer.from(blob, "base64"));
      return { token: plain, readable: true };
    } catch {
      return { token: null, readable: false };
    }
  }

  getRelayConfigView(): ManagedShareRelayConfigView {
    const hasSession = this.sessionOnlyTokenValue !== null;
    const hasPersisted = this.data.relay.encryptedToken !== null;
    const { readable } = this.readRelayToken();
    return {
      url: this.data.relay.url,
      routingMode: this.data.relay.routingMode,
      subdomain: this.data.relay.subdomain,
      hasToken: hasSession || hasPersisted,
      tokenReadable: hasSession || !hasPersisted || readable,
      credentialStoreAvailable: this.cipher.available,
      sessionOnlyToken: hasSession,
    };
  }

  configureRelay(input: ManagedShareRelayConfigureInput): ManagedShareRelayConfigView {
    const parsedUrl = parseManagedRelayUrl(input.url);
    if (parsedUrl === "invalid") {
      throw new Error("Relay URL must be a bare https://<host>[:port] origin (no path, query, or loopback host)");
    }
    const routingMode = input.routingMode;
    const parsedSub = parseManagedRelaySubdomain(input.subdomain);
    if (parsedSub === "invalid") {
      throw new Error("Subdomain must be 1-32 lowercase letters, digits, or hyphens");
    }
    if (routingMode === "subdomain" && !parsedSub) {
      throw new Error("Subdomain is required when routing mode is Subdomain");
    }

    if (input.token !== undefined) {
      const trimmedToken = input.token.trim();
      if (trimmedToken === "") {
        this.sessionOnlyTokenValue = null;
        this.data.relay.encryptedToken = null;
      } else if (input.sessionOnlyToken === true) {
        this.sessionOnlyTokenValue = trimmedToken;
        this.data.relay.encryptedToken = null;
      } else {
        if (!this.cipher.available) {
          throw new Error(
            "OS credential store is unavailable. Enable 'Use for this session only' to keep the relay token in memory for this run.",
          );
        }
        this.sessionOnlyTokenValue = null;
        this.data.relay.encryptedToken = this.cipher.encrypt(trimmedToken).toString("base64");
      }
    }

    this.data.relay.url = parsedUrl ?? "";
    this.data.relay.routingMode = routingMode;
    this.data.relay.subdomain = routingMode === "subdomain" ? (parsedSub ?? "") : "";
    this.save();
    return this.getRelayConfigView();
  }
}

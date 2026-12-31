import * as fs from "node:fs";
import * as path from "node:path";
import type { KeyCipher } from "@omp-ui/core";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import {
  parseManagedCloudflaredHostname,
  parseManagedRelaySubdomain,
  parseManagedRelayUrl,
  type ManagedShareCloudflaredNamedConfigView,
  type ManagedShareCloudflaredNamedConfigureInput,
  type ManagedShareProviderKind,
  type ManagedShareRelayConfigView,
  type ManagedShareRelayConfigureInput,
  type ManagedShareRelayRoutingMode,
} from "@omp-ui/core/managed-share";

interface PersistedCloudflaredNamedConfig {
  hostname: string;
  overwriteDns: boolean;
  accountId: string | null;
  zoneId: string | null;
  zoneHint: string | null;
  tunnelId: string | null;
  tunnelName: string | null;
  routedHostname: string | null;
  encryptedOriginCert: string | null;
  encryptedTunnelCreds: string | null;
}

interface PersistedManagedShareConfig {
  version: 1;
  selectedProvider: ManagedShareProviderKind;
  relay: {
    url: string;
    routingMode: ManagedShareRelayRoutingMode;
    subdomain: string;
    encryptedToken: string | null;
  };
  cloudflaredNamed: PersistedCloudflaredNamedConfig;
}

const DEFAULT_CLOUDFLARED_NAMED: PersistedCloudflaredNamedConfig = {
  hostname: "",
  overwriteDns: false,
  accountId: null,
  zoneId: null,
  zoneHint: null,
  tunnelId: null,
  tunnelName: null,
  routedHostname: null,
  encryptedOriginCert: null,
  encryptedTunnelCreds: null,
};

const DEFAULT_PERSISTED: PersistedManagedShareConfig = {
  version: 1,
  selectedProvider: "relay",
  relay: {
    url: "",
    routingMode: "single-host",
    subdomain: "",
    encryptedToken: null,
  },
  cloudflaredNamed: { ...DEFAULT_CLOUDFLARED_NAMED },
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
  private sessionOnlyOriginCert: string | null = null;
  private sessionOnlyTunnelCreds: string | null = null;
  private sessionOnlyNamedSecrets = false;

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
        parsed.selectedProvider === "cloudflared-named"
          ? "cloudflared-named"
          : parsed.selectedProvider === "cloudflared"
            ? "cloudflared"
            : "relay";
      const relay = parsed.relay;
      const url = typeof relay?.url === "string" ? relay.url : "";
      const routingMode: ManagedShareRelayRoutingMode =
        relay?.routingMode === "subdomain" ? "subdomain" : "single-host";
      const subdomain = typeof relay?.subdomain === "string" ? relay.subdomain : "";
      const encryptedToken =
        typeof relay?.encryptedToken === "string" && relay.encryptedToken.length > 0
          ? relay.encryptedToken
          : null;
      const cf = parsed.cloudflaredNamed;
      const cloudflaredNamed: PersistedCloudflaredNamedConfig = {
        hostname: typeof cf?.hostname === "string" ? cf.hostname : "",
        overwriteDns: cf?.overwriteDns === true,
        accountId: typeof cf?.accountId === "string" && cf.accountId.length > 0 ? cf.accountId : null,
        zoneId: typeof cf?.zoneId === "string" && cf.zoneId.length > 0 ? cf.zoneId : null,
        zoneHint: typeof cf?.zoneHint === "string" && cf.zoneHint.length > 0 ? cf.zoneHint : null,
        tunnelId: typeof cf?.tunnelId === "string" && cf.tunnelId.length > 0 ? cf.tunnelId : null,
        tunnelName: typeof cf?.tunnelName === "string" && cf.tunnelName.length > 0 ? cf.tunnelName : null,
        routedHostname:
          typeof cf?.routedHostname === "string" && cf.routedHostname.length > 0
            ? cf.routedHostname
            : null,
        encryptedOriginCert:
          typeof cf?.encryptedOriginCert === "string" && cf.encryptedOriginCert.length > 0
            ? cf.encryptedOriginCert
            : null,
        encryptedTunnelCreds:
          typeof cf?.encryptedTunnelCreds === "string" && cf.encryptedTunnelCreds.length > 0
            ? cf.encryptedTunnelCreds
            : null,
      };
      return {
        version: 1,
        selectedProvider,
        relay: { url, routingMode, subdomain, encryptedToken },
        cloudflaredNamed,
      };
    } catch {
      return {
        ...DEFAULT_PERSISTED,
        relay: { ...DEFAULT_PERSISTED.relay },
        cloudflaredNamed: { ...DEFAULT_CLOUDFLARED_NAMED },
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

  readCloudflaredOriginCert(): { certPem: string | null; readable: boolean } {
    if (this.sessionOnlyOriginCert !== null) {
      return { certPem: this.sessionOnlyOriginCert, readable: true };
    }
    const blob = this.data.cloudflaredNamed.encryptedOriginCert;
    if (!blob) return { certPem: null, readable: true };
    if (!this.cipher.available) return { certPem: null, readable: false };
    try {
      const plain = this.cipher.decrypt(Buffer.from(blob, "base64"));
      return { certPem: plain, readable: true };
    } catch {
      return { certPem: null, readable: false };
    }
  }

  readCloudflaredTunnelCreds(): { credsJson: string | null; readable: boolean } {
    if (this.sessionOnlyTunnelCreds !== null) {
      return { credsJson: this.sessionOnlyTunnelCreds, readable: true };
    }
    const blob = this.data.cloudflaredNamed.encryptedTunnelCreds;
    if (!blob) return { credsJson: null, readable: true };
    if (!this.cipher.available) return { credsJson: null, readable: false };
    try {
      const plain = this.cipher.decrypt(Buffer.from(blob, "base64"));
      return { credsJson: plain, readable: true };
    } catch {
      return { credsJson: null, readable: false };
    }
  }

  getCloudflaredNamedConfigView(): ManagedShareCloudflaredNamedConfigView {
    const cf = this.data.cloudflaredNamed;
    const hasSessionCert = this.sessionOnlyOriginCert !== null;
    const hasPersistedCert = cf.encryptedOriginCert !== null;
    const certRead = this.readCloudflaredOriginCert();
    const hasOriginCert = hasSessionCert || hasPersistedCert;
    const originCertReadable = hasSessionCert || !hasPersistedCert || certRead.readable;

    const hasSessionCreds = this.sessionOnlyTunnelCreds !== null;
    const hasPersistedCreds = cf.encryptedTunnelCreds !== null;
    const credsRead = this.readCloudflaredTunnelCreds();
    const hasTunnelCredentials = hasSessionCreds || hasPersistedCreds;
    const tunnelCredentialsReadable = hasSessionCreds || !hasPersistedCreds || credsRead.readable;

    return {
      hostname: cf.hostname,
      overwriteDns: cf.overwriteDns,
      signedIn: hasOriginCert && originCertReadable,
      hasOriginCert,
      originCertReadable,
      accountId: cf.accountId,
      zoneId: cf.zoneId,
      zoneHint: cf.zoneHint,
      tunnelId: cf.tunnelId,
      tunnelName: cf.tunnelName,
      hasTunnelCredentials,
      tunnelCredentialsReadable,
      routedHostname: cf.routedHostname,
      credentialStoreAvailable: this.cipher.available,
      sessionOnlySecrets: this.sessionOnlyNamedSecrets || hasSessionCert || hasSessionCreds,
    };
  }

  configureCloudflaredNamed(
    input: ManagedShareCloudflaredNamedConfigureInput,
  ): ManagedShareCloudflaredNamedConfigView {
    const parsed = parseManagedCloudflaredHostname(input.hostname);
    if (parsed === "invalid") {
      throw new Error(
        "Hostname must be a valid custom domain (e.g. share.example.com) — no path, query, non-443 port, IP address, wildcard, or trycloudflare.com/cfargotunnel.com domain.",
      );
    }
    this.data.cloudflaredNamed.hostname = parsed ?? "";
    if (input.overwriteDns !== undefined) {
      this.data.cloudflaredNamed.overwriteDns = input.overwriteDns;
    }
    if (input.sessionOnlySecrets !== undefined) {
      this.sessionOnlyNamedSecrets = input.sessionOnlySecrets;
    } else if (
      this.cipher.available &&
      this.sessionOnlyOriginCert === null &&
      this.sessionOnlyTunnelCreds === null
    ) {
      this.sessionOnlyNamedSecrets = false;
    }
    this.save();
    return this.getCloudflaredNamedConfigView();
  }

  saveCloudflaredOriginCert(
    certPem: string,
    meta: { accountId: string; zoneId: string; zoneHint: string | null },
    sessionOnly = false,
  ): ManagedShareCloudflaredNamedConfigView {
    const useSessionOnly = sessionOnly || (!this.cipher.available && this.sessionOnlyNamedSecrets);
    const cf = this.data.cloudflaredNamed;
    const accountChanged =
      (cf.accountId !== null && cf.accountId !== meta.accountId) ||
      (cf.zoneId !== null && cf.zoneId !== meta.zoneId);

    if (useSessionOnly) {
      this.sessionOnlyOriginCert = certPem;
      this.sessionOnlyNamedSecrets = true;
      cf.encryptedOriginCert = null;
    } else {
      if (!this.cipher.available) {
        throw new Error(
          "OS credential store is unavailable. Enable 'Use credentials for this session only (RAM only)' to keep Cloudflare credentials in memory for this run.",
        );
      }
      this.sessionOnlyOriginCert = null;
      this.sessionOnlyNamedSecrets = false;
      cf.encryptedOriginCert = this.cipher.encrypt(certPem).toString("base64");
    }

    cf.accountId = meta.accountId;
    cf.zoneId = meta.zoneId;
    cf.zoneHint = meta.zoneHint;

    if (accountChanged) {
      this.sessionOnlyTunnelCreds = null;
      cf.tunnelId = null;
      cf.tunnelName = null;
      cf.routedHostname = null;
      cf.encryptedTunnelCreds = null;
    }

    this.save();
    return this.getCloudflaredNamedConfigView();
  }

  saveCloudflaredTunnel(
    info: { tunnelId: string; tunnelName: string; credsJson: string },
    sessionOnly = false,
  ): ManagedShareCloudflaredNamedConfigView {
    const useSessionOnly = sessionOnly || (!this.cipher.available && this.sessionOnlyNamedSecrets);
    const cf = this.data.cloudflaredNamed;
    if (useSessionOnly) {
      this.sessionOnlyTunnelCreds = info.credsJson;
      this.sessionOnlyNamedSecrets = true;
      cf.encryptedTunnelCreds = null;
    } else {
      if (!this.cipher.available) {
        throw new Error(
          "OS credential store is unavailable. Enable 'Use credentials for this session only (RAM only)' to keep Cloudflare tunnel credentials in memory for this run.",
        );
      }
      this.sessionOnlyTunnelCreds = null;
      this.sessionOnlyNamedSecrets = false;
      cf.encryptedTunnelCreds = this.cipher.encrypt(info.credsJson).toString("base64");
    }

    cf.tunnelId = info.tunnelId;
    cf.tunnelName = info.tunnelName;
    cf.routedHostname = null;
    this.save();
    return this.getCloudflaredNamedConfigView();
  }

  markCloudflaredHostnameRouted(hostname: string): ManagedShareCloudflaredNamedConfigView {
    this.data.cloudflaredNamed.routedHostname = hostname;
    this.save();
    return this.getCloudflaredNamedConfigView();
  }

  clearCloudflaredTunnel(): ManagedShareCloudflaredNamedConfigView {
    this.sessionOnlyTunnelCreds = null;
    const cf = this.data.cloudflaredNamed;
    cf.tunnelId = null;
    cf.tunnelName = null;
    cf.routedHostname = null;
    cf.encryptedTunnelCreds = null;
    this.save();
    return this.getCloudflaredNamedConfigView();
  }

  clearCloudflaredAccount(): ManagedShareCloudflaredNamedConfigView {
    this.sessionOnlyOriginCert = null;
    this.sessionOnlyTunnelCreds = null;
    this.sessionOnlyNamedSecrets = false;
    const cf = this.data.cloudflaredNamed;
    cf.accountId = null;
    cf.zoneId = null;
    cf.zoneHint = null;
    cf.tunnelId = null;
    cf.tunnelName = null;
    cf.routedHostname = null;
    cf.encryptedOriginCert = null;
    cf.encryptedTunnelCreds = null;
    this.save();
    return this.getCloudflaredNamedConfigView();
  }
}

export type ManagedShareProviderKind = "relay" | "cloudflared" | "cloudflared-named";

export type ManagedShareStatus =
  | "stopped"
  | "connecting"
  | "reachable"
  | "interrupted";

export type ManagedShareRelayRoutingMode = "single-host" | "subdomain";

export type ManagedShareProbeStepStatus = "pending" | "ok" | "failed";

export interface ManagedShareVerification {
  guestPage: ManagedShareProbeStepStatus;
  redeemPath: ManagedShareProbeStepStatus;
  liveSocket: ManagedShareProbeStepStatus;
}

export interface ManagedShareRelayConfigView {
  /** Normalized bare https:// origin (single-host) or base https:// origin (subdomain). Empty when unset. */
  url: string;
  routingMode: ManagedShareRelayRoutingMode;
  /** Required only when routingMode === "subdomain"; strictly ^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$. */
  subdomain: string;
  hasToken: boolean;
  /** False when persisted blob failed decryption (prompts re-entry, ADR-0075). */
  tokenReadable: boolean;
  /** True when OS credential store is available for encrypted persistence. */
  credentialStoreAvailable: boolean;
  /** True when the current token is held in memory only for this app run. */
  sessionOnlyToken?: boolean;
}

export interface ManagedShareCloudflaredView {
  installed: boolean;
  source: "env" | "system" | "managed" | null;
  version: string | null;
  binaryPath: string | null;
  downloadProgress: { receivedBytes: number; totalBytes: number | null } | null;
}

export interface ManagedShareCloudflaredNamedConfigView {
  /** Normalized lowercase FQDN (e.g. "share.example.com"); empty string when unset. */
  hostname: string;
  /** When true, passes --overwrite-dns to `cloudflared tunnel route dns`. Default false. */
  overwriteDns: boolean;
  /** True when an origin cert is available (OS keyring or RAM session-only) and readable. */
  signedIn: boolean;
  hasOriginCert: boolean;
  /** False when persisted origin cert blob failed KeyCipher decryption (ADR-0075). */
  originCertReadable: boolean;
  /** Non-secret Cloudflare account ID parsed from ARGO TUNNEL TOKEN, or null. */
  accountId: string | null;
  /** Non-secret Cloudflare zone ID parsed from ARGO TUNNEL TOKEN, or null. */
  zoneId: string | null;
  /** Optional domain extracted from legacy X.509 SAN when present in cert.pem, else null. */
  zoneHint: string | null;
  /** Provisioned tunnel UUID, or null until first tunnel creation. */
  tunnelId: string | null;
  tunnelName: string | null;
  hasTunnelCredentials: boolean;
  /** False when persisted tunnel credentials blob failed KeyCipher decryption. */
  tunnelCredentialsReadable: boolean;
  /** Last hostname successfully routed to tunnelId; skips route dns when equal to hostname. */
  routedHostname: string | null;
  credentialStoreAvailable: boolean;
  sessionOnlySecrets: boolean;
}

export type ManagedShareCloudflaredLoginStatus = "idle" | "downloading" | "awaiting-browser";

export interface ManagedShareCloudflaredLoginState {
  status: ManagedShareCloudflaredLoginStatus;
  /** Strictly validated dash.cloudflare.com/argotunnel URL while awaiting browser sign-in. */
  loginUrl: string | null;
  startedAtMs: number | null;
  error: string | null;
}

export type ManagedShareTunnelStatus =
  | "starting"
  | "registering"
  | "registered"
  /** The URL printed, but cloudflared never logged a registered connection. */
  | "unconfirmed";

export type ManagedShareDnsAnswer = "unpublished" | "unreachable" | "published";

export interface ManagedShareDnsWait {
  /** "system" when Cloudflare's nameservers cannot be queried from this network. */
  source: "authoritative" | "system";
  startedAtMs: number;
  deadlineMs: number;
  checks: number;
  lastCheckedAtMs: number | null;
  lastAnswer: ManagedShareDnsAnswer | null;
}

export interface ManagedShareCloudflaredStartup {
  tunnel: ManagedShareTunnelStatus;
  /** Cloudflare edge code from the log, such as "iad15". */
  edgeLocation: string | null;
  dns: ManagedShareDnsWait | null;
}

export interface ManagedShareState {
  status: ManagedShareStatus;
  selectedProvider: ManagedShareProviderKind;
  activeProvider: ManagedShareProviderKind | null;
  /** Verified https:// origin while reachable (or last origin while interrupted); null when stopped. */
  publicOrigin: string | null;
  /** Number of live guest sockets currently connected through the managed ingress. */
  connectedGuests: number;
  verification: ManagedShareVerification | null;
  /** Quick Tunnel startup progress; null for relay and outside "connecting". */
  cloudflaredStartup: ManagedShareCloudflaredStartup | null;
  phaseDetail: string | null;
  error: string | null;
  recoveryHint: string | null;
  startedAtMs: number | null;
  lastVerifiedAtMs: number | null;
  relayConfig: ManagedShareRelayConfigView;
  cloudflared: ManagedShareCloudflaredView;
  cloudflaredNamedConfig: ManagedShareCloudflaredNamedConfigView;
  cloudflaredLogin: ManagedShareCloudflaredLoginState;
}

export interface ManagedShareRelayConfigureInput {
  url: string;
  routingMode: ManagedShareRelayRoutingMode;
  subdomain?: string;
  /** Omit to keep existing saved token; empty string clears saved token; non-empty replaces it. */
  token?: string;
  /** When OS keyring is unavailable, allows keeping token in RAM for this app run only. */
  sessionOnlyToken?: boolean;
}

export interface ManagedShareStartInput {
  provider: ManagedShareProviderKind;
  /** Must be true — enforces explicit owner acknowledgment of the disclosure dialog. */
  disclosureAccepted: true;
  /** Required only when activating cloudflared and binary is not yet installed. */
  allowBinaryDownload?: boolean;
}

export interface ManagedShareCloudflaredNamedConfigureInput {
  hostname: string;
  overwriteDns?: boolean;
  sessionOnlySecrets?: boolean;
}

export interface ManagedShareCloudflaredLoginInput {
  allowBinaryDownload?: boolean;
  sessionOnlySecrets?: boolean;
}

export interface ManagedShareCloudflaredDisconnectInput {
  /** "tunnel" clears/deletes the provisioned tunnel but stays signed in; "account" clears both. */
  scope: "tunnel" | "account";
}

export interface ManagedShareDisclosure {
  title: string;
  confirmLabel: string;
  operator: string;
  trustBoundary: string;
  dataExposure: string;
  cost: string;
  lifetime: string;
  binaryDownloadNote: string | null;
}

export const INITIAL_MANAGED_SHARE_STATE: ManagedShareState = {
  status: "stopped",
  selectedProvider: "relay",
  activeProvider: null,
  publicOrigin: null,
  connectedGuests: 0,
  verification: null,
  cloudflaredStartup: null,
  phaseDetail: null,
  error: null,
  recoveryHint: null,
  startedAtMs: null,
  lastVerifiedAtMs: null,
  relayConfig: {
    url: "",
    routingMode: "single-host",
    subdomain: "",
    hasToken: false,
    tokenReadable: true,
    credentialStoreAvailable: true,
    sessionOnlyToken: false,
  },
  cloudflared: {
    installed: false,
    source: null,
    version: null,
    binaryPath: null,
    downloadProgress: null,
  },
  cloudflaredNamedConfig: {
    hostname: "",
    overwriteDns: false,
    signedIn: false,
    hasOriginCert: false,
    originCertReadable: true,
    accountId: null,
    zoneId: null,
    zoneHint: null,
    tunnelId: null,
    tunnelName: null,
    hasTunnelCredentials: false,
    tunnelCredentialsReadable: true,
    routedHostname: null,
    credentialStoreAvailable: true,
    sessionOnlySecrets: false,
  },
  cloudflaredLogin: {
    status: "idle",
    loginUrl: null,
    startedAtMs: null,
    error: null,
  },
};

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const CLOUDFLARED_QUICK_TUNNEL_RE = /https:\/\/[a-z0-9][a-z0-9-]{0,62}\.trycloudflare\.com(?=$|[^a-zA-Z0-9.-])/;
const CLOUDFLARED_LOGIN_URL_RE = /https:\/\/dash(?:\.fed)?\.cloudflare\.com\/argotunnel\?[^\s"'<>)]+/;
const CLOUDFLARED_LOGIN_HOSTS = new Set(["dash.cloudflare.com", "dash.fed.cloudflare.com"]);

function isLoopbackOrLinkLocalHost(hostname: string): boolean {
  const isIpv6Literal = hostname.startsWith("[") && hostname.endsWith("]");
  const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  if (isIpv6Literal || bare.includes(":")) {
    if (bare === "::1" || bare === "0:0:0:0:0:0:0:1" || bare === "::") return true;
    if (bare.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(bare)) return true;
    return false;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(bare)) return true;
  if (bare === "0.0.0.0") return true;
  return false;
}

/**
 * Validates and normalizes a bare `https://<host>[:port]` relay URL.
 * Returns `null` when empty, `"invalid"` when malformed, non-HTTPS, has
 * userinfo/path/query/hash, or points at a loopback/link-local host.
 */
export function parseManagedRelayUrl(raw: unknown): string | null | "invalid" {
  if (typeof raw !== "string") return "invalid";
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "invalid";
  }
  if (parsed.protocol !== "https:") return "invalid";
  if (parsed.username !== "" || parsed.password !== "") return "invalid";
  if (parsed.search !== "" || parsed.hash !== "") return "invalid";
  if (parsed.pathname !== "/" && parsed.pathname !== "") return "invalid";
  if (!parsed.hostname || isLoopbackOrLinkLocalHost(parsed.hostname)) return "invalid";
  return parsed.origin;
}

/**
 * Validates and normalizes a subdomain slug for wildcard relay mode.
 * Returns `null` when empty, `"invalid"` when invalid.
 */
export function parseManagedRelaySubdomain(raw: unknown): string | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return "invalid";
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") return null;
  if (!SUBDOMAIN_RE.test(trimmed)) return "invalid";
  return trimmed;
}

/**
 * Builds the expected public origin for a configured self-hosted relay.
 */
export function buildManagedRelayPublicOrigin(
  url: string,
  routingMode: ManagedShareRelayRoutingMode,
  subdomain: string,
): string | null {
  const normalizedUrl = parseManagedRelayUrl(url);
  if (!normalizedUrl || normalizedUrl === "invalid") return null;
  if (routingMode === "single-host") return normalizedUrl;
  const normalizedSub = parseManagedRelaySubdomain(subdomain);
  if (!normalizedSub || normalizedSub === "invalid") return null;
  const parsed = new URL(normalizedUrl);
  const portPart = parsed.port ? `:${parsed.port}` : "";
  return `https://${normalizedSub}.${parsed.hostname}${portPart}`;
}

/**
 * Extracts a strict `https://<label>.trycloudflare.com` quick-tunnel origin from
 * a cloudflared log line. Rejects non-HTTPS or non-trycloudflare.com URLs.
 */
export function parseCloudflaredQuickTunnelUrl(line: string): string | null {
  const match = CLOUDFLARED_QUICK_TUNNEL_RE.exec(line);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname.endsWith(".trycloudflare.com")) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes a custom FQDN for Cloudflare Named Tunnels.
 * Accepts bare FQDN or `https://<host>[/]`. Returns `null` when empty,
 * `"invalid"` when malformed, non-HTTPS, has userinfo/path/query/hash/non-443 port,
 * is an IP/loopback/link-local/wildcard/single-label host, or uses a reserved
 * Cloudflare tunnel domain (`trycloudflare.com` / `cfargotunnel.com`).
 */
export function parseManagedCloudflaredHostname(raw: unknown): string | null | "invalid" {
  if (typeof raw !== "string") return "invalid";
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  let candidate = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return "invalid";
    }
    if (parsed.protocol !== "https:") return "invalid";
    if (parsed.username !== "" || parsed.password !== "") return "invalid";
    if (parsed.search !== "" || parsed.hash !== "") return "invalid";
    if (parsed.pathname !== "/" && parsed.pathname !== "") return "invalid";
    if (parsed.port !== "" && parsed.port !== "443") return "invalid";
    candidate = parsed.hostname;
  } else {
    if (/[/?#@:\s*\\]/.test(trimmed)) return "invalid";
  }

  const host = candidate.toLowerCase().replace(/\.$/, "");
  if (host.length === 0 || host.length > 253) return "invalid";
  if (isLoopbackOrLinkLocalHost(host)) return "invalid";
  if (IPV4_LITERAL_RE.test(host) || host.includes(":")) return "invalid";
  if (
    host === "trycloudflare.com" ||
    host.endsWith(".trycloudflare.com") ||
    host === "cfargotunnel.com" ||
    host.endsWith(".cfargotunnel.com")
  ) {
    return "invalid";
  }

  const labels = host.split(".");
  if (labels.length < 2) return "invalid";
  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) return "invalid";
  }
  return host;
}

/**
 * Builds the `https://<hostname>` public origin for a Cloudflare Named Tunnel.
 */
export function buildCloudflaredNamedPublicOrigin(hostname: string): string | null {
  const parsed = parseManagedCloudflaredHostname(hostname);
  if (!parsed || parsed === "invalid") return null;
  return `https://${parsed}`;
}

/**
 * Extracts a strictly validated `https://dash[.fed].cloudflare.com/argotunnel?...`
 * login URL from a `cloudflared tunnel login` output line.
 */
export function parseCloudflaredLoginUrl(line: string): string | null {
  const match = CLOUDFLARED_LOGIN_URL_RE.exec(line);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== "https:") return null;
    if (!CLOUDFLARED_LOGIN_HOSTS.has(parsed.hostname)) return null;
    if (parsed.pathname !== "/argotunnel") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Redacts invite secrets, guest/member/relay tokens, Authorization/Cookie headers,
 * and URL query/fragment strings before any log or error string leaves the process.
 */
export function scrubManagedShareLogLine(line: string): string {
  return line
    .replace(
      /-----BEGIN (?:ARGO TUNNEL TOKEN|PRIVATE KEY)-----[\s\S]*?-----END (?:ARGO TUNNEL TOKEN|PRIVATE KEY)-----/g,
      "[redacted-pem]",
    )
    .replace(/("(?:TunnelSecret|apiToken)"\s*:\s*")[^"]*(")/gi, "$1[redacted]$2")
    .replace(/(TUNNEL_CRED_CONTENTS=)[^\s]+/g, "$1[redacted]")
    .replace(/ompui_(?:shr|gst|mbr|rly)_[A-Za-z0-9_-]+/g, "ompui_[redacted]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n;]+/gi, "$1[redacted]")
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s"'>)]*/gi, "$1");
}

/**
 * Pure structured disclosure copy shown before enabling either managed HTTPS provider.
 */
export function managedShareDisclosure(
  provider: ManagedShareProviderKind,
  targetOrigin: string,
  needsCloudflaredDownload: boolean,
): ManagedShareDisclosure {
  if (provider === "relay") {
    const hostLabel = targetOrigin || "your configured relay server";
    return {
      title: "Enable public HTTPS via self-hosted relay",
      confirmLabel: "Enable public HTTPS",
      operator: `Operated by you or your team at ${hostLabel}. omp-ui does not host or proxy this traffic through LankfordAI servers.`,
      trustBoundary:
        "TLS terminates at your relay edge, which forwards only allowlisted Native Multiplayer guest routes to an isolated local guest-only ingress. Owner sign-in, MCP, webhooks, and Fleet pairing are never exposed.",
      dataExposure:
        "Only guest-scoped Multiplayer pages, share redemptions, and guest session traffic traverse the relay while public HTTPS is active. Your relay operator can observe guest traffic metadata and payloads if TLS terminates there.",
      cost: "Hosted on your own infrastructure; no omp-ui service fee.",
      lifetime:
        "Active until you click Stop public access, disable Multiplayer, or quit omp-ui. Stopping immediately disconnects managed guests.",
      binaryDownloadNote: null,
    };
  }
  if (provider === "cloudflared-named") {
    const hostLabel = targetOrigin || "your configured Cloudflare domain";
    return {
      title: "Enable public HTTPS via Cloudflare Named Tunnel",
      confirmLabel: needsCloudflaredDownload
        ? "Download cloudflared & enable public HTTPS"
        : "Enable public HTTPS",
      operator: `Operated by Cloudflare on your domain (${hostLabel}) using your Cloudflare account. Not affiliated with or hosted by LankfordAI.`,
      trustBoundary:
        "Cloudflare terminates public TLS on your domain and tunnels requests to an isolated local guest-only ingress. Owner sign-in, MCP, webhooks, and Fleet pairing are never exposed.",
      dataExposure:
        "Guest-scoped Multiplayer pages, share redemptions, and guest session traffic pass through Cloudflare's edge while the tunnel is running.",
      cost: "Included with Cloudflare's Free plan using your own Cloudflare-managed domain; no omp-ui service fee.",
      lifetime:
        "Stable hostname: your custom domain stays the same across restarts. Active only until you click Stop public access, disable Multiplayer, or quit omp-ui.",
      binaryDownloadNote: needsCloudflaredDownload
        ? "cloudflared was not found on PATH. Confirming will download a pinned, SHA-256-verified official cloudflared release into omp-ui's app data directory."
        : null,
    };
  }
  return {
    title: "Enable public HTTPS via Cloudflare Quick Tunnel",
    confirmLabel: needsCloudflaredDownload
      ? "Download cloudflared & enable public HTTPS"
      : "Enable public HTTPS",
    operator:
      "Operated by Cloudflare via trycloudflare.com Quick Tunnels (zero-VPS ephemeral fallback). Not affiliated with or hosted by LankfordAI.",
    trustBoundary:
      "Cloudflare terminates public TLS and tunnels requests to an isolated local guest-only ingress. Owner sign-in, MCP, webhooks, and Fleet pairing are never exposed.",
    dataExposure:
      "Guest-scoped Multiplayer pages, share redemptions, and guest session traffic pass through Cloudflare's edge while the tunnel is running.",
    cost: "Free, unauthenticated Cloudflare Quick Tunnel subject to Cloudflare's rate limits and availability.",
    lifetime:
      "Ephemeral: the trycloudflare.com hostname is temporary and changes if restarted. Active only until you click Stop public access, disable Multiplayer, or quit omp-ui.",
    binaryDownloadNote: needsCloudflaredDownload
      ? "cloudflared was not found on PATH. Confirming will download a pinned, SHA-256-verified official cloudflared release into omp-ui's app data directory."
      : null,
  };
}

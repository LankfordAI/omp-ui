import { execFile } from "node:child_process";
import * as dgram from "node:dgram";
import * as http from "node:http";
import * as https from "node:https";
import * as os from "node:os";
import type { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import {
  discoveredPeersFromMdnsPacket,
  encodeMdnsAnnouncement,
  encodeMdnsQuery,
  MDNS_MULTICAST_ADDR,
  MDNS_PORT,
  MDNS_SERVICE_TYPE,
  parseHealthzDiscoveryPayload,
  parseNetbirdStatusJson,
  parseTailscaleStatusJson,
  tailscaleServeCommand,
  type DiscoveredPeer,
  type HealthzDiscoveryPayload,
  type TailscaleServeInfo,
} from "@omp-ui/core/fleet-discovery";
import { computeSpkiFingerprint } from "@omp-ui/server";

const execFileAsync = promisify(execFile);

const MDNS_ANNOUNCE_INTERVAL_MS = 60_000;
const DEFAULT_MDNS_TIMEOUT_MS = 800;
const DEFAULT_PROBE_TIMEOUT_MS = 1200;
const DEFAULT_DISCOVERY_PORT = 4677;
const CLI_TIMEOUT_MS = 2000;
const MAX_OVERLAY_PEERS = 16;
const PROBE_CONCURRENCY = 6;

const DNS_TYPE_PTR = 12;
const DNS_TYPE_ANY = 255;

export interface MdnsAdvertiseOptions {
  instanceId: string;
  label: string;
  port: number;
  tls: boolean;
  tlsFingerprint: string | null;
  lite?: boolean;
}

/** First non-internal IPv4 address on this host, or null if none is configured. */
function primaryLanIpv4(): string | null {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === "IPv4" && !addr.internal && addr.address) {
        return addr.address;
      }
    }
  }
  return null;
}

/**
 * Minimal DNS question scanner for incoming mDNS packets: returns true when the
 * packet is a query (`QR=0`) asking for `_omp-ui._tcp.local` PTR (or ANY).
 * Never throws on malformed LAN packets.
 */
function isServicePtrQuery(packet: Buffer): boolean {
  if (packet.length < 12) return false;
  const flags = packet.readUInt16BE(2);
  if ((flags & 0x8000) !== 0) return false; // response, not a query
  const qdCount = packet.readUInt16BE(4);
  if (qdCount === 0) return false;

  let offset = 12;
  for (let i = 0; i < qdCount; i += 1) {
    const labels: string[] = [];
    let hops = 0;
    let nextOffset = -1;
    let cursor = offset;
    let valid = false;

    while (cursor < packet.length) {
      const len = packet[cursor]!;
      if (len === 0) {
        if (nextOffset === -1) nextOffset = cursor + 1;
        valid = true;
        break;
      }
      if ((len & 0xc0) === 0xc0) {
        if (cursor + 1 >= packet.length) return false;
        const ptr = ((len & 0x3f) << 8) | packet[cursor + 1]!;
        if (ptr >= packet.length) return false;
        if (nextOffset === -1) nextOffset = cursor + 2;
        hops += 1;
        if (hops > 16) return false;
        cursor = ptr;
        continue;
      }
      if ((len & 0xc0) !== 0) return false;
      cursor += 1;
      if (cursor + len > packet.length) return false;
      labels.push(packet.subarray(cursor, cursor + len).toString("utf8"));
      cursor += len;
    }

    if (!valid || nextOffset + 4 > packet.length) return false;
    const qtype = packet.readUInt16BE(nextOffset);
    offset = nextOffset + 4;

    if (
      (qtype === DNS_TYPE_PTR || qtype === DNS_TYPE_ANY) &&
      labels.join(".").toLowerCase() === MDNS_SERVICE_TYPE
    ) {
      return true;
    }
  }
  return false;
}

function buildAnnouncementPacket(opts: MdnsAdvertiseOptions): Buffer | null {
  const ipv4 = primaryLanIpv4();
  if (ipv4 === null) return null;
  const hostName = os.hostname() || "omp-ui";
  const fpValue = opts.tlsFingerprint ? opts.tlsFingerprint.slice(0, 19) : "";
  const raw = encodeMdnsAnnouncement({
    instanceName: opts.label || hostName,
    hostName,
    ipv4,
    port: opts.port,
    txt: {
      v: "1",
      id: opts.instanceId.slice(0, 8),
      name: opts.label || hostName,
      proto: opts.tls ? "https" : "http",
      fp: fpValue,
      lite: opts.lite ? "1" : "0",
    },
  });
  return Buffer.from(raw);
}

/**
 * Best-effort mDNS responder/announcer for `_omp-ui._tcp.local`.
 * Any bind/multicast failure (busy port 5353, restricted container, firewall)
 * logs once at debug level and degrades silently to a no-op so server startup
 * is never blocked.
 */
export class MdnsAdvertiser {
  #socket: dgram.Socket | null = null;
  #timer: NodeJS.Timeout | null = null;
  #opts: MdnsAdvertiseOptions | null = null;

  start(opts: MdnsAdvertiseOptions): void {
    this.stop();
    this.#opts = opts;

    let socket: dgram.Socket;
    try {
      socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch (err) {
      console.debug(
        `[fleet-discovery] mDNS advertiser disabled: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    this.#socket = socket;

    const failQuietly = (err: unknown): void => {
      if (this.#socket !== socket) return;
      console.debug(
        `[fleet-discovery] mDNS advertiser disabled: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.stop();
    };

    socket.on("error", failQuietly);
    socket.on("message", (msg) => {
      if (this.#socket !== socket || this.#opts === null) return;
      if (isServicePtrQuery(msg)) this.#announce();
    });
    socket.on("listening", () => {
      if (this.#socket !== socket) return;
      try {
        socket.setMulticastTTL(255);
        socket.addMembership(MDNS_MULTICAST_ADDR);
      } catch (err) {
        failQuietly(err);
        return;
      }
      this.#announce();
      this.#timer = setInterval(() => this.#announce(), MDNS_ANNOUNCE_INTERVAL_MS);
      this.#timer.unref();
    });

    try {
      socket.bind(MDNS_PORT);
    } catch (err) {
      failQuietly(err);
    }
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#opts = null;
    if (socket !== null) {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }

  #announce(): void {
    const socket = this.#socket;
    const opts = this.#opts;
    if (socket === null || opts === null) return;
    let packet: Buffer | null;
    try {
      packet = buildAnnouncementPacket(opts);
    } catch {
      return;
    }
    if (packet === null) return;
    socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDR, () => {
      // Transient send failures are ignored on multicast LAN announcements.
    });
  }
}

async function queryMdnsPeers(
  localInstanceIdPrefix: string,
  timeoutMs: number,
): Promise<DiscoveredPeer[]> {
  const { promise, resolve } = Promise.withResolvers<DiscoveredPeer[]>();
  let socket: dgram.Socket;
  try {
    socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  } catch {
    resolve([]);
    return promise;
  }

  const found: DiscoveredPeer[] = [];
  let settled = false;
  let timer: NodeJS.Timeout | null = null;

  const finish = (): void => {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      socket.close();
    } catch {
      // Ignore close races.
    }
    resolve(found);
  };

  socket.on("error", finish);
  socket.on("message", (msg) => {
    const peers = discoveredPeersFromMdnsPacket(msg, localInstanceIdPrefix);
    if (peers.length > 0) found.push(...peers);
  });
  socket.on("listening", () => {
    try {
      socket.addMembership(MDNS_MULTICAST_ADDR);
    } catch {
      // Best effort: continue even if multicast join fails on a restricted interface.
    }
    try {
      const query = Buffer.from(encodeMdnsQuery());
      socket.send(query, MDNS_PORT, MDNS_MULTICAST_ADDR, (err) => {
        if (err) finish();
      });
    } catch {
      finish();
      return;
    }
    timer = setTimeout(finish, timeoutMs);
    timer.unref();
  });

  try {
    socket.bind(MDNS_PORT);
  } catch {
    finish();
  }
  return promise;
}

async function execCliStdout(cmd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      env: withoutAgentEnv(),
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

interface ProbeResult {
  proto: "http" | "https";
  payload: HealthzDiscoveryPayload;
  tlsFingerprint: string | null;
}

function probeSingleScheme(
  proto: "http" | "https",
  host: string,
  port: number,
  timeoutMs: number,
): Promise<ProbeResult | null> {
  const { promise, resolve } = Promise.withResolvers<ProbeResult | null>();
  let settled = false;
  const done = (result: ProbeResult | null): void => {
    if (settled) return;
    settled = true;
    resolve(result);
  };

  const req =
    proto === "https"
      ? https.request({
          hostname: host,
          port,
          path: "/healthz?discover=1",
          method: "GET",
          rejectUnauthorized: false,
          timeout: timeoutMs,
          headers: { "x-omp-discover": "1", connection: "close" },
        })
      : http.request({
          hostname: host,
          port,
          path: "/healthz?discover=1",
          method: "GET",
          timeout: timeoutMs,
          headers: { "x-omp-discover": "1", connection: "close" },
        });

  req.on("timeout", () => {
    req.destroy();
    done(null);
  });
  req.on("error", () => done(null));
  req.on("response", (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      done(null);
      return;
    }

    let peerFp: string | null = null;
    if (proto === "https") {
      const tlsSocket = res.socket as TLSSocket | null;
      const peerCert = tlsSocket?.getPeerCertificate?.(false);
      const raw = peerCert?.raw;
      if (Buffer.isBuffer(raw) && raw.length > 0) {
        try {
          peerFp = computeSpkiFingerprint(raw);
        } catch {
          peerFp = null;
        }
      }
    }

    const chunks: Buffer[] = [];
    let bytes = 0;
    const MAX_BYTES = 16 * 1024;
    res.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        res.destroy();
        done(null);
        return;
      }
      chunks.push(chunk);
    });
    res.on("error", () => done(null));
    res.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const payload = parseHealthzDiscoveryPayload(parsed);
        if (payload === null) {
          done(null);
          return;
        }
        const tlsFingerprint = peerFp ?? payload.tlsFingerprint ?? null;
        done({ proto, payload, tlsFingerprint });
      } catch {
        done(null);
      }
    });
  });

  req.end();
  return promise;
}

async function probeHostDiscovery(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<ProbeResult | null> {
  const httpsRes = await probeSingleScheme("https", host, port, timeoutMs);
  if (httpsRes !== null) return httpsRes;
  return probeSingleScheme("http", host, port, timeoutMs);
}

interface OverlayCandidate {
  source: "tailscale" | "netbird";
  name: string;
  host: string;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return results;
}

async function discoverOverlayPeers(
  localInstanceIdPrefix: string,
  probeTimeoutMs: number,
): Promise<DiscoveredPeer[]> {
  const [tsRaw, nbRaw] = await Promise.all([
    execCliStdout("tailscale", ["status", "--json"]),
    execCliStdout("netbird", ["status", "--json"]),
  ]);

  const candidates: OverlayCandidate[] = [];
  const seenHosts = new Set<string>();

  if (tsRaw !== null) {
    const parsed = parseTailscaleStatusJson(tsRaw);
    for (const peer of parsed.peers) {
      if (!peer.online) continue;
      if (seenHosts.has(peer.ip)) continue;
      seenHosts.add(peer.ip);
      candidates.push({ source: "tailscale", name: peer.name, host: peer.ip });
      if (candidates.length >= MAX_OVERLAY_PEERS) break;
    }
  }

  if (nbRaw !== null && candidates.length < MAX_OVERLAY_PEERS) {
    const nbPeers = parseNetbirdStatusJson(nbRaw);
    for (const peer of nbPeers) {
      if (!peer.online) continue;
      if (seenHosts.has(peer.ip)) continue;
      seenHosts.add(peer.ip);
      candidates.push({ source: "netbird", name: peer.name, host: peer.ip });
      if (candidates.length >= MAX_OVERLAY_PEERS) break;
    }
  }

  if (candidates.length === 0) return [];

  const probed = await mapWithConcurrency(candidates, PROBE_CONCURRENCY, async (candidate) => {
    const res = await probeHostDiscovery(candidate.host, DEFAULT_DISCOVERY_PORT, probeTimeoutMs);
    if (res === null) return null;
    if (
      localInstanceIdPrefix !== "" &&
      res.payload.instanceIdPrefix === localInstanceIdPrefix
    ) {
      return null;
    }
    const tlsFingerprint = res.tlsFingerprint;
    const tlsFingerprintPrefix =
      tlsFingerprint !== null && tlsFingerprint.startsWith("sha256:")
        ? tlsFingerprint.slice("sha256:".length, "sha256:".length + 12)
        : null;
    const peer: DiscoveredPeer = {
      id: `${candidate.source}:${candidate.host}:${DEFAULT_DISCOVERY_PORT}`,
      source: candidate.source,
      name: candidate.name,
      url: `${res.proto}://${candidate.host}:${DEFAULT_DISCOVERY_PORT}`,
      proto: res.proto,
      instanceIdPrefix: res.payload.instanceIdPrefix,
      tlsFingerprint,
      tlsFingerprintPrefix,
      lite: false,
      version: res.payload.version,
    };
    return peer;
  });

  return probed.filter((p): p is DiscoveredPeer => p !== null);
}

/**
 * Discovers nearby omp-ui instances over LAN (mDNS) and Tailscale/NetBird
 * overlays in parallel. Excludes this host and deduplicates by URL or
 * `instanceIdPrefix`.
 */
export async function discoverFleetPeers(opts: {
  localInstanceId: string;
  mdnsTimeoutMs?: number;
  probeTimeoutMs?: number;
}): Promise<DiscoveredPeer[]> {
  const localPrefix = opts.localInstanceId.slice(0, 8);
  const mdnsTimeoutMs = opts.mdnsTimeoutMs ?? DEFAULT_MDNS_TIMEOUT_MS;
  const probeTimeoutMs = opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const [mdnsPeers, overlayPeers] = await Promise.all([
    queryMdnsPeers(localPrefix, mdnsTimeoutMs),
    discoverOverlayPeers(localPrefix, probeTimeoutMs),
  ]);

  const merged: DiscoveredPeer[] = [];
  const seenUrls = new Set<string>();
  const seenPrefixes = new Map<string, number>();

  for (const peer of [...overlayPeers, ...mdnsPeers]) {
    if (localPrefix !== "" && peer.instanceIdPrefix === localPrefix) continue;
    if (seenUrls.has(peer.url)) continue;

    if (peer.instanceIdPrefix !== null) {
      const existingIdx = seenPrefixes.get(peer.instanceIdPrefix);
      if (existingIdx !== undefined) {
        const existing = merged[existingIdx]!;
        if (existing.tlsFingerprint === null && peer.tlsFingerprint !== null) {
          merged[existingIdx] = peer;
          seenUrls.add(peer.url);
        }
        continue;
      }
      seenPrefixes.set(peer.instanceIdPrefix, merged.length);
    }

    seenUrls.add(peer.url);
    merged.push(peer);
  }

  return merged;
}

/**
 * Checks local Tailscale CLI status and returns the host's Tailscale DNS name
 * plus a copyable `tailscale serve` command, or `null` if Tailscale is absent
 * or has no DNS name.
 */
export async function detectTailscaleServeInfo(
  port: number,
  tls: boolean,
): Promise<TailscaleServeInfo | null> {
  const raw = await execCliStdout("tailscale", ["status", "--json"]);
  if (raw === null) return null;
  const { selfDnsName } = parseTailscaleStatusJson(raw);
  if (selfDnsName === null) return null;
  return {
    dnsName: selfDnsName,
    serveCommand: tailscaleServeCommand(port, tls),
  };
}

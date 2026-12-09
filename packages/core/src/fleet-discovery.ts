/**
 * Fleet LAN & overlay discovery: pure protocol and parsing layer.
 *
 * Zero `node:` imports — safe for browser/renderer imports via
 * `@omp-ui/core/fleet-discovery`. UDP socket I/O and CLI execution live in
 * host/server packages.
 */

import { CONTROL_CHARS } from "./fleet";

export const MDNS_SERVICE_TYPE = "_omp-ui._tcp.local";
export const MDNS_MULTICAST_ADDR = "224.0.0.251";
export const MDNS_PORT = 5353;

export interface DiscoveredPeer {
  id: string;
  source: "mdns" | "tailscale" | "netbird";
  name: string;
  url: string;
  proto: "http" | "https";
  instanceIdPrefix: string | null;
  tlsFingerprint: string | null;
  tlsFingerprintPrefix: string | null;
  lite: boolean;
  version: string | null;
}

export interface TailscaleServeInfo {
  dnsName: string;
  serveCommand: string;
}

export interface HealthzDiscoveryPayload {
  app: "omp-ui";
  version: string;
  tls: boolean;
  instanceIdPrefix: string;
  tlsFingerprint?: string | null;
}

export interface MdnsAnnouncementParams {
  instanceName: string;
  hostName: string;
  ipv4: string;
  port: number;
  txt: Record<string, string>;
  ttl?: number;
}

export interface DecodedMdnsSrv {
  name: string;
  target: string;
  port: number;
}

export interface DecodedMdnsTxt {
  name: string;
  entries: Record<string, string>;
}

export interface DecodedMdnsA {
  name: string;
  ip: string;
}

export interface DecodedMdnsPacket {
  ptrNames: string[];
  srvs: DecodedMdnsSrv[];
  txts: DecodedMdnsTxt[];
  aRecords: DecodedMdnsA[];
}

export interface ParsedTailscalePeer {
  name: string;
  ip: string;
  dnsName: string | null;
  online: boolean;
}

export interface ParsedTailscaleStatus {
  selfDnsName: string | null;
  peers: ParsedTailscalePeer[];
}

export interface ParsedNetbirdPeer {
  name: string;
  ip: string;
  online: boolean;
}

const DNS_TYPE_A = 1;
const DNS_TYPE_PTR = 12;
const DNS_TYPE_TXT = 16;
const DNS_TYPE_SRV = 33;

const DNS_CLASS_IN = 1;
const DNS_CLASS_CACHE_FLUSH = 0x8000;

const DEFAULT_MDNS_TTL = 120;
const MAX_DNS_POINTER_HOPS = 16;
const MAX_DNS_NAME_LENGTH = 255;

const ALLOWED_TXT_KEYS: Record<string, true> = { v: true, id: true, name: true, proto: true, fp: true, lite: true };
const TLS_FINGERPRINT_PATTERN = /^sha256:[A-Za-z0-9_-]{43}$/;
const TLS_FINGERPRINT_PREFIX_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

function normalizeDnsName(name: string): string {
  return name.trim().replace(/\.+$/, "");
}

function encodeDnsName(name: string): Uint8Array {
  const clean = normalizeDnsName(name);
  if (clean === "") return new Uint8Array([0]);
  const labels = clean.split(".");
  const encodedLabels: Uint8Array[] = [];
  let total = 1; // trailing root 0x00
  for (const label of labels) {
    if (label === "") continue;
    const bytes = textEncoder.encode(label);
    if (bytes.length > 63) {
      throw new Error(`DNS label exceeds 63 bytes: ${label}`);
    }
    encodedLabels.push(bytes);
    total += 1 + bytes.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const bytes of encodedLabels) {
    out[offset++] = bytes.length;
    out.set(bytes, offset);
    offset += bytes.length;
  }
  out[offset] = 0;
  return out;
}

function parseIpv4(ip: string): [number, number, number, number] {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) throw new Error(`invalid IPv4 address: ${ip}`);
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) throw new Error(`invalid IPv4 address: ${ip}`);
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`invalid IPv4 address: ${ip}`);
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function encodeTxtRdata(entries: Record<string, string>): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const [key, value] of Object.entries(entries)) {
    if (!Object.hasOwn(ALLOWED_TXT_KEYS, key)) continue;
    const raw = textEncoder.encode(`${key}=${value}`);
    const capped = raw.length > 255 ? raw.subarray(0, 255) : raw;
    chunks.push(capped);
    total += 1 + capped.length;
  }
  if (chunks.length === 0) return new Uint8Array([0]);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out[offset++] = chunk.length;
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function writeUint16BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

function writeUint32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function readUint16BE(buf: Uint8Array, offset: number): number {
  return ((buf[offset]! << 8) | buf[offset + 1]!) >>> 0;
}

function encodeResourceRecord(
  name: string,
  type: number,
  rrClass: number,
  ttl: number,
  rdata: Uint8Array,
): Uint8Array {
  const encodedName = encodeDnsName(name);
  const meta = new Uint8Array(10);
  writeUint16BE(meta, 0, type);
  writeUint16BE(meta, 2, rrClass);
  writeUint32BE(meta, 4, ttl);
  writeUint16BE(meta, 8, rdata.length);
  return concatBytes([encodedName, meta, rdata]);
}

function sanitizeInstanceLabel(label: string): string {
  const cleaned = [...label].map((ch) => {
    const cp = ch.codePointAt(0) ?? 0;
    return cp <= 0x1f || cp === 0x7f || ch === "." ? "-" : ch;
  }).join("").trim();
  const nonEmpty = cleaned === "" ? "omp-ui" : cleaned;
  // Truncate to at most 63 UTF-8 bytes to keep a valid single DNS label.
  let out = "";
  let bytes = 0;
  for (const ch of nonEmpty) {
    const len = textEncoder.encode(ch).length;
    if (bytes + len > 63) break;
    out += ch;
    bytes += len;
  }
  return out || "omp-ui";
}

function ensureLocalHostName(hostName: string): string {
  const clean = normalizeDnsName(hostName);
  if (clean === "") return "omp-ui.local";
  return clean.toLowerCase().endsWith(".local") ? clean : `${clean}.local`;
}

/**
 * Encodes an RFC 6762 unsolicited mDNS response packet carrying PTR, SRV, TXT,
 * and A records for an omp-ui host. Only allowlisted TXT keys (`v`, `id`,
 * `name`, `proto`, `fp`, `lite`) are ever emitted.
 */
export function encodeMdnsAnnouncement(params: MdnsAnnouncementParams): Uint8Array {
  const ttl =
    typeof params.ttl === "number" && Number.isInteger(params.ttl) && params.ttl >= 0
      ? params.ttl
      : DEFAULT_MDNS_TTL;
  if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535) {
    throw new Error(`invalid mDNS port: ${params.port}`);
  }
  const instanceLabel = sanitizeInstanceLabel(params.instanceName);
  const serviceInstanceName = `${instanceLabel}.${MDNS_SERVICE_TYPE}`;
  const hostTarget = ensureLocalHostName(params.hostName);
  const ipv4Bytes = new Uint8Array(parseIpv4(params.ipv4));

  const header = new Uint8Array(12);
  writeUint16BE(header, 0, 0); // ID = 0 per RFC 6762
  writeUint16BE(header, 2, 0x8400); // QR=1 (response), AA=1 (authoritative)
  writeUint16BE(header, 4, 0); // QDCOUNT = 0
  writeUint16BE(header, 6, 4); // ANCOUNT = 4 (PTR, SRV, TXT, A)
  writeUint16BE(header, 8, 0); // NSCOUNT = 0
  writeUint16BE(header, 10, 0); // ARCOUNT = 0

  const ptrRdata = encodeDnsName(serviceInstanceName);
  const ptrRecord = encodeResourceRecord(MDNS_SERVICE_TYPE, DNS_TYPE_PTR, DNS_CLASS_IN, ttl, ptrRdata);

  const srvPrefix = new Uint8Array(6);
  writeUint16BE(srvPrefix, 0, 0); // priority
  writeUint16BE(srvPrefix, 2, 0); // weight
  writeUint16BE(srvPrefix, 4, params.port);
  const srvRdata = concatBytes([srvPrefix, encodeDnsName(hostTarget)]);
  const srvRecord = encodeResourceRecord(
    serviceInstanceName,
    DNS_TYPE_SRV,
    DNS_CLASS_IN | DNS_CLASS_CACHE_FLUSH,
    ttl,
    srvRdata,
  );

  const txtRdata = encodeTxtRdata(params.txt);
  const txtRecord = encodeResourceRecord(
    serviceInstanceName,
    DNS_TYPE_TXT,
    DNS_CLASS_IN | DNS_CLASS_CACHE_FLUSH,
    ttl,
    txtRdata,
  );

  const aRecord = encodeResourceRecord(
    hostTarget,
    DNS_TYPE_A,
    DNS_CLASS_IN | DNS_CLASS_CACHE_FLUSH,
    ttl,
    ipv4Bytes,
  );

  return concatBytes([header, ptrRecord, srvRecord, txtRecord, aRecord]);
}

/**
 * Encodes an RFC 6762 PTR query for `_omp-ui._tcp.local` (or `serviceName`).
 */
export function encodeMdnsQuery(serviceName: string = MDNS_SERVICE_TYPE): Uint8Array {
  const header = new Uint8Array(12);
  writeUint16BE(header, 0, 0); // ID = 0
  writeUint16BE(header, 2, 0x0000); // standard query
  writeUint16BE(header, 4, 1); // QDCOUNT = 1
  writeUint16BE(header, 6, 0);
  writeUint16BE(header, 8, 0);
  writeUint16BE(header, 10, 0);

  const qname = encodeDnsName(serviceName);
  const qtail = new Uint8Array(4);
  writeUint16BE(qtail, 0, DNS_TYPE_PTR);
  writeUint16BE(qtail, 2, DNS_CLASS_IN);

  return concatBytes([header, qname, qtail]);
}

function decodeDnsName(packet: Uint8Array, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let nextOffset = -1;
  let hops = 0;
  let totalLen = 0;

  while (offset < packet.length) {
    const len = packet[offset]!;
    if (len === 0) {
      if (nextOffset === -1) nextOffset = offset + 1;
      return { name: labels.join("."), nextOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      // Compression pointer (RFC 1035 §4.1.4)
      if (offset + 1 >= packet.length) return null;
      const ptr = ((len & 0x3f) << 8) | packet[offset + 1]!;
      if (ptr >= packet.length) return null;
      if (nextOffset === -1) nextOffset = offset + 2;
      hops += 1;
      if (hops > MAX_DNS_POINTER_HOPS) return null;
      offset = ptr;
      continue;
    }
    if ((len & 0xc0) !== 0) return null; // reserved label bits
    offset += 1;
    if (offset + len > packet.length) return null;
    totalLen += len + 1;
    if (totalLen > MAX_DNS_NAME_LENGTH) return null;
    labels.push(textDecoder.decode(packet.subarray(offset, offset + len)));
    offset += len;
  }
  return null;
}

function decodeTxtEntries(rdata: Uint8Array): Record<string, string> {
  const entries: Record<string, string> = {};
  let offset = 0;
  while (offset < rdata.length) {
    const len = rdata[offset]!;
    offset += 1;
    if (len === 0) continue;
    if (offset + len > rdata.length) break;
    const item = textDecoder.decode(rdata.subarray(offset, offset + len));
    offset += len;
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const key = item.slice(0, eq);
    if (!Object.hasOwn(ALLOWED_TXT_KEYS, key)) continue;
    const val = item.slice(eq + 1);
    if (CONTROL_CHARS.test(val)) continue;
    entries[key] = val;
  }
  return entries;
}

/**
 * Decodes an mDNS packet into PTR, SRV, TXT, and A records. Malformed or
 * truncated packets return whatever valid records were parsed before the error
 * (never throws on hostile LAN traffic).
 */
export function decodeMdnsPacket(packet: Uint8Array): DecodedMdnsPacket {
  const result: DecodedMdnsPacket = { ptrNames: [], srvs: [], txts: [], aRecords: [] };
  if (packet.length < 12) return result;

  const qdCount = readUint16BE(packet, 4);
  const anCount = readUint16BE(packet, 6);
  const nsCount = readUint16BE(packet, 8);
  const arCount = readUint16BE(packet, 10);

  let offset = 12;

  // Skip question section
  for (let i = 0; i < qdCount; i += 1) {
    const q = decodeDnsName(packet, offset);
    if (!q) return result;
    offset = q.nextOffset + 4; // QTYPE (2) + QCLASS (2)
    if (offset > packet.length) return result;
  }

  const rrTotal = anCount + nsCount + arCount;
  for (let i = 0; i < rrTotal; i += 1) {
    if (offset >= packet.length) break;
    const decodedName = decodeDnsName(packet, offset);
    if (!decodedName) break;
    offset = decodedName.nextOffset;
    if (offset + 10 > packet.length) break;

    const rrType = readUint16BE(packet, offset);
    // class at offset + 2, ttl at offset + 4
    const rdLength = readUint16BE(packet, offset + 8);
    offset += 10;
    if (offset + rdLength > packet.length) break;

    const rdataStart = offset;
    const rdataEnd = offset + rdLength;
    offset = rdataEnd;

    const rrName = normalizeDnsName(decodedName.name);
    if (rrType === DNS_TYPE_PTR) {
      const target = decodeDnsName(packet, rdataStart);
      if (target && rrName.toLowerCase() === MDNS_SERVICE_TYPE) {
        result.ptrNames.push(normalizeDnsName(target.name));
      }
    } else if (rrType === DNS_TYPE_SRV) {
      if (rdLength < 6) continue;
      const port = readUint16BE(packet, rdataStart + 4);
      const target = decodeDnsName(packet, rdataStart + 6);
      if (target && port >= 1 && port <= 65535) {
        result.srvs.push({
          name: rrName,
          target: normalizeDnsName(target.name),
          port,
        });
      }
    } else if (rrType === DNS_TYPE_TXT) {
      result.txts.push({
        name: rrName,
        entries: decodeTxtEntries(packet.subarray(rdataStart, rdataEnd)),
      });
    } else if (rrType === DNS_TYPE_A) {
      if (rdLength !== 4) continue;
      const ip = `${packet[rdataStart]}.${packet[rdataStart + 1]}.${packet[rdataStart + 2]}.${packet[rdataStart + 3]}`;
      result.aRecords.push({ name: rrName, ip });
    }
  }

  return result;
}

function sanitizeDisplayName(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "" || CONTROL_CHARS.test(trimmed)) return fallback;
  return trimmed.slice(0, 64);
}

/**
 * Assembles `DiscoveredPeer[]` from a raw mDNS packet by joining PTR, SRV,
 * TXT, and A records. Filters out the local host when `localInstanceIdPrefix`
 * matches, and only reads allowlisted TXT keys (`v`, `id`, `name`, `proto`,
 * `fp`, `lite`).
 */
export function discoveredPeersFromMdnsPacket(
  packet: Uint8Array,
  localInstanceIdPrefix?: string,
): DiscoveredPeer[] {
  const decoded = decodeMdnsPacket(packet);
  if (decoded.srvs.length === 0) return [];

  const ptrSet = new Set(decoded.ptrNames.map((n) => n.toLowerCase()));
  const txtByName = new Map<string, Record<string, string>>();
  for (const txt of decoded.txts) {
    txtByName.set(txt.name.toLowerCase(), txt.entries);
  }
  const aByName = new Map<string, string>();
  for (const a of decoded.aRecords) {
    if (!aByName.has(a.name.toLowerCase())) {
      aByName.set(a.name.toLowerCase(), a.ip);
    }
  }

  const localPrefix = localInstanceIdPrefix?.trim() || null;
  const peers: DiscoveredPeer[] = [];
  const seenIds = new Set<string>();

  for (const srv of decoded.srvs) {
    const key = srv.name.toLowerCase();
    // Accept SRVs referenced by a matching PTR, or directly under _omp-ui._tcp.local.
    const underServiceType = key.endsWith(`.${MDNS_SERVICE_TYPE}`);
    if (ptrSet.size > 0 && !ptrSet.has(key) && !underServiceType) continue;
    if (ptrSet.size === 0 && !underServiceType) continue;

    const ip = aByName.get(srv.target.toLowerCase()) ?? null;
    const host = ip ?? srv.target;
    if (host === "") continue;

    const txt = txtByName.get(key) ?? {};
    const instanceIdPrefix =
      typeof txt.id === "string" && txt.id.trim() !== "" && !CONTROL_CHARS.test(txt.id)
        ? txt.id.trim().slice(0, 32)
        : null;

    if (localPrefix !== null && instanceIdPrefix !== null && instanceIdPrefix === localPrefix) {
      continue;
    }

    const proto: "http" | "https" = txt.proto === "https" ? "https" : "http";
    const id = `mdns:${host}:${srv.port}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const rawFp = typeof txt.fp === "string" ? txt.fp.trim() : "";
    let tlsFingerprint: string | null = null;
    let tlsFingerprintPrefix: string | null = null;
    if (rawFp !== "") {
      if (TLS_FINGERPRINT_PATTERN.test(rawFp)) {
        tlsFingerprint = rawFp;
        tlsFingerprintPrefix = rawFp.slice("sha256:".length, "sha256:".length + 12);
      } else {
        const stripped = rawFp.startsWith("sha256:") ? rawFp.slice("sha256:".length) : rawFp;
        if (TLS_FINGERPRINT_PREFIX_PATTERN.test(stripped)) {
          tlsFingerprintPrefix = stripped.slice(0, 12);
        }
      }
    }

    const fallbackName = srv.name.slice(0, Math.max(0, srv.name.length - MDNS_SERVICE_TYPE.length - 1)) || host;
    const name = sanitizeDisplayName(txt.name, fallbackName);
    const version =
      typeof txt.v === "string" && txt.v.trim() !== "" && !CONTROL_CHARS.test(txt.v)
        ? txt.v.trim().slice(0, 64)
        : null;
    const lite = txt.lite === "1" || txt.lite === "true";

    peers.push({
      id,
      source: "mdns",
      name,
      url: `${proto}://${host}:${srv.port}`,
      proto,
      instanceIdPrefix,
      tlsFingerprint,
      tlsFingerprintPrefix,
      lite,
      version,
    });
  }

  return peers;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pickIpv4FromList(list: unknown): string | null {
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    if (typeof item === "string" && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(item.trim())) {
      return item.trim();
    }
  }
  return null;
}

function stripTrailingDot(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim().replace(/\.+$/, "");
  if (trimmed === "" || CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parses `tailscale status --json` output into self DNS name and peer rows.
 * Malformed JSON or unexpected shapes return `{ selfDnsName: null, peers: [] }`.
 */
export function parseTailscaleStatusJson(raw: string): ParsedTailscaleStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { selfDnsName: null, peers: [] };
  }
  if (!isPlainObject(parsed)) return { selfDnsName: null, peers: [] };

  const selfObj = isPlainObject(parsed.Self) ? parsed.Self : null;
  const selfDnsName = selfObj ? stripTrailingDot(selfObj.DNSName) : null;

  const peers: ParsedTailscalePeer[] = [];
  const peerMap = isPlainObject(parsed.Peer) ? parsed.Peer : null;
  if (peerMap) {
    for (const entry of Object.values(peerMap)) {
      if (!isPlainObject(entry)) continue;
      const ip = pickIpv4FromList(entry.TailscaleIPs);
      if (!ip) continue;
      const dnsName = stripTrailingDot(entry.DNSName);
      const rawHost =
        typeof entry.HostName === "string" && entry.HostName.trim() !== ""
          ? entry.HostName.trim()
          : dnsName?.split(".")[0] ?? ip;
      const name = sanitizeDisplayName(rawHost, ip);
      const online = entry.Online === true;
      peers.push({ name, ip, dnsName, online });
    }
  }

  return { selfDnsName, peers };
}

/**
 * Parses `netbird status --json` output into peer rows. Handles NetBird's
 * `peers.details` array (and top-level `peers` array fallback). Never throws.
 */
export function parseNetbirdStatusJson(raw: string): ParsedNetbirdPeer[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isPlainObject(parsed)) return [];

  let list: unknown = null;
  if (isPlainObject(parsed.peers) && Array.isArray(parsed.peers.details)) {
    list = parsed.peers.details;
  } else if (Array.isArray(parsed.peers)) {
    list = parsed.peers;
  }
  if (!Array.isArray(list)) return [];

  const peers: ParsedNetbirdPeer[] = [];
  for (const entry of list) {
    if (!isPlainObject(entry)) continue;
    const rawIp =
      typeof entry.netbirdIp === "string"
        ? entry.netbirdIp
        : typeof entry.ip === "string"
          ? entry.ip
          : "";
    const ip = rawIp.trim().split("/")[0] ?? "";
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) continue;

    const rawName =
      typeof entry.fqdn === "string" && entry.fqdn.trim() !== ""
        ? entry.fqdn.trim().split(".")[0]
        : typeof entry.name === "string" && entry.name.trim() !== ""
          ? entry.name.trim()
          : ip;
    const name = sanitizeDisplayName(rawName, ip);
    const status = typeof entry.status === "string" ? entry.status.toLowerCase() : "";
    const online = entry.connected === true || status === "connected";
    peers.push({ name, ip, online });
  }

  return peers;
}

/**
 * Validates the unauthenticated `/healthz` discovery response payload. Returns
 * `null` for non-omp-ui hosts or malformed payloads.
 */
export function parseHealthzDiscoveryPayload(raw: unknown): HealthzDiscoveryPayload | null {
  if (!isPlainObject(raw)) return null;
  if (raw.app !== "omp-ui") return null;
  if (typeof raw.version !== "string" || raw.version.trim() === "" || CONTROL_CHARS.test(raw.version)) {
    return null;
  }
  if (typeof raw.tls !== "boolean") return null;
  if (
    typeof raw.instanceIdPrefix !== "string" ||
    raw.instanceIdPrefix.trim() === "" ||
    raw.instanceIdPrefix.length > 32 ||
    CONTROL_CHARS.test(raw.instanceIdPrefix)
  ) {
    return null;
  }
  let tlsFingerprint: string | null | undefined;
  if (raw.tlsFingerprint === undefined) {
    tlsFingerprint = undefined;
  } else if (raw.tlsFingerprint === null) {
    tlsFingerprint = null;
  } else if (typeof raw.tlsFingerprint === "string" && TLS_FINGERPRINT_PATTERN.test(raw.tlsFingerprint)) {
    tlsFingerprint = raw.tlsFingerprint;
  } else {
    return null;
  }

  const payload: HealthzDiscoveryPayload = {
    app: "omp-ui",
    version: raw.version.trim(),
    tls: raw.tls,
    instanceIdPrefix: raw.instanceIdPrefix.trim(),
  };
  if (tlsFingerprint !== undefined) payload.tlsFingerprint = tlsFingerprint;
  return payload;
}

/**
 * Builds the copyable `tailscale serve` one-liner that proxies Tailscale HTTPS
 * to this host's local omp-ui listener.
 */
export function tailscaleServeCommand(port: number, tls: boolean): string {
  const safePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 4677;
  const upstream = tls ? `https+insecure://127.0.0.1:${safePort}` : `http://127.0.0.1:${safePort}`;
  return `tailscale serve --bg ${upstream}`;
}

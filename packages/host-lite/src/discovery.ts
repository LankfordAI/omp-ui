import * as dgram from "node:dgram";
import * as os from "node:os";
import {
  encodeMdnsAnnouncement,
  MDNS_MULTICAST_ADDR,
  MDNS_PORT,
  MDNS_SERVICE_TYPE,
} from "@omp-ui/core/fleet-discovery";

/**
 * Pure-Node RFC 6762 mDNS advertiser for `_omp-ui._tcp.local` on LAN.
 * Zero Electron imports; silently degrades with a single log line if UDP
 * multicast binding fails (e.g., restricted containers or firewalls).
 */

const REANNOUNCE_INTERVAL_MS = 60_000;
const INITIAL_RETRY_DELAY_MS = 1_000;
const DNS_TYPE_PTR = 12;

export interface LiteMdnsAdvertiserConfig {
  /** Human-readable instance name / machine label. */
  label: string;
  /** Stable host instance id (only its first 8 chars are broadcast). */
  instanceId: string;
  /** Bound TCP port. */
  port: number;
  /** Transport scheme advertised in TXT `proto`. */
  proto: "http" | "https";
  /** Full SPKI SHA-256 fingerprint (`sha256:...`), or null when TLS is off. */
  tlsFingerprint: string | null;
  /** Optional logger for a single degradation notice on socket error. */
  log?: (line: string) => void;
}

function firstLanIpv4(): string | null {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return null;
}

function isServicePtrQuery(msg: Buffer): boolean {
  if (msg.length < 12) return false;
  const flags = msg.readUInt16BE(2);
  // QR bit (0x8000) must be 0 for a query.
  if ((flags & 0x8000) !== 0) return false;
  const qdCount = msg.readUInt16BE(4);
  if (qdCount === 0) return false;

  let offset = 12;
  for (let i = 0; i < qdCount; i += 1) {
    const labels: string[] = [];
    while (offset < msg.length) {
      const len = msg[offset]!;
      offset += 1;
      if (len === 0) break;
      if ((len & 0xc0) !== 0 || offset + len > msg.length) return false;
      labels.push(msg.subarray(offset, offset + len).toString("utf8"));
      offset += len;
    }
    if (offset + 4 > msg.length) return false;
    const qtype = msg.readUInt16BE(offset);
    offset += 4;
    const name = labels.join(".").toLowerCase();
    if ((qtype === DNS_TYPE_PTR || qtype === 255) && name === MDNS_SERVICE_TYPE) {
      return true;
    }
  }
  return false;
}

function fingerprintPrefix12(fp: string | null): string | null {
  if (fp === null) return null;
  const trimmed = fp.trim();
  if (trimmed === "") return null;
  const raw = trimmed.startsWith("sha256:") ? trimmed.slice("sha256:".length) : trimmed;
  return raw.slice(0, 12) || null;
}

export class LiteMdnsAdvertiser {
  #socket: dgram.Socket | null = null;
  #timer: NodeJS.Timeout | null = null;
  #retryTimer: NodeJS.Timeout | null = null;
  #config: LiteMdnsAdvertiserConfig | null = null;
  #loggedError = false;
  #stopped = false;

  start(config: LiteMdnsAdvertiserConfig): void {
    this.stop();
    this.#stopped = false;
    this.#loggedError = false;
    this.#config = config;

    let socket: dgram.Socket;
    try {
      socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    } catch (err) {
      this.#logOnce(config.log, err);
      return;
    }
    this.#socket = socket;

    socket.on("error", (err) => {
      this.#logOnce(config.log, err);
      this.#teardownSocket();
    });

    socket.on("message", (msg) => {
      if (this.#stopped || this.#config === null) return;
      if (isServicePtrQuery(msg)) {
        this.#sendAnnouncement(120);
      }
    });

    try {
      socket.bind(MDNS_PORT, () => {
        if (this.#stopped || this.#socket !== socket) {
          try {
            socket.close();
          } catch {
            // Ignore double-close.
          }
          return;
        }
        try {
          socket.addMembership(MDNS_MULTICAST_ADDR);
        } catch (err) {
          this.#logOnce(config.log, err);
        }
        try {
          socket.setMulticastTTL(255);
          socket.setMulticastLoopback(true);
        } catch {
          // Non-fatal on environments that restrict multicast socket options.
        }
        this.#sendAnnouncement(120);
        this.#retryTimer = setTimeout(() => {
          this.#retryTimer = null;
          if (!this.#stopped) this.#sendAnnouncement(120);
        }, INITIAL_RETRY_DELAY_MS);
        this.#retryTimer.unref();
        this.#timer = setInterval(() => {
          if (!this.#stopped) this.#sendAnnouncement(120);
        }, REANNOUNCE_INTERVAL_MS);
        this.#timer.unref();
      });
    } catch (err) {
      this.#logOnce(config.log, err);
      this.#teardownSocket();
    }
  }

  stop(): void {
    this.#stopped = true;
    if (this.#retryTimer !== null) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#socket !== null && this.#config !== null) {
      // Best-effort RFC 6762 goodbye (TTL=0) before closing.
      this.#sendAnnouncement(0);
    }
    this.#teardownSocket();
    this.#config = null;
  }

  #teardownSocket(): void {
    const sock = this.#socket;
    this.#socket = null;
    if (sock === null) return;
    try {
      sock.dropMembership(MDNS_MULTICAST_ADDR);
    } catch {
      // Ignore if membership was never joined.
    }
    try {
      sock.close();
    } catch {
      // Ignore already-closed socket.
    }
  }

  #sendAnnouncement(ttl: number): void {
    const sock = this.#socket;
    const cfg = this.#config;
    if (sock === null || cfg === null) return;
    const ipv4 = firstLanIpv4();
    if (ipv4 === null) return;
    const idPrefix = cfg.instanceId.trim().slice(0, 8);
    const label = cfg.label.trim() || os.hostname() || "omp-ui-lite";
    const fp12 = fingerprintPrefix12(cfg.tlsFingerprint);
    const txt: Record<string, string> = {
      v: "1",
      id: idPrefix,
      name: label,
      proto: cfg.proto,
      lite: "1",
      ...(fp12 !== null ? { fp: fp12 } : {}),
    };
    let packet: Uint8Array;
    try {
      packet = encodeMdnsAnnouncement({
        instanceName: idPrefix !== "" ? `${label}-${idPrefix}` : label,
        hostName: os.hostname() || "omp-ui-lite",
        ipv4,
        port: cfg.port,
        txt,
        ttl,
      });
    } catch {
      return;
    }
    try {
      sock.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDR, () => {
        // Ignore transient multicast send failures.
      });
    } catch {
      // Ignore synchronous send errors during teardown.
    }
  }

  #logOnce(log: ((line: string) => void) | undefined, err: unknown): void {
    if (this.#loggedError) return;
    this.#loggedError = true;
    const msg = err instanceof Error ? err.message : String(err);
    if (log) {
      log(`omp-ui-lite: mDNS LAN advertisement unavailable (${msg}); continuing without mDNS`);
    }
  }
}

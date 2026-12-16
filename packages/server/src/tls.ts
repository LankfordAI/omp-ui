import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as tls from "node:tls";
import type { Duplex } from "node:stream";

/**
 * Pure-Node self-signed X.509 v3 ECDSA P-256 certificate generation and SPKI
 * SHA-256 TOFU pinning for Fleet/LAN HTTPS transport. Zero native dependencies
 * and zero external `openssl` subprocesses so SEA / single-binary builds work.
 */

const FINGERPRINT_PREFIX = "sha256:";
const FINGERPRINT_RE = /^sha256:[A-Za-z0-9_-]{43}$/;
const DEFAULT_VALID_DAYS = 3650;
const TLS_CERT_FILE = "tls-cert.pem";
const TLS_KEY_FILE = "tls-key.pem";

// --- Minimal ASN.1 DER encoder ---

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(value: Buffer | number): Buffer {
  let buf: Buffer;
  if (typeof value === "number") {
    if (value === 0) {
      buf = Buffer.from([0]);
    } else {
      const bytes: number[] = [];
      let n = value;
      while (n > 0) {
        bytes.unshift(n & 0xff);
        n = Math.floor(n / 256);
      }
      buf = Buffer.from(bytes);
    }
  } else {
    buf = value;
  }
  // Strip redundant leading 0x00 bytes while preserving sign bit.
  let start = 0;
  while (start < buf.length - 1 && buf[start] === 0 && (buf[start + 1]! & 0x80) === 0) {
    start++;
  }
  buf = buf.subarray(start);
  if (buf.length === 0) {
    buf = Buffer.from([0]);
  } else if ((buf[0]! & 0x80) !== 0) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derTag(0x02, buf);
}

function derBitString(bytes: Buffer, unusedBits = 0): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes);
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`invalid OID: ${oid}`);
  }
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    let n = parts[i]!;
    if (n === 0) {
      out.push(0);
      continue;
    }
    const base128: number[] = [];
    while (n > 0) {
      base128.unshift(n & 0x7f);
      n = Math.floor(n / 128);
    }
    for (let j = 0; j < base128.length - 1; j++) {
      base128[j]! |= 0x80;
    }
    out.push(...base128);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8String(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, "utf8"));
}

function derContextTag(tagNum: number, content: Buffer, constructed = true): Buffer {
  const tag = (constructed ? 0xa0 : 0x80) | (tagNum & 0x1f);
  return derTag(tag, content);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** RFC 5280 §4.1.2.5: UTCTime through 2049, GeneralizedTime for 2050+. */
function derTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const rest =
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) +
    pad2(date.getUTCHours()) +
    pad2(date.getUTCMinutes()) +
    pad2(date.getUTCSeconds()) +
    "Z";
  if (year >= 1950 && year <= 2049) {
    return derTag(0x17, Buffer.from(pad2(year % 100) + rest, "ascii"));
  }
  return derTag(0x18, Buffer.from(`${year}${rest}`, "ascii"));
}

function parseIpv4Bytes(ip: string): Buffer | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const bytes = Buffer.alloc(4);
  for (let i = 0; i < 4; i++) {
    const part = parts[i]!;
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    bytes[i] = n;
  }
  return bytes;
}

function derExtension(oid: string, critical: boolean, valueDer: Buffer): Buffer {
  const items: Buffer[] = [derOid(oid)];
  if (critical) items.push(derTag(0x01, Buffer.from([0xff])));
  items.push(derOctetString(valueDer));
  return derSeq(items);
}

function derToPem(label: string, der: Buffer): string {
  const b64 = der.toString("base64");
  const lines: string[] = [`-----BEGIN ${label}-----`];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  lines.push(`-----END ${label}-----`, "");
  return lines.join("\n");
}

function localNonInternalIpv4s(): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      out.push(a.address);
    }
  }
  return out;
}

// --- Public cert & fingerprint API ---

export interface GeneratedTlsCert {
  certPem: string;
  keyPem: string;
  fingerprint: string;
}

export interface SelfSignedCertOptions {
  commonName?: string;
  dnsNames?: string[];
  ipAddresses?: string[];
  validDays?: number;
}

/**
 * Generates a self-signed X.509 v3 P-256 ECDSA certificate and PKCS#8 private key
 * with SANs covering `localhost`, the machine hostname, `127.0.0.1`, and active LAN IPv4s.
 */
export function generateSelfSignedCert(opts: SelfSignedCertOptions = {}): GeneratedTlsCert {
  const commonName = opts.commonName?.trim() || "omp-ui";
  const validDays = opts.validDays ?? DEFAULT_VALID_DAYS;

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  // Positive 16-byte serial number (MSB cleared; set bit 6 so it is never zero).
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;

  // ecdsa-with-SHA256 (1.2.840.10045.4.3.2); per RFC 5758 §3.2 parameters MUST be omitted.
  const sigAlg = derSeq([derOid("1.2.840.10045.4.3.2")]);

  // Name: SEQUENCE { SET { SEQUENCE { id-at-commonName, UTF8String } } }
  const name = derSeq([derSet([derSeq([derOid("2.5.4.3"), derUtf8String(commonName)])])]);

  // Backdate notBefore by 5 minutes to tolerate slight LAN clock skew.
  const now = Date.now();
  const notBefore = new Date(now - 5 * 60 * 1000);
  const notAfter = new Date(now + validDays * 24 * 60 * 60 * 1000);
  const validity = derSeq([derTime(notBefore), derTime(notAfter)]);

  // Collect deduplicated SANs.
  const dnsSet = new Set<string>(["localhost"]);
  const host = os.hostname().trim();
  if (host !== "" && net.isIP(host) === 0) dnsSet.add(host);
  for (const d of opts.dnsNames ?? []) {
    const trimmed = d.trim();
    if (trimmed !== "") dnsSet.add(trimmed);
  }

  const ipSet = new Set<string>(["127.0.0.1", ...localNonInternalIpv4s()]);
  for (const ip of opts.ipAddresses ?? []) {
    const trimmed = ip.trim();
    if (trimmed !== "") ipSet.add(trimmed);
  }

  const sanEntries: Buffer[] = [];
  for (const d of dnsSet) {
    // dNSName [2] IMPLICIT IA5String
    sanEntries.push(derContextTag(2, Buffer.from(d, "ascii"), false));
  }
  for (const ip of ipSet) {
    const bytes = parseIpv4Bytes(ip);
    if (bytes !== null) {
      // iPAddress [7] IMPLICIT OCTET STRING
      sanEntries.push(derContextTag(7, bytes, false));
    }
  }

  const extensions: Buffer[] = [
    // BasicConstraints (2.5.29.19): CA:FALSE (default omitted => empty SEQUENCE)
    derExtension("2.5.29.19", true, derSeq([])),
    // KeyUsage (2.5.29.15): digitalSignature (bit 0) | keyEncipherment (bit 2) => 0b10100000 = 0xa0, 5 unused bits
    derExtension("2.5.29.15", true, derBitString(Buffer.from([0xa0]), 5)),
    // ExtendedKeyUsage (2.5.29.37): id-kp-serverAuth (1.3.6.1.5.5.7.3.1)
    derExtension("2.5.29.37", false, derSeq([derOid("1.3.6.1.5.5.7.3.1")])),
    // SubjectAltName (2.5.29.17)
    derExtension("2.5.29.17", false, derSeq(sanEntries)),
  ];

  const tbsCertificate = derSeq([
    derContextTag(0, derInt(2)), // version v3 (2)
    derInt(serial),
    sigAlg,
    name, // issuer
    validity,
    name, // subject
    spkiDer,
    derContextTag(3, derSeq(extensions)),
  ]);

  const signature = crypto.sign("sha256", tbsCertificate, privateKey);
  const certDer = derSeq([tbsCertificate, sigAlg, derBitString(signature, 0)]);
  const certPem = derToPem("CERTIFICATE", certDer);

  // Validate with OpenSSL/Node's X.509 parser and derive the canonical SPKI fingerprint.
  const fingerprint = computeSpkiFingerprint(certPem);
  return { certPem, keyPem, fingerprint };
}

/**
 * Computes the canonical SPKI SHA-256 fingerprint (`sha256:<base64url>`) of a PEM or DER X.509 cert.
 */
export function computeSpkiFingerprint(certPemOrDer: string | Buffer): string {
  const x509 = new crypto.X509Certificate(certPemOrDer);
  const spkiDer = x509.publicKey.export({ type: "spki", format: "der" });
  const digest = crypto.createHash("sha256").update(spkiDer).digest("base64url");
  return `${FINGERPRINT_PREFIX}${digest}`;
}

/** Returns true iff `fp` has the exact `sha256:<43 base64url chars>` format. */
export function isValidTlsFingerprint(fp: string): boolean {
  return FINGERPRINT_RE.test(fp);
}

/**
 * Constant-time verification of a peer certificate's raw DER bytes against a pinned
 * `sha256:<base64url>` SPKI fingerprint.
 */
export function verifySpkiFingerprint(peerCertRawDer: Buffer, expectedFp: string): boolean {
  if (!isValidTlsFingerprint(expectedFp) || peerCertRawDer.length === 0) return false;
  let actualDigest: Buffer;
  try {
    const x509 = new crypto.X509Certificate(peerCertRawDer);
    const spkiDer = x509.publicKey.export({ type: "spki", format: "der" });
    actualDigest = crypto.createHash("sha256").update(spkiDer).digest();
  } catch {
    return false;
  }
  const expectedDigest = Buffer.from(expectedFp.slice(FINGERPRINT_PREFIX.length), "base64url");
  if (expectedDigest.length !== 32 || actualDigest.length !== 32) return false;
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

/**
 * Loads `tls-cert.pem` + `tls-key.pem` from `dir` when both exist and parse cleanly,
 * otherwise generates a fresh self-signed cert/key pair and persists both with mode 0600.
 */
export function ensureSelfSignedTlsCert(dir: string): GeneratedTlsCert {
  const certPath = path.join(dir, TLS_CERT_FILE);
  const keyPath = path.join(dir, TLS_KEY_FILE);
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      const certPem = fs.readFileSync(certPath, "utf8");
      const keyPem = fs.readFileSync(keyPath, "utf8");
      // Verify both cert and private key parse cleanly and match each other.
      const x509 = new crypto.X509Certificate(certPem);
      const priv = crypto.createPrivateKey(keyPem);
      if (x509.checkPrivateKey(priv)) {
        const fingerprint = computeSpkiFingerprint(certPem);
        return { certPem, keyPem, fingerprint };
      }
    } catch {
      // Corrupt or unreadable files: regenerate below.
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  const generated = generateSelfSignedCert();
  fs.writeFileSync(certPath, generated.certPem, { mode: 0o600 });
  fs.writeFileSync(keyPath, generated.keyPem, { mode: 0o600 });
  try {
    fs.chmodSync(certPath, 0o600);
    fs.chmodSync(keyPath, 0o600);
  } catch {
    // chmod may be unsupported on some filesystems (e.g. Windows).
  }
  return generated;
}

// --- SPKI-pinned TLS client transport ---

export class TlsFingerprintMismatchError extends Error {
  readonly code = "ERR_TLS_FINGERPRINT_MISMATCH";
  constructor(
    readonly expected: string,
    readonly actual: string | null,
  ) {
    super(
      actual === null
        ? `TLS certificate fingerprint mismatch (expected ${expected}, peer presented no certificate)`
        : `TLS certificate fingerprint mismatch (expected ${expected}, got ${actual})`,
    );
    this.name = "TlsFingerprintMismatchError";
  }
}

function verifyConnectedTlsSocket(socket: tls.TLSSocket, expectedFp: string): TlsFingerprintMismatchError | null {
  const peer = socket.getPeerCertificate(false);
  const raw = peer?.raw;
  if (!Buffer.isBuffer(raw) || raw.length === 0) {
    return new TlsFingerprintMismatchError(expectedFp, null);
  }
  if (verifySpkiFingerprint(raw, expectedFp)) return null;
  let actual: string | null;
  try {
    actual = computeSpkiFingerprint(raw);
  } catch {
    actual = null;
  }
  return new TlsFingerprintMismatchError(expectedFp, actual);
}

/**
 * Connects a TLS socket to `host:port` and verifies the server's SPKI fingerprint
 * before resolving. Rejects with `TlsFingerprintMismatchError` and destroys the socket
 * immediately on mismatch so zero application bytes are sent over an unverified peer.
 */
export function createPinnedTlsSocket(
  host: string,
  port: number,
  expectedFp: string,
  timeoutMs?: number,
): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((resolve, reject) => {
  let settled = false;
  const servername = net.isIP(host) === 0 ? host : undefined;
  const socket = tls.connect({
    host,
    port,
    servername,
    rejectUnauthorized: false,
  });
  const timer =
    timeoutMs !== undefined && timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          const err = new Error(`TLS handshake timed out after ${timeoutMs}ms`);
          socket.destroy(err);
          reject(err);
        }, timeoutMs)
      : undefined;

  const cleanup = (): void => {
    clearTimeout(timer);
    socket.removeListener("secureConnect", onSecureConnect);
    socket.removeListener("error", onError);
    socket.removeListener("close", onClose);
  };

  const onSecureConnect = (): void => {
    if (settled) return;
    const mismatch = verifyConnectedTlsSocket(socket, expectedFp);
    if (mismatch !== null) {
      settled = true;
      cleanup();
      // Attach a no-op error listener so destroying with mismatch does not trigger an
      // unhandled 'error' event on the socket after we reject the promise.
      socket.on("error", () => {});
      socket.destroy(mismatch);
      reject(mismatch);
      return;
    }
    settled = true;
    cleanup();
    resolve(socket);
  };

  const onError = (err: Error): void => {
    if (settled) return;
    settled = true;
    cleanup();
    reject(err);
  };

  const onClose = (): void => {
    if (settled) return;
    settled = true;
    cleanup();
    reject(new Error("TLS socket closed before handshake completed"));
  };

  socket.once("secureConnect", onSecureConnect);
  socket.once("error", onError);
  socket.once("close", onClose);
  });
}

export interface TlsCertificateProbe {
  /** Canonical SPKI SHA-256 fingerprint (`sha256:<43 base64url chars>`). */
  fingerprint: string;
  /** Certificate subject (e.g. `CN=omp-ui`), or empty string if absent. */
  subject: string;
  /** Certificate issuer (e.g. `CN=omp-ui`), or empty string if absent. */
  issuer: string;
  /** ISO-8601 validity start, or null if unparseable. */
  validFrom: string | null;
  /** ISO-8601 validity end, or null if unparseable. */
  validTo: string | null;
  /** True when the certificate is self-signed (subject === issuer and self-verifies). */
  selfSigned: boolean;
}

const DEFAULT_TLS_PROBE_TIMEOUT_MS = 3_000;

function parseCertDate(raw: string): string | null {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function safeSelfVerify(x509: crypto.X509Certificate): boolean {
  try {
    return x509.verify(x509.publicKey);
  } catch {
    return false;
  }
}

/**
 * Completes a TLS handshake against `host:port`, reads the peer's leaf certificate
 * metadata and SPKI SHA-256 fingerprint, and immediately destroys the socket without
 * transmitting any HTTP request or credential bytes.
 */
export function probeTlsCertificate(
  host: string,
  port: number,
  timeoutMs = DEFAULT_TLS_PROBE_TIMEOUT_MS,
): Promise<TlsCertificateProbe> {
  return new Promise<TlsCertificateProbe>((resolve, reject) => {
    let settled = false;
    const cleanHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const servername = net.isIP(cleanHost) === 0 ? cleanHost : undefined;
    const socket = tls.connect({
      host: cleanHost,
      port,
      servername,
      rejectUnauthorized: false,
    });

    const cleanup = (): void => {
      clearTimeout(timer);
      socket.removeListener("secureConnect", onSecureConnect);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
    };

    const destroyQuietly = (err?: Error): void => {
      socket.on("error", () => {});
      socket.destroy(err);
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            const err = new Error(`TLS probe timed out after ${timeoutMs}ms`);
            destroyQuietly(err);
            reject(err);
          }, timeoutMs)
        : undefined;

    const onSecureConnect = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const peer = socket.getPeerCertificate(false);
      const raw = peer && Buffer.isBuffer(peer.raw) && peer.raw.length > 0 ? peer.raw : null;
      destroyQuietly();
      if (raw === null) {
        reject(new Error("peer presented no TLS certificate"));
        return;
      }
      try {
        const x509 = new crypto.X509Certificate(raw);
        const fingerprint = computeSpkiFingerprint(raw);
        const validFrom = parseCertDate(x509.validFrom);
        const validTo = parseCertDate(x509.validTo);
        const selfSigned = x509.subject === x509.issuer && safeSelfVerify(x509);
        resolve({
          fingerprint,
          subject: x509.subject ?? "",
          issuer: x509.issuer ?? "",
          validFrom,
          validTo,
          selfSigned,
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyQuietly();
      reject(err);
    };

    const onClose = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("TLS socket closed before handshake completed"));
    };

    socket.once("secureConnect", onSecureConnect);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

/**
 * Returns an `https.Agent` whose `createConnection` completes the TLS handshake AND
 * verifies the server's SPKI fingerprint BEFORE handing the socket to `node:https` or `ws`.
 * Because the socket is only delivered to the caller via the async callback after the pin
 * matches, zero HTTP request lines, headers, or credentials are ever transmitted to a
 * mismatched peer.
 */
export function createPinnedHttpsAgent(expectedFp: string): https.Agent {
  class PinnedHttpsAgent extends https.Agent {
    override createConnection(
      options: https.RequestOptions,
      callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null | undefined {
      const rawHost =
        (typeof options.host === "string" && options.host !== "" ? options.host : undefined) ??
        (typeof options.hostname === "string" && options.hostname !== "" ? options.hostname : undefined) ??
        "127.0.0.1";
      const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
      const port =
        typeof options.port === "number"
          ? options.port
          : typeof options.port === "string" && options.port !== ""
            ? Number.parseInt(options.port, 10)
            : 443;
      const timeoutMs = typeof options.timeout === "number" ? options.timeout : undefined;

      if (typeof callback === "function") {
        createPinnedTlsSocket(host, port, expectedFp, timeoutMs).then(
          (socket) => callback(null, socket),
          (err: unknown) => callback(err instanceof Error ? err : new Error(String(err)), undefined as unknown as Duplex),
        );
        return null;
      }

      // Synchronous path (e.g. Node http.ClientRequest invoking agent.createConnection(opts)):
      // pause/cork until secureConnect verifies the SPKI pin so zero HTTP bytes leave on mismatch.
      const servername = net.isIP(host) === 0 ? host : undefined;
      const socket = tls.connect({
        host,
        port,
        servername,
        rejectUnauthorized: false,
      });
      socket.cork();
      socket.prependOnceListener("secureConnect", () => {
        const mismatch = verifyConnectedTlsSocket(socket, expectedFp);
        if (mismatch !== null) {
          socket.destroy(mismatch);
          return;
        }
        socket.uncork();
      });
      return socket;
    }
  }
  return new PinnedHttpsAgent({
    keepAlive: false,
    rejectUnauthorized: false,
    maxCachedSessions: 0,
  });
}

export interface PinnedHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/**
 * Issues a single HTTP(S) request over a SPKI-pinned `https.Agent` so callers do not
 * depend on `fetch` (which ignores Node `https.Agent` in undici).
 */
export function pinnedHttpsRequest(
  url: string,
  expectedFp: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<PinnedHttpResponse> {
  return new Promise<PinnedHttpResponse>((resolve, reject) => {
  const parsed = new URL(url);
  const agent = createPinnedHttpsAgent(expectedFp);
  const bodyBuf =
    opts.body === undefined
      ? undefined
      : Buffer.isBuffer(opts.body)
        ? opts.body
        : Buffer.from(opts.body, "utf8");
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (bodyBuf !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
    headers["content-length"] = String(bodyBuf.length);
  }

  const req = https.request(
    {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port === "" ? 443 : Number.parseInt(parsed.port, 10),
      path: `${parsed.pathname}${parsed.search}`,
      method: opts.method ?? "GET",
      headers,
      agent,
      timeout: opts.timeoutMs,
      signal: opts.signal,
    },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        agent.destroy();
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? "",
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
      res.on("error", (err) => {
        agent.destroy();
        reject(err);
      });
    },
  );

  req.on("timeout", () => {
    req.destroy(new Error(`HTTPS request timed out after ${opts.timeoutMs}ms`));
  });
  req.on("error", (err) => {
    agent.destroy();
    reject(err);
  });

  if (bodyBuf !== undefined) req.write(bodyBuf);
  req.end();
  });
}

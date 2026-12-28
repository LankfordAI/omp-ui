/**
 * Zero-dependency WebAuthn Level 2/3 verifier using `node:crypto`.
 * Supports ES256 (P-256), EdDSA (Ed25519), and RS256 (RSA >= 2048-bit).
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export type WebAuthnAlgorithm = "ES256" | "EdDSA" | "RS256";

export interface WebAuthnRegistrationInput {
  clientDataJSON: string; // base64url
  attestationObject: string; // base64url
}

export interface WebAuthnRegistrationResult {
  credentialId: string; // base64url
  spkiBase64: string;
  alg: WebAuthnAlgorithm;
  signCount: number;
}

export interface WebAuthnAssertionInput {
  credentialId: string; // base64url
  clientDataJSON: string; // base64url
  authenticatorData: string; // base64url
  signature: string; // base64url
}

export interface WebAuthnAssertionResult {
  signCount: number;
}

const MAX_CBOR_DEPTH = 8;
const MAX_CREDENTIAL_ID_BYTES = 1023;
const MAX_CHALLENGE_ENTRIES = 512;
const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;

function isIpLiteral(hostname: string): boolean {
  // IPv6 literal in URL.hostname is bracketed (`[::1]`) or contains `:`
  if (hostname.includes(":") || hostname.startsWith("[")) return true;
  // IPv4 literal
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return true;
  return false;
}

/**
 * Returns the WebAuthn Relying Party ID for `origin`, or `null` if the origin
 * cannot use WebAuthn (e.g. plain HTTP on a non-localhost host, or an IP literal).
 */
export function resolveWebAuthnRpId(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host || isIpLiteral(host)) return null;
  if (url.protocol === "https:") return host;
  if (url.protocol === "http:" && (host === "localhost" || host.endsWith(".localhost"))) {
    return host;
  }
  return null;
}

export function decodeBase64Url(input: string): Buffer | null {
  if (typeof input !== "string" || input.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(input)) return null;
  try {
    return Buffer.from(input, "base64url");
  } catch {
    return null;
  }
}

export function encodeBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

// ── Strict bounded CBOR decoder ─────────────────────────────────────────────

type CborValue =
  | number
  | boolean
  | null
  | Uint8Array
  | string
  | CborValue[]
  | Map<CborValue, CborValue>;

interface CborCursor {
  buf: Uint8Array;
  offset: number;
}

function readUintArg(cur: CborCursor, ai: number): number {
  if (ai < 24) return ai;
  if (ai === 24) {
    if (cur.offset + 1 > cur.buf.length) throw new Error("CBOR truncated uint8");
    return cur.buf[cur.offset++]!;
  }
  if (ai === 25) {
    if (cur.offset + 2 > cur.buf.length) throw new Error("CBOR truncated uint16");
    const v = (cur.buf[cur.offset]! << 8) | cur.buf[cur.offset + 1]!;
    cur.offset += 2;
    return v;
  }
  if (ai === 26) {
    if (cur.offset + 4 > cur.buf.length) throw new Error("CBOR truncated uint32");
    const v =
      ((cur.buf[cur.offset]! << 24) >>> 0) +
      (cur.buf[cur.offset + 1]! << 16) +
      (cur.buf[cur.offset + 2]! << 8) +
      cur.buf[cur.offset + 3]!;
    cur.offset += 4;
    return v;
  }
  if (ai === 27) {
    if (cur.offset + 8 > cur.buf.length) throw new Error("CBOR truncated uint64");
    const hi =
      ((cur.buf[cur.offset]! << 24) >>> 0) +
      (cur.buf[cur.offset + 1]! << 16) +
      (cur.buf[cur.offset + 2]! << 8) +
      cur.buf[cur.offset + 3]!;
    const lo =
      ((cur.buf[cur.offset + 4]! << 24) >>> 0) +
      (cur.buf[cur.offset + 5]! << 16) +
      (cur.buf[cur.offset + 6]! << 8) +
      cur.buf[cur.offset + 7]!;
    cur.offset += 8;
    const v = hi * 2 ** 32 + lo;
    if (!Number.isSafeInteger(v)) throw new Error("CBOR uint64 out of safe range");
    return v;
  }
  throw new Error(`CBOR unsupported additional info: ${ai}`);
}

function decodeCborItem(cur: CborCursor, depth: number): CborValue {
  if (depth > MAX_CBOR_DEPTH) throw new Error("CBOR max nesting depth exceeded");
  if (cur.offset >= cur.buf.length) throw new Error("CBOR unexpected EOF");

  const initial = cur.buf[cur.offset++]!;
  const major = initial >>> 5;
  const ai = initial & 0x1f;
  if (ai === 31) throw new Error("CBOR indefinite length not allowed");

  switch (major) {
    case 0: // unsigned int
      return readUintArg(cur, ai);
    case 1: // negative int
      return -1 - readUintArg(cur, ai);
    case 2: {
      // byte string
      const len = readUintArg(cur, ai);
      if (cur.offset + len > cur.buf.length) throw new Error("CBOR truncated bytes");
      const out = cur.buf.subarray(cur.offset, cur.offset + len);
      cur.offset += len;
      return out;
    }
    case 3: {
      // text string
      const len = readUintArg(cur, ai);
      if (cur.offset + len > cur.buf.length) throw new Error("CBOR truncated text");
      const out = Buffer.from(cur.buf.subarray(cur.offset, cur.offset + len)).toString("utf8");
      cur.offset += len;
      return out;
    }
    case 4: {
      // array
      const len = readUintArg(cur, ai);
      if (len > cur.buf.length - cur.offset) throw new Error("CBOR array length exceeds buffer");
      const arr: CborValue[] = [];
      for (let i = 0; i < len; i++) {
        arr.push(decodeCborItem(cur, depth + 1));
      }
      return arr;
    }
    case 5: {
      // map
      const len = readUintArg(cur, ai);
      if (len * 2 > cur.buf.length - cur.offset) throw new Error("CBOR map length exceeds buffer");
      const map = new Map<CborValue, CborValue>();
      for (let i = 0; i < len; i++) {
        const k = decodeCborItem(cur, depth + 1);
        const v = decodeCborItem(cur, depth + 1);
        map.set(k, v);
      }
      return map;
    }
    case 7: {
      // simple values
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      throw new Error(`CBOR unsupported simple value: ${ai}`);
    }
    default:
      throw new Error(`CBOR unsupported major type: ${major}`);
  }
}

export function decodeCbor(buf: Uint8Array): CborValue {
  const cur: CborCursor = { buf, offset: 0 };
  const val = decodeCborItem(cur, 0);
  if (cur.offset !== buf.length) {
    throw new Error("CBOR trailing bytes");
  }
  return val;
}

// ── COSE public key -> SPKI DER ─────────────────────────────────────────────

function coseKeyToSpki(cose: CborValue): { alg: WebAuthnAlgorithm; spkiBase64: string } {
  if (!(cose instanceof Map)) throw new Error("COSE key must be a CBOR map");
  const kty = cose.get(1);
  const alg = cose.get(3);

  // ES256: kty=2 (EC2), alg=-7, crv=1 (P-256)
  if (kty === 2 && alg === -7) {
    const crv = cose.get(-1);
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
      throw new Error("Invalid ES256 COSE key parameters");
    }
    if (x.length !== 32 || y.length !== 32) {
      throw new Error("Invalid ES256 coordinate length");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: encodeBase64Url(x),
        y: encodeBase64Url(y),
      },
      format: "jwk",
    });
    return {
      alg: "ES256",
      spkiBase64: keyObj.export({ type: "spki", format: "der" }).toString("base64"),
    };
  }

  // EdDSA: kty=1 (OKP), alg=-8, crv=6 (Ed25519)
  if (kty === 1 && alg === -8) {
    const crv = cose.get(-1);
    const x = cose.get(-2);
    if (crv !== 6 || !(x instanceof Uint8Array) || x.length !== 32) {
      throw new Error("Invalid EdDSA COSE key parameters");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: encodeBase64Url(x),
      },
      format: "jwk",
    });
    return {
      alg: "EdDSA",
      spkiBase64: keyObj.export({ type: "spki", format: "der" }).toString("base64"),
    };
  }

  // RS256: kty=3 (RSA), alg=-257
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new Error("Invalid RS256 COSE key parameters");
    }
    if (n.length < 256 || e.length === 0) {
      throw new Error("RS256 key must be at least 2048 bits");
    }
    const keyObj = createPublicKey({
      key: {
        kty: "RSA",
        n: encodeBase64Url(n),
        e: encodeBase64Url(e),
      },
      format: "jwk",
    });
    return {
      alg: "RS256",
      spkiBase64: keyObj.export({ type: "spki", format: "der" }).toString("base64"),
    };
  }

  throw new Error(`Unsupported COSE key type/alg: kty=${String(kty)} alg=${String(alg)}`);
}

// ── ClientDataJSON & AuthData verification ──────────────────────────────────

function verifyClientData(
  clientDataRaw: Buffer,
  expectedType: "webauthn.create" | "webauthn.get",
  expectedChallenge: string,
  expectedOrigin: string,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(clientDataRaw.toString("utf8"));
  } catch {
    throw new Error("Invalid clientDataJSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid clientDataJSON object");
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.type !== expectedType) {
    throw new Error("Unexpected WebAuthn clientData type");
  }
  if (typeof rec.challenge !== "string" || rec.challenge !== expectedChallenge) {
    throw new Error("WebAuthn challenge mismatch");
  }
  if (typeof rec.origin !== "string" || rec.origin !== expectedOrigin) {
    throw new Error("WebAuthn origin mismatch");
  }
}

function verifyRpIdHash(authData: Uint8Array, expectedRpId: string): void {
  const expectedHash = createHash("sha256").update(expectedRpId, "utf8").digest();
  const actualHash = Buffer.from(authData.subarray(0, 32));
  if (!timingSafeEqual(expectedHash, actualHash)) {
    throw new Error("WebAuthn rpIdHash mismatch");
  }
}

/**
 * Synchronously verifies a WebAuthn registration response (`navigator.credentials.create`).
 */
export function verifyWebAuthnRegistration(opts: {
  response: WebAuthnRegistrationInput;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): WebAuthnRegistrationResult {
  const clientDataRaw = decodeBase64Url(opts.response.clientDataJSON);
  const attRaw = decodeBase64Url(opts.response.attestationObject);
  if (!clientDataRaw || !attRaw) {
    throw new Error("Malformed WebAuthn base64url fields");
  }

  verifyClientData(clientDataRaw, "webauthn.create", opts.expectedChallenge, opts.expectedOrigin);

  const attObj = decodeCbor(attRaw);
  if (!(attObj instanceof Map)) {
    throw new Error("attestationObject must be a CBOR map");
  }
  const authData = attObj.get("authData");
  if (!(authData instanceof Uint8Array) || authData.length < 55) {
    throw new Error("Invalid authData in attestationObject");
  }

  verifyRpIdHash(authData, opts.expectedRpId);

  const flags = authData[32]!;
  const up = (flags & 0x01) !== 0;
  const at = (flags & 0x40) !== 0;
  if (!up || !at) {
    throw new Error("WebAuthn registration missing UP or AT flag");
  }

  const signCount =
    ((authData[33]! << 24) >>> 0) +
    (authData[34]! << 16) +
    (authData[35]! << 8) +
    authData[36]!;

  // Offset 37..53 is 16-byte AAGUID; 53..55 is credentialIdLength (uint16 BE)
  const credIdLen = (authData[53]! << 8) | authData[54]!;
  if (credIdLen === 0 || credIdLen > MAX_CREDENTIAL_ID_BYTES) {
    throw new Error("Invalid WebAuthn credentialId length");
  }
  const credIdEnd = 55 + credIdLen;
  if (credIdEnd >= authData.length) {
    throw new Error("Truncated WebAuthn attestedCredentialData");
  }

  const credentialId = encodeBase64Url(authData.subarray(55, credIdEnd));
  const coseKeyBytes = authData.subarray(credIdEnd);
  const coseKey = decodeCbor(coseKeyBytes);
  const { alg, spkiBase64 } = coseKeyToSpki(coseKey);

  return {
    credentialId,
    spkiBase64,
    alg,
    signCount,
  };
}

/**
 * Synchronously verifies a WebAuthn assertion response (`navigator.credentials.get`).
 */
export function verifyWebAuthnAssertion(opts: {
  response: WebAuthnAssertionInput;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  spkiBase64: string;
  alg: WebAuthnAlgorithm;
  storedSignCount: number;
}): WebAuthnAssertionResult {
  const clientDataRaw = decodeBase64Url(opts.response.clientDataJSON);
  const authData = decodeBase64Url(opts.response.authenticatorData);
  const signature = decodeBase64Url(opts.response.signature);
  if (!clientDataRaw || !authData || !signature) {
    throw new Error("Malformed WebAuthn assertion base64url fields");
  }

  verifyClientData(clientDataRaw, "webauthn.get", opts.expectedChallenge, opts.expectedOrigin);

  if (authData.length < 37) {
    throw new Error("Truncated authenticatorData");
  }
  verifyRpIdHash(authData, opts.expectedRpId);

  const flags = authData[32]!;
  if ((flags & 0x01) === 0) {
    throw new Error("WebAuthn assertion missing UP flag");
  }

  const nextSignCount =
    ((authData[33]! << 24) >>> 0) +
    (authData[34]! << 16) +
    (authData[35]! << 8) +
    authData[36]!;

  if ((opts.storedSignCount > 0 || nextSignCount > 0) && nextSignCount <= opts.storedSignCount) {
    throw new Error("WebAuthn signCount rollback detected");
  }

  const clientDataHash = createHash("sha256").update(clientDataRaw).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const keyObj = createPublicKey({
    key: Buffer.from(opts.spkiBase64, "base64"),
    format: "der",
    type: "spki",
  });

  let valid = false;
  if (opts.alg === "ES256") {
    valid = verify("sha256", signedData, { key: keyObj, dsaEncoding: "der" }, signature);
  } else if (opts.alg === "RS256") {
    valid = verify("sha256", signedData, keyObj, signature);
  } else if (opts.alg === "EdDSA") {
    valid = verify(null, signedData, keyObj, signature);
  }

  if (!valid) {
    throw new Error("WebAuthn assertion signature invalid");
  }

  return { signCount: nextSignCount };
}

/**
 * Bounded, single-use in-memory challenge store (max 512 entries, 5-min TTL, FIFO eviction).
 */
export class WebAuthnChallengeStore<T> {
  #entries = new Map<string, { meta: T; expiresAtMs: number }>();
  #ttlMs: number;
  #maxEntries: number;
  #now: () => number;

  constructor(opts?: { ttlMs?: number; maxEntries?: number; now?: () => number }) {
    this.#ttlMs = opts?.ttlMs ?? DEFAULT_CHALLENGE_TTL_MS;
    this.#maxEntries = opts?.maxEntries ?? MAX_CHALLENGE_ENTRIES;
    this.#now = opts?.now ?? (() => Date.now());
  }

  issue(meta: T): string {
    const now = this.#now();
    // Prune expired entries first
    for (const [key, entry] of this.#entries) {
      if (entry.expiresAtMs <= now) {
        this.#entries.delete(key);
      }
    }
    // FIFO eviction if at capacity
    while (this.#entries.size >= this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    const challenge = randomBytes(32).toString("base64url");
    this.#entries.set(challenge, { meta, expiresAtMs: now + this.#ttlMs });
    return challenge;
  }

  consume(challenge: string): T | null {
    const entry = this.#entries.get(challenge);
    if (!entry) return null;
    this.#entries.delete(challenge);
    if (entry.expiresAtMs <= this.#now()) return null;
    return entry.meta;
  }

  clear(): void {
    this.#entries.clear();
  }
}

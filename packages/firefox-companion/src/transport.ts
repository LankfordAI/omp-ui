import { FIREFOX_PROTOCOL_VERSION } from "@omp-ui/core/firefox-companion";

export type Direction = "c2s" | "s2c";

export interface DerivedSessionKeys {
  c2sKey: CryptoKey;
  s2cKey: CryptoKey;
  c2sInfo: Uint8Array;
  s2cInfo: Uint8Array;
  verificationHex: string;
}

export interface PairingInvitation {
  v: number;
  port: number;
  id: string;
  secretB64: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i] as number);
  }
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] as number).toString(16).padStart(2, "0");
  }
  return out;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export function parseInvitationCode(raw: string): PairingInvitation | null {
  try {
    const trimmed = raw.trim();
    const json = dec.decode(fromBase64(trimmed));
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (
      parsed.v !== FIREFOX_PROTOCOL_VERSION ||
      typeof parsed.port !== "number" ||
      !Number.isInteger(parsed.port) ||
      parsed.port < 1024 ||
      parsed.port > 65535 ||
      typeof parsed.id !== "string" ||
      parsed.id.length < 8 ||
      parsed.id.length > 128 ||
      typeof parsed.secretB64 !== "string"
    ) {
      return null;
    }
    const secret = fromBase64(parsed.secretB64);
    if (secret.length !== 32) return null;
    return {
      v: parsed.v,
      port: parsed.port,
      id: parsed.id,
      secretB64: parsed.secretB64,
    };
  } catch {
    return null;
  }
}

export async function importHkdfBaseKey(
  rawSecret: Uint8Array,
  extractable = false,
): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", rawSecret as BufferSource, "HKDF", extractable, [
    "deriveKey",
    "deriveBits",
  ]);
}

export async function deriveSessionKeys(
  baseKey: CryptoKey,
  id: string,
  clientNonce: Uint8Array,
  serverNonce: Uint8Array,
): Promise<DerivedSessionKeys> {
  const salt = new Uint8Array(clientNonce.length + serverNonce.length);
  salt.set(clientNonce, 0);
  salt.set(serverNonce, clientNonce.length);

  const c2sInfo = enc.encode(`${FIREFOX_PROTOCOL_VERSION}:${id}:c2s`);
  const s2cInfo = enc.encode(`${FIREFOX_PROTOCOL_VERSION}:${id}:s2c`);
  const verifyInfo = enc.encode(`${FIREFOX_PROTOCOL_VERSION}:${id}:verify`);

  const [c2sKey, s2cKey, verifyBits] = await Promise.all([
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: c2sInfo },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: s2cInfo },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: verifyInfo }, baseKey, 32),
  ]);

  return {
    c2sKey,
    s2cKey,
    c2sInfo,
    s2cInfo,
    verificationHex: toHex(new Uint8Array(verifyBits)).toUpperCase(),
  };
}

export function seqToIv(seq: number): Uint8Array {
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error("Invalid sequence number");
  }
  const iv = new Uint8Array(12);
  const view = new DataView(iv.buffer);
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  view.setUint32(4, hi, false);
  view.setUint32(8, lo, false);
  return iv;
}

export async function encryptEnvelope(
  key: CryptoKey,
  aad: Uint8Array,
  seq: number,
  payload: unknown,
): Promise<{ seq: number; ct: string }> {
  const iv = seqToIv(seq);
  const plain = enc.encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    key,
    plain,
  );
  return { seq, ct: toBase64(new Uint8Array(cipher)) };
}

export async function decryptEnvelope(
  key: CryptoKey,
  aad: Uint8Array,
  expectedSeq: number,
  frame: { seq: number; ct: string },
): Promise<unknown> {
  if (frame.seq !== expectedSeq) {
    throw new Error(`Sequence mismatch: expected ${expectedSeq}, got ${frame.seq}`);
  }
  const iv = seqToIv(expectedSeq);
  const cipher = fromBase64(frame.ct);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    key,
    cipher as BufferSource,
  );
  return JSON.parse(dec.decode(new Uint8Array(plain))) as unknown;
}

// Nonextractable CryptoKey persistence in extension-origin IndexedDB.
const DB_NAME = "omp-ui-firefox-companion-keys";
const STORE_NAME = "keys";
const KEY_ID = "pairing-base-key";

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePairingKey(key: CryptoKey): Promise<void> {
  const db = await openKeyDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(key, KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadPairingKey(): Promise<CryptoKey | null> {
  const db = await openKeyDb();
  try {
    return await new Promise<CryptoKey | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(KEY_ID);
      req.onsuccess = () => resolve((req.result as CryptoKey | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function clearPairingKey(): Promise<void> {
  const db = await openKeyDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

export function nextReconnectDelayMs(attempt: number): number {
  const base = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 30_000;
  const jitter = Math.floor(base * 0.2 * Math.random());
  return base + jitter;
}

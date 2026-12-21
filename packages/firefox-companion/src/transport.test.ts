import { describe, expect, it } from "vitest";
import {
  decryptEnvelope,
  deriveSessionKeys,
  encryptEnvelope,
  importHkdfBaseKey,
  nextReconnectDelayMs,
  parseInvitationCode,
  randomBytes,
  seqToIv,
  toBase64,
} from "./transport";

describe("firefox-companion transport crypto", () => {
  it("parses valid base64 invitation codes and rejects invalid ones", () => {
    const secret = randomBytes(32);
    const valid = toBase64(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          port: 41234,
          id: "inv-12345678",
          secretB64: toBase64(secret),
        }),
      ),
    );
    const parsed = parseInvitationCode(valid);
    expect(parsed).not.toBeNull();
    expect(parsed!.port).toBe(41234);
    expect(parsed!.id).toBe("inv-12345678");

    expect(parseInvitationCode("not-base64!!!")).toBeNull();
    const badVersion = toBase64(
      new TextEncoder().encode(
        JSON.stringify({ v: 2, port: 41234, id: "inv-12345678", secretB64: toBase64(secret) }),
      ),
    );
    expect(parseInvitationCode(badVersion)).toBeNull();
  });

  it("derives direction-separated AES-GCM keys, encrypts/decrypts in strict sequence order, and rejects replays", async () => {
    const secret = randomBytes(32);
    const clientNonce = randomBytes(32);
    const serverNonce = randomBytes(32);
    const baseKey = await importHkdfBaseKey(secret, false);
    const keys = await deriveSessionKeys(baseKey, "pair-1", clientNonce, serverNonce);

    expect(keys.verificationHex).toMatch(/^[0-9A-F]{8}$/);

    const frame0 = await encryptEnvelope(keys.c2sKey, keys.c2sInfo, 0, { hello: "world" });
    const plain0 = await decryptEnvelope(keys.c2sKey, keys.c2sInfo, 0, frame0);
    expect(plain0).toEqual({ hello: "world" });

    // Sequence mismatch (replay of 0 when expecting 1)
    await expect(decryptEnvelope(keys.c2sKey, keys.c2sInfo, 1, frame0)).rejects.toThrow(
      /Sequence mismatch/,
    );

    // Wrong direction key / AAD fails authentication
    await expect(decryptEnvelope(keys.s2cKey, keys.s2cInfo, 0, frame0)).rejects.toThrow();
  });

  it("encodes 96-bit big-endian IVs and caps reconnect backoff", () => {
    const iv = seqToIv(5);
    expect(iv.length).toBe(12);
    expect(iv[11]).toBe(5);
    expect(nextReconnectDelayMs(0)).toBeGreaterThanOrEqual(1000);
    expect(nextReconnectDelayMs(10)).toBeLessThanOrEqual(36000);
  });
});

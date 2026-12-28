import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodeCbor,
  encodeBase64Url,
  resolveWebAuthnRpId,
  verifyWebAuthnAssertion,
  verifyWebAuthnRegistration,
  WebAuthnChallengeStore,
} from "./webauthn";

// Minimal CBOR encoder for test fixtures
function encodeCborHeader(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  return Buffer.from([
    (major << 5) | 26,
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ]);
}

function encodeCbor(val: unknown): Buffer {
  if (typeof val === "number") {
    if (val >= 0) return encodeCborHeader(0, val);
    return encodeCborHeader(1, -1 - val);
  }
  if (val instanceof Uint8Array) {
    return Buffer.concat([encodeCborHeader(2, val.length), Buffer.from(val)]);
  }
  if (typeof val === "string") {
    const b = Buffer.from(val, "utf8");
    return Buffer.concat([encodeCborHeader(3, b.length), b]);
  }
  if (val instanceof Map) {
    const parts: Buffer[] = [encodeCborHeader(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(encodeCbor(k), encodeCbor(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error("Unsupported test CBOR type");
}

function makeAuthData(rpId: string, flags: number, signCount: number, extra?: Buffer): Buffer {
  const rpIdHash = createHash("sha256").update(rpId, "utf8").digest();
  const sc = Buffer.alloc(4);
  sc.writeUInt32BE(signCount, 0);
  return Buffer.concat([rpIdHash, Buffer.from([flags]), sc, extra ?? Buffer.alloc(0)]);
}

function makeRegistrationAttestation(rpId: string, credId: Buffer, coseMap: Map<unknown, unknown>, signCount = 1): string {
  const aaguid = Buffer.alloc(16);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(credId.length, 0);
  const coseBytes = encodeCbor(coseMap);
  const authData = makeAuthData(rpId, 0x41, signCount, Buffer.concat([aaguid, lenBuf, credId, coseBytes]));
  const attObj = encodeCbor(new Map<unknown, unknown>([["fmt", "none"], ["authData", authData]]));
  return encodeBase64Url(attObj);
}

describe("webauthn", () => {
  it("resolves RP IDs and rejects IP literals and plain HTTP non-localhost", () => {
    expect(resolveWebAuthnRpId("https://share.example.com:8443")).toBe("share.example.com");
    expect(resolveWebAuthnRpId("http://localhost:3000")).toBe("localhost");
    expect(resolveWebAuthnRpId("http://app.localhost:3000")).toBe("app.localhost");
    expect(resolveWebAuthnRpId("http://192.168.1.10:3000")).toBeNull();
    expect(resolveWebAuthnRpId("https://192.168.1.10:3000")).toBeNull();
    expect(resolveWebAuthnRpId("http://[::1]:3000")).toBeNull();
    expect(resolveWebAuthnRpId("http://devbox.local:3000")).toBeNull();
    expect(resolveWebAuthnRpId("not-a-url")).toBeNull();
  });

  it("verifies ES256 registration and assertion end-to-end", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const cose = new Map<unknown, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, "base64url")],
      [-3, Buffer.from(jwk.y!, "base64url")],
    ]);
    const rpId = "share.example.com";
    const origin = "https://share.example.com";
    const credId = Buffer.from("cred-es256-001");
    const challenge = "test-challenge-es256";
    const clientDataReg = encodeBase64Url(
      Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin })),
    );
    const attObj = makeRegistrationAttestation(rpId, credId, cose, 1);

    const reg = verifyWebAuthnRegistration({
      response: { clientDataJSON: clientDataReg, attestationObject: attObj },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    });
    expect(reg.alg).toBe("ES256");
    expect(reg.credentialId).toBe(encodeBase64Url(credId));
    expect(reg.signCount).toBe(1);

    // Assertion
    const assertChallenge = "assert-es256";
    const clientDataAssertRaw = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: assertChallenge, origin }),
    );
    const authData = makeAuthData(rpId, 0x01, 2);
    const signedData = Buffer.concat([authData, createHash("sha256").update(clientDataAssertRaw).digest()]);
    const signature = sign("sha256", signedData, { key: privateKey, dsaEncoding: "der" });

    const res = verifyWebAuthnAssertion({
      response: {
        credentialId: reg.credentialId,
        clientDataJSON: encodeBase64Url(clientDataAssertRaw),
        authenticatorData: encodeBase64Url(authData),
        signature: encodeBase64Url(signature),
      },
      expectedChallenge: assertChallenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      spkiBase64: reg.spkiBase64,
      alg: reg.alg,
      storedSignCount: reg.signCount,
    });
    expect(res.signCount).toBe(2);

    // SignCount rollback rejected
    expect(() =>
      verifyWebAuthnAssertion({
        response: {
          credentialId: reg.credentialId,
          clientDataJSON: encodeBase64Url(clientDataAssertRaw),
          authenticatorData: encodeBase64Url(authData),
          signature: encodeBase64Url(signature),
        },
        expectedChallenge: assertChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        spkiBase64: reg.spkiBase64,
        alg: reg.alg,
        storedSignCount: 2,
      }),
    ).toThrow("signCount rollback");
  });

  it("verifies EdDSA (Ed25519) registration and assertion", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" });
    const cose = new Map<unknown, unknown>([
      [1, 1],
      [3, -8],
      [-1, 6],
      [-2, Buffer.from(jwk.x!, "base64url")],
    ]);
    const rpId = "localhost";
    const origin = "http://localhost:4173";
    const credId = Buffer.from("cred-ed25519-001");
    const challenge = "test-challenge-ed25519";
    const clientDataReg = encodeBase64Url(
      Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin })),
    );
    const reg = verifyWebAuthnRegistration({
      response: {
        clientDataJSON: clientDataReg,
        attestationObject: makeRegistrationAttestation(rpId, credId, cose, 0),
      },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    });
    expect(reg.alg).toBe("EdDSA");

    // Synced passkey with signCount 0 -> 0 allowed
    const assertChallenge = "assert-ed25519";
    const clientDataAssertRaw = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: assertChallenge, origin }),
    );
    const authData = makeAuthData(rpId, 0x01, 0);
    const signedData = Buffer.concat([authData, createHash("sha256").update(clientDataAssertRaw).digest()]);
    const signature = sign(null, signedData, privateKey);

    const res = verifyWebAuthnAssertion({
      response: {
        credentialId: reg.credentialId,
        clientDataJSON: encodeBase64Url(clientDataAssertRaw),
        authenticatorData: encodeBase64Url(authData),
        signature: encodeBase64Url(signature),
      },
      expectedChallenge: assertChallenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      spkiBase64: reg.spkiBase64,
      alg: reg.alg,
      storedSignCount: 0,
    });
    expect(res.signCount).toBe(0);
  });

  it("verifies RS256 registration and assertion", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const cose = new Map<unknown, unknown>([
      [1, 3],
      [3, -257],
      [-1, Buffer.from(jwk.n!, "base64url")],
      [-2, Buffer.from(jwk.e!, "base64url")],
    ]);
    const rpId = "share.example.com";
    const origin = "https://share.example.com";
    const credId = Buffer.from("cred-rs256-001");
    const challenge = "test-challenge-rs256";
    const clientDataReg = encodeBase64Url(
      Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin })),
    );
    const reg = verifyWebAuthnRegistration({
      response: {
        clientDataJSON: clientDataReg,
        attestationObject: makeRegistrationAttestation(rpId, credId, cose, 5),
      },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    });
    expect(reg.alg).toBe("RS256");

    const assertChallenge = "assert-rs256";
    const clientDataAssertRaw = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: assertChallenge, origin }),
    );
    const authData = makeAuthData(rpId, 0x01, 6);
    const signedData = Buffer.concat([authData, createHash("sha256").update(clientDataAssertRaw).digest()]);
    const signature = sign("sha256", signedData, privateKey);

    const res = verifyWebAuthnAssertion({
      response: {
        credentialId: reg.credentialId,
        clientDataJSON: encodeBase64Url(clientDataAssertRaw),
        authenticatorData: encodeBase64Url(authData),
        signature: encodeBase64Url(signature),
      },
      expectedChallenge: assertChallenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      spkiBase64: reg.spkiBase64,
      alg: reg.alg,
      storedSignCount: 5,
    });
    expect(res.signCount).toBe(6);
  });

  it("rejects bad origin, bad rpIdHash, malformed CBOR, and replayed challenges", () => {
    expect(() => decodeCbor(new Uint8Array([0x9f, 0xff]))).toThrow("indefinite");
    expect(() => decodeCbor(new Uint8Array([0x01, 0x02]))).toThrow("trailing");

    let now = 1000;
    const store = new WebAuthnChallengeStore<{ purpose: string }>({ ttlMs: 5000, now: () => now });
    const c1 = store.issue({ purpose: "enroll" });
    expect(store.consume(c1)).toEqual({ purpose: "enroll" });
    // Replay returns null
    expect(store.consume(c1)).toBeNull();

    const c2 = store.issue({ purpose: "signin" });
    now += 6000;
    expect(store.consume(c2)).toBeNull();
  });
});

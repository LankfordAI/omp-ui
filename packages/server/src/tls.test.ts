import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CH, type ChannelTable } from "@omp-ui/core";
import { FLEET_PEER_TOKEN_PREFIX, type FleetPairRedeemRequest } from "@omp-ui/core/fleet-peers";
import {
  computeSpkiFingerprint,
  connectInstanceClient,
  ensureSelfSignedTlsCert,
  generateSelfSignedCert,
  hashRemotePassword,
  InstanceConnectError,
  isValidTlsFingerprint,
  mintRemoteToken,
  pinnedHttpsRequest,
  probeTlsCertificate,
  redeemFleetPairingCode,
  signInForCredential,
  startRemoteServer,
  verifySpkiFingerprint,
  type FleetPeerAuth,
  type InstanceClient,
  type RemoteHost,
  type RemoteServerHandle,
} from "./index";

const TOKEN = mintRemoteToken();
const PASSWORD = "correct-horse-battery-staple";

function fakeHost(): RemoteHost {
  const sinks = new Set<(channel: string, args: unknown[]) => void>();
  const table = {
    request: {
      [CH.getState]: () => ({ ok: 42 }),
    },
    notify: {},
  } as unknown as ChannelTable;
  return {
    handlers: () => table,
    addSink(sink) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
  };
}

const openServers: RemoteServerHandle[] = [];
const openClients: InstanceClient[] = [];
const rawHttpsServers: https.Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const c of openClients.splice(0)) c.close();
  for (const h of openServers.splice(0)) await h.close();
  for (const s of rawHttpsServers.splice(0)) {
    await new Promise<void>((done) => {
      s.close(() => done());
      s.closeAllConnections();
    });
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-tls-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("pure-Node self-signed X.509 TLS generation & SPKI fingerprints", () => {
  it("generates a valid X.509 v3 ECDSA certificate parsed by Node crypto with SANs and a canonical fingerprint", () => {
    const generated = generateSelfSignedCert({
      commonName: "omp-ui-test",
      dnsNames: ["workstation.local"],
      ipAddresses: ["10.0.0.5"],
    });

    expect(generated.certPem).toContain("-----BEGIN CERTIFICATE-----");
    expect(generated.keyPem).toContain("-----BEGIN PRIVATE KEY-----");
    expect(isValidTlsFingerprint(generated.fingerprint)).toBe(true);
    expect(computeSpkiFingerprint(generated.certPem)).toBe(generated.fingerprint);

    const x509 = new crypto.X509Certificate(generated.certPem);
    const priv = crypto.createPrivateKey(generated.keyPem);
    expect(x509.subject).toContain("CN=omp-ui-test");
    expect(x509.issuer).toContain("CN=omp-ui-test");
    expect(x509.ca).toBe(false);
    expect(x509.checkPrivateKey(priv)).toBe(true);
    expect(x509.verify(x509.publicKey)).toBe(true);
    expect(x509.subjectAltName).toContain("DNS:localhost");
    expect(x509.subjectAltName).toContain("DNS:workstation.local");
    expect(x509.subjectAltName).toContain("IP Address:127.0.0.1");
    expect(x509.subjectAltName).toContain("IP Address:10.0.0.5");

    expect(verifySpkiFingerprint(x509.raw, generated.fingerprint)).toBe(true);
    const other = generateSelfSignedCert();
    expect(verifySpkiFingerprint(x509.raw, other.fingerprint)).toBe(false);
    expect(verifySpkiFingerprint(x509.raw, "sha256:not-valid")).toBe(false);
  });

  it("persists 0600 cert/key files via ensureSelfSignedTlsCert and reloads the identical cert and fingerprint", () => {
    const dir = makeTempDir();
    const first = ensureSelfSignedTlsCert(dir);
    const certPath = path.join(dir, "tls-cert.pem");
    const keyPath = path.join(dir, "tls-key.pem");

    expect(fs.existsSync(certPath)).toBe(true);
    expect(fs.existsSync(keyPath)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(certPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    }

    const second = ensureSelfSignedTlsCert(dir);
    expect(second.certPem).toBe(first.certPem);
    expect(second.keyPem).toBe(first.keyPem);
    expect(second.fingerprint).toBe(first.fingerprint);
  });
});

describe("startRemoteServer HTTPS + WSS + discovery healthz + SPKI TOFU pinning", () => {
  it("serves HTTPS/WSS, emits Secure cookies, exposes tlsFingerprint, and answers /healthz?discover=1 without leaking secrets", async () => {
    const cert = generateSelfSignedCert();
    const password = hashRemotePassword(PASSWORD);
    const peerToken = `${FLEET_PEER_TOKEN_PREFIX}test-peer-token-123456`;
    const fleetPeers: FleetPeerAuth = {
      verifyPeerToken: (t) =>
        t === peerToken ? { peerId: "peer-1", instanceId: "inst-peer-1", label: "peer-1" } : null,
      redeemInvite: (req: FleetPairRedeemRequest) => {
        if (req.pairingCode !== "PAIR-1234") return { status: 401, error: "invalid code" };
        return {
          status: 200,
          body: {
            peerToken,
            peerId: "peer-1",
            memberInstanceId: "host-instance-12345678",
            effectiveRung: "observe",
            ceiling: "observe",
          },
        };
      },
    };

    const handle = await startRemoteServer({
      host: fakeHost(),
      token: TOKEN,
      bind: "localhost",
      port: 0,
      webRoot: "/nonexistent-web-root",
      password,
      version: "1.2.3-test",
      instanceId: "host-instance-12345678",
      fleetPeers,
      tls: { cert: cert.certPem, key: cert.keyPem },
    });
    openServers.push(handle);

    expect(handle.tlsFingerprint).toBe(cert.fingerprint);
    expect(handle.urls[0]).toBe(`https://127.0.0.1:${handle.port}/`);
    expect(handle.tokenUrls[0]).toBe(
      `https://127.0.0.1:${handle.port}/?t=${encodeURIComponent(TOKEN)}&fp=${encodeURIComponent(cert.fingerprint)}`,
    );

    const origin = `https://127.0.0.1:${handle.port}`;

    // Plain /healthz stays 401 when unauthenticated (reconnect probe contract).
    const plainHealthz = await pinnedHttpsRequest(`${origin}/healthz`, cert.fingerprint);
    expect(plainHealthz.status).toBe(401);

    // Discovery /healthz?discover=1 returns JSON metadata with zero secrets.
    const discover = await pinnedHttpsRequest(`${origin}/healthz?discover=1`, cert.fingerprint);
    expect(discover.status).toBe(200);
    const discoverJson = JSON.parse(discover.body.toString("utf8")) as Record<string, unknown>;
    expect(discoverJson).toEqual({
      app: "omp-ui",
      version: "1.2.3-test",
      tls: true,
      instanceIdPrefix: "host-ins",
      tlsFingerprint: cert.fingerprint,
    });
    expect(JSON.stringify(discoverJson)).not.toContain(TOKEN);
    expect(JSON.stringify(discoverJson)).not.toContain(PASSWORD);

    // Set-Cookie on /login carries Secure when TLS is enabled.
    const loginRes = await pinnedHttpsRequest(`${origin}/login`, cert.fingerprint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password: PASSWORD }).toString(),
    });
    expect(loginRes.status).toBe(302);
    const setCookies = loginRes.headers["set-cookie"];
    const cookieLine = Array.isArray(setCookies) ? setCookies[0] : setCookies;
    expect(cookieLine).toContain("; Secure");

    // signInForCredential succeeds with matching tlsFingerprint.
    const sessionCred = await signInForCredential(origin, PASSWORD, {
      tlsFingerprint: cert.fingerprint,
    });
    expect(sessionCred.length).toBeGreaterThan(0);

    // redeemFleetPairingCode succeeds with matching tlsFingerprint.
    const redeemed = await redeemFleetPairingCode(
      origin,
      {
        pairingCode: "PAIR-1234",
        instanceId: "inst-peer-1",
        label: "peer-1",
      },
      { tlsFingerprint: cert.fingerprint },
    );
    expect(redeemed.peerToken).toBe(peerToken);

    // connectInstanceClient succeeds over WSS with matching tlsFingerprint and handles RPC.
    const client = await connectInstanceClient(origin, sessionCred, {
      tlsFingerprint: cert.fingerprint,
    });
    openClients.push(client);
    const state = await client.request<{ ok: number }>(CH.getState, []);
    expect(state).toEqual({ ok: 42 });
  });

  it("aborts TLS before sending any HTTP bytes or Authorization headers when tlsFingerprint mismatches", async () => {
    const serverCert = generateSelfSignedCert();
    const wrongCert = generateSelfSignedCert();
    expect(wrongCert.fingerprint).not.toBe(serverCert.fingerprint);

    let httpRequestsReceived = 0;
    let upgradeEventsReceived = 0;
    const seenAuthHeaders: string[] = [];

    const rawServer = https.createServer(
      { cert: serverCert.certPem, key: serverCert.keyPem },
      (req, res) => {
        httpRequestsReceived++;
        if (req.headers.authorization) seenAuthHeaders.push(req.headers.authorization);
        res.writeHead(200);
        res.end("should never be reached");
      },
    );
    rawServer.on("upgrade", (req, socket) => {
      upgradeEventsReceived++;
      if (req.headers.authorization) seenAuthHeaders.push(req.headers.authorization);
      socket.destroy();
    });
    rawHttpsServers.push(rawServer);

    await new Promise<void>((resolve) => rawServer.listen(0, "127.0.0.1", () => resolve()));
    const address = rawServer.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected numeric server address");
    }
    const origin = `https://127.0.0.1:${address.port}`;

    // 1. WebSocket client rejects with tls-mismatch and sends ZERO bytes/headers.
    let wsErr: unknown = null;
    try {
      await connectInstanceClient(origin, "super-secret-bearer-token", {
        tlsFingerprint: wrongCert.fingerprint,
        timeoutMs: 3000,
      });
    } catch (err) {
      wsErr = err;
    }
    expect(wsErr).toBeInstanceOf(InstanceConnectError);
    const connectErr = wsErr as InstanceConnectError;
    expect(connectErr.failure.kind).toBe("tls-mismatch");
    if (connectErr.failure.kind === "tls-mismatch") {
      expect(connectErr.failure.expected).toBe(wrongCert.fingerprint);
      expect(connectErr.failure.actual).toBe(serverCert.fingerprint);
    }

    // 2. signInForCredential rejects with tls-mismatch and sends ZERO HTTP requests.
    let signInErr: unknown = null;
    try {
      await signInForCredential(origin, "super-secret-password", {
        tlsFingerprint: wrongCert.fingerprint,
      });
    } catch (err) {
      signInErr = err;
    }
    expect(signInErr).toBeInstanceOf(InstanceConnectError);
    expect((signInErr as InstanceConnectError).failure.kind).toBe("tls-mismatch");

    // 3. redeemFleetPairingCode rejects with tls-mismatch and sends ZERO HTTP requests.
    let redeemErr: unknown = null;
    try {
      await redeemFleetPairingCode(
        origin,
        { pairingCode: "PAIR-SECRET", instanceId: "inst-1", label: "peer" },
        { tlsFingerprint: wrongCert.fingerprint },
      );
    } catch (err) {
      redeemErr = err;
    }
    expect(redeemErr).toBeInstanceOf(InstanceConnectError);
    expect((redeemErr as InstanceConnectError).failure.kind).toBe("tls-mismatch");

    // Yield briefly so any in-flight TLS close/request events drain before asserting.
    await new Promise((r) => setTimeout(r, 50));
    expect(httpRequestsReceived).toBe(0);
    expect(upgradeEventsReceived).toBe(0);
    expect(seenAuthHeaders).toEqual([]);
  });

  it("probes a live self-signed TLS server without invoking HTTP routes and rejects plain HTTP or closed ports", async () => {
    const serverCert = generateSelfSignedCert({ commonName: "omp-ui-probe" });
    let httpRequests = 0;
    const rawServer = https.createServer(
      { cert: serverCert.certPem, key: serverCert.keyPem },
      (_req, res) => {
        httpRequests++;
        res.writeHead(200);
        res.end("ok");
      },
    );
    rawHttpsServers.push(rawServer);
    await new Promise<void>((resolve) => rawServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = rawServer.address();
    if (addr === null || typeof addr === "string") throw new Error("expected numeric port");

    const probe = await probeTlsCertificate("127.0.0.1", addr.port);
    expect(probe.fingerprint).toBe(serverCert.fingerprint);
    expect(probe.subject).toContain("CN=omp-ui-probe");
    expect(probe.issuer).toContain("CN=omp-ui-probe");
    expect(probe.validFrom).not.toBeNull();
    expect(probe.validTo).not.toBeNull();
    expect(probe.selfSigned).toBe(true);
    expect(httpRequests).toBe(0);

    const plainHttp = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("plain");
    });
    await new Promise<void>((resolve) => plainHttp.listen(0, "127.0.0.1", () => resolve()));
    const plainAddr = plainHttp.address();
    if (plainAddr === null || typeof plainAddr === "string") throw new Error("expected numeric port");
    try {
      await expect(probeTlsCertificate("127.0.0.1", plainAddr.port, 1_000)).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => {
        plainHttp.close(() => resolve());
        plainHttp.closeAllConnections();
      });
    }

    // Reserve then immediately close a port so connecting to it fails cleanly.
    const temp = net.createServer();
    await new Promise<void>((resolve) => temp.listen(0, "127.0.0.1", () => resolve()));
    const closedPort = (temp.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => temp.close(() => resolve()));
    await expect(probeTlsCertificate("127.0.0.1", closedPort, 1_000)).rejects.toThrow();
  });
});

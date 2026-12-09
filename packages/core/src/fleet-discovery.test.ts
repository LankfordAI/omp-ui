import { describe, expect, it } from "vitest";
import {
  MDNS_MULTICAST_ADDR,
  MDNS_PORT,
  MDNS_SERVICE_TYPE,
  decodeMdnsPacket,
  discoveredPeersFromMdnsPacket,
  encodeMdnsAnnouncement,
  encodeMdnsQuery,
  parseHealthzDiscoveryPayload,
  parseNetbirdStatusJson,
  parseTailscaleStatusJson,
  tailscaleServeCommand,
} from "./fleet-discovery";

describe("mDNS packet encode/decode", () => {
  it("exports standard mDNS discovery constants", () => {
    expect(MDNS_SERVICE_TYPE).toBe("_omp-ui._tcp.local");
    expect(MDNS_MULTICAST_ADDR).toBe("224.0.0.251");
    expect(MDNS_PORT).toBe(5353);
  });

  it("round-trips PTR, SRV, TXT, and A records and assembles a DiscoveredPeer", () => {
    const packet = encodeMdnsAnnouncement({
      instanceName: "gpu-box",
      hostName: "gpu-box.local",
      ipv4: "192.168.1.42",
      port: 4677,
      txt: {
        v: "1.2.3",
        id: "inst_abcd1234",
        name: "GPU Box",
        proto: "https",
        fp: "AbCdEf012345",
        lite: "1",
        token: "secret-must-never-leak",
      },
      ttl: 120,
    });

    const decoded = decodeMdnsPacket(packet);
    expect(decoded.ptrNames).toEqual([`gpu-box.${MDNS_SERVICE_TYPE}`]);
    expect(decoded.srvs).toEqual([
      {
        name: `gpu-box.${MDNS_SERVICE_TYPE}`,
        target: "gpu-box.local",
        port: 4677,
      },
    ]);
    expect(decoded.aRecords).toEqual([{ name: "gpu-box.local", ip: "192.168.1.42" }]);
    expect(decoded.txts).toEqual([
      {
        name: `gpu-box.${MDNS_SERVICE_TYPE}`,
        entries: {
          v: "1.2.3",
          id: "inst_abcd1234",
          name: "GPU Box",
          proto: "https",
          fp: "AbCdEf012345",
          lite: "1",
        },
      },
    ]);

    const peers = discoveredPeersFromMdnsPacket(packet);
    expect(peers).toEqual([
      {
        id: "mdns:192.168.1.42:4677",
        source: "mdns",
        name: "GPU Box",
        url: "https://192.168.1.42:4677",
        proto: "https",
        instanceIdPrefix: "inst_abcd1234",
        tlsFingerprint: null,
        tlsFingerprintPrefix: "AbCdEf012345",
        lite: true,
        version: "1.2.3",
      },
    ]);
  });

  it("filters out the local host by instanceIdPrefix", () => {
    const packet = encodeMdnsAnnouncement({
      instanceName: "my-laptop",
      hostName: "my-laptop",
      ipv4: "10.0.0.5",
      port: 4677,
      txt: {
        v: "1.0.0",
        id: "self-prefix-1",
        name: "My Laptop",
        proto: "http",
      },
    });

    expect(discoveredPeersFromMdnsPacket(packet, "self-prefix-1")).toEqual([]);
    expect(discoveredPeersFromMdnsPacket(packet, "other-prefix")).toHaveLength(1);
  });

  it("accepts a full sha256 fingerprint in TXT fp and derives its 12-char prefix", () => {
    const fullFp = "sha256:0123456789abcdefABCDEF_-0123456789abcdefABC";
    const packet = encodeMdnsAnnouncement({
      instanceName: "tls-host",
      hostName: "tls-host.local",
      ipv4: "192.168.1.99",
      port: 8443,
      txt: { proto: "https", fp: fullFp },
    });
    const [peer] = discoveredPeersFromMdnsPacket(packet);
    expect(peer?.tlsFingerprint).toBe(fullFp);
    expect(peer?.tlsFingerprintPrefix).toBe("0123456789ab");
  });

  it("encodes a valid PTR query and tolerates truncated/malformed packets", () => {
    const query = encodeMdnsQuery();
    expect(query.length).toBeGreaterThan(12);
    // QDCOUNT = 1, ANCOUNT = 0
    expect((query[4]! << 8) | query[5]!).toBe(1);
    expect((query[6]! << 8) | query[7]!).toBe(0);
    expect(decodeMdnsPacket(query)).toEqual({ ptrNames: [], srvs: [], txts: [], aRecords: [] });
    expect(decodeMdnsPacket(new Uint8Array([0, 1, 2]))).toEqual({
      ptrNames: [],
      srvs: [],
      txts: [],
      aRecords: [],
    });
    // Pointer loop must terminate cleanly
    const loop = new Uint8Array([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 0x0c]);
    expect(decodeMdnsPacket(loop)).toEqual({ ptrNames: [], srvs: [], txts: [], aRecords: [] });
  });
});

describe("parseTailscaleStatusJson", () => {
  it("extracts Self DNSName and IPv4 peers with online status", () => {
    const raw = JSON.stringify({
      Self: { DNSName: "workstation.tailnet.ts.net." },
      Peer: {
        "nodekey:1": {
          HostName: "mac-studio",
          DNSName: "mac-studio.tailnet.ts.net.",
          TailscaleIPs: ["100.64.0.10", "fd7a:115c:a1e0::1"],
          Online: true,
        },
        "nodekey:2": {
          HostName: "offline-box",
          DNSName: "offline-box.tailnet.ts.net.",
          TailscaleIPs: ["100.64.0.11"],
          Online: false,
        },
        "nodekey:3": {
          HostName: "ipv6-only",
          TailscaleIPs: ["fd7a:115c:a1e0::2"],
          Online: true,
        },
      },
    });

    expect(parseTailscaleStatusJson(raw)).toEqual({
      selfDnsName: "workstation.tailnet.ts.net",
      peers: [
        {
          name: "mac-studio",
          ip: "100.64.0.10",
          dnsName: "mac-studio.tailnet.ts.net",
          online: true,
        },
        {
          name: "offline-box",
          ip: "100.64.0.11",
          dnsName: "offline-box.tailnet.ts.net",
          online: false,
        },
      ],
    });
  });

  it("returns empty defaults on malformed or non-object JSON", () => {
    expect(parseTailscaleStatusJson("{not json")).toEqual({ selfDnsName: null, peers: [] });
    expect(parseTailscaleStatusJson("[]")).toEqual({ selfDnsName: null, peers: [] });
  });
});

describe("parseNetbirdStatusJson", () => {
  it("extracts peers from peers.details and strips CIDR suffixes", () => {
    const raw = JSON.stringify({
      peers: {
        details: [
          { fqdn: "worker-1.netbird.cloud", netbirdIp: "100.88.1.2/16", status: "Connected" },
          { name: "worker-2", netbirdIp: "100.88.1.3", status: "Disconnected" },
          { name: "bad-ip", netbirdIp: "not-an-ip", status: "Connected" },
        ],
      },
    });

    expect(parseNetbirdStatusJson(raw)).toEqual([
      { name: "worker-1", ip: "100.88.1.2", online: true },
      { name: "worker-2", ip: "100.88.1.3", online: false },
    ]);
  });

  it("returns [] on invalid JSON", () => {
    expect(parseNetbirdStatusJson("not-json")).toEqual([]);
    expect(parseNetbirdStatusJson("{}")).toEqual([]);
  });
});

describe("parseHealthzDiscoveryPayload", () => {
  const validFp = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  it("accepts valid payloads with or without tlsFingerprint", () => {
    expect(
      parseHealthzDiscoveryPayload({
        app: "omp-ui",
        version: "0.9.0",
        tls: true,
        instanceIdPrefix: "abcd1234",
        tlsFingerprint: validFp,
      }),
    ).toEqual({
      app: "omp-ui",
      version: "0.9.0",
      tls: true,
      instanceIdPrefix: "abcd1234",
      tlsFingerprint: validFp,
    });

    expect(
      parseHealthzDiscoveryPayload({
        app: "omp-ui",
        version: "0.9.0",
        tls: false,
        instanceIdPrefix: "abcd1234",
      }),
    ).toEqual({
      app: "omp-ui",
      version: "0.9.0",
      tls: false,
      instanceIdPrefix: "abcd1234",
    });
  });

  it("rejects non-omp-ui apps, missing fields, and malformed fingerprints", () => {
    expect(parseHealthzDiscoveryPayload(null)).toBeNull();
    expect(parseHealthzDiscoveryPayload({ app: "other", version: "1", tls: false, instanceIdPrefix: "a" })).toBeNull();
    expect(parseHealthzDiscoveryPayload({ app: "omp-ui", version: "", tls: false, instanceIdPrefix: "a" })).toBeNull();
    expect(parseHealthzDiscoveryPayload({ app: "omp-ui", version: "1", tls: "yes", instanceIdPrefix: "a" })).toBeNull();
    expect(
      parseHealthzDiscoveryPayload({
        app: "omp-ui",
        version: "1",
        tls: true,
        instanceIdPrefix: "a",
        tlsFingerprint: "sha256:short",
      }),
    ).toBeNull();
  });
});

describe("tailscaleServeCommand", () => {
  it("formats http and https+insecure upstream targets", () => {
    expect(tailscaleServeCommand(4677, false)).toBe("tailscale serve --bg http://127.0.0.1:4677");
    expect(tailscaleServeCommand(8443, true)).toBe("tailscale serve --bg https+insecure://127.0.0.1:8443");
  });
});

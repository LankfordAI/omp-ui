import { describe, expect, it } from "vitest";
import {
  buildManagedRelayPublicOrigin,
  managedShareDisclosure,
  parseCloudflaredQuickTunnelUrl,
  parseManagedRelaySubdomain,
  parseManagedRelayUrl,
  scrubManagedShareLogLine,
} from "./managed-share";
import { resolveCloudflaredBinary } from "./paths";

describe("managed-share validators and helpers", () => {
  it("accepts bare https:// relay URLs and rejects http, paths, userinfo, and loopback", () => {
    expect(parseManagedRelayUrl("")).toBeNull();
    expect(parseManagedRelayUrl("  ")).toBeNull();
    expect(parseManagedRelayUrl("https://share.example.com")).toBe("https://share.example.com");
    expect(parseManagedRelayUrl("https://share.example.com:8443/")).toBe("https://share.example.com:8443");
    expect(parseManagedRelayUrl("https://fdi.example.com")).toBe("https://fdi.example.com");
    expect(parseManagedRelayUrl("https://fc-shared.example.org")).toBe("https://fc-shared.example.org");
    expect(parseManagedRelayUrl("https://[fd00::1]")).toBe("invalid");
    expect(parseManagedRelayUrl("https://[fc00::1]")).toBe("invalid");

    expect(parseManagedRelayUrl("http://share.example.com")).toBe("invalid");
    expect(parseManagedRelayUrl("https://share.example.com/path")).toBe("invalid");
    expect(parseManagedRelayUrl("https://share.example.com?a=1")).toBe("invalid");
    expect(parseManagedRelayUrl("https://share.example.com#frag")).toBe("invalid");
    expect(parseManagedRelayUrl("https://user:pass@share.example.com")).toBe("invalid");
    expect(parseManagedRelayUrl("https://localhost:8443")).toBe("invalid");
    expect(parseManagedRelayUrl("https://127.0.0.1:8443")).toBe("invalid");
    expect(parseManagedRelayUrl("https://[::1]:8443")).toBe("invalid");
    expect(parseManagedRelayUrl("not-a-url")).toBe("invalid");
  });

  it("validates subdomain slugs and builds public origins", () => {
    expect(parseManagedRelaySubdomain("")).toBeNull();
    expect(parseManagedRelaySubdomain("Alice-1")).toBe("alice-1");
    expect(parseManagedRelaySubdomain("-bad")).toBe("invalid");
    expect(parseManagedRelaySubdomain("bad-")).toBe("invalid");
    expect(parseManagedRelaySubdomain("a.b")).toBe("invalid");

    expect(buildManagedRelayPublicOrigin("https://share.example.com", "single-host", "")).toBe(
      "https://share.example.com",
    );
    expect(buildManagedRelayPublicOrigin("https://share.example.com", "subdomain", "alice")).toBe(
      "https://alice.share.example.com",
    );
    expect(buildManagedRelayPublicOrigin("https://share.example.com", "subdomain", "")).toBeNull();
  });

  it("extracts only strict https://*.trycloudflare.com quick tunnel URLs", () => {
    expect(
      parseCloudflaredQuickTunnelUrl("2026-01-01 | https://cool-cat-123.trycloudflare.com |"),
    ).toBe("https://cool-cat-123.trycloudflare.com");
    expect(parseCloudflaredQuickTunnelUrl("http://cool-cat-123.trycloudflare.com")).toBeNull();
    expect(parseCloudflaredQuickTunnelUrl("https://evil.example.com")).toBeNull();
    expect(parseCloudflaredQuickTunnelUrl("https://a.b.trycloudflare.com")).toBeNull();
  });

  it("scrubs invite secrets, tokens, auth/cookie headers, and URL query/fragments", () => {
    const raw =
      "err ompui_shr_abc123 ompui_gst_def456 ompui_mbr_ghi789 ompui_rly_jkl012 Bearer secretToken123 Cookie: omp_ui_guest=xyz https://share.example.com/share/id#secret?t=1";
    const scrubbed = scrubManagedShareLogLine(raw);
    expect(scrubbed).not.toContain("abc123");
    expect(scrubbed).not.toContain("def456");
    expect(scrubbed).not.toContain("ghi789");
    expect(scrubbed).not.toContain("jkl012");
    expect(scrubbed).not.toContain("secretToken123");
    expect(scrubbed).not.toContain("omp_ui_guest=xyz");
    expect(scrubbed).not.toContain("#secret");
    expect(scrubbed).not.toContain("?t=1");
  });

  it("validates and normalizes custom Cloudflare Named Tunnel hostnames", async () => {
    const {
      buildCloudflaredNamedPublicOrigin,
      parseCloudflaredLoginUrl,
      parseManagedCloudflaredHostname,
    } = await import("./managed-share");

    expect(parseManagedCloudflaredHostname("")).toBeNull();
    expect(parseManagedCloudflaredHostname("  SHARE.Example.COM  ")).toBe("share.example.com");
    expect(parseManagedCloudflaredHostname("https://share.example.com/")).toBe("share.example.com");
    expect(parseManagedCloudflaredHostname("https://share.example.com:443")).toBe(
      "share.example.com",
    );
    expect(buildCloudflaredNamedPublicOrigin("share.example.com")).toBe(
      "https://share.example.com",
    );

    for (const bad of [
      "http://share.example.com",
      "https://user:pass@share.example.com",
      "https://share.example.com/path",
      "https://share.example.com?x=1",
      "https://share.example.com:8443",
      "localhost",
      "127.0.0.1",
      "192.168.1.5",
      "[::1]",
      "*.example.com",
      "singlelabel",
      "foo.trycloudflare.com",
      "foo.cfargotunnel.com",
    ]) {
      expect(parseManagedCloudflaredHostname(bad)).toBe("invalid");
    }

    expect(
      parseCloudflaredLoginUrl(
        "Open https://dash.cloudflare.com/argotunnel?callback=https%3A%2F%2Flogin.cloudflareaccess.org%2Fabc",
      ),
    ).toBe(
      "https://dash.cloudflare.com/argotunnel?callback=https%3A%2F%2Flogin.cloudflareaccess.org%2Fabc",
    );
    expect(parseCloudflaredLoginUrl("https://evil.example.com/argotunnel?a=1")).toBeNull();
  });

  it("scrubs PEM blocks, TunnelSecret, apiToken, and TUNNEL_CRED_CONTENTS", () => {
    const raw =
      '-----BEGIN ARGO TUNNEL TOKEN-----\nabc123\n-----END ARGO TUNNEL TOKEN----- {"TunnelSecret":"sec1","apiToken":"tok2"} TUNNEL_CRED_CONTENTS=secretval';
    const scrubbed = scrubManagedShareLogLine(raw);
    expect(scrubbed).toContain("[redacted-pem]");
    expect(scrubbed).not.toContain("abc123");
    expect(scrubbed).not.toContain("sec1");
    expect(scrubbed).not.toContain("tok2");
    expect(scrubbed).not.toContain("secretval");
  });

  it("returns complete 5-section disclosure descriptors", () => {
    const relay = managedShareDisclosure("relay", "https://share.example.com", false);
    expect(relay.operator).toContain("https://share.example.com");
    expect(relay.trustBoundary).toBeTruthy();
    expect(relay.dataExposure).toBeTruthy();
    expect(relay.cost).toBeTruthy();
    expect(relay.lifetime).toBeTruthy();
    expect(relay.binaryDownloadNote).toBeNull();

    const cfDownload = managedShareDisclosure("cloudflared", "", true);
    expect(cfDownload.operator).toContain("Cloudflare");
    expect(cfDownload.binaryDownloadNote).toContain("SHA-256");

    const cfNamed = managedShareDisclosure("cloudflared-named", "https://share.example.com", false);
    expect(cfNamed.title).toContain("Named Tunnel");
    expect(cfNamed.operator).toContain("https://share.example.com");
    expect(cfNamed.lifetime).toContain("Stable hostname");
    expect(cfNamed.binaryDownloadNote).toBeNull();
  });

  it("resolves cloudflared binary in env > system > managed precedence", () => {
    const existing = new Set([
      "/custom/cloudflared",
      "/usr/local/bin/cloudflared",
      "/home/u/.local/share/omp-ui/bin/cloudflared",
    ]);
    const exists = (p: string) => existing.has(p);

    expect(
      resolveCloudflaredBinary(
        { OMP_UI_CLOUDFLARED_PATH: "/custom/cloudflared", PATH: "/usr/local/bin" },
        "linux",
        "/home/u",
        exists,
      ),
    ).toEqual({ path: "/custom/cloudflared", source: "env" });

    expect(
      resolveCloudflaredBinary({ PATH: "/usr/local/bin" }, "linux", "/home/u", exists),
    ).toEqual({ path: "/usr/local/bin/cloudflared", source: "system" });

    existing.delete("/usr/local/bin/cloudflared");
    expect(
      resolveCloudflaredBinary({ PATH: "/usr/local/bin" }, "linux", "/home/u", exists),
    ).toEqual({ path: "/home/u/.local/share/omp-ui/bin/cloudflared", source: "managed" });
  });
});

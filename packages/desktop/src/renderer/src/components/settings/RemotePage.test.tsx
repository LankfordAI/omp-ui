// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const qrCalls: string[] = [];
vi.mock("../PairingQr", () => ({
  PairingQr: ({ url, title, caption }: { url: string; title: string; caption: string }) => {
    qrCalls.push(url);
    return (
      <div data-testid="pairing-qr" data-url={url} data-title={title} data-caption={caption} />
    );
  },
}));

const backendMock = {
  getState: vi.fn(),
  onStateChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
  remoteTailscaleInfo: vi.fn(async () => null),
  setRemoteEnabled: vi.fn(async () => {}),
  setRemoteBind: vi.fn(async () => {}),
  setRemotePort: vi.fn(async () => {}),
  setRemoteTlsMode: vi.fn(async () => {}),
  setRemoteAdvertiseLan: vi.fn(async () => {}),
  setRemotePassword: vi.fn(async () => {}),
  clearRemotePassword: vi.fn(async () => {}),
  setRemotePublicOrigin: vi.fn(async () => {}),
  rotateRemoteToken: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../../store");
const { RemotePage, pairingQrUrl } = await import("./RemotePage");

const FP = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

let root: Root | null = null;

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<RemotePage />));
}

function qrNode(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>('[data-testid="pairing-qr"]');
  if (el === null) throw new Error("PairingQr not rendered");
  return el;
}

beforeEach(() => {
  qrCalls.length = 0;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.innerHTML = "";
});

describe("pairingQrUrl", () => {
  it("embeds ?fp= and strips ?t= in password mode with self-signed TLS", () => {
    const out = pairingQrUrl("https://192.168.1.20:4677/?t=secret-token", FP, true);
    expect(out).toBe(`https://192.168.1.20:4677/?fp=${encodeURIComponent(FP)}`);
  });

  it("keeps ?t= and embeds ?fp= in token-only mode with self-signed TLS", () => {
    const out = pairingQrUrl("https://192.168.1.20:4677/?t=secret-token", FP, false);
    const parsed = new URL(out);
    expect(parsed.origin).toBe("https://192.168.1.20:4677");
    expect(parsed.searchParams.get("t")).toBe("secret-token");
    expect(parsed.searchParams.get("fp")).toBe(FP);
  });

  it("returns raw URL when TLS fingerprint is null (plain HTTP)", () => {
    const url = "http://192.168.1.20:4677/?t=secret-token";
    expect(pairingQrUrl(url, null, false)).toBe(url);
    expect(pairingQrUrl("http://192.168.1.20:4677/", null, true)).toBe(
      "http://192.168.1.20:4677/",
    );
  });

  it("does not attach ?fp= to an http:// URL even if fingerprint is non-null", () => {
    const url = "http://192.168.1.20:4677/";
    expect(pairingQrUrl(url, FP, true)).toBe(url);
  });
});

describe("RemotePage QR pairing", () => {
  it("renders pinned QR without token in password mode and hides selector for single URL", () => {
    useStore.setState({
      remote: {
        enabled: true,
        bind: "lan",
        port: 4677,
        status: "listening",
        urls: ["https://192.168.1.20:4677/?t=tok123"],
        tokenUrls: ["https://192.168.1.20:4677/?t=tok123"],
        hasPassword: true,
        token: "tok123",
        error: null,
        tlsMode: "self-signed",
        tlsFingerprint: FP,
        webBundleMissing: false,
      },
    });

    render();

    expect(document.body.querySelector("#remote-qr-address-select")).toBeNull();
    const qr = qrNode();
    expect(qr.dataset.url).toBe(`https://192.168.1.20:4677/?fp=${encodeURIComponent(FP)}`);
    expect(qr.dataset.caption).toContain("certificate pin");
    expect(qr.dataset.caption).toContain("password");
  });

  it("renders address selector for multi-NIC hosts and updates QR URL when switched", () => {
    useStore.setState({
      remote: {
        enabled: true,
        bind: "lan",
        port: 4677,
        status: "listening",
        urls: [
          "https://172.17.0.1:4677/?t=tok123",
          "https://192.168.1.20:4677/?t=tok123",
          "https://100.64.0.10:4677/?t=tok123",
        ],
        tokenUrls: [],
        hasPassword: false,
        token: "tok123",
        error: null,
        tlsMode: "self-signed",
        tlsFingerprint: FP,
        webBundleMissing: false,
      },
    });

    render();

    const select = document.body.querySelector<HTMLSelectElement>("#remote-qr-address-select");
    expect(select).not.toBeNull();
    expect(select!.options).toHaveLength(3);
    expect(select!.options[0]?.textContent).toBe("https://172.17.0.1:4677");
    expect(select!.options[1]?.textContent).toBe("https://192.168.1.20:4677");

    expect(new URL(qrNode().dataset.url!).origin).toBe("https://172.17.0.1:4677");

    act(() => {
      select!.value = "https://100.64.0.10:4677";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const updated = new URL(qrNode().dataset.url!);
    expect(updated.origin).toBe("https://100.64.0.10:4677");
    expect(updated.searchParams.get("t")).toBe("tok123");
    expect(updated.searchParams.get("fp")).toBe(FP);

    // Reordering remote.urls keeps the chosen origin selected.
    act(() => {
      useStore.setState((s) => ({
        remote: {
          ...s.remote,
          urls: [
            "https://192.168.1.20:4677/?t=tok123",
            "https://100.64.0.10:4677/?t=tok123",
            "https://172.17.0.1:4677/?t=tok123",
          ],
        },
      }));
    });
    expect(new URL(qrNode().dataset.url!).origin).toBe("https://100.64.0.10:4677");

    // Removing the chosen origin falls back to the first available URL.
    act(() => {
      useStore.setState((s) => ({
        remote: {
          ...s.remote,
          urls: [
            "https://192.168.1.20:4677/?t=tok123",
            "https://172.17.0.1:4677/?t=tok123",
          ],
        },
      }));
    });
    expect(new URL(qrNode().dataset.url!).origin).toBe("https://192.168.1.20:4677");
  });

  it("omits ?fp= in plain HTTP mode", () => {
    useStore.setState({
      remote: {
        enabled: true,
        bind: "lan",
        port: 4677,
        status: "listening",
        urls: ["http://192.168.1.20:4677/?t=tok123"],
        tokenUrls: [],
        hasPassword: false,
        token: "tok123",
        error: null,
        tlsMode: "off",
        webBundleMissing: false,
      },
    });

    render();

    expect(qrNode().dataset.url).toBe("http://192.168.1.20:4677/?t=tok123");
    expect(qrNode().dataset.caption).toContain("token already attached");
  });
});

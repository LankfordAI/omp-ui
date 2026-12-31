// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedShareState } from "@omp-ui/core/managed-share";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(window.navigator, "userAgent", {
  value: "Mozilla/5.0 Electron/43.0.0",
  configurable: true,
});

const backendMock = {
  managedShareState: vi.fn(async () => makeManagedShareState()),
  managedShareConfigureRelay: vi.fn(async () => makeManagedShareState()),
  managedShareStart: vi.fn(async () => makeManagedShareState()),
  managedShareStop: vi.fn(async () => makeManagedShareState()),
  managedShareCheckCloudflared: vi.fn(async () => ({
    installed: false,
    source: null,
    binaryPath: null,
    version: null,
    downloadProgress: null,
  })),
  managedShareConfigureCloudflaredNamed: vi.fn(async () => makeManagedShareState()),
  managedShareCloudflaredLogin: vi.fn(async () => makeManagedShareState()),
  managedShareCloudflaredCancelLogin: vi.fn(async () => makeManagedShareState()),
  managedShareCloudflaredDisconnect: vi.fn(async () => makeManagedShareState()),
  onManagedShareChanged: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { ManagedSharePanel } = await import("./ManagedSharePanel");
const { ManagedShareChip } = await import("./ManagedShareChip");

function makeManagedShareState(patch: Partial<ManagedShareState> = {}): ManagedShareState {
  return {
    status: "stopped",
    selectedProvider: "relay",
    activeProvider: null,
    publicOrigin: null,
    connectedGuests: 0,
    phaseDetail: null,
    error: null,
    recoveryHint: null,
    verification: null,
    cloudflaredStartup: null,
    startedAtMs: null,
    lastVerifiedAtMs: null,
    relayConfig: {
      url: "",
      routingMode: "single-host",
      subdomain: "",
      hasToken: false,
      tokenReadable: false,
      credentialStoreAvailable: true,
      sessionOnlyToken: false,
    },
    cloudflared: {
      installed: false,
      source: null,
      binaryPath: null,
      version: null,
      downloadProgress: null,
    },
    cloudflaredNamedConfig: {
      hostname: "",
      overwriteDns: false,
      signedIn: false,
      hasOriginCert: false,
      originCertReadable: true,
      accountId: null,
      zoneId: null,
      zoneHint: null,
      tunnelId: null,
      tunnelName: null,
      hasTunnelCredentials: false,
      tunnelCredentialsReadable: true,
      routedHostname: null,
      credentialStoreAvailable: true,
      sessionOnlySecrets: false,
    },
    cloudflaredLogin: {
      status: "idle",
      loginUrl: null,
      startedAtMs: null,
      error: null,
    },
    ...patch,
  };
}

/** A Quick Tunnel that has waited 4m 12s for Cloudflare to publish its hostname. */
function makeDnsWaitState(lastAnswer: "unpublished" | "published"): ManagedShareState {
  const now = Date.now();
  return makeManagedShareState({
    status: "connecting",
    selectedProvider: "cloudflared",
    activeProvider: "cloudflared",
    publicOrigin: "https://demo.trycloudflare.com",
    phaseDetail: "Waiting for Cloudflare DNS to publish hostname…",
    verification: { guestPage: "pending", redeemPath: "pending", liveSocket: "pending" },
    cloudflaredStartup: {
      tunnel: "registered",
      edgeLocation: "iad15",
      dns: {
        source: "authoritative",
        startedAtMs: now - 252_000,
        deadlineMs: now + 1_548_000,
        checks: 68,
        lastCheckedAtMs: now - 3_000,
        lastAnswer,
      },
    },
  });
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ managedShare: makeManagedShareState() });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  document.body.innerHTML = "";
});

async function renderNode(node: React.ReactNode): Promise<void> {
  await act(async () => {
    root!.render(node);
  });
}

function findButton(label: string): HTMLButtonElement {
  const buttons = Array.from(document.querySelectorAll("button"));
  const found = buttons.find((b) => b.textContent?.trim() === label);
  if (!found) {
    throw new Error(`Button not found: ${label}. Available: ${buttons.map((b) => b.textContent?.trim()).join(", ")}`);
  }
  return found;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ManagedSharePanel", () => {
  it("renders provider and routing-mode ChoiceCapsule controls and toggles subdomain input", async () => {
    await renderNode(<ManagedSharePanel />);

    const relayBtn = findButton("Self-hosted relay");
    const cfBtn = findButton("Cloudflare Quick Tunnel");
    expect(relayBtn.getAttribute("aria-pressed")).toBe("true");
    expect(cfBtn.getAttribute("aria-pressed")).toBe("false");

    const singleHostBtn = findButton("Single host");
    const subdomainBtn = findButton("Subdomain");
    expect(singleHostBtn.getAttribute("aria-pressed")).toBe("true");
    expect(subdomainBtn.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector('input[placeholder="alice"]')).toBeNull();

    await act(async () => {
      subdomainBtn.click();
    });
    expect(subdomainBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('input[placeholder="alice"]')).not.toBeNull();

    await act(async () => {
      cfBtn.click();
    });
    expect(cfBtn.getAttribute("aria-pressed")).toBe("true");
    expect(relayBtn.getAttribute("aria-pressed")).toBe("false");
    expect(backendMock.managedShareCheckCloudflared).toHaveBeenCalledTimes(1);
  });

  it("enables Save and Enable public HTTPS buttons appropriately and portals disclosure modal to document.body", async () => {
    await renderNode(<ManagedSharePanel />);

    const saveBtn = findButton("Save relay settings");
    const enableBtn = findButton("Enable public HTTPS…");
    expect(saveBtn.disabled).toBe(true);
    expect(enableBtn.disabled).toBe(true);

    const urlInput = document.querySelector<HTMLInputElement>('input[type="url"]')!;
    await act(async () => {
      setInputValue(urlInput, "https://share.example.com");
    });
    expect(saveBtn.disabled).toBe(false);
    // Still missing token
    expect(enableBtn.disabled).toBe(true);

    const tokenInput = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      setInputValue(tokenInput, "ompui_rly_secret");
    });
    expect(enableBtn.disabled).toBe(false);

    // Subdomain mode requires slug
    await act(async () => {
      findButton("Subdomain").click();
    });
    expect(enableBtn.disabled).toBe(true);

    const slugInput = document.querySelector<HTMLInputElement>('input[placeholder="alice"]')!;
    await act(async () => {
      setInputValue(slugInput, "alice");
    });
    expect(enableBtn.disabled).toBe(false);

    // Clicking Enable public HTTPS… opens disclosure modal portaled into document.body
    await act(async () => {
      enableBtn.click();
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(container!.contains(dialog)).toBe(false);
  });

  it("collapses behind Configure when compact + defaultCollapsed and auto-expands on error or active status", async () => {
    await renderNode(<ManagedSharePanel compact defaultCollapsed />);

    expect(findButton("Configure")).not.toBeNull();
    expect(document.querySelector('input[type="url"]')).toBeNull();

    await act(async () => {
      findButton("Configure").click();
    });
    expect(findButton("Hide")).not.toBeNull();
    expect(document.querySelector('input[type="url"]')).not.toBeNull();

    // Collapse again, then trigger an error to verify auto-expand
    await act(async () => {
      findButton("Hide").click();
    });
    expect(document.querySelector('input[type="url"]')).toBeNull();

    await act(async () => {
      useStore.setState({
        managedShare: makeManagedShareState({ error: "Relay unreachable" }),
      });
    });
    expect(document.body.textContent).toContain("Relay unreachable");
    expect(document.querySelector('input[type="url"]')).not.toBeNull();
  });
});

describe("ManagedSharePanel while Cloudflare DNS is pending", () => {
  it("shows the DNS step, hostname warning and slow note, and Cancel stops the tunnel", async () => {
    useStore.setState({ managedShare: makeDnsWaitState("unpublished") });
    await renderNode(<ManagedSharePanel />);

    const steps = Array.from(document.querySelectorAll("li")).map((li) => li.textContent);
    expect(steps[0]).toBe("Tunnel registered (iad15): Done");
    expect(steps[1]).toMatch(/^Hostname in Cloudflare DNS · 4m 1\ds: In progress/);
    expect(steps[1]).toContain("do not list this hostname yet. Checked 68 times");
    expect(steps.slice(2)).toEqual([
      "Guest page: Not started",
      "Redemption path: Not started",
      "Live connection: Not started",
    ]);
    expect(document.body.textContent).toContain("https://demo.trycloudflare.com");
    expect(document.body.textContent).toContain("Don't open this link yet.");
    expect(document.body.textContent).toContain("omp-ui stops trying in 25m.");

    await act(async () => {
      findButton("Cancel").click();
    });
    expect(backendMock.managedShareStop).toHaveBeenCalledTimes(1);
  });
});

describe("ManagedShareChip", () => {
  it("shows the DNS wait, then its normal label once the hostname is published", async () => {
    useStore.setState({ managedShare: makeDnsWaitState("unpublished") });
    await renderNode(<ManagedShareChip />);
    expect(document.querySelector("button")!.textContent).toMatch(
      /^Waiting on Cloudflare DNS · 4m 1\ds$/,
    );

    await act(async () => {
      useStore.setState({ managedShare: makeDnsWaitState("published") });
    });
    expect(findButton("Connecting public link…")).not.toBeNull();
  });

  it("opens popover on click and dismisses on Escape or outside pointerdown", async () => {
    useStore.setState({
      managedShare: makeManagedShareState({
        status: "reachable",
        activeProvider: "relay",
        publicOrigin: "https://share.example.com",
        connectedGuests: 2,
      }),
    });

    await renderNode(<ManagedShareChip />);

    const trigger = findButton("Public HTTPS · 2");
    expect(document.body.textContent).not.toContain("Stop public access");

    await act(async () => {
      trigger.click();
    });
    expect(document.body.textContent).toContain("Stop public access");

    // Dismiss via Escape
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("Stop public access");

    // Re-open and dismiss via outside pointerdown
    await act(async () => {
      trigger.click();
    });
    expect(document.body.textContent).toContain("Stop public access");

    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("Stop public access");
  });

  it("renders Cloudflare Named Tunnel controls, disclosure custom origin, and reachable label", async () => {
    useStore.setState({
      managedShare: makeManagedShareState({
        selectedProvider: "cloudflared-named",
        cloudflared: {
          installed: true,
          source: "system",
          binaryPath: "/usr/bin/cloudflared",
          version: "2026.1.0",
          downloadProgress: null,
        },
        cloudflaredNamedConfig: {
          hostname: "share.example.com",
          overwriteDns: false,
          signedIn: true,
          hasOriginCert: true,
          originCertReadable: true,
          accountId: "acc-1",
          zoneId: "zone-1",
          zoneHint: "example.com",
          tunnelId: "tid-1",
          tunnelName: "omp-ui-abcd",
          hasTunnelCredentials: true,
          tunnelCredentialsReadable: true,
          routedHostname: "share.example.com",
          credentialStoreAvailable: true,
          sessionOnlySecrets: false,
        },
      }),
    });

    await renderNode(<ManagedSharePanel />);

    expect(document.body.textContent).toContain("Signed in to Cloudflare");
    expect(document.body.textContent).toContain("example.com");
    expect(document.body.textContent).toContain("Reset tunnel");
    expect(document.body.textContent).toContain("Sign out");

    await act(async () => {
      findButton("Enable public HTTPS…").click();
    });
    expect(document.body.textContent).toContain("Enable public HTTPS via Cloudflare Named Tunnel");
    expect(document.body.textContent).toContain("https://share.example.com");
  });

  it("renders Sign out and Reset tunnel actions when persisted origin cert is unreadable", async () => {
    backendMock.managedShareCloudflaredDisconnect.mockClear();
    useStore.setState({
      managedShare: makeManagedShareState({
        selectedProvider: "cloudflared-named",
        cloudflaredNamedConfig: {
          hostname: "share.example.com",
          overwriteDns: false,
          signedIn: false,
          hasOriginCert: true,
          originCertReadable: false,
          accountId: "acc-1",
          zoneId: "zone-1",
          zoneHint: null,
          tunnelId: "tid-1",
          tunnelName: "omp-ui-abcd",
          hasTunnelCredentials: true,
          tunnelCredentialsReadable: false,
          routedHostname: "share.example.com",
          credentialStoreAvailable: true,
          sessionOnlySecrets: false,
        },
      }),
    });

    await renderNode(<ManagedSharePanel />);

    expect(document.body.textContent).toContain("could not be decrypted");
    expect(document.body.textContent).toContain("Reset tunnel");
    await act(async () => {
      findButton("Sign out").click();
    });
    expect(backendMock.managedShareCloudflaredDisconnect).toHaveBeenCalledWith({
      scope: "account",
    });
  });
});

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveredPeer } from "@omp-ui/core/fleet-discovery";
import type { RemoteInstanceInput } from "@omp-ui/core/types";
import type { FleetPairingInviteView, FleetPeerView, FleetPendingReturnInvite } from "@omp-ui/core/fleet-peers";
import type { FleetRung } from "@omp-ui/core/fleet";
import { backendState, remoteInstance } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// store.ts and backend.ts capture the preload bridge at module load, so
// install the mock before dynamically importing either.
const backendMock = {
  getState: vi.fn(),
  onStateChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
  addRemoteInstance: vi.fn<(input: RemoteInstanceInput) => Promise<void>>(async () => {}),
  updateRemoteInstance: vi.fn(async () => {}),
  removeRemoteInstance: vi.fn(async () => {}),
  reconnectRemoteInstance: vi.fn(async () => {}),
  refreshRemoteInstanceState: vi.fn(async () => {}),
  fleetGrantRequest: vi.fn(async (): Promise<{ ok: true; rung: "manage" }> => ({ ok: true, rung: "manage" })),
  setFleetAgentDispatch: vi.fn(async () => {}),
  setFleetAgentHostTools: vi.fn(async () => {}),
  setFleetProjectRoots: vi.fn(async () => {}),
  setFleetMachineTags: vi.fn(async () => {}),
  fleetPickProjectRoot: vi.fn<() => Promise<string | null>>(async () => null),
  fleetPeerCreateInvite: vi.fn<(rung: FleetRung, ttlMs?: number | null) => Promise<FleetPairingInviteView>>(
    async (rung) => ({
      presetRung: rung,
      expiresAt: "2026-12-09T12:10:00.000Z",
      code: "PAIRCODE123",
      urls: ["http://192.168.1.50:4677/?pair=PAIRCODE123"],
    }),
  ),
  fleetPeerSetRung: vi.fn<(peerId: string, rung: FleetRung) => Promise<void>>(async () => {}),
  fleetPeerRevoke: vi.fn<(peerId: string) => Promise<void>>(async () => {}),
  fleetAcceptReturnInvite: vi.fn<(inviteId: string) => Promise<void>>(async () => {}),
  fleetDismissReturnInvite: vi.fn<(inviteId: string) => Promise<void>>(async () => {}),
  fleetDiscoverPeers: vi.fn<() => Promise<DiscoveredPeer[]>>(async () => []),
  remoteTailscaleInfo: vi.fn(async () => null),
  setRemoteTlsMode: vi.fn(async () => {}),
  setRemoteAdvertiseLan: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../../store");
const { RemoteInstancesPage } = await import("./RemoteInstancesPage");

let root: Root | null = null;

function render(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<RemoteInstancesPage />));
}

function input(label: string): HTMLInputElement {
  const found = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (found === null) throw new Error(`input not found: ${label}`);
  return found;
}

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );
  if (found === undefined) throw new Error(`button not found: ${text}`);
  return found;
}

async function typeInto(el: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  backendMock.addRemoteInstance.mockReset();
  backendMock.addRemoteInstance.mockResolvedValue(undefined);
  backendMock.setFleetProjectRoots.mockReset();
  backendMock.setFleetProjectRoots.mockResolvedValue(undefined);
  backendMock.setFleetMachineTags.mockReset();
  backendMock.setFleetMachineTags.mockResolvedValue(undefined);
  backendMock.fleetPickProjectRoot.mockReset();
  backendMock.fleetPickProjectRoot.mockResolvedValue(null);
  backendMock.fleetPeerCreateInvite.mockReset();
  backendMock.fleetPeerCreateInvite.mockImplementation(async (rung) => ({
    presetRung: rung,
    expiresAt: "2026-12-09T12:10:00.000Z",
    code: "PAIRCODE123",
    urls: ["http://192.168.1.50:4677/?pair=PAIRCODE123"],
  }));
  backendMock.fleetPeerSetRung.mockReset();
  backendMock.fleetPeerSetRung.mockResolvedValue(undefined);
  backendMock.fleetPeerRevoke.mockReset();
  backendMock.fleetPeerRevoke.mockResolvedValue(undefined);
  backendMock.fleetAcceptReturnInvite.mockReset();
  backendMock.fleetAcceptReturnInvite.mockResolvedValue(undefined);
  backendMock.fleetDismissReturnInvite.mockReset();
  backendMock.fleetDismissReturnInvite.mockResolvedValue(undefined);
  backendMock.fleetDiscoverPeers.mockReset();
  backendMock.fleetDiscoverPeers.mockResolvedValue([]);
  backendMock.remoteTailscaleInfo.mockReset();
  backendMock.remoteTailscaleInfo.mockResolvedValue(null);
  backendMock.setRemoteTlsMode.mockReset();
  backendMock.setRemoteTlsMode.mockResolvedValue(undefined);
  backendMock.setRemoteAdvertiseLan.mockReset();
  backendMock.setRemoteAdvertiseLan.mockResolvedValue(undefined);
  useStore.setState({
    remote: {
      status: "stopped",
      enabled: false,
      bind: "localhost",
      port: 4677,
      token: "",
      hasPassword: false,
      urls: [],
      tokenUrls: [],
      webBundleMissing: false,
      error: null,
    },
  });
  useStore.setState({ state: backendState(), lifecycleConfirmation: null, errorNotices: [] });
});

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("RemoteInstancesPage (issue #416)", () => {
  it("derives the nickname placeholder from the URL host and joins with a password", async () => {
    render();
    expect(document.body.textContent).toContain("No remote instances joined");
    const url = input("Connection URL");
    await typeInto(url, "http://box-a.tailnet:4677/");
    expect(input("Nickname").placeholder).toBe("box-a.tailnet:4677");
    expect(document.body.textContent).toContain("Defaults to box-a.tailnet:4677");

    // Nothing to join with yet: the button waits for a secret.
    expect(button("Join").disabled).toBe(true);
    await typeInto(input("Password"), "hunter2");
    await act(async () => button("Join").click());
    expect(backendMock.addRemoteInstance).toHaveBeenCalledWith({
      url: "http://box-a.tailnet:4677/",
      nickname: "",
      secret: { kind: "password", value: "hunter2" },
    });
    // Success clears the form for the next join.
    expect(input("Connection URL").value).toBe("");
  });

  it("cancels a secret draft on Escape without bubbling to Settings", async () => {
    render();
    const secret = input("Password");
    await typeInto(secret, "unfinished");
    const bubbled = vi.fn();
    document.body.addEventListener("keydown", bubbled);

    await act(async () => {
      secret.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(secret.value).toBe("");
    expect(bubbled).not.toHaveBeenCalled();
  });

  it("takes the token from a pasted token link and hides the secret field", async () => {
    render();
    await typeInto(input("Connection URL"), "http://box-b:4677/?t=abc123");
    expect(document.body.querySelector('input[aria-label="Password"]')).toBeNull();
    expect(document.body.textContent).toContain("carries an access token");
    await typeInto(input("Nickname"), "Box B");
    await act(async () => button("Join").click());
    expect(backendMock.addRemoteInstance).toHaveBeenCalledWith({
      url: "http://box-b:4677/?t=abc123",
      nickname: "Box B",
      secret: { kind: "token", value: "abc123" },
    });
  });

  it("shows a rejected join inline and keeps the entry", async () => {
    backendMock.addRemoteInstance.mockRejectedValue(
      new Error("Error invoking remote method 'remote-instance:add': Error: Wrong password."),
    );
    render();
    await typeInto(input("Connection URL"), "http://box-a:4677");
    await typeInto(input("Password"), "nope");
    await act(async () => button("Join").click());
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("Wrong password.");
    expect(input("Connection URL").value).toBe("http://box-a:4677");
    expect(useStore.getState().errorNotices).toEqual([]);
  });

  it("lists joined instances with status and stages removal through the lifecycle confirmation", async () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [
          remoteInstance({ id: "inst-a", nickname: "box-a", status: "needs-sign-in", error: "credential rejected" }),
        ],
      }),
    });
    render();
    expect(document.body.textContent).toContain("box-a");
    expect(document.body.textContent).toContain("sign-in required");
    expect(document.body.textContent).toContain("credential rejected");
    act(() => button("Remove").click());
    expect(useStore.getState().lifecycleConfirmation).toMatchObject({
      kind: "remove-remote-instance",
      instanceId: "inst-a",
      nickname: "box-a",
    });
    expect(backendMock.removeRemoteInstance).not.toHaveBeenCalled();
  });

  it("offers Refresh state only for a joined instance and refreshes that instance (#658)", async () => {
    backendMock.refreshRemoteInstanceState.mockClear();
    useStore.setState({
      state: backendState({
        remoteInstances: [
          remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" }),
          remoteInstance({ id: "inst-b", nickname: "box-b", status: "unreachable", error: "timed out" }),
        ],
      }),
    });
    render();
    const refreshButtons = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
      (candidate) => candidate.textContent === "Refresh state",
    );
    expect(refreshButtons).toHaveLength(1);
    // The joined panel renders first; its button sits right after Reconnect.
    expect(refreshButtons[0]!.previousElementSibling?.textContent).toBe("Reconnect");
    await act(async () => refreshButtons[0]!.click());
    expect(backendMock.refreshRemoteInstanceState).toHaveBeenCalledExactlyOnceWith("inst-a");
  });

  it("names both grant directions and replaces the old full-control footer claim (#1398)", () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
    });
    render();
    expect(document.body.textContent).toContain("Machines you connect to");
    expect(document.body.textContent).toContain("granted by that machine");
    expect(document.body.textContent).toContain("This computer as a member");
  });

  it("shows the member's reported access line on a joined panel when the Fleet snapshot is loaded (#1398)", () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
      fleet: {
        machines: [
          {
            key: "inst-a",
            nickname: "box-a",
            status: "ready",
            error: null,
            preference: "normal",
            report: null,
            receivedAt: 0,
            grantRung: "dispatch",
            grantCeiling: "manage",
            memberExecEnabled: true,
            address: null,
            sshReachable: null,
            maintenance: null,
          },
        ],
        audit: [],
        updateAll: null,
        loading: false,
        error: null,
      },
    });
    render();
    const line = document.body.querySelector("[data-access-line]");
    expect(line?.textContent).toContain("Dispatch here");
    expect(line?.textContent).toContain("that machine's ceiling Manage projects");
  });

  it("never claims Dispatch for a member whose owner lowered this app to Observe (#1398)", () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
      fleet: {
        machines: [
          {
            key: "inst-a",
            nickname: "box-a",
            status: "ready",
            error: null,
            preference: "normal",
            report: null,
            receivedAt: 0,
            grantRung: "observe",
            grantCeiling: "full",
            memberExecEnabled: true,
            address: null,
            sshReachable: null,
            maintenance: null,
          },
        ],
        audit: [],
        updateAll: null,
        loading: false,
        error: null,
      },
    });
    render();
    const line = document.body.querySelector("[data-access-line]");
    expect(line?.textContent).toContain("Observe only");
    expect(line?.textContent).not.toContain("Dispatch here");
  });

  it("hides Request access on a row already granted everything its ceiling allows (#1398)", () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
      fleet: {
        machines: [
          {
            key: "inst-a",
            nickname: "box-a",
            status: "ready",
            error: null,
            preference: "normal",
            report: null,
            receivedAt: 0,
            grantRung: "terminal",
            grantCeiling: "terminal",
            memberExecEnabled: true,
            address: null,
            sshReachable: null,
            maintenance: null,
          },
        ],
        audit: [],
        updateAll: null,
        loading: false,
        error: null,
      },
    });
    render();
    expect(button("Refresh state").textContent).toBe("Refresh state");
    expect([...document.body.querySelectorAll("button")].some((b) => b.textContent === "Request access…")).toBe(false);
  });

  it("pre-fills the ceremony with a rung its ceiling allows, never a disabled one (#1398)", async () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
      fleet: {
        machines: [
          {
            key: "inst-a",
            nickname: "box-a",
            status: "ready",
            error: null,
            preference: "normal",
            report: null,
            receivedAt: 0,
            grantRung: "observe",
            grantCeiling: "manage",
            memberExecEnabled: true,
            address: null,
            sshReachable: null,
            maintenance: null,
          },
        ],
        audit: [],
        updateAll: null,
        loading: false,
        error: null,
      },
    });
    render();
    await act(async () => button("Request access…").click());
    // Ceiling manage: terminal disabled, manage preselected — not "full".
    expect(useStore.getState().grantCeremony).toMatchObject({ instanceId: "inst-a", neededRung: "manage" });
  });

  it("opens the shared ceremony pre-filled with the first rung the row lacks (#1398)", async () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ id: "inst-a", nickname: "box-a", status: "joined" })],
      }),
      fleet: {
        machines: [
          {
            key: "inst-a",
            nickname: "box-a",
            status: "ready",
            error: null,
            preference: "normal",
            report: null,
            receivedAt: 0,
            grantRung: "dispatch",
            grantCeiling: "full",
            memberExecEnabled: true,
            address: null,
            sshReachable: null,
            maintenance: null,
          },
        ],
        audit: [],
        updateAll: null,
        loading: false,
        error: null,
      },
    });
    render();
    await act(async () => button("Request access…").click());
    const ceremony = useStore.getState().grantCeremony;
    expect(ceremony).toMatchObject({ instanceId: "inst-a", machineName: "box-a", neededRung: "manage" });
    // The shared modal renders at the app root, not inside this page component;
    // assert the store contract the dialog consumes.
    expect(ceremony?.neededRung).toBe("manage");
  });

  it("renders and toggles both agent session dispatch and remote fleet host switches (#1629)", async () => {
    useStore.setState({
      state: backendState({
        fleetAgentDispatch: false,
        fleetAgentHostTools: false,
      }),
    });
    render();

    const text = document.body.textContent ?? "";
    expect(text).toContain("Let agents dispatch sessions");
    expect(text).toContain("omp-ui_session_*");
    expect(text).toContain("omp-ui_project_*");
    expect(text).toContain("Let agents manage remote fleet hosts");
    expect(text).toContain("omp-ui_fleet_*");

    const dispatchSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Let agents dispatch sessions"]',
    );
    const hostToolsSwitch = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Let agents manage remote fleet hosts"]',
    );
    expect(dispatchSwitch?.getAttribute("aria-checked")).toBe("false");
    expect(hostToolsSwitch?.getAttribute("aria-checked")).toBe("false");

    await act(async () => dispatchSwitch!.click());
    expect(backendMock.setFleetAgentDispatch).toHaveBeenCalledWith(true);

    await act(async () => hostToolsSwitch!.click());
    expect(backendMock.setFleetAgentHostTools).toHaveBeenCalledWith(true);
  });

  it("omits the removed Allow fleet exec switch and hides Browse… outside Electron", () => {
    render();
    expect(document.body.textContent ?? "").not.toContain("Allow fleet exec");
    const browse = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Browse…",
    );
    expect(browse).toBeUndefined();
  });

  it("shows Browse… in Electron and appends the picked project root", async () => {
    const origUa = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 Electron/35.0.0",
      configurable: true,
    });
    // Re-import after resetting modules so lib/platform.ts re-evaluates IS_ELECTRON from navigator.userAgent.
    vi.resetModules();
    try {
      const { useStore: electronStore } = await import("../../store");
      const { RemoteInstancesPage: ElectronPage } = await import("./RemoteInstancesPage");
      electronStore.setState({
        state: backendState({ fleetProjectRoots: ["/srv/existing"] }),
        lifecycleConfirmation: null,
        errorNotices: [],
      });
      backendMock.fleetPickProjectRoot.mockResolvedValueOnce("/srv/picked");

      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => root!.render(<ElectronPage />));

      await act(async () => button("Browse…").click());
      expect(backendMock.fleetPickProjectRoot).toHaveBeenCalledTimes(1);
      expect(backendMock.setFleetProjectRoots).toHaveBeenCalledWith(["/srv/existing", "/srv/picked"]);
    } finally {
      if (origUa) {
        Object.defineProperty(navigator, "userAgent", origUa);
      } else {
        Reflect.deleteProperty(navigator, "userAgent");
      }
      vi.resetModules();
    }
  });

  it("creates a pairing link, renders its URL and QR, and caps rung choices to the ceiling", async () => {
    useStore.setState({
      state: backendState({ fleetExecCeiling: "manage" }),
    });
    render();

    const group = document.body.querySelector<HTMLElement>('[role="group"][aria-label="Pairing link rung"]');
    expect(group).not.toBeNull();
    const optionLabels = [...group!.querySelectorAll("button")].map((b) => b.textContent);
    expect(optionLabels).toEqual(["Observe", "Dispatch", "Manage projects"]);
    expect(optionLabels).not.toContain("Full control");
    expect(optionLabels).not.toContain("Terminal");

    await act(async () => button("Create pairing link").click());
    // Flush QRCode.toString promise inside PairingQr.
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 20);
      await promise;
    });

    expect(backendMock.fleetPeerCreateInvite).toHaveBeenCalledWith("manage", null);
    expect(document.body.textContent).toContain("http://192.168.1.50:4677/?pair=PAIRCODE123");
    expect(document.body.textContent).toContain("Single-use · expires at");
    expect(document.body.textContent).toContain("Scan to pair");
    expect(document.body.querySelector("svg")).not.toBeNull();

    await act(async () => button("Dismiss").click());
    expect(document.body.textContent).not.toContain("http://192.168.1.50:4677/?pair=PAIRCODE123");
  });

  it("takes the pairing code from a pasted ?pair= link, hides the secret field, and submits kind 'pair'", async () => {
    render();
    await typeInto(input("Connection URL"), "http://box-p:4677/?pair=CODE123");
    expect(document.body.querySelector('input[aria-label="Password"]')).toBeNull();
    expect(document.body.textContent).toContain(
      "The pasted pairing link carries a single-use pairing code; no password is needed.",
    );
    await typeInto(input("Nickname"), "Box P");
    await act(async () => button("Join").click());
    expect(backendMock.addRemoteInstance).toHaveBeenCalledWith({
      url: "http://box-p:4677/?pair=CODE123",
      nickname: "Box P",
      secret: { kind: "pair", value: "CODE123" },
    });
  });

  it("offers mutual join on ?pair= links when this machine is listening on LAN and sends mutualJoin: true", async () => {
    useStore.setState({
      remote: {
        status: "listening",
        enabled: true,
        bind: "lan",
        port: 4677,
        token: "tok",
        hasPassword: false,
        urls: ["http://192.168.1.10:4677/?t=tok"],
        tokenUrls: ["http://192.168.1.10:4677/?t=tok"],
        webBundleMissing: false,
        error: null,
      },
    });
    render();
    await typeInto(input("Connection URL"), "http://box-m:4677/?pair=MUTUAL1");
    const checkbox = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox!.checked).toBe(false);
    expect(document.body.textContent).toContain("Also offer this computer back to box-m:4677");

    await act(async () => {
      checkbox!.click();
    });
    expect(checkbox!.checked).toBe(true);
    await act(async () => button("Join").click());
    expect(backendMock.addRemoteInstance).toHaveBeenCalledWith({
      url: "http://box-m:4677/?pair=MUTUAL1",
      nickname: "",
      secret: { kind: "pair", value: "MUTUAL1" },
      mutualJoin: true,
    });
  });

  it("renders per-peer rows and calls fleetPeerSetRung and fleetPeerRevoke", async () => {
    const peer: FleetPeerView = {
      peerId: "peer_aaaaaaaaaaaaaaaaaa",
      instanceId: "inst-peer-1",
      label: "Laptop",
      rung: "dispatch",
      createdAt: "2026-12-09T10:00:00.000Z",
      lastSeenAt: null,
      revokedAt: null,
    };
    useStore.setState({
      state: backendState({
        fleetExecCeiling: "full",
        fleetPeers: [peer],
        fleetGrants: {
          // Matching active peer should be superseded by PeerRow.
          "inst-peer-1": { label: "Laptop", rung: "dispatch", updatedAt: "2026-12-09T10:00:00.000Z" },
          // Legacy dispatcher without an active peer stays visible.
          "inst-legacy": { label: "Legacy Host", rung: "observe", updatedAt: "2026-12-09T09:00:00.000Z" },
        },
      }),
    });
    render();

    const peerRow = document.body.querySelector<HTMLElement>('[data-peer-id="peer_aaaaaaaaaaaaaaaaaa"]');
    expect(peerRow).not.toBeNull();
    expect(peerRow!.textContent).toContain("Laptop");
    expect(peerRow!.textContent).toContain("Granted Dispatch");
    expect(peerRow!.textContent).toContain("Never seen");
    expect(document.body.querySelector('[data-dispatcher-id="inst-peer-1"]')).toBeNull();
    expect(document.body.querySelector('[data-dispatcher-id="inst-legacy"]')).not.toBeNull();

    const manageBtn = [...peerRow!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Manage projects",
    );
    expect(manageBtn).not.toBeUndefined();
    await act(async () => manageBtn!.click());
    expect(backendMock.fleetPeerSetRung).toHaveBeenCalledWith("peer_aaaaaaaaaaaaaaaaaa", "manage");

    const revokeBtn = [...peerRow!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Revoke",
    );
    expect(revokeBtn).not.toBeUndefined();
    await act(async () => revokeBtn!.click());
    expect(backendMock.fleetPeerRevoke).toHaveBeenCalledWith("peer_aaaaaaaaaaaaaaaaaa");
  });

  it("renders pending return-invite banners with Accept and Dismiss actions", async () => {
    const invites: FleetPendingReturnInvite[] = [
      {
        id: "ret-1",
        url: "http://workstation:4677/?pair=RET1",
        label: "Workstation",
        instanceId: "inst-ws",
        receivedAt: "2026-12-09T11:00:00.000Z",
      },
    ];
    useStore.setState({
      state: backendState({ fleetPendingReturnInvites: invites }),
    });
    render();

    expect(document.body.textContent).toContain("Workstation invited you to join back");
    await act(async () => button("Accept").click());
    expect(backendMock.fleetAcceptReturnInvite).toHaveBeenCalledWith("ret-1");
    await act(async () => button("Dismiss").click());
    expect(backendMock.fleetDismissReturnInvite).toHaveBeenCalledWith("ret-1");
  });

  it("scans Nearby & Tailnet, lists discovered peers, and fills URL, nickname, and tlsFingerprint on submit", async () => {
    const peer: DiscoveredPeer = {
      id: "mdns:studio-mac",
      source: "mdns",
      name: "Studio Mac",
      url: "https://192.168.1.42:4677",
      proto: "https",
      instanceIdPrefix: "inst1234",
      tlsFingerprint: "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      tlsFingerprintPrefix: "sha256:AAAAAAAA",
      lite: false,
      version: "0.9.0",
    };
    backendMock.fleetDiscoverPeers.mockResolvedValue([peer]);
    render();

    const toggle = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Nearby & Tailnet"),
    );
    expect(toggle).not.toBeUndefined();
    await act(async () => toggle!.click());

    expect(backendMock.fleetDiscoverPeers).toHaveBeenCalledTimes(1);
    const row = document.body.querySelector<HTMLElement>('[data-discovered-peer="mdns:studio-mac"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Studio Mac");
    expect(row!.textContent).toContain("LAN");
    expect(row!.textContent).toContain("https");

    const fillBtn = [...row!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Fill");
    expect(fillBtn).not.toBeUndefined();
    await act(async () => fillBtn!.click());

    expect(input("Connection URL").value).toBe("https://192.168.1.42:4677");
    expect(input("Nickname").value).toBe("Studio Mac");

    await typeInto(input("Password"), "secret-pass");
    await act(async () => button("Join").click());
    expect(backendMock.addRemoteInstance).toHaveBeenCalledWith({
      url: "https://192.168.1.42:4677",
      nickname: "Studio Mac",
      secret: { kind: "password", value: "secret-pass" },
      tlsFingerprint: "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
  });

  it("adds and removes machine tags via setFleetMachineTags", async () => {
    useStore.setState({
      state: backendState({ fleetMachineTags: ["gpu-box"] }),
    });
    render();

    expect(document.body.querySelector('[data-machine-tag-item="gpu-box"]')).not.toBeNull();

    await typeInto(input("Machine tags"), " Build.1 ");
    await act(async () => button("Add tag").click());
    expect(backendMock.setFleetMachineTags).toHaveBeenCalledWith(["gpu-box", "build.1"]);

    const removeBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Remove tag gpu-box"]');
    expect(removeBtn).not.toBeNull();
    await act(async () => removeBtn!.click());
    expect(backendMock.setFleetMachineTags).toHaveBeenCalledWith([]);
  });
});

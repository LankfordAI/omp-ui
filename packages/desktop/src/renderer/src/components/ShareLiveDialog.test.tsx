// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollabTabState } from "@omp-ui/core/collab";
import type { SessionSummary } from "@omp-ui/core/types";
import { backendState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 Electron/43.0.0", configurable: true });

const backendMock = {
  collabList: vi.fn(async () => []),
  collabShare: vi.fn(async () => {}),
  collabStop: vi.fn(async () => {}),
  collabLink: vi.fn<(tabId: string, view: boolean) => Promise<string>>(async () =>
    "https://my.omp.sh/room#key",
  ),
  onCollabChanged: vi.fn(),
  nativeShareCreate: vi.fn(async () => null),
  nativeShareRevokeLink: vi.fn(async () => {}),
  nativeShareSetGuestRole: vi.fn(async () => {}),
  nativeShareStop: vi.fn(async () => {}),
  nativeShareKick: vi.fn(async () => {}),
  nativeShareList: vi.fn(async () => []),
  onNativeShareState: vi.fn(),
  onNativeSharePresence: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../store");
const { ShareLiveDialog } = await import("./ShareLiveDialog");

const TAB = "tab-live";

function state(patch: Partial<CollabTabState> = {}): CollabTabState {
  return {
    status: "full",
    generation: 3,
    participants: 1,
    relayConnected: true,
    inputRequired: false,
    ...patch,
  };
}

let root: Root | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.collabLink.mockResolvedValue("https://my.omp.sh/room#key");
  window.localStorage.setItem("omp-ui.sharePrivacySeen", "1");
  useStore.setState({
    remote: {
      status: "stopped", enabled: false, bind: "localhost", port: 0,
      tlsMode: "off", tlsFingerprint: null, advertiseLan: false, token: "",
      hasPassword: false, urls: [], tokenUrls: [], webBundleMissing: false, error: null,
    },
    tabs: [{ tabId: TAB, mode: "pty", projectCwd: "/p", hidden: false, instanceId: null }],
    collab: {},
    shareLiveTab: TAB,
  });
});

afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

async function render(): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // Async act flushes the mount-time link fetches.
  await act(async () => {
    root!.render(<ShareLiveDialog tabId={TAB} />);
  });
}

function text(): string {
  return document.body.textContent ?? "";
}

describe("ShareLiveDialog", () => {
  it("a native tab reads as unavailable with no switch", async () => {
    useStore.setState({
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
    });
    await render();
    expect(text()).toContain("Open Experimental settings");
    expect(text()).not.toContain("Start sharing");
  });

  it("an off terminal tab starts full access by default", async () => {
    await render();
    const start = [...document.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes("Start sharing"),
    )!;
    await act(async () => start.click());
    expect(backendMock.collabShare).toHaveBeenCalledWith(TAB, "full");
  });

  it("a view-only choice writes /collab view through the backend", async () => {
    await render();
    const viewOption = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "View-only",
    )!;
    await act(async () => viewOption.click());
    const start = [...document.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes("Start sharing"),
    )!;
    await act(async () => start.click());
    expect(backendMock.collabShare).toHaveBeenCalledWith(TAB, "view");
  });

  it("a full host shows both links and the stop control", async () => {
    useStore.setState({ collab: { [TAB]: { kind: "sharing", state: state() } } });
    await render();
    await act(async () => {});
    expect(text()).toContain("control link");
    expect(text()).toContain("view-only link");
    expect(backendMock.collabLink).toHaveBeenCalledWith(TAB, false);
    expect(backendMock.collabLink).toHaveBeenCalledWith(TAB, true);
    expect(text()).toContain("1 guest(s)");
    const stop = [...document.querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes("Stop sharing"),
    )!;
    await act(async () => stop.click());
    expect(backendMock.collabStop).toHaveBeenCalledWith(TAB);
  });

  it("a view-only host fetches its one read-only link and flags the offline relay", async () => {
    useStore.setState({
      collab: {
        [TAB]: { kind: "sharing", state: state({ status: "view", relayConnected: false }) },
      },
    });
    // omp refuses a control link for a view-only host; mirror that so a
    // wrong flag cannot hide behind an all-success mock.
    backendMock.collabLink.mockImplementation((_tabId: string, view: boolean) =>
      view
        ? Promise.resolve("https://my.omp.sh/room#key")
        : Promise.reject(new Error("host does not publish control access")),
    );
    await render();
    await act(async () => {});
    expect(backendMock.collabLink).toHaveBeenCalledTimes(1);
    expect(backendMock.collabLink).toHaveBeenCalledWith(TAB, true);
    expect(text()).toContain("view-only link");
    expect(text()).not.toContain("control link");
    expect(text()).toContain("Relay offline");
  });

  it("a refused link fetch degrades to no link, not an error dialog", async () => {
    useStore.setState({ collab: { [TAB]: { kind: "sharing", state: state() } } });
    backendMock.collabLink.mockRejectedValue(new Error("no active Collab host matches 7"));
    await render();
    await act(async () => {});
    expect(text()).not.toContain("control link");
  });

  it("a generation rotation re-fetches the links", async () => {
    useStore.setState({ collab: { [TAB]: { kind: "sharing", state: state() } } });
    await render();
    await act(async () => {});
    expect(backendMock.collabLink).toHaveBeenCalledTimes(2);
    useStore.setState({
      collab: { [TAB]: { kind: "sharing", state: state({ generation: 4 }) } },
    });
    await act(async () => {});
    expect(backendMock.collabLink).toHaveBeenCalledTimes(4);
  });
});

describe("ShareLiveDialog native share routing", () => {
  const eligibleState = () => backendState({
    nativeSharingEnabled: true,
    projects: [{
      project: {
        path: "/p", name: "p", addedAt: "", lastModel: null, lastThinkingLevel: null,
        lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null,
        browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null,
      },
      sessions: [{
        tabId: TAB, projectCwd: "/p", mode: "rpc-ui", cachedTitle: "T", cachedModified: "",
        title: "T", status: null, live: "live", pendingPlan: null, planSettle: null,
        streamStalled: false, private: false, chat: false,
      } as SessionSummary],
    }],
  });

  it("opens native share controls when the experimental flag and Remote access are on", async () => {
    useStore.setState({
      state: eligibleState(),
      remote: {
        status: "listening", enabled: true, bind: "localhost", port: 1234,
        tlsMode: "off", tlsFingerprint: null, advertiseLan: false, token: "t",
        hasPassword: false, urls: ["http://127.0.0.1:1234/"], tokenUrls: [],
        webBundleMissing: false, error: null,
      },
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
      nativeShares: [],
      shareLiveTab: TAB,
      nativeShareDialogTab: TAB,
    });
    await render();
    expect(text()).toContain("Multiplayer");
    expect(text()).toContain("View-only");
    expect(text()).not.toContain("Multiplayer needs a terminal tab");
    expect(text()).not.toContain("needs a terminal tab");
  });

  it("explains the Remote access prerequisite when the flag is on but the server is stopped", async () => {
    useStore.setState({
      state: eligibleState(),
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
      nativeShares: [],
    });
    await render();
    expect(text()).toContain("Multiplayer");
    expect(text()).toContain("Remote access is off");
    expect(text()).toContain("Open Remote access settings");
    const closeButton = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Close")!;
    expect(closeButton).toBeDefined();
    act(() => closeButton.click());
    expect(useStore.getState().nativeShareDialogTab).toBeNull();
    expect(useStore.getState().shareLiveTab).toBeNull();
  });

  it("shows native eligibility reason instead of PTY-only copy when a native tab is private", async () => {
    const privState = eligibleState();
    privState.projects[0]!.sessions[0]!.private = true;
    useStore.setState({
      state: privState,
      remote: {
        status: "listening", enabled: true, bind: "localhost", port: 1234,
        tlsMode: "off", tlsFingerprint: null, advertiseLan: false, token: "t",
        hasPassword: false, urls: ["http://127.0.0.1:1234/"], tokenUrls: [],
        webBundleMissing: false, error: null,
      },
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
      nativeShares: [],
    });
    await render();
    expect(text()).toContain("Multiplayer");
    expect(text()).not.toContain("Multiplayer needs a terminal tab");
    expect(text()).not.toContain("needs a terminal tab");
    expect(text()).toContain("non-private");
  });

  it("renders multiple active links, persisted link hint, selective revoke prompt, and guest role switcher", async () => {
    useStore.setState({
      state: eligibleState(),
      remote: {
        status: "listening", enabled: true, bind: "localhost", port: 1234,
        tlsMode: "off", tlsFingerprint: null, advertiseLan: false, token: "t",
        hasPassword: false, urls: ["http://127.0.0.1:1234/"], tokenUrls: [],
        webBundleMissing: false, error: null,
      },
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/p", hidden: false, instanceId: null }],
      nativeShares: [
        {
          tabId: TAB,
          links: [
            {
              shareId: "s-live",
              tabId: TAB,
              role: "viewer",
              label: "Design review",
              url: "http://127.0.0.1:1234/share/s-live#sec",
              maxUses: 5,
              usesCount: 1,
              createdAtMs: Date.now() - 1000,
              expiresAtMs: Date.now() + 3600_000,
            },
            {
              shareId: "s-restored",
              tabId: TAB,
              role: "participant",
              label: "Restored link",
              url: null,
              maxUses: null,
              usesCount: 2,
              createdAtMs: Date.now() - 5000,
              expiresAtMs: Date.now() + 3600_000,
            },
          ],
          guests: [
            {
              guestId: "g-1",
              shareId: "s-live",
              tabId: TAB,
              role: "viewer",
              displayName: "Alex",
              connected: true,
              joinedAtMs: Date.now() - 500,
              expiresAtMs: Date.now() + 3600_000,
            },
          ],
        },
      ],
      shareLiveTab: TAB,
      nativeShareDialogTab: TAB,
    });
    await render();
    expect(text()).toContain("Invite links (2 usable / 2 total)");
    expect(text()).toContain("Design review");
    expect(text()).toContain("1 / 5 uses");
    expect(text()).toContain("cannot be copied again after restart");
    expect(text()).toContain("People with access (1)");
    expect(text()).toContain("Alex");
    expect(text()).toContain("Stop direct sharing");
  });
});

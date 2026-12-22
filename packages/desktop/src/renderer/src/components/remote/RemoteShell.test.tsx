// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANDROID_BACK_EVENT } from "../../lib/android-back";
import { COMPACT_SHELL_QUERY, REMOTE_DOCKED_QUERY } from "../../lib/responsive";
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window, { ompBackend: { rpcSend: vi.fn() } });
const { useStore } = await import("../../store");
const { RemoteShell } = await import("./RemoteShell");
let root: Root | null = null;

function mount(node: ReactNode): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

function stubViewport(width: number, height: number) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches:
        query === COMPACT_SHELL_QUERY
          ? width <= 899
          : query === REMOTE_DOCKED_QUERY
            ? width >= 600 && height >= 600
            : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

beforeEach(() => {
  window.__ompAndroidViewport = { bookSplitX: null };
  useStore.setState({
    remoteTab: "triage",
    remoteChatOpen: false,
    remoteFocusMode: false,
    remoteHostFilter: null,
    compactSurface: null,
    activeTabId: null,
    tabs: [],
    routinesOpen: false,
    agentsView: null,
    state: null,
  });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  delete window.__ompAndroidViewport;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("RemoteShell", () => {
  it("blocks desktop-only compact surfaces on remote surface", () => {
    stubViewport(471, 744);
    const blocked = ["session-card", "browser-pane", "device-pane", "diff-pane", "editor-pane"] as const;
    for (const surface of blocked) {
      useStore.getState().showCompactSurface(surface);
      expect(useStore.getState().compactSurface).toBeNull();
    }
    useStore.getState().showCompactSurface("session-actions");
    expect(useStore.getState().compactSurface).toBe("session-actions");
  });

  it("renders RemoteTerminalPlaceholder for PTY tabs instead of xterm", () => {
    stubViewport(970, 732);
    useStore.setState({
      activeTabId: "pty-1",
      tabs: [
        { tabId: "pty-1", mode: "pty", projectCwd: "/repo", hidden: false, instanceId: null },
      ],
    });
    const host = mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", { "data-testid": "rpc-stack" }, "RPC"),
        routinesOverlay: null,
        agentsOverlay: null,
      }),
    );
    expect(host.querySelector('[data-testid="remote-shell-docked"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="remote-terminal-placeholder"]')).not.toBeNull();
    const stackHost = host.querySelector('[data-testid="remote-session-stack-host"]') as HTMLElement | null;
    expect(stackHost?.style.display).toBe("none");
  });

  it("toggles focus mode in docked Fold8 Inner posture", () => {
    stubViewport(970, 732);
    const host = mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", null, "RPC"),
        routinesOverlay: null,
        agentsOverlay: null,
      }),
    );
    expect(host.querySelector('[data-testid="remote-docked-rail"]')).not.toBeNull();
    const toggle = host.querySelector('[data-testid="remote-focus-toggle"]') as HTMLButtonElement;
    act(() => toggle.click());
    expect(host.querySelector('[data-testid="remote-docked-rail"]')).toBeNull();
    act(() => toggle.click());
    expect(host.querySelector('[data-testid="remote-docked-rail"]')).not.toBeNull();
  });

  it("unwinds Android Back in strict stack order on Cover posture", () => {
    stubViewport(471, 744);
    useStore.setState({
      activeTabId: "tab-1",
      tabs: [
        { tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
      ],
      remoteTab: "sessions",
      remoteChatOpen: true,
      routinesOpen: true,
    });
    mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", null, "RPC"),
        routinesOverlay: createElement("div", null, "Routines"),
        agentsOverlay: null,
      }),
    );

    // 1. Back closes routines overlay first
    act(() => {
      window.dispatchEvent(new CustomEvent(ANDROID_BACK_EVENT, { cancelable: true }));
    });
    expect(useStore.getState().routinesOpen).toBe(false);
    expect(useStore.getState().remoteChatOpen).toBe(true);

    // 2. Back closes Cover transcript
    act(() => {
      window.dispatchEvent(new CustomEvent(ANDROID_BACK_EVENT, { cancelable: true }));
    });
    expect(useStore.getState().remoteChatOpen).toBe(false);
    expect(useStore.getState().remoteTab).toBe("sessions");

    // 3. Back returns non-Triage tab to "triage"
    act(() => {
      window.dispatchEvent(new CustomEvent(ANDROID_BACK_EVENT, { cancelable: true }));
    });
    expect(useStore.getState().remoteTab).toBe("triage");
  });

  it("sets numeric pixel width on docked rail for Fold8 Inner and Book Hinge (bookSplitX: 485)", () => {
    stubViewport(970, 732);
    window.__ompAndroidViewport = { bookSplitX: 485 };
    const host = mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", null, "RPC"),
        routinesOverlay: null,
        agentsOverlay: null,
      }),
    );
    const rail = host.querySelector('[data-testid="remote-docked-rail"]') as HTMLElement | null;
    expect(rail).not.toBeNull();
    expect(rail!.style.width).toMatch(/^\d+px$/);
    expect(Number.parseInt(rail!.style.width, 10)).toBeGreaterThanOrEqual(220);
  });

  it("preserves the mounted sessionStack DOM node across Cover Back and Cover<->Inner transitions", () => {
    let width = 471;
    let height = 744;
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches:
          query === COMPACT_SHELL_QUERY
            ? width <= 899
            : query === REMOTE_DOCKED_QUERY
              ? width >= 600 && height >= 600
              : false,
        media: query,
        addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
      })),
    );

    useStore.setState({
      activeTabId: "tab-1",
      tabs: [
        { tabId: "tab-1", mode: "rpc-ui", projectCwd: "/repo", hidden: false, instanceId: null },
      ],
      remoteChatOpen: true,
    });

    const host = mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", { "data-testid": "rpc-stack-node" }, "RPC"),
        routinesOverlay: null,
        agentsOverlay: null,
      }),
    );
    const initialNode = host.querySelector('[data-testid="rpc-stack-node"]');
    expect(initialNode).not.toBeNull();

    // Cover Back hides sessionStack without unmounting it
    act(() => useStore.getState().setRemoteChatOpen(false));
    expect(host.querySelector('[data-testid="rpc-stack-node"]')).toBe(initialNode);

    // Unfold to Fold8 Inner (970x732): same DOM node stays mounted
    width = 970;
    height = 732;
    act(() => {
      listeners.forEach((fn) => fn({ matches: true } as MediaQueryListEvent));
    });
    expect(host.querySelector('[data-testid="remote-shell-docked"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="rpc-stack-node"]')).toBe(initialNode);
  });

  it("merges session attention + agent decisions in RemoteTriageView and Stop calls abortAgent", () => {
    stubViewport(471, 744);
    const abortAgent = vi.fn().mockResolvedValue(undefined);
    const now = Date.now();
    const baseSession = {
      sessionId: "s1",
      mode: "rpc-ui" as const,
      projectCwd: "/repo",
      worktree: null,
      live: "live" as const,
      launchedAt: new Date(now - 30_000).toISOString(),
      cachedModified: new Date(now - 10_000).toISOString(),
      pendingPlan: null,
      turnRunning: false,
      pinnedAtMs: null,
      snoozed: false,
      reminderAtMs: null,
      settled: false,
    };
    useStore.setState({
      abortAgent,
      unread: {
        "tab-plan": { atMs: now, snippet: "Plan ready for review" },
      },
      state: {
        projects: [
          {
            project: { cwd: "/repo", name: "omp-ui", addedAt: "" },
            sessions: [
              { ...baseSession, tabId: "tab-plan", title: "Pending plan session", pendingPlan: { slug: "p", path: "/p.html", title: "Plan" } },
              { ...baseSession, tabId: "tab-reminder", title: "Snoozed reminder", reminderAtMs: now - 5_000 },
              { ...baseSession, tabId: "tab-working", title: "Active worker", turnRunning: true },
            ],
          },
        ],
        chats: [],
        ephemeralSessions: [],
        remoteInstances: [],
        persistentAgentsEnabled: true,
        agentFeatures: { hostId: "local-host", workspaceVersion: 1 },
      } as unknown as NonNullable<ReturnType<typeof useStore.getState>["state"]>,
      agentsByHost: {
        "local-host": {
          hostId: "local-host",
          seq: 1,
          agents: [{ agentId: "a1", hostId: "local-host", name: "Ops Agent", state: "active", epoch: 1 }],
          items: [{ id: "item-1", agentId: "a1", state: "waiting", urgent: false, summary: "Deploy prod" }],
          decisions: [
            {
              id: "dec-1",
              agentId: "a1",
              itemId: "item-1",
              digest: "d1",
              revision: 1,
              verdict: null,
              expiresAt: now + 60_000,
              summary: "Approve prod deploy",
            },
          ],
          primary: null,
        },
      } as unknown as ReturnType<typeof useStore.getState>["agentsByHost"],
    });

    const host = mount(
      createElement(RemoteShell, {
        sessionStack: createElement("div", null, "RPC"),
        routinesOverlay: null,
        agentsOverlay: null,
      }),
    );

    const text = host.textContent ?? "";
    expect(text).toContain("Pending plan session");
    expect(text).toContain("Snoozed reminder");
    expect(text).toContain("Active worker");

    const stopBtn = host.querySelector('button[aria-label="Stop Active worker"]') as HTMLButtonElement | null;
    expect(stopBtn).not.toBeNull();
    act(() => stopBtn!.click());
    expect(abortAgent).toHaveBeenCalledWith("tab-working");
  });
});

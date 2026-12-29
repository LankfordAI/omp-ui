// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendState } from "@omp-ui/core/types";

vi.mock("../backend", () => ({
  backend: {
    getBranchDiffStat: vi.fn().mockResolvedValue(null),
    getHostStats: vi.fn().mockResolvedValue(null),
    getProjectOpenAvailability: vi.fn().mockResolvedValue({}),
  },
  backendFor: () => ({
    getBranchDiffStat: vi.fn().mockResolvedValue(null),
    getHostStats: vi.fn().mockResolvedValue(null),
    getProjectOpenAvailability: vi.fn().mockResolvedValue({}),
  }),
  displayMessage: (e: unknown) => String(e),
}));

vi.mock("../lib/platform", () => ({
  IS_ELECTRON: true,
  IS_MAC: false,
  IS_WINDOWS: false,
  IS_LINUX: true,
}));

vi.mock("../lib/use-host-stats", () => ({
  useHostStats: () => null,
}));

vi.mock("../lib/use-branch-diff-stat", () => ({
  useBranchDiffStat: () => null,
}));

import { useStore } from "../store";
import { NativeShareDialog } from "./NativeShareDialog";
import { CardHome } from "./session-card/CardHome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeBaseState(overrides: {
  nativeSharingEnabled?: boolean;
  guestSession?: BackendState["guestSession"];
  chat?: boolean;
  privateSession?: boolean;
} = {}): BackendState {
  return {
    nativeSharingEnabled: overrides.nativeSharingEnabled ?? true,
    guestSession: overrides.guestSession ?? null,
    remoteInstances: [],
    chats: [],
    projects: [
      {
        project: { path: "/repo", name: "Repo" },
        sessions: [
          {
            tabId: "tab-1",
            projectCwd: "/repo",
            cwd: "/repo",
            live: "live",
            owned: true,
            mode: "rpc-ui",
            chat: overrides.chat ?? false,
            private: overrides.privateSession ?? false,
          },
        ],
      },
    ],
  } as unknown as BackendState;
}

describe("Multiplayer invite polish renderer behaviors", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    useStore.setState({
      state: null,
      tabs: [],
      nativeShares: [],
      nativeSharePresence: {},
    });
  });

  it("NativeShareDialog requires Invitee name, removes Uses selector, and sends maxUses: 1 with guestDisplayName", async () => {
    const createNativeShare = vi.fn().mockResolvedValue({
      link: {
        shareId: "s-1",
        tabId: "tab-1",
        role: "viewer",
        label: "Alex",
        guestDisplayName: "Alex",
        url: "https://example.com/share/s-1#sec",
        maxUses: 1,
        usesCount: 0,
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 3600_000,
      },
      url: "https://example.com/share/s-1#sec",
    });

    useStore.setState({
      state: makeBaseState({ nativeSharingEnabled: true }),
      tabs: [{ tabId: "tab-1", instanceId: null, mode: "rpc-ui" } as never],
      remote: {
        status: "listening",
        enabled: true,
        bind: "localhost",
        port: 1234,
        tlsMode: "off",
        tlsFingerprint: null,
        advertiseLan: false,
        token: "tok",
        hasPassword: false,
        urls: ["https://example.com/"],
        tokenUrls: [],
        webBundleMissing: false,
        error: null,
      },
      nativeShares: [],
      createNativeShare,
    });

    await act(async () => {
      root!.render(<NativeShareDialog tabId="tab-1" />);
    });

    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="Invitee name"]');
    expect(input).not.toBeNull();
    expect(document.body.textContent).not.toContain("Unlimited");
    expect(document.body.textContent).toContain("single-use");

    const createBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Create share link"),
    );
    expect(createBtn).toBeDefined();
    expect(createBtn!.disabled).toBe(true);

    await act(async () => {
      setInputValue(input!, "  Alex  ");
    });
    expect(createBtn!.disabled).toBe(false);

    await act(async () => {
      createBtn!.click();
    });

    expect(createNativeShare).toHaveBeenCalledTimes(1);
    expect(createNativeShare).toHaveBeenCalledWith(
      "tab-1",
      "viewer",
      expect.any(Number),
      { guestDisplayName: "Alex", maxUses: 1 },
    );
  });

  it("CardHome renders Multiplayer row with live/link hints, opens share live on click, and hides when ineligible", async () => {
    const openShareLive = vi.fn();
    useStore.setState({
      state: makeBaseState({ nativeSharingEnabled: true }),
      nativeShares: [
        {
          tabId: "tab-1",
          links: [
            {
              shareId: "s-1",
              tabId: "tab-1",
              role: "viewer",
              label: "Alex",
              guestDisplayName: "Alex",
              url: null,
              maxUses: 1,
              usesCount: 0,
              createdAtMs: 1,
              expiresAtMs: 9999999999999,
            },
          ],
          guests: [],
        },
      ],
      nativeSharePresence: {},
      openShareLive,
    });

    const renderCard = async () => {
      await act(async () => {
        root!.render(
          <CardHome
            tabId="tab-1"
            onScreen={true}
            compact={false}
            pages={["todos", "agents", "session"]}
            roster={[]}
            seenFailures={new Set()}
            onPage={() => {}}
            onChanges={() => {}}
            onHide={() => {}}
          />,
        );
      });
    };

    await renderCard();
    let row = container!.querySelector<HTMLButtonElement>('[data-card-row="multiplayer"] button, button[data-card-row="multiplayer"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Multiplayer");
    expect(row!.textContent).toContain("1 link");

    await act(async () => {
      row!.click();
    });
    expect(openShareLive).toHaveBeenCalledWith("tab-1");

    // Live guest hint takes precedence over link count
    useStore.setState({
      nativeSharePresence: {
        "tab-1": [{ guestId: "g-1", displayName: "Alex", role: "viewer" }],
      },
    });
    await renderCard();
    row = container!.querySelector<HTMLButtonElement>('[data-card-row="multiplayer"] button, button[data-card-row="multiplayer"]');
    expect(row!.textContent).toContain("1 live");

    // Hidden when native sharing disabled, private, chat, or guest
    for (const patch of [
      { nativeSharingEnabled: false },
      { privateSession: true },
      { chat: true },
      {
        guestSession: {
          guestId: "g-1",
          shareId: "s-1",
          tabId: "tab-1",
          role: "viewer" as const,
          displayName: "Alex",
          hostLabel: "devbox",
        },
      },
    ]) {
      useStore.setState({ state: makeBaseState(patch) });
      await renderCard();
      expect(container!.querySelector('[data-card-row="multiplayer"]')).toBeNull();
    }
  });
});

// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendState } from "@omp-ui/core/types";

vi.mock("../backend", () => ({
  backend: {},
  backendFor: () => ({}),
  displayMessage: (e: unknown) => String(e),
}));

import { useStore } from "../store";
import type { RpcTabState } from "../store/types";
import { MentionPalette } from "./MentionPalette";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Native Multiplayer M2 renderer behaviors", () => {
  const originalMatchMedia = window.matchMedia;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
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
    window.matchMedia = originalMatchMedia;
    delete (window as Window & { __ompRemoteWebClient?: boolean }).__ompRemoteWebClient;
    useStore.setState({
      state: null,
      compactSurface: null,
      rpc: {},
    });
  });

  it("allows guest compact surfaces for diff-pane, editor-pane, and session-card under remoteSurface while blocking browser-pane and device-pane", () => {
    (window as Window & { __ompRemoteWebClient?: boolean }).__ompRemoteWebClient = true;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    useStore.setState({
      compactSurface: null,
      state: {
        guestSession: {
          guestId: "g-1",
          shareId: "s-1",
          tabId: "t-1",
          role: "participant",
          displayName: "Alex",
          hostLabel: "workstation",
        },
      } as unknown as BackendState,
    });

    useStore.getState().showCompactSurface("diff-pane");
    expect(useStore.getState().compactSurface).toBe("diff-pane");

    useStore.getState().showCompactSurface("editor-pane");
    expect(useStore.getState().compactSurface).toBe("editor-pane");

    useStore.getState().showCompactSurface("session-card");
    expect(useStore.getState().compactSurface).toBe("session-card");

    useStore.getState().showCompactSurface("browser-pane");
    expect(useStore.getState().compactSurface).toBe("session-card");

    useStore.getState().showCompactSurface("device-pane");
    expect(useStore.getState().compactSurface).toBe("session-card");
  });

  it("restores both text and document refs in applyRestoredDrafts", () => {
    useStore.setState({
      rpc: {
        "t-1": { items: [], composerQueue: { images: [], text: [] } } as unknown as RpcTabState,
      },
    });
    useStore.getState().applyRestoredDrafts("t-1", {
      steering: [],
      followUp: [
        {
          text: [
            "Please review",
            "",
            "<attached documents>",
            "spec.txt: upload://gst_upl_abcdef1234567890",
            "</attached documents>",
          ].join("\n"),
          images: [],
        },
      ],
      imagesDropped: false,
      truncated: false,
    });

    const queue = useStore.getState().rpc["t-1"]?.composerQueue;
    expect(queue?.text).toEqual(["Please review"]);
    expect(queue?.documents).toHaveLength(1);
    expect(queue?.documents?.[0]).toMatchObject({
      name: "spec.txt",
      path: "upload://gst_upl_abcdef1234567890",
    });
  });

  it("renders People section in MentionPalette and invokes onPickPerson", async () => {
    const onPickPerson = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <MentionPalette
          query="al"
          files={["src/alpha.ts"]}
          truncated={false}
          people={[
            { id: "omp", displayName: "omp", kind: "agent" },
            { id: "g-1", displayName: "Alex", kind: "guest", role: "participant" },
          ]}
          onPick={vi.fn()}
          onPickPerson={onPickPerson}
          onClose={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain("People");
    const btn = container.querySelector<HTMLButtonElement>('[data-mention-person="Alex"]');
    expect(btn).not.toBeNull();
    await act(async () => {
      btn?.click();
    });
    expect(onPickPerson).toHaveBeenCalledWith({
      id: "g-1",
      displayName: "Alex",
      kind: "guest",
      role: "participant",
    });
  });
});

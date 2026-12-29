// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ompBackend", {});

vi.mock("../lib/responsive", () => ({
  useCompactShell: () => true,
}));

vi.mock("./RpcTab", () => ({
  RpcTab: ({ tabId, guestCanDraw }: { tabId: string; guestCanDraw?: boolean }) => (
    <div data-testid="rpc-tab" data-tab={tabId} data-can-draw={String(guestCanDraw)} />
  ),
}));

vi.mock("./CanvasLauncher", () => ({
  CanvasLauncher: ({ compact }: { compact?: boolean }) => (
    <button type="button" data-testid="canvas-launcher" data-compact={String(compact)}>
      Canvas
    </button>
  ),
}));

describe("GuestShell compact mode", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
  });

  it("shows More button and opens bottom Sheet with Docs, Artifacts, and Session controls", async () => {
    const { GuestShell } = await import("../App");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    act(() => {
      root!.render(
        <GuestShell
          guest={{
            guestId: "g-1",
            shareId: "s-1",
            tabId: "tab-1",
            role: "participant",
            displayName: "Alex",
            hostLabel: "workstation",
            scopeKind: "tab",
          }}
        />,
      );
    });

    const moreBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "More",
    );
    expect(moreBtn).toBeTruthy();

    act(() => {
      moreBtn!.click();
    });

    expect(document.body.textContent).toContain("Host: workstation");
    const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(buttons).toContain("Docs");
    expect(buttons).toContain("Artifacts");
    expect(buttons).toContain("Session");
  });
});

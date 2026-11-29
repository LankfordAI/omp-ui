// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../backend", () => ({
  backend: new Proxy({}, { get: () => vi.fn(async () => undefined) }),
  backendFor: () => new Proxy({}, { get: () => vi.fn(async () => undefined) }),
}));

import type { ExchangeChanges } from "../lib/exchange-changes";
import { useStore } from "../store";
import { rpcTabState } from "../test/fixtures";
import { ExchangeChangesCard } from "./ExchangeChangesCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-card";
let root: Root | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
  useStore.setState({ rpc: {} });
});

const SAMPLE_CHANGES: ExchangeChanges = {
  anchorId: "a1",
  files: 2,
  entries: [
    {
      itemId: "t1",
      path: "/repo/app/src/components/View.tsx",
      op: "update",
      rows: [
        { kind: "add", lineNum: 1, text: "a" },
        { kind: "add", lineNum: 2, text: "b" },
        { kind: "del", lineNum: 1, text: "old" },
      ],
    },
    {
      itemId: "t2",
      path: "/repo/app/src/components/View.test.tsx",
      op: "create",
      rows: [{ kind: "add", lineNum: 1, text: "test" }],
    },
    {
      itemId: "t3",
      path: "/repo/app/src/components/View.tsx",
      op: "update",
      rows: [{ kind: "add", lineNum: 3, text: "c" }],
    },
  ],
};

function renderCard(props: Partial<Parameters<typeof ExchangeChangesCard>[0]> = {}): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ExchangeChangesCard
        changes={SAMPLE_CHANGES}
        tabId={TAB}
        projectCwd="/repo/app"
        isLatest
        {...props}
      />,
    );
  });
}

describe("ExchangeChangesCard", () => {
  it("groups files by unique path, strips projectCwd, and opens the Diff pane on Review or file click", () => {
    useStore.setState({ rpc: { [TAB]: rpcTabState() } });
    renderCard();

    expect(document.body.textContent).toContain("2 files changed");
    expect(document.body.textContent).toContain("+4");
    expect(document.body.textContent).toContain("−1");
    expect(document.body.textContent).toContain("View.tsx");
    expect(document.body.textContent).toContain("View.test.tsx");
    expect(document.body.textContent).toContain("src/components");
    expect(document.body.textContent).toContain("×2");

    const fileBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("View.test.tsx"),
    );
    expect(fileBtn).not.toBeNull();
    act(() => fileBtn!.click());

    const diffPane = useStore.getState().rpc[TAB]!.diffPane;
    expect(diffPane.open).toBe(true);
    expect(diffPane.scope).toBe("turn");
    expect(diffPane.anchorId).toBe("a1");
    expect(diffPane.selectedPath).toBe("/repo/app/src/components/View.test.tsx");
  });

  it("starts collapsed when isLatest is false and expands when toggled", () => {
    useStore.setState({ rpc: { [TAB]: rpcTabState() } });
    renderCard({ isLatest: false });

    const toggle = document.body.querySelector<HTMLButtonElement>("button[aria-expanded]");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle!.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("View.tsx");
  });
});

// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionCardLayout } from "../../lib/panel-layout";
import type * as PlatformModule from "../../lib/platform";
import { TAB, backendMock, button, renderPage, runtime, state, useStore } from "../../test/page-harness";

const platformMock = vi.hoisted(() => ({ electron: false }));
vi.mock("../../lib/platform", async (importOriginal) => {
  const mod = await importOriginal<typeof PlatformModule>();
  return {
    ...mod,
    get IS_ELECTRON() {
      return platformMock.electron;
    },
  };
});

const { hostStats } = backendMock;
const { SessionCard } = await import("./SessionCard");
const { SessionCardButton } = await import("./SessionCardButton");

const ROOM: SessionCardLayout = { room: true, width: 304, allowedMax: 480 };
const NO_ROOM: SessionCardLayout = { room: false, width: 304, allowedMax: 480 };
const card = (): HTMLElement | null => document.querySelector("[data-session-card]");
const row = (name: string): HTMLButtonElement | null => document.querySelector(`button[data-card-row="${name}"]`);
const s = () => useStore.getState();
const press = (target: Element, key: string): void =>
  act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const pointerDown = (target: Element): void =>
  act(() => void target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));

async function render(props: Partial<Parameters<typeof SessionCard>[0]> = {}): Promise<void> {
  const layout = props.layout ?? ROOM;
  act(() => s().setSessionCardRoom(TAB, layout.room));
  renderPage(
    <>
      <textarea aria-label="composer" />
      <SessionCardButton tabId={TAB} />
      <SessionCard
        tabId={TAB}
        active
        compact={false}
        docked={layout.room}
        onPreviewWidth={() => {}}
        {...props}
        layout={layout}
      />
    </>,
  );
  await act(async () => {});
}

beforeEach(() => {
  platformMock.electron = false;
  hostStats.mockClear();
  useStore.setState({
    state,
    activeTabId: TAB,
    sessionCardPage: {},
    sessionCardPopover: null,
    sessionCardPinned: true,
    sessionCardRoom: {},
    sessionCardWidth: 304,
    rpc: { [TAB]: runtime({ subagents: [] }) },
  });
});

describe("SessionCard", () => {
  it("shows load tones only where a figure needs attention", async () => {
    await render();
    const tones = [...document.querySelectorAll("[data-stat-tone]")].map((el) => el.getAttribute("data-stat-tone"));
    expect(tones).toEqual(["neutral", "copper", "rose"]);
  });

  it("says so when the host gives no stats", async () => {
    hostStats.mockRejectedValueOnce(new Error("old host"));
    await render();
    expect(document.querySelector('[data-card-row="stats"]')?.textContent).toBe("No stats from this computer");
  });

  it("opens a page, stops reading load there, and returns focus to the row", async () => {
    vi.useFakeTimers();
    try {
      await render();
      act(() => row("todos")!.click());
      expect(document.activeElement).toBe(button("Back to the session card"));
      expect(card()!.textContent).toContain("First task");
      const reads = hostStats.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(hostStats).toHaveBeenCalledTimes(reads);
      act(() => button("Back to the session card")!.click());
      expect(document.activeElement).toBe(row("todos"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes back from a side question to the list, then to the card (issue #1987)", async () => {
    const topic = { id: "a", question: "why?", answer: "because", status: "complete" as const, updatedAt: 1 };
    useStore.setState({
      sideQuestionsUi: {},
      rpc: {
        [TAB]: runtime({
          sideQuestions: { available: true, active: null, publishedAt: 1, topics: [{ ...topic, turns: [topic] }] },
        }),
      },
    });
    await render();
    act(() => row("btw")!.click());
    act(() => document.querySelector<HTMLButtonElement>('[data-side-question="a"]')!.click());
    const back = button("Back to all side questions")!;
    expect(document.activeElement).toBe(back);
    expect(card()!.querySelector("h2")!.textContent).toBe("Side question");
    act(() => back.click());
    expect(document.querySelector('[data-side-question="a"]')).not.toBeNull();
    expect(document.activeElement).toBe(button("Back to the session card"));
    act(() => button("Back to the session card")!.click());
    expect(document.activeElement).toBe(row("btw"));
  });

  it("leaves focus alone when another surface opens a page", async () => {
    await render();
    const composer = document.querySelector("textarea")!;
    composer.focus();
    act(() => s().openSessionCard(TAB, "jobs"));
    expect(card()!.textContent).toContain("Jobs");
    expect(document.activeElement).toBe(composer);
  });

  it("closes the popover on an outside press only from the main card", async () => {
    await render({ layout: NO_ROOM });
    expect(card()).toBeNull();
    act(() => document.querySelector<HTMLButtonElement>("[data-session-card-button]")!.click());
    expect(card()!.dataset.sessionCard).toBe("popover");
    act(() => row("todos")!.click());
    pointerDown(document.querySelector("textarea")!);
    expect(card()).not.toBeNull();
    act(() => button("Back to the session card")!.click());
    pointerDown(document.querySelector("textarea")!);
    expect(card()).toBeNull();
  });

  it("closes a popover page on Escape pressed inside it, not in the composer", async () => {
    await render({ layout: NO_ROOM });
    act(() => s().openSessionCard(TAB, "todos"));
    press(document.querySelector("textarea")!, "Escape");
    expect(card()).not.toBeNull();
    press(button("Back to the session card")!, "Escape");
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("[data-session-card-button]"));
  });

  it("opens no popover over the active tab for a background tab (issue #1117)", async () => {
    await render({ layout: NO_ROOM });
    act(() => useStore.setState({ activeTabId: "elsewhere" }));
    act(() => s().openSessionCard(TAB, "jobs"));
    expect(s().sessionCardPopover).toBeNull();
    expect(s().sessionCardPage[TAB]).toBe("jobs");
  });

  it("lists running agents, keeps a failure until it was looked at, and folds the rest", async () => {
    const running = Array.from({ length: 5 }, (_, i) => ({ id: `Probe${i}`, agent: "task", status: "running" }));
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          subagents: running,
          subagentRuns: { Broken: { status: "failed", firstSeenAtMs: 1 }, Done: { status: "completed", firstSeenAtMs: 1 } },
        }),
      },
    });
    await render();
    expect([...document.querySelectorAll("[data-card-agent]")].map((el) => el.getAttribute("data-card-agent"))).toEqual([
      "Probe0", "Probe1", "Probe2", "Probe3",
    ]);
    expect(card()!.textContent).toContain("1 more running");
    expect(row("agents-failed")?.textContent).toBe("1 failed");
    act(() => row("agents")!.click());
    act(() => button("Back to the session card")!.click());
    expect(row("agents-failed")).toBeNull();
    expect(row("agents-finished")?.textContent).toBe("1 finished");
  });

  it("offers a chat no checkout and no plans", async () => {
    const record = { ...state.projects[0]!.sessions[0]!, chat: true };
    useStore.setState({ state: { ...state, projects: [], chats: [record] } });
    await render();
    for (const name of ["branch", "commit", "changes", "plans"]) expect(row(name)).toBeNull();
    expect(row("todos")).not.toBeNull();
  });

  it("names the host for a guest and offers no owner actions", async () => {
    const group = state.projects[0]!;
    useStore.setState({
      state: {
        ...state,
        projects: [{ ...group, sessions: [{ ...group.sessions[0]!, projectCwd: "" }] }],
        guestSession: {
          guestId: "g", shareId: "s", tabId: TAB, role: "viewer", displayName: "Alex", hostLabel: "devbox",
        },
      },
    });
    await render();
    const machine = document.querySelector('[data-card-row="machine"]')!;
    expect([...machine.querySelectorAll("span.truncate")].map((el) => el.textContent)).toEqual(["devbox", "Checkout"]);
    expect(card()!.textContent).not.toContain("This computer");
    act(() => button("Session card options")!.click());
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(["Hide session card"]);
  });

  it("tells the hidden card's button what is waiting", async () => {
    const group = state.projects[0]!;
    const session = {
      ...group.sessions[0]!,
      proposedPlans: [{ key: "local://p.html", title: "p", status: "pending" as const }],
    };
    useStore.setState({ state: { ...state, projects: [{ ...group, sessions: [session] }] } });
    await render();
    expect(document.querySelector("[data-session-card-badge]")).toBeNull();
    act(() => s().toggleSessionCard(TAB));
    expect(document.querySelector("[data-session-card-badge]")?.textContent).toBe("1");
  });

  it("opens Multiplayer inline in the session card without a modal and surfaces tunnel status on the button", async () => {
    platformMock.electron = true;
    useStore.setState({
      state: { ...state, nativeSharingEnabled: true },
      tabs: [{ tabId: TAB, mode: "rpc-ui", projectCwd: "/projects/alpha", hidden: false, instanceId: null }],
      managedShare: {
        ...s().managedShare,
        status: "connecting",
        activeProvider: "cloudflared",
        phaseDetail: "Waiting for Cloudflare DNS…",
      },
    });
    await render();
    expect(row("multiplayer")?.textContent).toContain("Connecting");

    act(() => row("multiplayer")!.click());
    expect(s().sessionCardPage[TAB]).toBe("multiplayer");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(card()!.textContent).toContain("Waiting for Cloudflare DNS…");

    act(() => button("Back to the session card")!.click());
    expect(s().sessionCardPage[TAB]).toBeUndefined();
    expect(document.activeElement).toBe(row("multiplayer"));

    // Hiding the card keeps a live connecting indicator on the session card button.
    act(() => s().toggleSessionCard(TAB));
    expect(document.querySelector("[data-session-card-dot]")).not.toBeNull();
    expect(document.querySelector("[data-session-card-button]")?.getAttribute("aria-label")).toContain(
      "public HTTPS connecting",
    );
  });
});

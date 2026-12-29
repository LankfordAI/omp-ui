// @vitest-environment jsdom
import type { RpcTabState } from "../store";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAB, backendMock, button, renderPage, runtime, useStore } from "../test/page-harness";

// Dynamic for the same reason as the harness store import.
const { SideQuestionsPane } = await import("./SideQuestionsPane");

describe("Side questions pane (issue #775)", () => {
  const topic = (id: string, question: string, status: "complete" | "error" | "cancelled" | "running", answer = "") => ({
    id,
    question,
    answer,
    status,
    updatedAt: Date.now(),
    turns: [{ question, answer, status, updatedAt: Date.now() }],
  });
  const snapshot = (patch: Partial<NonNullable<RpcTabState["sideQuestions"]>> = {}) => ({
    available: true,
    active: null,
    topics: [],
    publishedAt: 1,
    ...patch,
  });
  // The pane's verbs ride omp's native btw commands (issue #775).
  const btwCommands = (type: string): number =>
    backendMock.rpcSend.mock.calls.filter(
      ([, cmd]) => (cmd as { type?: unknown }).type === type,
    ).length;
  const cap = (ompVersion: string | null) => ({
    version: 1 as const,
    processKey: "p",
    sessionId: null,
    revision: 1,
    updatedAt: 0,
    ompVersion,
    skillCommandsEnabled: null,
    skills: { status: "unavailable" as const, reason: "missing-api" as const },
    tools: { status: "unavailable" as const, reason: "missing-api" as const },
    magicKeywords: { status: "unavailable" as const, reason: "missing-api" as const },
    mcpResources: { status: "unavailable" as const, reason: "missing-api" as const },
    toolControl: "unsupported" as const,
    toolMutation: null,
    overrideMutation: null,
  });

  /** A real snapshot's running question always has its topic. */
  const running = (id: string, question: string, answer: string) => ({
    active: { topicId: id, question, answer },
    topics: [topic(id, question, "running", answer)],
  });
  const askBox = (label = "Ask a side question…"): HTMLTextAreaElement | null =>
    document.body.querySelector(`textarea[aria-label="${label}"]`);
  const byText = (text: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
  const topicRow = (id: string): HTMLButtonElement | null =>
    document.body.querySelector(`[data-side-question="${id}"]`);
  const openTopic = (id: string): void => act(() => topicRow(id)!.click());

  beforeEach(() => {
    backendMock.rpcSend.mockReset();
    useStore.setState({ sideQuestionsUi: {} });
  });

  it("refreshes on mount", () => {
    useStore.setState({ rpc: { [TAB]: runtime({ capabilities: cap("18.14.0") }) } });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    expect(document.body.querySelector('[role="tablist"]')).toBeNull();
    expect(document.body.textContent).toContain("No side questions yet");
    expect(document.body.textContent).not.toContain("First task");
    expect(btwCommands("get_btw_history")).toBe(1);
  });

  it("names the required version and dispatches nothing on an older omp", () => {
    useStore.setState({ rpc: { [TAB]: runtime({ capabilities: cap("18.6.2") }) } });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    // Floor plan §6: the gate reads as a requirement, not a generic refusal.
    expect(document.body.textContent).toContain(`this omp has no side questions — update omp to ${"18.6.3"} or later`);
    expect(btwCommands("get_btw_history")).toBe(0);
    expect(btwCommands("btw")).toBe(0);
    expect(
      askBox()?.disabled,
    ).toBe(true);
  });

  it("lists topics with a preview and only unfinished states, and opens one", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          capabilities: cap("18.14.0"),
          sideQuestions: snapshot({
            topics: [topic("a", "why is the sky blue?", "complete", "**Rayleigh**  scattering"), topic("b", "broken one", "error")],
          }),
        }),
      },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("why is the sky blue?");
    expect(topicRow("a")!.textContent).toContain("Rayleigh scattering");
    expect(topicRow("a")!.textContent).not.toContain("Answered");
    expect(topicRow("b")!.textContent).toContain("Failed");
    openTopic("a");
    expect(topicRow("b")).toBeNull();
    expect(document.body.textContent).toContain("Rayleigh");
    expect(askBox("Ask a follow-up…")).not.toBeNull();
  });

  it("streams in the open topic, stops it, and leaves the finished answer on screen", () => {
    const seed = (side: ReturnType<typeof snapshot>): void =>
      useStore.setState({ rpc: { [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: side }) } });
    useStore.setState({ sideQuestionsUi: { [TAB]: { topicId: "t", drafts: {}, undo: null } } });
    seed(snapshot(running("t", "in flight", "partial words")));
    renderPage(<SideQuestionsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("in flight");
    expect(document.body.textContent).toContain("partial words");
    expect(askBox("Ask a follow-up…")?.disabled).toBe(false);
    expect(byText("Ask")).toBeUndefined();
    act(() => byText("Stop")!.click());
    expect(btwCommands("btw_cancel")).toBe(1);
    act(() => seed(snapshot({ topics: [topic("t", "in flight", "complete", "partial words, finished")] })));
    expect(document.body.textContent).toContain("partial words, finished");
    expect(byText("Ask")).toBeDefined();
  });

  const press = (init: KeyboardEventInit = {}): void =>
    act(() => {
      document.body
        .querySelector("textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
    });
  const settle = (): Promise<void> =>
    act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

  it("keeps a refused question's text", async () => {
    useStore.setState({
      sideQuestionsUi: { [TAB]: { topicId: null, drafts: { "": "one more" }, undo: null } },
      rpc: { [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: snapshot(running("t", "in flight", "")) }) },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    press();
    await settle();
    expect(btwCommands("btw")).toBe(0);
    expect(document.body.textContent).toContain("wait for it or stop it");
    expect(askBox()!.value).toBe("one more");
  });

  it("sends once on a double Enter, skips Shift and IME Enter, and clears only an unchanged draft", async () => {
    useStore.setState({
      sideQuestionsUi: { [TAB]: { topicId: null, drafts: { "": "what now?" }, undo: null } },
      rpc: { [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: snapshot() }) },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    const asks = () =>
      backendMock.rpcSend.mock.calls.map((call) => call[1] as { id: string; type: string }).filter((c) => c.type === "btw");
    const ack = (id: string): void =>
      act(() => useStore.getState().handleRpcFrame(TAB, { type: "response", id, command: "btw", success: true, data: {} }));
    press({ shiftKey: true });
    press({ isComposing: true });
    expect(asks()).toHaveLength(0);
    press();
    press();
    expect(asks()).toHaveLength(1);
    act(() => useStore.getState().setSideQuestionDraft(TAB, "", "typed since"));
    ack(asks()[0]!.id);
    await settle();
    expect(askBox()!.value).toBe("typed since");
    press();
    ack(asks()[1]!.id);
    await settle();
    expect(askBox()!.value).toBe("");
  });

  it("asks a stopped question again in the same topic", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: snapshot({ topics: [topic("a", "why?", "cancelled")] }) }),
      },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    openTopic("a");
    act(() => byText("Ask again")!.click());
    const asked = backendMock.rpcSend.mock.calls.map((call) => call[1]).find((c) => (c as { type: string }).type === "btw");
    expect(asked).toMatchObject({ question: "why?", recordId: "a" });
  });

  describe("scrolling", () => {
    const seedTopic = (status: "running" | "complete", answer: string, extraTurn = false): void => {
      const base = topic("t", "q", status, answer);
      const turns = extraTurn ? [...base.turns, { ...base.turns[0]!, question: "more" }] : base.turns;
      useStore.setState({
        sideQuestionsUi: { [TAB]: { topicId: "t", drafts: {}, undo: null } },
        rpc: { [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: snapshot({ topics: [{ ...base, turns }] }) }) },
      });
    };
    it("follows a growing answer only from the end, and always shows a new turn", () => {
      seedTopic("running", "a");
      renderPage(<div data-card-body="self"><SideQuestionsPane tabId={TAB} /></div>);
      const scroller = document.querySelector<HTMLElement>("[data-card-body]")!;
      let height = 1000;
      Object.defineProperty(scroller, "scrollHeight", { get: () => height });
      Object.defineProperty(scroller, "clientHeight", { get: () => 200 });
      const scrollTo = (top: number): void => {
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event("scroll"));
      };
      scrollTo(800);
      scrollTo(300);
      height = 1200;
      act(() => seedTopic("running", "ab"));
      expect(scroller.scrollTop).toBe(300);
      scrollTo(1000);
      height = 1400;
      act(() => seedTopic("running", "abc"));
      expect(scroller.scrollTop).toBe(1400);
      // Our own scroll's event arrives after the content grew again.
      height = 1700;
      scroller.dispatchEvent(new Event("scroll"));
      act(() => seedTopic("running", "abcd"));
      expect(scroller.scrollTop).toBe(1700);
      height = 1400;
      scrollTo(300);
      act(() => seedTopic("running", "abc", true));
      expect(scroller.scrollTop).toBe(1400);
    });
  });

  describe("deleting (issue #1987)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      backendMock.deleteSideQuestion.mockClear();
      useStore.setState({
        rpc: {
          [TAB]: runtime({
            capabilities: cap("18.14.0"),
            sideQuestions: snapshot({ topics: [topic("a", "first?", "complete", "one"), topic("b", "second?", "complete", "two")] }),
          }),
        },
      });
      renderPage(<SideQuestionsPane tabId={TAB} />);
    });
    afterEach(() => {
      act(() => vi.runOnlyPendingTimers());
      vi.useRealTimers();
    });

    it("hides the topic, focuses Undo, and gives focus back to the restored row", () => {
      act(() => button("Delete side question")!.click());
      expect(topicRow("a")).toBeNull();
      expect(document.activeElement).toBe(byText("Undo"));
      act(() => byText("Undo")!.click());
      expect(document.activeElement).toBe(topicRow("a"));
      act(() => vi.advanceTimersByTime(10_000));
      expect(backendMock.deleteSideQuestion).not.toHaveBeenCalled();
    });

    it("moves focus to the ask box when Undo expires", () => {
      act(() => button("Delete side question")!.click());
      act(() => vi.advanceTimersByTime(8000));
      expect(byText("Undo")).toBeUndefined();
      expect(document.activeElement).toBe(askBox());
      expect(backendMock.deleteSideQuestion).toHaveBeenCalledWith(TAB, "a");
    });

    it("cannot delete the running topic", () => {
      act(() =>
        useStore.setState({
          rpc: { [TAB]: runtime({ capabilities: cap("18.14.0"), sideQuestions: snapshot(running("t", "in flight", "")) }) },
        }),
      );
      expect(button("Stop the answer before deleting")!.disabled).toBe(true);
    });
  });

  it("renders the unavailable and busy banners", () => {
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          capabilities: cap("18.14.0"),
          sideQuestions: snapshot({ available: false, unavailableReason: "no ephemeral API here", busy: "still running" }),
        }),
      },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("no ephemeral API here");
    expect(document.body.textContent).toContain("still running");
  });

  it("titles a side command's topic with the typed command (#955)", () => {
    useStore.setState({
      sideQuestionTitles: { a: "/sitrep foo" },
      rpc: {
        [TAB]: runtime({
          capabilities: cap("18.14.0"),
          sideQuestions: snapshot({ topics: [topic("a", "Give a sitrep about foo", "complete", "all good")] }),
        }),
      },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    expect(document.body.textContent).toContain("/sitrep foo");
    expect(document.body.textContent).not.toContain("Give a sitrep about foo");
    act(() => useStore.setState({ sideQuestionTitles: {} }));
  });

  it("shows a turn's attached images as thumbnails (#955)", () => {
    const base = topic("a", "what is this?", "complete", "a cat");
    useStore.setState({
      rpc: {
        [TAB]: runtime({
          capabilities: cap("18.14.0"),
          sideQuestions: snapshot({
            topics: [
              {
                ...base,
                turns: [{ ...base.turns[0]!, images: [{ type: "image" as const, data: "AAAA", mimeType: "image/png" }] }],
              },
            ],
          }),
        }),
      },
    });
    renderPage(<SideQuestionsPane tabId={TAB} />);
    openTopic("a");
    const img = [...document.body.querySelectorAll("img")].find((el) =>
      el.getAttribute("src")?.startsWith("data:image/png;base64,"),
    );
    expect(img).toBeDefined();
  });

  // #1029: omp ≥ 18.16 drafts steering prompts in an <inject> block; the page
  // frames them and offers one "inject into main session" send per answer.
  describe("btw inject blocks (issue #1029)", () => {
    const INJECT_ANSWER = "It is looping.\n<inject>Stop retrying the build.</inject>\nThat should do it.";
    type SentFrame = { id?: string; type?: string; message?: string; streamingBehavior?: string };
    const promptFrames = (): SentFrame[] =>
      backendMock.rpcSend.mock.calls
        .map((call) => call[1] as SentFrame)
        .filter((frame) => frame.type === "prompt");
    // The ack the bridge sends for a `prompt` command (jobs kill above uses
    // the same frame shape): settles rpcCommand's pending wait.
    function ackPrompt(frame: SentFrame, success: boolean): void {
      act(() => {
        useStore.getState().handleRpcFrame(TAB, {
          type: "response",
          id: frame.id,
          command: "prompt",
          success,
          data: {},
        });
      });
    }
    // Drain the whole await chain from ack → sendPrompt → injectSideQuestion
    // → the block's own .then (several promise ticks, not one).
    const flush = (): Promise<void> =>
      act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
    const injectButton = (): HTMLButtonElement | undefined =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Send as steer",
      );
    function renderWithTopic(answer: string, ompVersion: string): void {
      useStore.setState({
        // The once-per-answer marks live only in the store; the file's
        // beforeEach does not reset them, so each case starts unmarked.
        sideQuestionInjects: {},
        rpc: {
          [TAB]: runtime({
            capabilities: cap(ompVersion),
            sideQuestions: snapshot({ topics: [topic("a", "why is it looping?", "complete", answer)] }),
          }),
        },
      });
      renderPage(<SideQuestionsPane tabId={TAB} />);
      openTopic("a");
    }

    it("sends the block once per answer on the latest completed turn and marks it injected", async () => {
      renderWithTopic(INJECT_ANSWER, "18.16.0");
      expect(document.body.textContent).toContain("It is looping.");
      expect(document.body.textContent).toContain("That should do it.");
      const btn = injectButton();
      expect(btn).toBeDefined();
      // A second click while the send is in flight dispatches nothing more.
      act(() => {
        btn!.click();
        btn!.click();
      });
      const frames = promptFrames();
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ message: "Stop retrying the build.", streamingBehavior: "steer" });
      ackPrompt(frames[0]!, true);
      await flush();
      expect(document.body.textContent).toContain("Sent to main");
      expect(injectButton()).toBeUndefined();
      // Once per answer at the store level too: a direct re-send is refused.
      let ok = true;
      await act(async () => {
        ok = await useStore.getState().injectSideQuestion(TAB, "a:0", "Stop retrying the build.");
      });
      expect(ok).toBe(false);
      expect(promptFrames()).toHaveLength(1);
    });

    it("renders the block as plain text when the omp predates the inject gate", () => {
      renderWithTopic(INJECT_ANSWER, "18.14.0");
      expect(injectButton()).toBeUndefined();
      // The whole answer, tags and all, stays in the prose.
      expect(document.body.textContent).toContain("Stop retrying the build.");
      expect(promptFrames()).toHaveLength(0);
    });

    it("offers no affordance for an unclosed block in a finished answer", () => {
      renderWithTopic("Working on it.\n<inject>Stop ret", "18.16.0");
      expect(injectButton()).toBeUndefined();
      expect(document.body.textContent).toContain("<inject>Stop ret");
    });

    it("a refused send returns the affordance with a notice and a retry dispatches again", async () => {
      renderWithTopic(INJECT_ANSWER, "18.16.0");
      act(() => injectButton()!.click());
      const frames = promptFrames();
      expect(frames).toHaveLength(1);
      ackPrompt(frames[0]!, false);
      await flush();
      // Back to pending with the failure notice, and retrying sends a new frame.
      expect(document.body.textContent).toContain("The steering prompt was not sent — try again.");
      const retry = injectButton();
      expect(retry).toBeDefined();
      act(() => retry!.click());
      expect(promptFrames()).toHaveLength(2);
    });

    it("frames the running answer's closed block without a send button", () => {
      useStore.setState({
        rpc: {
          [TAB]: runtime({
            capabilities: cap("18.16.0"),
            sideQuestions: snapshot(running("t", "in flight", "Looping.\n<inject>Hold off.</inject>")),
          }),
        },
      });
      renderPage(<SideQuestionsPane tabId={TAB} />);
      openTopic("t");
      expect(document.body.textContent).toContain("Hold off.");
      expect(injectButton()).toBeUndefined();
    });

    it("uses btw_record.inject directly on omp 19.4.3+ for both verbatim and server-stripped answers (issue #1578)", async () => {
      // Case 1: 19.4.3 streams answer verbatim AND supplies structured btw_record.inject.
      const verbatimTopic = {
        ...topic("a", "why is it looping?", "complete", INJECT_ANSWER),
        turns: [
          {
            question: "why is it looping?",
            answer: INJECT_ANSWER,
            status: "complete" as const,
            updatedAt: Date.now(),
            inject: "Server-parsed steering prompt.",
          },
        ],
      };
      useStore.setState({
        sideQuestionInjects: {},
        rpc: {
          [TAB]: runtime({
            capabilities: cap("19.4.3"),
            sideQuestions: snapshot({ topics: [verbatimTopic] }),
          }),
        },
      });
      renderPage(<SideQuestionsPane tabId={TAB} />);
      openTopic("a");
      expect(document.body.textContent).toContain("It is looping.");
      expect(document.body.textContent).toContain("That should do it.");
      expect(document.body.textContent).toContain("Server-parsed steering prompt.");
      expect(document.body.textContent).not.toContain("<inject>");
      act(() => injectButton()!.click());
      expect(promptFrames()).toHaveLength(1);
      expect(promptFrames()[0]).toMatchObject({
        message: "Server-parsed steering prompt.",
        streamingBehavior: "steer",
      });
      ackPrompt(promptFrames()[0]!, true);
      await flush();
      expect(document.body.textContent).toContain("Sent to main");

      // Case 2: answer has no <inject> tags (e.g. server-stripped), only structured turn.inject.
      backendMock.rpcSend.mockReset();
      const strippedTopic = {
        ...topic("b", "what next?", "complete", "Just prose without tags."),
        turns: [
          {
            question: "what next?",
            answer: "Just prose without tags.",
            status: "complete" as const,
            updatedAt: Date.now(),
            inject: "Run tests now.",
          },
        ],
      };
      act(() => {
        useStore.setState({
          sideQuestionInjects: {},
          rpc: {
            [TAB]: runtime({
              capabilities: cap("19.4.3"),
              sideQuestions: snapshot({ topics: [strippedTopic] }),
            }),
          },
        });
      });
      openTopic("b");
      expect(document.body.textContent).toContain("Just prose without tags.");
      expect(document.body.textContent).toContain("Run tests now.");
      act(() => injectButton()!.click());
      expect(promptFrames()).toHaveLength(1);
      expect(promptFrames()[0]).toMatchObject({
        message: "Run tests now.",
        streamingBehavior: "steer",
      });
    });

    it("falls back to client-side splitBtwInject on omp 19.4.2 when btw_record.inject is absent (issue #1578)", () => {
      renderWithTopic(INJECT_ANSWER, "19.4.2");
      const btn = injectButton();
      expect(btn).toBeDefined();
      act(() => btn!.click());
      expect(promptFrames()).toHaveLength(1);
      expect(promptFrames()[0]).toMatchObject({
        message: "Stop retrying the build.",
        streamingBehavior: "steer",
      });
    });
  });

});

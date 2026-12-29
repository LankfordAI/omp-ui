// The native `/btw` command family in a native tab (issue #775): what the
// composer dispatches, what the pane's verbs send, and how the command
// responses land as snapshots. omp ≥ 18.6.3 owns the run; below the floor the
// slice dispatches nothing. A `side: true` file slash command (issue #955)
// renders through the side-commands bridge and asks the same native btw.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import {
  BTW_QUESTION_CHAR_LIMIT,
  type BtwSnapshot,
  type BtwTopic,
} from "@omp-ui/core/side-questions";
import {
  SIDE_COMMANDS_COMMAND,
  SIDE_COMMANDS_RENDER_ARG_PREFIX,
  SIDE_COMMANDS_STATUS_KEY,
  type SideCommandResult,
  type SideCommandsSnapshot,
} from "@omp-ui/core/side-commands";
import type { SlashCommandInfo } from "../../lib/rpc-types";
import { rpcTabState, tabInfo } from "../../test/fixtures";
import { h } from "../../test/store-harness";
import { SIDE_QUESTION_UNDO_MS } from "./side-questions";

function capabilities(ompVersion: string | null): CapabilitySnapshot {
  return {
    version: 1,
    processKey: "p",
    sessionId: null,
    revision: 1,
    updatedAt: 0,
    ompVersion,
    skillCommandsEnabled: null,
    skills: { status: "unavailable", reason: "missing-api" },
    tools: { status: "unavailable", reason: "missing-api" },
    magicKeywords: { status: "unavailable", reason: "missing-api" },
    mcpResources: { status: "unavailable", reason: "missing-api" },
    toolControl: "unsupported",
    toolMutation: null,
    overrideMutation: null,
  };
}

const record = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  question: "why?",
  answer: "because",
  status: "complete",
  createdAt: 1,
  updatedAt: 2,
  leafId: null,
  ...patch,
});

function snapshot(patch: Partial<BtwSnapshot> = {}): BtwSnapshot {
  return { available: true, active: null, topics: [], publishedAt: 1, ...patch };
}

/** Runs a composer line, answering every rpc call it makes before awaiting. */
async function runLine(line: string): Promise<void> {
  const promise = h.useStore.getState().runSlashCommand(h.TAB, line);
  for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
  await promise;
}

function setup(
  mode: "rpc-ui" | "pty",
  sideQuestions: BtwSnapshot | null = null,
  ompVersion: string | null = "18.7.0",
): void {
  h.backendState = h.stateWithRecord("sess-1");
  h.sent.length = 0;
  h.useStore.setState({
    state: h.backendState,
    tabs: [tabInfo({ tabId: h.TAB, mode })],
    rpc: {
      [h.TAB]: rpcTabState({ sideQuestions, capabilities: capabilities(ompVersion) }),
    },
    sessionCardPage: {},
  });
}

const items = (): unknown[] => h.useStore.getState().rpc[h.TAB]?.items ?? [];
const commands = (type: string): Record<string, unknown>[] =>
  h.sent.filter(({ cmd }) => cmd.type === type).map(({ cmd }) => cmd);

describe("native /btw (issue #775)", () => {
  beforeEach(() => setup("rpc-ui"));

  it("dispatches the native btw command, opens the pane, and adds no transcript row", async () => {
    await runLine("/btw what did we just change?");
    const asked = commands("btw");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ question: "what did we just change?" });
    // Nothing carried the literal line to the model.
    expect(commands("prompt")).toEqual([]);
    expect(items()).toEqual([]);
    expect(h.useStore.getState().sessionCardPage[h.TAB]).toBe("btw");
  });

  it("bare /btw refreshes and focuses the pane without asking anything", async () => {
    await runLine("/btw");
    expect(commands("btw")).toEqual([]);
    expect(commands("get_btw_history")).toHaveLength(1);
    expect(items()).toEqual([]);
    expect(h.useStore.getState().sessionCardPage[h.TAB]).toBe("btw");
  });

  it("does not treat /btwfoo as the command", async () => {
    await runLine("/btwfoo bar");
    expect(commands("btw")).toEqual([]);
    expect(commands("get_btw_history")).toEqual([]);
  });

  it("refuses an over-limit question locally and never dispatches", async () => {
    await h.useStore.getState().askSideQuestion(h.TAB, "x".repeat(BTW_QUESTION_CHAR_LIMIT + 1));
    expect(h.sent).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(/too long/);
  });

  it("refuses a question locally while one is active", async () => {
    setup("rpc-ui", snapshot({ active: { topicId: "t", question: "q", answer: "" } }));
    await h.useStore.getState().askSideQuestion(h.TAB, "another");
    expect(h.sent).toEqual([]);
    const current = h.useStore.getState().rpc[h.TAB]?.sideQuestions;
    expect(current?.busy).toMatch(/still running/);
    // The refusal keeps the running card and topics standing.
    expect(current?.active?.topicId).toBe("t");
  });

  it("an omp below the native floor dispatches nothing", async () => {
    setup("rpc-ui", null, "18.6.2");
    await h.useStore.getState().askSideQuestion(h.TAB, "anything");
    await h.useStore.getState().refreshSideQuestions(h.TAB);
    expect(h.sent).toEqual([]);
    // Silence, not a false refusal: the pane renders the unavailable line.
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions).toBeNull();
  });

  it("applies the running record the btw response carries", async () => {
    const asking = h.useStore.getState().askSideQuestion(h.TAB, "what changed?");
    const [sent] = [...h.sent];
    h.respond(sent.tabId, sent.cmd, { record: record("t1", { question: "what changed?", status: "running", answer: "", updatedAt: 3 }) }, true);
    await asking;
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions).toMatchObject({
      available: true,
      active: { topicId: "t1", question: "what changed?", answer: "" },
      topics: [{ id: "t1", question: "what changed?", status: "running" }],
    });
  });

  it("carries the topic id as recordId on a follow-up", async () => {
    const asking = h.useStore.getState().askSideQuestion(h.TAB, "and then?", "topic-1");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await asking;
    expect(commands("btw")[0]).toMatchObject({ question: "and then?", recordId: "topic-1" });
  });

  it("cancel dispatches btw_cancel and a healed cancel refreshes the history", async () => {
    const cancelling = h.useStore.getState().cancelSideQuestion(h.TAB);
    const [sent] = [...h.sent];
    h.respond(sent.tabId, sent.cmd, { cancelled: true }, true);
    await cancelling;
    expect(commands("btw_cancel")).toHaveLength(1);
    expect(commands("get_btw_history")).toEqual([]);

    h.sent.length = 0;
    const raced = h.useStore.getState().cancelSideQuestion(h.TAB);
    const [again] = [...h.sent];
    h.respond(again.tabId, again.cmd, { cancelled: false }, true);
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, { records: [] }, true);
    await raced;
    // The turn finished first: the heal dispatches get_btw_history.
    expect(commands("get_btw_history")).toHaveLength(1);
  });

  it("a refresh adopts the full snapshot from get_btw_history", async () => {
    const refreshing = h.useStore.getState().refreshSideQuestions(h.TAB);
    const [sent] = [...h.sent];
    h.respond(
      sent.tabId,
      sent.cmd,
      {
        records: [
          record("old", { updatedAt: 5 }),
          record("run", { status: "running", answer: "par", updatedAt: 9 }),
        ],
      },
      true,
    );
    await refreshing;
    const snap = h.useStore.getState().rpc[h.TAB]?.sideQuestions;
    expect(snap?.topics.map((t) => t.id)).toEqual(["run", "old"]);
    expect(snap?.active).toEqual({ topicId: "run", question: "why?", answer: "par" });
    expect(snap?.busy).toBeUndefined();
  });

  it("a failed command refuses with the sendFailed line", async () => {
    const asking = h.useStore.getState().askSideQuestion(h.TAB, "anything");
    const [sent] = [...h.sent];
    h.respond(sent.tabId, sent.cmd, "A /btw question is still running; cancel it first", false);
    await asking;
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(/could not be sent/);

    h.sent.length = 0;
    const refreshing = h.useStore.getState().refreshSideQuestions(h.TAB);
    const [again] = [...h.sent];
    h.respond(again.tabId, again.cmd, "boom", false);
    await refreshing;
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(/could not be sent/);
  });

  it("a record-less or malformed btw response changes nothing locally", async () => {
    const asking = h.useStore.getState().askSideQuestion(h.TAB, "anything");
    const [sent] = [...h.sent];
    h.respond(sent.tabId, sent.cmd, { record: { bogus: true } }, true);
    await asking;
    // The frames carry the truth; the slice invented nothing.
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions).toBeNull();
  });
});

// The page's view state and the delete with Undo (issue #1987).
describe("topic view and delete (issue #1987)", () => {
  const topic = (id: string, updatedAt: number): BtwTopic => {
    const turn = { question: `${id}?`, answer: "yes", status: "complete" as const, updatedAt };
    return { id, ...turn, turns: [turn] };
  };
  const st = () => h.useStore.getState();
  const ids = () => st().rpc[h.TAB]?.sideQuestions?.topics.map((t) => t.id);
  const ui = () => st().sideQuestionsUi[h.TAB];
  const remove = () => h.mockBackend.deleteSideQuestion;
  const answerHistory = (records: unknown[]): void => {
    for (const { tabId, cmd } of h.sent.splice(0))
      if (cmd.type === "get_btw_history") h.respond(tabId, cmd, { records }, true);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    remove().mockReset().mockResolvedValue(true);
    setup("rpc-ui", snapshot({ topics: [topic("c", 3), topic("b", 2), topic("a", 1)] }));
    h.useStore.setState({ sideQuestionsUi: {} });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("hides the topic at once and removes its files only when Undo expires", async () => {
    st().deleteSideQuestion(h.TAB, "b");
    expect(ids()).toEqual(["c", "a"]);
    await vi.advanceTimersByTimeAsync(SIDE_QUESTION_UNDO_MS - 1);
    expect(remove()).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(remove()).toHaveBeenCalledExactlyOnceWith(h.TAB, "b");
    expect(ui()?.undo).toBeNull();
  });

  it("Undo restores the order and the open topic", async () => {
    st().openSideQuestion(h.TAB, "b");
    st().deleteSideQuestion(h.TAB, "b");
    expect(ui()?.topicId).toBeNull();
    st().undoDeleteSideQuestion(h.TAB);
    expect(ids()).toEqual(["c", "b", "a"]);
    expect(ui()).toMatchObject({ topicId: "b", undo: null });
    await vi.advanceTimersByTimeAsync(SIDE_QUESTION_UNDO_MS);
    expect(remove()).not.toHaveBeenCalled();
  });

  it("a second delete makes the first final and Undo covers the second", () => {
    st().deleteSideQuestion(h.TAB, "a");
    st().deleteSideQuestion(h.TAB, "b");
    expect(remove()).toHaveBeenCalledExactlyOnceWith(h.TAB, "a");
    st().undoDeleteSideQuestion(h.TAB);
    expect(ids()).toEqual(["c", "b"]);
  });

  it("a refresh does not bring a deleted topic back", async () => {
    st().deleteSideQuestion(h.TAB, "a");
    const refreshing = st().refreshSideQuestions(h.TAB);
    answerHistory([record("a"), record("b")]);
    await refreshing;
    expect(ids()).toEqual(["b"]);
  });

  it("a failed delete brings the topic back with a message", async () => {
    remove().mockRejectedValueOnce(new Error("EACCES"));
    st().deleteSideQuestion(h.TAB, "a");
    await vi.advanceTimersByTimeAsync(SIDE_QUESTION_UNDO_MS);
    answerHistory([record("a")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a"]);
    expect(st().rpc[h.TAB]?.sideQuestions?.busy).toBe("That side question could not be deleted.");
  });

  it("refuses to delete the running topic", () => {
    setup("rpc-ui", snapshot({ active: { topicId: "a", question: "a?", answer: "" }, topics: [topic("a", 1)] }));
    st().deleteSideQuestion(h.TAB, "a");
    expect(ids()).toEqual(["a"]);
    expect(ui()?.undo ?? null).toBeNull();
  });

  it("keeps a topic another client continued during Undo, also after it finished", async () => {
    st().deleteSideQuestion(h.TAB, "a");
    st().handleRpcFrame(h.TAB, { type: "btw_record", record: record("a", { status: "running", updatedAt: 9 }) });
    st().handleRpcFrame(h.TAB, { type: "btw_record", record: record("a", { updatedAt: 10 }) });
    const refreshing = st().refreshSideQuestions(h.TAB);
    answerHistory([record("a", { updatedAt: 10 })]);
    await refreshing;
    expect(ids()).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(SIDE_QUESTION_UNDO_MS);
    expect(remove()).not.toHaveBeenCalled();
    expect(ids()).toEqual(["a"]);
  });

  it("an ask opens its topic, an aside does not, and bare /btw returns to the list", async () => {
    const ask = async (id: string, aside: boolean): Promise<void> => {
      const asking = st().askSideQuestion(h.TAB, `${id}?`, undefined, undefined, { aside });
      const { tabId, cmd } = h.sent.splice(0).at(-1)!;
      h.respond(tabId, cmd, { record: record(id) }, true);
      await asking;
    };
    await ask("new", false);
    expect(ui()?.topicId).toBe("new");
    await ask("mid", true);
    expect(ui()?.topicId).toBe("new");
    const listing = st().runSideQuestionCommand(h.TAB, "/btw");
    answerHistory([]);
    await listing;
    expect(ui()?.topicId).toBeNull();
  });
});

// The composer's `?` draft rides this route (issue #1233): the same native
// btw dispatch, reported so a refused draft goes back to the box.
describe("the ? draft route (issue #1233)", () => {
  beforeEach(() => setup("rpc-ui"));

  it("dispatches the question through the native btw verb and reports acceptance", async () => {
    const asking = h.useStore.getState().submitSideQuestionDraft(h.TAB, "what changed?");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    expect(await asking).toBe(true);
    expect(commands("btw")).toHaveLength(1);
    expect(commands("btw")[0]).toMatchObject({ question: "what changed?" });
    expect(commands("prompt")).toEqual([]);
    expect(h.useStore.getState().sessionCardPage[h.TAB]).toBe("btw");
  });

  it("an empty question is a no-op and reports refusal", async () => {
    expect(await h.useStore.getState().submitSideQuestionDraft(h.TAB, "   ")).toBe(false);
    expect(h.sent).toEqual([]);
  });

  it("a version that dropped below the floor refuses with the pane's notice", async () => {
    setup("rpc-ui", null, "18.6.2");
    expect(await h.useStore.getState().submitSideQuestionDraft(h.TAB, "anything")).toBe(false);
    expect(h.sent).toEqual([]);
    // Unlike askSideQuestion's silence: the composer saw the chip, so say why.
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(/update omp/i);
  });

  it("a busy session reports refusal with the draft-keeping line", async () => {
    setup("rpc-ui", snapshot({ active: { topicId: "t", question: "q", answer: "" } }));
    expect(await h.useStore.getState().submitSideQuestionDraft(h.TAB, "another")).toBe(false);
    expect(h.sent).toEqual([]);
  });
});

describe("terminal tabs keep omp's own /btw (issue #775)", () => {
  it("forwards the line verbatim and opens no pane", async () => {
    setup("pty");
    await runLine("/btw hi");
    expect(
      h.sent
        .filter(({ cmd }) => cmd.type === "prompt" && typeof cmd.message === "string")
        .map(({ cmd }) => String(cmd.message)),
    ).toEqual(["/btw hi"]);
    expect(h.useStore.getState().sessionCardPage).toEqual({});
  });
});

const RENDER_PREFIX = `/${SIDE_COMMANDS_COMMAND} ${SIDE_COMMANDS_RENDER_ARG_PREFIX}`;

function sideSnapshot(patch: Partial<SideCommandsSnapshot> = {}): SideCommandsSnapshot {
  return {
    version: 1,
    processKey: "proc-1",
    revision: 1,
    available: true,
    unavailable: null,
    commands: ["sitrep"],
    result: null,
    ...patch,
  };
}

const fileCommand = (name: string, source = "file"): SlashCommandInfo => ({
  name,
  description: "",
  source,
});

function setupSide(
  mode: "rpc-ui" | "pty",
  sideCommands: SideCommandsSnapshot | null = sideSnapshot(),
  catalog: SlashCommandInfo[] = [fileCommand("sitrep")],
): void {
  h.backendState = h.stateWithRecord("sess-1");
  h.sent.length = 0;
  h.useStore.setState({
    state: h.backendState,
    tabs: [tabInfo({ tabId: h.TAB, mode })],
    rpc: {
      [h.TAB]: rpcTabState({
        sideCommands,
        commands: catalog,
        capabilities: capabilities("18.13.0"),
      }),
    },
    sessionCardPage: {},
    sideQuestionTitles: {},
  });
}

const prompts = (): string[] =>
  commands("prompt")
    .map(({ message }) => message)
    .filter((message): message is string => typeof message === "string");

/** The render request the dispatcher minted into the one hidden prompt. */
function renderRequest(): { requestId: string; name: string; args: string } {
  const renders = prompts().filter((message) => message.startsWith(RENDER_PREFIX));
  expect(renders).toHaveLength(1);
  return JSON.parse(renders[0]!.slice(RENDER_PREFIX.length)) as {
    requestId: string;
    name: string;
    args: string;
  };
}

function publishSide(revision: number, result: SideCommandResult | null): void {
  h.useStore.getState().handleRpcFrame(h.TAB, {
    type: "extension_ui_request",
    id: `side-${revision}`,
    method: "setStatus",
    statusKey: SIDE_COMMANDS_STATUS_KEY,
    statusText: JSON.stringify(sideSnapshot({ revision, result })),
  });
}

describe("side commands in a native tab (issue #955)", () => {
  beforeEach(() => setupSide("rpc-ui"));

  it("sends only the hidden render prompt, opens the pane, and adds no transcript row", async () => {
    await runLine("/sitrep foo");
    expect(prompts()).toHaveLength(1);
    expect(renderRequest()).toMatchObject({ name: "sitrep", args: "foo" });
    // Nothing carried the literal line to the model.
    expect(prompts()).not.toContain("/sitrep foo");
    expect(commands("btw")).toEqual([]);
    expect(items()).toEqual([]);
    expect(h.useStore.getState().sessionCardPage[h.TAB]).toBe("btw");
  });

  it("asks the rendered question through native btw and titles the topic by the typed line", async () => {
    await runLine("/sitrep foo");
    const { requestId } = renderRequest();
    publishSide(2, { requestId, ok: true, question: "Give a sitrep about foo." });
    const asked = commands("btw");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ question: "Give a sitrep about foo." });
    expect(asked[0]?.recordId).toBeUndefined();
    const [btw] = h.sent.filter(({ cmd }) => cmd.type === "btw");
    h.respond(
      btw!.tabId,
      btw!.cmd,
      { record: record("t1", { question: "Give a sitrep about foo.", status: "running", answer: "" }) },
      true,
    );
    await h.flushMicrotasks();
    expect(h.useStore.getState().sideQuestionTitles["t1"]).toBe("/sitrep foo");
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.topics.map((t) => t.id)).toEqual(["t1"]);
  });

  it("a result for an unknown requestId dispatches nothing", async () => {
    await runLine("/sitrep foo");
    publishSide(2, { requestId: "someone-else", ok: true, question: "Give a sitrep." });
    expect(commands("btw")).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]?.sideCommands?.revision).toBe(2);
  });

  it("a not-side result shows the sideCommandGone line instead of asking", async () => {
    await runLine("/sitrep foo");
    const { requestId } = renderRequest();
    publishSide(2, { requestId, ok: false, reason: "not-side", message: null });
    expect(commands("btw")).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(
      /^\/sitrep foo is no longer a side command/,
    );
  });

  it("refuses locally while a side question is running, before any render", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          sideCommands: sideSnapshot(),
          commands: [fileCommand("sitrep")],
          capabilities: capabilities("18.13.0"),
          sideQuestions: snapshot({ active: { topicId: "t", question: "q", answer: "" } }),
        }),
      },
    });
    await runLine("/sitrep foo");
    expect(prompts()).toEqual([]);
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.busy).toMatch(/still running/);
  });

  describe("lines that take the ordinary path", () => {
    async function expectOrdinary(): Promise<void> {
      await runLine("/sitrep foo");
      expect(prompts()).toEqual(["/sitrep foo"]);
      expect(items()).toContainEqual(expect.objectContaining({ kind: "command", name: "sitrep" }));
      expect(commands("btw")).toEqual([]);
    }

    it("a file command missing from the side set", async () => {
      setupSide("rpc-ui", sideSnapshot({ commands: [] }));
      await expectOrdinary();
    });

    it("a name the catalog resolves to an extension command", async () => {
      setupSide("rpc-ui", sideSnapshot(), [fileCommand("sitrep", "extension")]);
      await expectOrdinary();
    });

    it("a terminal tab", async () => {
      setupSide("pty");
      await expectOrdinary();
    });
  });

  it("available_commands_update re-arms the bridge only once it has published", () => {
    setupSide("rpc-ui", null);
    const update = {
      type: "available_commands_update",
      commands: [fileCommand("sitrep"), fileCommand(SIDE_COMMANDS_COMMAND, "extension")],
    };
    h.useStore.getState().handleRpcFrame(h.TAB, update);
    expect(prompts()).toEqual([]);

    h.useStore.setState({
      rpc: { [h.TAB]: { ...h.useStore.getState().rpc[h.TAB]!, sideCommands: sideSnapshot() } },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, update);
    expect(prompts()).toEqual([`/${SIDE_COMMANDS_COMMAND}`]);
  });
});

// The rail's "Inject into main session" send (issue #1029): the block's text
// rides UiStore's own prompt path — steer while the tab runs, a new turn
// otherwise — and the once-per-answer mark is omp-ui state only.
function setupInject(status: "ready" | "running"): void {
  h.backendState = h.stateWithRecord("sess-1");
  h.sent.length = 0;
  h.useStore.setState({
    state: h.backendState,
    tabs: [tabInfo({ tabId: h.TAB, mode: "rpc-ui" })],
    rpc: {
      [h.TAB]: rpcTabState({ status, capabilities: capabilities("18.16.0") }),
    },
    sessionCardPage: {},
    sideQuestionInjects: {},
  });
}

const inject = (turnKey: string, text: string): Promise<boolean> =>
  h.useStore.getState().injectSideQuestion(h.TAB, turnKey, text);
const injectMark = (turnKey: string): "sending" | "injected" | undefined =>
  h.useStore.getState().sideQuestionInjects[h.TAB]?.[turnKey];

describe("btw <inject> sends to the main session (issue #1029)", () => {
  it("steers a running tab exactly once and marks the answer injected", async () => {
    setupInject("running");
    const sending = inject("t1:0", "Stop retrying.");
    await h.flushMicrotasks();
    expect(h.sent.filter(({ cmd }) => cmd.type === "prompt")).toHaveLength(1);
    expect(commands("prompt")).toMatchObject([
      { type: "prompt", message: "Stop retrying.", streamingBehavior: "steer" },
    ]);
    expect(injectMark("t1:0")).toBe("sending");
    const [frame] = h.sent.filter(({ cmd }) => cmd.type === "prompt");
    h.respond(frame!.tabId, frame!.cmd, {}, true);
    await expect(sending).resolves.toBe(true);
    expect(injectMark("t1:0")).toBe("injected");

    // Once per answer: a second click dispatches nothing and resolves false.
    await expect(inject("t1:0", "Stop retrying.")).resolves.toBe(false);
    expect(h.sent.filter(({ cmd }) => cmd.type === "prompt")).toHaveLength(1);
  });

  it("dispatches the identical prompt frame while the tab is idle", async () => {
    setupInject("ready");
    const sending = inject("t1:0", "Stop retrying.");
    await h.flushMicrotasks();
    // The wire is identical either way; routing rides route/streamingBehavior.
    expect(commands("prompt")).toMatchObject([
      { type: "prompt", message: "Stop retrying.", streamingBehavior: "steer" },
    ]);
    const [frame] = h.sent.filter(({ cmd }) => cmd.type === "prompt");
    h.respond(frame!.tabId, frame!.cmd, {}, true);
    await expect(sending).resolves.toBe(true);
    expect(injectMark("t1:0")).toBe("injected");
  });

  it("a rejected send returns the block to pending and a retry dispatches again", async () => {
    setupInject("running");
    const sending = inject("t1:0", "Stop retrying.");
    await h.flushMicrotasks();
    const [frame] = h.sent.filter(({ cmd }) => cmd.type === "prompt");
    h.respond(frame!.tabId, frame!.cmd, "boom", false);
    await expect(sending).resolves.toBe(false);
    expect(injectMark("t1:0")).toBeUndefined();

    const retry = inject("t1:0", "Stop retrying.");
    await h.flushMicrotasks();
    const frames = h.sent.filter(({ cmd }) => cmd.type === "prompt");
    expect(frames).toHaveLength(2);
    h.respond(frames[1]!.tabId, frames[1]!.cmd, {}, true);
    await expect(retry).resolves.toBe(true);
    expect(injectMark("t1:0")).toBe("injected");
  });

  it("refuses blank text with zero frames and no mark", async () => {
    setupInject("running");
    await expect(inject("t1:0", "   ")).resolves.toBe(false);
    expect(h.sent).toEqual([]);
    expect(injectMark("t1:0")).toBeUndefined();
  });

  it("a tab without capabilities or command admission refuses with zero frames", async () => {
    setupInject("ready");
    // No rpc entry at all: sendPrompt's own admission guard answers false.
    h.useStore.setState({ rpc: {} });
    await expect(inject("t1:0", "Stop retrying.")).resolves.toBe(false);
    expect(h.sent).toEqual([]);
    expect(injectMark("t1:0")).toBeUndefined();
  });
});

describe("native btw inject option gating (omp ≥ 19.4.3, issue #1578)", () => {
  it("sends inject: true on omp 19.4.3+ for root questions and follow-ups", async () => {
    setup("rpc-ui", null, "19.4.3");
    const rootAsk = h.useStore.getState().askSideQuestion(h.TAB, "draft a steer");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await rootAsk;
    expect(commands("btw")[0]).toMatchObject({
      type: "btw",
      question: "draft a steer",
      inject: true,
    });

    h.sent.length = 0;
    const followUp = h.useStore.getState().askSideQuestion(h.TAB, "refine it", "topic-1");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await followUp;
    expect(commands("btw")[0]).toMatchObject({
      type: "btw",
      question: "refine it",
      recordId: "topic-1",
      inject: true,
    });
  });

  it("omits inject on omp < 19.4.3", async () => {
    setup("rpc-ui", null, "19.4.2");
    const ask = h.useStore.getState().askSideQuestion(h.TAB, "draft a steer");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await ask;
    expect(commands("btw")[0]).toMatchObject({ type: "btw", question: "draft a steer" });
    expect("inject" in commands("btw")[0]!).toBe(false);

    setup("rpc-ui", null, "19.2.1");
    const askFloor = h.useStore.getState().askSideQuestion(h.TAB, "still works");
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await askFloor;
    expect("inject" in commands("btw")[0]!).toBe(false);
  });

  it("preserves server-parsed turn.inject across get_btw_history refreshes", async () => {
    setup("rpc-ui", null, "19.4.3");
    const rec = record("t1", { answer: "Prose.\n<inject>Stop.</inject>", updatedAt: 5 });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: rec,
      inject: "Stop.",
    });
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.topics[0]?.turns[0]?.inject).toBe(
      "Stop.",
    );

    const refreshing = h.useStore.getState().refreshSideQuestions(h.TAB);
    const [sent] = [...h.sent];
    h.respond(sent!.tabId, sent!.cmd, { records: [rec] }, true);
    await refreshing;
    expect(h.useStore.getState().rpc[h.TAB]?.sideQuestions?.topics[0]?.turns[0]?.inject).toBe(
      "Stop.",
    );
  });

  it("folds, parks, respects userExpanded, retires on final text, and sends aside steers", async () => {
    setup("rpc-ui", null, "19.8.11");
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: {
          ...s.rpc[h.TAB]!,
          items: [{ kind: "user", id: "u-1", text: "hello" }],
        },
      },
    }));

    const askP = h.useStore
      .getState()
      .askSideQuestion(h.TAB, "check logs?", undefined, undefined, { aside: true });
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await askP;

    const firstCard = h.useStore.getState().rpc[h.TAB]?.asideCards?.[0];
    expect(firstCard).toBeDefined();
    expect(firstCard!.afterItemId).toBe("u-1");
    expect(firstCard!.parked).toBe(false);
    expect(firstCard!.folded).toBe(false);

    // Settle the aside with an actionable steer.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: record("r1", {
        question: "check logs?",
        answer: "Looks fine.\n<inject>Run lint next.</inject>",
        status: "complete",
        updatedAt: 10,
      }),
      inject: "Run lint next.",
    });
    const settled = h.useStore.getState().rpc[h.TAB]?.asideCards?.[0];
    expect(settled).toBeDefined();
    expect(settled?.settledAtMs).not.toBeNull();
    expect(settled?.injectText).toBe("Run lint next.");

    // Alt+S toggles fold + parks the card; toggling again sets userExpanded = true.
    h.useStore.getState().toggleAsideFold(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[0]).toMatchObject({
      folded: true,
      parked: true,
      userExpanded: false,
    });
    h.useStore.getState().toggleAsideFold(h.TAB);
    expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[0]).toMatchObject({
      folded: false,
      userExpanded: true,
    });

    // Simulate auto-inject failing first, then user retrying with Send as steer (Alt+I).
    const beforeAutoCount = h.sent.length;
    await vi.waitFor(() => {
      expect(h.sent.length).toBeGreaterThanOrEqual(beforeAutoCount);
      const last = h.sent.at(-1);
      expect(last?.cmd.type === "steer" || last?.cmd.type === "prompt").toBe(true);
    });
    const failedCmd = h.sent.at(-1)!;
    h.respond(failedCmd.tabId, failedCmd.cmd, {}, false);
    await vi.waitFor(() => {
      expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[0]?.delivery).toBe("failed");
    });

    const beforeRetryCount = h.sent.length;
    const sendP = h.useStore.getState().sendAsideSteer(h.TAB, settled!.id);
    await vi.waitFor(() => {
      expect(h.sent.length).toBeGreaterThan(beforeRetryCount);
    });
    const retryCmd = h.sent.at(-1)!;
    h.respond(retryCmd.tabId, retryCmd.cmd, {}, true);
    expect(await sendP).toBe(true);
    expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[0]?.delivery).toBe("sent");

    // A second held settled aside auto-parks + folds on a final text main turn.
    const ask2 = h.useStore
      .getState()
      .askSideQuestion(h.TAB, "second?", undefined, undefined, { aside: true });
    for (const { tabId, cmd } of [...h.sent]) h.respond(tabId, cmd, {}, true);
    await ask2;
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: record("r2", { question: "second?", answer: "Yes.", status: "complete", updatedAt: 20 }),
    });
    h.useStore
      .getState()
      .noteMainTurnEndForAsides(h.TAB, { hasToolCalls: false, hasText: true, aborted: false });
    expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[1]).toMatchObject({
      parked: true,
      folded: true,
    });
    // First card had userExpanded = true, so it stays expanded.
    expect(h.useStore.getState().rpc[h.TAB]?.asideCards?.[0]?.folded).toBe(false);
  });
});

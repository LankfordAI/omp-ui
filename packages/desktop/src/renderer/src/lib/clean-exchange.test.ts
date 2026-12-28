import { describe, expect, it } from "vitest";
import { HTML_ARTIFACT_TOOL_NAME } from "@omp-ui/core/html-artifact";
import { COUNCIL_AGENT, COUNCIL_LAUNCH_META_VERSION } from "@omp-ui/core/council";
import {
  buildCleanExchanges,
  reconcileCleanExchanges,
  type CleanExchange,
  type CleanExchangeWork,
  type CleanSurfaceReply,
  type CleanToolRepliesEntry,
  type NestedToolNode,
  type TranscriptRowEntry,
  type TranscriptRun,
} from "./clean-exchange";

function workBlocks(ex: CleanExchange): Array<{ key: string; work: CleanExchangeWork; isWorking: boolean }> {
  return ex.blocks.filter((b): b is Extract<(typeof ex.blocks)[number], { kind: "work" }> => b.kind === "work");
}

function firstWork(ex: CleanExchange): CleanExchangeWork | null {
  return workBlocks(ex)[0]?.work ?? null;
}

function replyBlocks(ex: CleanExchange): CleanSurfaceReply[] {
  return ex.blocks
    .filter((b): b is Extract<(typeof ex.blocks)[number], { kind: "reply" }> => b.kind === "reply")
    .map((b) => b.reply);
}

function pinnedRows(ex: CleanExchange): TranscriptRowEntry[] {
  return ex.blocks
    .filter((b): b is Extract<(typeof ex.blocks)[number], { kind: "pinned" }> => b.kind === "pinned")
    .map((b) => b.row);
}

function surfaceReplies(ex: CleanExchange): CleanToolRepliesEntry[] {
  return ex.blocks
    .filter((b): b is Extract<(typeof ex.blocks)[number], { kind: "surfaceReplies" }> => b.kind === "surfaceReplies")
    .map((b) => b.entry);
}

import { buildCouncilWaves } from "./council-waves";
import { summarizeExchanges } from "./exchange-changes";
import type { AssistantItem, IrcItem, RenderItem, ToolItem, UserItem } from "./transcript";

function user(id: string, text: string, timestamp?: number): UserItem {
  return { kind: "user", id, text, ...(timestamp !== undefined ? { timestamp } : {}) };
}

function assistant(
  id: string,
  text: string,
  extra: Partial<AssistantItem> = {},
): AssistantItem {
  return {
    kind: "assistant",
    id,
    text,
    thinking: "",
    narration: "",
    streaming: false,
    ...extra,
  };
}

function tool(
  id: string,
  name: string,
  args: unknown = {},
  extra: Partial<ToolItem> = {},
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCallId: id,
    name,
    args,
    status: "done",
    ...extra,
  };
}

function irc(id: string, from: string, text: string): IrcItem {
  return { kind: "irc", id, from, text };
}

function ircBlocks(ex: CleanExchange): Array<Extract<CleanExchange["blocks"][number], { kind: "irc" }>> {
  return ex.blocks.filter(
    (b): b is Extract<CleanExchange["blocks"][number], { kind: "irc" }> => b.kind === "irc",
  );
}

function simpleRuns(items: RenderItem[]): TranscriptRun[] {
  return items.map((item) => ({
    key: item.id,
    speaker: item.kind === "user" ? "user" : item.kind === "assistant" ? "assistant" : "tool",
    rows: [{ item, count: 1 }],
  }));
}

function anchorsFor(items: readonly RenderItem[]) {
  const byUserId = new Map<string, string>();
  let anchor: string | null = null;
  for (const item of items) {
    if (item.kind === "user") {
      if (anchor !== null) byUserId.set(item.id, anchor);
      anchor = null;
    } else if (item.kind !== "marker" && item.kind !== "notice" && item.kind !== "irc") {
      anchor = item.id;
    }
  }
  return { byUserId, tailAnchor: anchor };
}

describe("buildCleanExchanges (issue #1487)", () => {
  it("folds intermediate tools, turns, and final-reply thinking into work while keeping finalReply clean", () => {
    const u1 = user("u1", "Fix the bug", 1_000);
    const a1 = assistant("a1", "Inspecting files", {
      thinking: "need to read first",
      timestamp: 2_000,
      durationMs: 900,
      model: "claude-sonnet",
      usage: { input: 100, output: 20, cacheRead: 10, cacheWrite: 0, total: 130, cost: 0.01 },
    });
    const t1 = tool("t1", "read", { path: "src/a.ts" }, { timestamp: 3_000 });
    const t2 = tool("t2", "edit", { path: "src/a.ts" }, { timestamp: 5_000 });
    const a2 = assistant("a2", "Fixed the bug.", {
      thinking: "verify final answer",
      timestamp: 7_000,
      durationMs: 1_200,
      model: "claude-opus",
      usage: { input: 200, output: 50, cacheRead: 30, cacheWrite: 5, total: 285, cost: 0.04 },
    });

    const items: RenderItem[] = [u1, a1, t1, t2, a2];
    const exchanges = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a1"]),
    });

    expect(exchanges).toHaveLength(1);
    const ex = exchanges[0]!;
    expect(ex.userRun?.key).toBe("u1");
    expect(replyBlocks(ex)).toHaveLength(1);
    expect(replyBlocks(ex)[0]!.item.id).toBe("a2");
    expect(replyBlocks(ex)[0]!.thinkingFolded).toBe(true);
    expect(replyBlocks(ex)[0]!.isLastReply).toBe(true);
    const work = firstWork(ex);
    expect(work).not.toBeNull();
    expect(work!.toolCount).toBe(2);
    expect(work!.hasThinking).toBe(true);
    expect(work!.elapsedMs).toBe(6_000);
    expect(work!.entries).toHaveLength(2);
    const [turn1, turn2] = work!.entries;
    expect(turn1).toMatchObject({
      kind: "turn",
      key: "a1",
      headline: "Inspecting files",
      headlineCoversSteps: false,
      stepCount: 2,
      isThinkingOnly: false,
      durationMs: 900,
      isActive: false,
    });
    if (turn1?.kind === "turn") {
      expect(turn1.toolRows.map((r) => r.item.id)).toEqual(["t1", "t2"]);
      expect(turn1.containedIds.has("a1")).toBe(true);
      expect(turn1.containedIds.has("t1")).toBe(true);
      expect(turn1.containedIds.has("t2")).toBe(true);
    }
    expect(turn2).toMatchObject({
      kind: "turn",
      key: "a2:thinking",
      headline: "Thought",
      headlineCoversSteps: false,
      stepCount: 0,
      isThinkingOnly: true,
      isActive: false,
    });
    expect(work!.containedIds.has("a2")).toBe(true);
    expect(work!.containedIds.has("t1")).toBe(true);
    expect(ex.receipt.model).toBe("claude-opus");
    expect(ex.receipt.durationMs).toBe(2_100);
    expect(ex.receipt.usage).toEqual({
      input: 300,
      output: 70,
      cacheRead: 40,
      cacheWrite: 5,
      total: 415,
      cost: 0.05,
    });
  });

  it("omits work completely for direct Q&A replies without tools or thinking (ignoring bare markers)", () => {
    const items: RenderItem[] = [
      user("u1", "What is 2 + 2?", 1_000),
      { kind: "marker", id: "m1", label: "agent started" },
      assistant("a1", "4", { timestamp: 1_500 }),
      { kind: "marker", id: "m2", label: "agent finished" },
    ];

    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(firstWork(ex!)).toBeNull();
    expect(replyBlocks(ex!)[0]?.item.id).toBe("a1");
  });

  it("folds errored tools into work while keeping ask, render_html artifacts, out:// replies, warnings, and bash replies visible on surface", () => {
    const u1 = user("u1", "Run checks");
    const tErr = tool("t-err", "bash", { command: "test" }, { status: "error", resultText: "failed" });
    const tAsk = tool("t-ask", "ask", { html: "<form/>" }, { status: "done" });
    const tOut = tool("t-out", "write", { path: "out://", content: "Progress update" });
    const tBashReply = tool("t-bash", "bash", { command: "echo hi > out://" }, { replies: ["Bash progress"] });
    const nWarn: RenderItem = { kind: "notice", id: "n-warn", text: "Approaching cap", level: "warn" };
    const nInfo: RenderItem = { kind: "notice", id: "n-info", text: "12 MCP tools", level: "info" };
    const aFinal = assistant("a-final", "All done.");
    const tArtifact = tool("t-art", HTML_ARTIFACT_TOOL_NAME, { title: "Chart", html: "<div/>" });

    const items: RenderItem[] = [u1, tErr, tAsk, tOut, tBashReply, nWarn, nInfo, aFinal, tArtifact];
    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(pinnedRows(ex!).map((r) => r.item.id)).toEqual(["t-ask", "t-out", "n-warn", "t-art"]);
    expect(surfaceReplies(ex!)).toEqual([{ itemId: "t-bash", replies: ["Bash progress"] }]);
    expect(replyBlocks(ex!)[0]?.item.id).toBe("a-final");
    expect(ex!.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "work:u1",
      "pinned:t-ask",
      "pinned:t-out",
      "work:t-out:work",
      "surfaceReplies:t-bash:replies",
      "pinned:n-warn",
      "work:n-warn:work",
      "reply:a-final",
      "pinned:t-art",
    ]);
    const works = workBlocks(ex!).map((b) => b.work);
    expect(works[0]!.toolCount).toBe(1);
    expect(works[0]!.errorCount).toBe(1);
    expect(works[0]!.entries.map((e) => `${e.kind}:${e.key}`)).toEqual(["turn:t-err"]);
    expect(works[1]!.toolCount).toBe(1);
    expect(works[1]!.errorCount).toBe(0);
    expect(works[1]!.entries.map((e) => `${e.kind}:${e.key}`)).toEqual(["turn:t-bash"]);
    expect(works[2]!.entries.map((e) => `${e.kind}:${e.key}`)).toEqual(["meta:n-info"]);
  });

  it("computes full-history toolCount and elapsedMs even when tail window slices off earlier items", () => {
    const u1 = user("u1", "Big task", 10_000);
    const t1 = tool("t1", "read", { path: "1.ts" }, { timestamp: 12_000 });
    const t2 = tool("t2", "read", { path: "2.ts" }, { timestamp: 14_000 });
    const t3 = tool("t3", "edit", { path: "2.ts" }, { timestamp: 20_000 });
    const a1 = assistant("a1", "Finished.", { timestamp: 70_000 });

    const fullItems: RenderItem[] = [u1, t1, t2, t3, a1];
    // Simulate tail window keeping only [t3, a1].
    const visibleRuns = simpleRuns([t3, a1]);

    const [ex] = buildCleanExchanges({
      items: fullItems,
      runs: visibleRuns,
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(fullItems),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(ex!.userRun).toBeNull();
    expect(firstWork(ex!)!.toolCount).toBe(3);
    expect(firstWork(ex!)!.elapsedMs).toBe(60_000);
  });

  it("collects ToolGroupCard members and nested child tool ids into work.containedIds", () => {
    const u1 = user("u1", "Inspect");
    const r1 = tool("r1", "read", { path: "a.ts" });
    const r2 = tool("r2", "read", { path: "b.ts" });
    const ev = tool("ev", "eval", { code: "tool.read()" });
    const child = tool("child", "read", { path: "c.ts" }, { parentToolCallId: "ev" });
    const a1 = assistant("a1", "Done.");

    const items: RenderItem[] = [u1, r1, r2, ev, child, a1];
    const runs: TranscriptRun[] = [
      { key: "u1", speaker: "user", rows: [{ item: u1, count: 1 }] },
      {
        key: "r1",
        speaker: "tool",
        rows: [
          { item: r1, count: 1, group: [r1, r2] },
          { item: ev, count: 1 },
        ],
      },
      { key: "a1", speaker: "assistant", rows: [{ item: a1, count: 1 }] },
    ];
    const nestedItems = new Map<string, readonly NestedToolNode[]>([
      ["ev", [{ item: child, children: [] }]],
    ]);

    const [ex] = buildCleanExchanges({
      items,
      runs,
      nestedItems,
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    // Nested child does not inflate top-level step count, but IS tracked in containedIds for find/reveal.
    const work = firstWork(ex!)!;
    expect(work.toolCount).toBe(3);
    expect(work.containedIds.has("r1")).toBe(true);
    expect(work.containedIds.has("r2")).toBe(true);
    expect(work.containedIds.has("ev")).toBe(true);
    expect(work.containedIds.has("child")).toBe(true);
  });

  it("keeps intermediate prose inside work while active tools follow it", () => {
    const u1 = user("u1", "Check build", 1_000);
    const a1 = assistant("a1", "Let me run the tests.", { timestamp: 1_500 });
    const t1 = tool("t1", "bash", { i: "Running test suite" }, { status: "running", timestamp: 2_000 });
    const items: RenderItem[] = [u1, a1, t1];

    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: true,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a1"]),
    });

    expect(ex!.isWorking).toBe(true);
    expect(replyBlocks(ex!)).toEqual([]);
    const work = firstWork(ex!)!;
    expect(work.liveStatus).toBe("Running test suite");
    expect(work.entries).toHaveLength(1);
    expect(work.entries[0]).toMatchObject({
      kind: "turn",
      key: "a1",
      headline: "Let me run the tests.",
      stepCount: 1,
      isActive: true,
    });
  });

  it("groups orphan leading tools after a tail-window cut into one turn keyed by the first tool", () => {
    const u1 = user("u1", "Big task", 1_000);
    const a1 = assistant("a1", "Reading files", { timestamp: 1_500 });
    const t1 = tool("t1", "read", { path: "a.ts" }, { wallTimeMs: 120 });
    const t2 = tool("t2", "bash", { command: "npm test" }, { wallTimeMs: 450 });
    const a2 = assistant("a2", "All green.", { timestamp: 5_000 });

    const fullItems: RenderItem[] = [u1, a1, t1, t2, a2];
    // Tail window drops u1 and a1, leaving leading orphan tools [t1, t2] before a2.
    const [ex] = buildCleanExchanges({
      items: fullItems,
      runs: simpleRuns([t1, t2, a2]),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(fullItems),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    const work = firstWork(ex!)!;
    expect(work.entries).toHaveLength(1);
    const [turn] = work.entries;
    expect(turn).toMatchObject({
      kind: "turn",
      key: "t1",
      headline: "read a.ts",
      stepCount: 2,
      durationMs: 450,
      isThinkingOnly: false,
    });
    if (turn?.kind === "turn") {
      expect(turn.assistant).toBeUndefined();
      expect(turn.toolRows.map((r) => r.item.id)).toEqual(["t1", "t2"]);
    }
  });

  it("preserves assistant->tool pairing across meta rows and keeps errored tools in chronological turn order", () => {
    const u1 = user("u1", "Do work");
    const a1 = assistant("a1", "Step one");
    const mBetween: RenderItem = { kind: "marker", id: "m-mid", label: "session renamed" };
    const t1 = tool("t1", "read", { path: "a.ts" });
    const tErr = tool("t-err", "bash", { command: "false" }, { status: "error" });
    const t2 = tool("t2", "edit", { path: "a.ts" });
    const nAfter: RenderItem = { kind: "notice", id: "n-after", text: "Tools updated", level: "info" };
    const t3 = tool("t3", "bash", { command: "npm test" });
    const aFinal = assistant("a-final", "Done.");

    const items: RenderItem[] = [u1, a1, mBetween, t1, tErr, t2, nAfter, t3, aFinal];
    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(pinnedRows(ex!)).toEqual([]);
    const work = firstWork(ex!)!;
    expect(work.errorCount).toBe(1);
    expect(work.entries.map((e) => `${e.kind}:${e.key}`)).toEqual([
      "meta:m-mid",
      "turn:a1",
      "meta:n-after",
      "turn:t3",
    ]);
    const turn1 = work.entries[1];
    expect(turn1?.kind).toBe("turn");
    if (turn1?.kind === "turn") {
      expect(turn1.toolRows.map((r) => r.item.id)).toEqual(["t1", "t-err", "t2"]);
      expect(turn1.stepCount).toBe(3);
      expect(turn1.errorCount).toBe(1);
    }
  });

  it("derives turn headlines by priority (prose > thinking heading > tool/group > fallback) and combines duration", () => {
    const u1 = user("u1", "Analyze");
    const aProse = assistant("a-prose", "## **Inspecting `src/app.ts`**\nMore detail", {
      narration: "",
      durationMs: 1_000,
    });
    const tProse = tool("t-prose", "read", { path: "src/app.ts" }, { wallTimeMs: 300 });

    const aNarration = assistant("a-narr", "fallback text", {
      narration: "- Checking **build** and **lint**",
      durationMs: 500,
    });
    const tNarr = tool("t-narr", "bash", { command: "npm run lint" }, { wallTimeMs: 700 });

    const aGroup = assistant("a-group", "", { durationMs: 400 });
    const r1 = tool("r1", "read", { path: "a.ts" }, { wallTimeMs: 100 });
    const r2 = tool("r2", "read", { path: "b.ts" }, { wallTimeMs: 250 });

    const aMixed = assistant("a-mixed", "");
    const r3 = tool("r3", "read", { path: "c.ts" });
    const r4 = tool("r4", "read", { path: "d.ts" });
    const tExtra = tool("t-extra", "edit", { path: "d.ts" });

    const aToolIntent = assistant("a-intent", "");
    const tIntent = tool("t-intent", "bash", { i: "Running unit tests" }, { toolIntentLabel: "Running tests" });

    const aThinkHeading = assistant("a-think-h", "", {
      thinking: "\n### Planning the migration\nDetailed reasoning here.",
    });
    const aThinkBold = assistant("a-think-b", "", {
      thinking: "**Checking invariants**\nBody text.",
    });
    const aThinkPlain = assistant("a-think-p", "", {
      thinking: "Private raw reasoning line that must not leak into level 1.",
    });
    const aFinal = assistant("a-final", "Complete.");

    const items: RenderItem[] = [
      u1,
      aProse,
      tProse,
      aNarration,
      tNarr,
      aGroup,
      r1,
      r2,
      aMixed,
      r3,
      r4,
      tExtra,
      aToolIntent,
      tIntent,
      aThinkHeading,
      aThinkBold,
      aThinkPlain,
      aFinal,
    ];
    const runs: TranscriptRun[] = [
      { key: "u1", speaker: "user", rows: [{ item: u1, count: 1 }] },
      { key: "a-prose", speaker: "assistant", rows: [{ item: aProse, count: 1 }] },
      { key: "t-prose", speaker: "tool", rows: [{ item: tProse, count: 1 }] },
      { key: "a-narr", speaker: "assistant", rows: [{ item: aNarration, count: 1 }] },
      { key: "t-narr", speaker: "tool", rows: [{ item: tNarr, count: 1 }] },
      { key: "a-group", speaker: "assistant", rows: [{ item: aGroup, count: 1 }] },
      { key: "r1", speaker: "tool", rows: [{ item: r1, count: 1, group: [r1, r2] }] },
      { key: "a-mixed", speaker: "assistant", rows: [{ item: aMixed, count: 1 }] },
      {
        key: "r3",
        speaker: "tool",
        rows: [
          { item: r3, count: 1, group: [r3, r4] },
          { item: tExtra, count: 1 },
        ],
      },
      { key: "a-intent", speaker: "assistant", rows: [{ item: aToolIntent, count: 1 }] },
      { key: "t-intent", speaker: "tool", rows: [{ item: tIntent, count: 1 }] },
      { key: "a-think-h", speaker: "assistant", rows: [{ item: aThinkHeading, count: 1 }] },
      { key: "a-think-b", speaker: "assistant", rows: [{ item: aThinkBold, count: 1 }] },
      { key: "a-think-p", speaker: "assistant", rows: [{ item: aThinkPlain, count: 1 }] },
      { key: "a-final", speaker: "assistant", rows: [{ item: aFinal, count: 1 }] },
    ];

    const [ex] = buildCleanExchanges({
      items,
      runs,
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: true,
      toolCardFollows: new Set(),
    });

    const turns = firstWork(ex!)!.entries.filter((e) => e.kind === "turn");
    expect(
      turns.map((t) => ({
        key: t.key,
        headline: t.headline,
        headlineCoversSteps: t.headlineCoversSteps,
        stepCount: t.stepCount,
        durationMs: t.durationMs,
        isThinkingOnly: t.isThinkingOnly,
      })),
    ).toEqual([
      {
        key: "a-prose",
        headline: "Inspecting src/app.ts",
        headlineCoversSteps: false,
        stepCount: 1,
        durationMs: 1_300,
        isThinkingOnly: false,
      },
      {
        key: "a-narr",
        headline: "Checking **build** and **lint**",
        headlineCoversSteps: false,
        stepCount: 1,
        durationMs: 1_200,
        isThinkingOnly: false,
      },
      {
        key: "a-group",
        headline: "2 files read",
        headlineCoversSteps: true,
        stepCount: 2,
        durationMs: 650,
        isThinkingOnly: false,
      },
      {
        key: "a-mixed",
        headline: "2 files read",
        headlineCoversSteps: false,
        stepCount: 3,
        durationMs: undefined,
        isThinkingOnly: false,
      },
      {
        key: "a-intent",
        headline: "Running tests",
        headlineCoversSteps: false,
        stepCount: 1,
        durationMs: undefined,
        isThinkingOnly: false,
      },
      {
        key: "a-think-h",
        headline: "Planning the migration",
        headlineCoversSteps: false,
        stepCount: 0,
        durationMs: undefined,
        isThinkingOnly: true,
      },
      {
        key: "a-think-b",
        headline: "Checking invariants",
        headlineCoversSteps: false,
        stepCount: 0,
        durationMs: undefined,
        isThinkingOnly: true,
      },
      {
        key: "a-think-p",
        headline: "Thought",
        headlineCoversSteps: false,
        stepCount: 0,
        durationMs: undefined,
        isThinkingOnly: true,
      },
    ]);
  });

  it("computes full-history errorCount across tail-window slicing without double-counting nested child errors", () => {
    const u1 = user("u1", "Run checks", 10_000);
    const t1 = tool("t1", "bash", { command: "test 1" }, { status: "error", timestamp: 11_000 });
    const ev = tool("ev", "eval", { code: "tool.bash()" }, { status: "error", timestamp: 13_000 });
    const child = tool(
      "child",
      "bash",
      { command: "false" },
      { status: "error", parentToolCallId: "ev", timestamp: 13_500 },
    );
    const t3 = tool("t3", "read", { path: "a.ts" }, { status: "done", timestamp: 15_000 });
    const tPinnedErr = tool("t-ask-err", "ask", { html: "<form/>" }, { status: "error", timestamp: 16_000 });
    const a1 = assistant("a1", "Done.", { timestamp: 20_000 });

    const fullItems: RenderItem[] = [u1, t1, ev, child, t3, tPinnedErr, a1];
    // Tail window drops u1 and t1, leaving [ev, t3, tPinnedErr, a1].
    const visibleRuns = simpleRuns([ev, t3, tPinnedErr, a1]);
    const nestedItems = new Map<string, readonly NestedToolNode[]>([
      ["ev", [{ item: child, children: [] }]],
    ]);

    const [ex] = buildCleanExchanges({
      items: fullItems,
      runs: visibleRuns,
      nestedItems,
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(fullItems),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    // Top-level non-pinned tools are t1 (error), ev (error), t3 (done); child is nested and tPinnedErr is pinned.
    expect(pinnedRows(ex!).map((r) => r.item.id)).toEqual(["t-ask-err"]);
    const work = firstWork(ex!)!;
    expect(work.toolCount).toBe(3);
    expect(work.errorCount).toBe(2);
    expect(work.containedIds.has("child")).toBe(true);
    const turn = work.entries[0];
    expect(turn?.kind).toBe("turn");
    if (turn?.kind === "turn") {
      expect(turn.stepCount).toBe(2);
      expect(turn.errorCount).toBe(1);
    }
  });

  it("keeps mid-turn prose inside work when followed by an errored tool during an active turn", () => {
    const u1 = user("u1", "Fix build", 1_000);
    const a1 = assistant("a1", "Running the test suite now.", { timestamp: 1_500 });
    const tErr = tool("t-err", "bash", { command: "npm test" }, { status: "error", timestamp: 2_000 });
    const items: RenderItem[] = [u1, a1, tErr];

    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: true,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a1"]),
    });

    expect(ex!.isWorking).toBe(true);
    expect(replyBlocks(ex!)).toEqual([]);
    expect(pinnedRows(ex!)).toEqual([]);
    const work = firstWork(ex!)!;
    expect(work.toolCount).toBe(1);
    expect(work.errorCount).toBe(1);
    expect(work.entries).toHaveLength(1);
    expect(work.entries[0]).toMatchObject({
      kind: "turn",
      key: "a1",
      headline: "Running the test suite now.",
      stepCount: 1,
      errorCount: 1,
    });
  });

  it("hoists out:// replies from a failed bash call while folding the tool card into work", () => {
    const u1 = user("u1", "Run script");
    const tBashErr = tool(
      "t-bash-err",
      "bash",
      { command: "echo progress > out:// && exit 1" },
      { status: "error", resultText: "exit 1", replies: ["Partial progress"] },
    );
    const aFinal = assistant("a-final", "Recovered.");
    const items: RenderItem[] = [u1, tBashErr, aFinal];

    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(pinnedRows(ex!)).toEqual([]);
    expect(surfaceReplies(ex!)).toEqual([{ itemId: "t-bash-err", replies: ["Partial progress"] }]);
    const work = firstWork(ex!)!;
    expect(work.toolCount).toBe(1);
    expect(work.errorCount).toBe(1);
    expect(work.entries.map((e) => `${e.kind}:${e.key}`)).toEqual(["turn:t-bash-err"]);
  });

  it("preserves explicit thinking headings ahead of tool and ToolGroup summaries without leaking raw thinking", () => {
    const u1 = user("u1", "Compare options");

    const aHeadingGroup = assistant("a-h-group", "", {
      thinking: "**Evaluating Component Options**\nChecking files.",
      durationMs: 1_000,
    });
    const g1 = tool("g1", "read", { path: "a.ts" }, { wallTimeMs: 200 });
    const g2 = tool("g2", "read", { path: "b.ts" }, { wallTimeMs: 300 });

    const aHeadingIntent = assistant("a-h-intent", "", {
      thinking: "### Checking swarm conventions\nBody.",
    });
    const tIntent = tool(
      "t-intent",
      "read",
      { path: "swarm.ts" },
      { toolIntentLabel: "Reading issue #1492" },
    );

    const aUnheadedGroup = assistant("a-unheaded", "", {
      thinking: "Need to inspect two files first.",
    });
    const uRead1 = tool("u-r1", "read", { path: "c.ts" });
    const uRead2 = tool("u-r2", "read", { path: "d.ts" });

    const aProseWins = assistant("a-prose-wins", "Checking the build.", {
      thinking: "**Internal Plan**\nDetails.",
    });
    const tBuild = tool("t-build", "bash", { command: "npm run build" });

    const aFinal = assistant("a-final", "Done.");

    const items: RenderItem[] = [
      u1,
      aHeadingGroup,
      g1,
      g2,
      aHeadingIntent,
      tIntent,
      aUnheadedGroup,
      uRead1,
      uRead2,
      aProseWins,
      tBuild,
      aFinal,
    ];
    const runs: TranscriptRun[] = [
      { key: "u1", speaker: "user", rows: [{ item: u1, count: 1 }] },
      { key: "a-h-group", speaker: "assistant", rows: [{ item: aHeadingGroup, count: 1 }] },
      { key: "g1", speaker: "tool", rows: [{ item: g1, count: 1, group: [g1, g2] }] },
      { key: "a-h-intent", speaker: "assistant", rows: [{ item: aHeadingIntent, count: 1 }] },
      { key: "t-intent", speaker: "tool", rows: [{ item: tIntent, count: 1 }] },
      { key: "a-unheaded", speaker: "assistant", rows: [{ item: aUnheadedGroup, count: 1 }] },
      { key: "u-r1", speaker: "tool", rows: [{ item: uRead1, count: 1, group: [uRead1, uRead2] }] },
      { key: "a-prose-wins", speaker: "assistant", rows: [{ item: aProseWins, count: 1 }] },
      { key: "t-build", speaker: "tool", rows: [{ item: tBuild, count: 1 }] },
      { key: "a-final", speaker: "assistant", rows: [{ item: aFinal, count: 1 }] },
    ];

    const [ex] = buildCleanExchanges({
      items,
      runs,
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: true,
      toolCardFollows: new Set(),
    });

    const turns = firstWork(ex!)!.entries.filter((e) => e.kind === "turn");
    expect(
      turns.map((t) => ({
        key: t.key,
        headline: t.headline,
        headlineCoversSteps: t.headlineCoversSteps,
        stepCount: t.stepCount,
        isThinkingOnly: t.isThinkingOnly,
      })),
    ).toEqual([
      {
        key: "a-h-group",
        headline: "Evaluating Component Options",
        headlineCoversSteps: false,
        stepCount: 2,
        isThinkingOnly: false,
      },
      {
        key: "a-h-intent",
        headline: "Checking swarm conventions",
        headlineCoversSteps: false,
        stepCount: 1,
        isThinkingOnly: false,
      },
      {
        key: "a-unheaded",
        headline: "2 files read",
        headlineCoversSteps: true,
        stepCount: 2,
        isThinkingOnly: false,
      },
      {
        key: "a-prose-wins",
        headline: "Checking the build.",
        headlineCoversSteps: false,
        stepCount: 1,
        isThinkingOnly: false,
      },
    ]);
  });

  it("handles orphan tools and narrationEnabled: false when resolving thinking headings", () => {
    const o1 = tool("o1", "read", { path: "x.ts" });
    const o2 = tool("o2", "read", { path: "y.ts" });
    const aNarrOff = assistant("a-narr-off", "", {
      thinking: "",
      narration: "**Reviewing Diffs**\nInspecting changes.",
    });
    const t1 = tool("t1", "read", { path: "z.ts" });
    const aFinal = assistant("a-final", "Done.");

    const items: RenderItem[] = [o1, o2, aNarrOff, t1, aFinal];
    const runs: TranscriptRun[] = [
      { key: "o1", speaker: "tool", rows: [{ item: o1, count: 1, group: [o1, o2] }] },
      { key: "a-narr-off", speaker: "assistant", rows: [{ item: aNarrOff, count: 1 }] },
      { key: "t1", speaker: "tool", rows: [{ item: t1, count: 1 }] },
      { key: "a-final", speaker: "assistant", rows: [{ item: aFinal, count: 1 }] },
    ];

    const [ex] = buildCleanExchanges({
      items,
      runs,
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    const turns = firstWork(ex!)!.entries.filter((e) => e.kind === "turn");
    expect(
      turns.map((t) => ({
        key: t.key,
        headline: t.headline,
        headlineCoversSteps: t.headlineCoversSteps,
        stepCount: t.stepCount,
      })),
    ).toEqual([
      {
        key: "o1",
        headline: "2 files read",
        headlineCoversSteps: true,
        stepCount: 2,
      },
      {
        key: "a-narr-off",
        headline: "Reviewing Diffs",
        headlineCoversSteps: false,
        stepCount: 1,
      },
    ]);
  });

  it("treats an interrupted reply as non-answering, avoids promoting earlier prose, and marks work interrupted (issue #1512)", () => {
    const u1 = user("u1", "Refactor module", 1_000);
    const a1 = assistant("a1", "Let me inspect the files first.", { timestamp: 1_500 });
    const t1 = tool("t1", "read", { path: "src/mod.ts" }, { timestamp: 2_000 });
    const a2 = assistant("a2", "Here is what I started writing...", {
      timestamp: 3_000,
      stopReason: "aborted",
      interrupted: true,
      userInterrupted: true,
    });

    const items: RenderItem[] = [u1, a1, t1, a2];
    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a1"]),
    });

    expect(replyBlocks(ex!)).toEqual([]);
    const work = firstWork(ex!);
    expect(work).not.toBeNull();
    expect(work!.interrupted).toBe(true);
    expect(work!.entries.map((e) => e.key)).toEqual(["a1", "a2"]);
  });

  it("does not promote earlier prose when the trailing interrupted reply has no prose", () => {
    const u1 = user("u1", "Check tests", 1_000);
    const a1 = assistant("a1", "Running tests now.", { timestamp: 1_500 });
    const t1 = tool("t1", "bash", { command: "npm test" }, { timestamp: 2_000 });
    const a2 = assistant("a2", "", {
      thinking: "Analyzing test failure...",
      timestamp: 3_000,
      stopReason: "aborted",
      interrupted: true,
      abortReason: "Provider stream timed out",
    });

    const items: RenderItem[] = [u1, a1, t1, a2];
    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a1"]),
    });

    expect(replyBlocks(ex!)).toEqual([]);
    const work = firstWork(ex!)!;
    expect(work.interrupted).toBe(true);
    expect(work.entries.map((e) => e.key)).toEqual(["a1", "a2"]);
  });

  it("creates interrupted work for a standalone partial or bare aborted reply and keeps work interrupted across trailing cancelled tools/markers", () => {
    const u1 = user("u1", "Explain", 1_000);
    const aPartial = assistant("a-partial", "Starting explanation...", {
      stopReason: "aborted",
      interrupted: true,
      userInterrupted: true,
    });
    const [exPartial] = buildCleanExchanges({
      items: [u1, aPartial],
      runs: simpleRuns([u1, aPartial]),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor([u1, aPartial]),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });
    expect(replyBlocks(exPartial!)).toEqual([]);
    expect(firstWork(exPartial!)!.interrupted).toBe(true);

    const aBare = assistant("a-bare", "", {
      stopReason: "aborted",
      interrupted: true,
      abortReason: "Provider timeout",
    });
    const [exBare] = buildCleanExchanges({
      items: [u1, aBare],
      runs: simpleRuns([u1, aBare]),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor([u1, aBare]),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });
    expect(replyBlocks(exBare!)).toEqual([]);
    expect(firstWork(exBare!)!.interrupted).toBe(true);
    expect(firstWork(exBare!)!.entries[0]).toMatchObject({ kind: "turn", headline: "Provider timeout" });

    const tCancelled = tool("t-cancel", "bash", { command: "sleep 10" }, { status: "cancelled" });
    const mEnd: RenderItem = { kind: "marker", id: "m-end", label: "agent finished" };
    const toolItems: RenderItem[] = [u1, aPartial, tCancelled, mEnd];
    const [exWithTool] = buildCleanExchanges({
      items: toolItems,
      runs: simpleRuns(toolItems),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(toolItems),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(["a-partial"]),
    });
    expect(replyBlocks(exWithTool!)).toEqual([]);
    expect(firstWork(exWithTool!)!.interrupted).toBe(true);
  });

  it("promotes a silent abort (normalized stop, not interrupted) to finalReply and closes work normally", () => {
    const u1 = user("u1", "Draft plan", 1_000);
    const t1 = tool("t1", "read", { path: "README.md" }, { timestamp: 2_000 });
    const aSilent = assistant("a-silent", "Ready to enter plan mode.", {
      timestamp: 3_000,
      stopReason: "stop",
    });

    const items: RenderItem[] = [u1, t1, aSilent];
    const [ex] = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    expect(replyBlocks(ex!)[0]?.item.id).toBe("a-silent");
    expect(firstWork(ex!)!.interrupted).toBeUndefined();
  });
});

describe("thinking duration rollup (issue #1513)", () => {
  const build = (items: RenderItem[]): CleanExchange =>
    buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
    })[0]!;

  it("carries the summed thinkingMs on work when any assistant item measured one", () => {
    const items: RenderItem[] = [
      user("u1", "go", 1_000),
      assistant("a1", "", { thinking: "hmm", timestamp: 3_000, thinkingMs: 4_200 }),
      assistant("a2", "done", { timestamp: 9_000 }),
    ];
    const ex = build(items);
    const work = firstWork(ex);
    expect(work).not.toBeNull();
    expect(work!.thinkingMs).toBe(4_200);
    // Wall-clock elapsed keeps its own value; the label side chooses thinkingMs.
    expect(work!.elapsedMs).toBe(8_000);
  });

  it("leaves thinkingMs absent for pre-19.4.1 items", () => {
    const items: RenderItem[] = [
      user("u1", "go", 1_000),
      assistant("a1", "", { thinking: "hmm", timestamp: 3_000 }),
    ];
    const ex = build(items);
    const work = firstWork(ex);
    expect(work).not.toBeNull();
    expect(work!).not.toHaveProperty("thinkingMs");
  });
});

describe("OpenUI tool pinning in Clean mode (issue #1584)", () => {
  const build = (items: RenderItem[]): CleanExchange =>
    buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
    })[0]!;

  it("pins omp-ui_render_ui when running or done, and folds it into work when error", () => {
    const runningEx = build([
      user("u1", "show", 1_000),
      tool("t-run", "omp-ui_render_ui", { ui: "root = Card([])" }, { status: "running" }),
    ]);
    expect(pinnedRows(runningEx).some((r) => r.item.id === "t-run")).toBe(true);

    const doneEx = build([
      user("u2", "show", 1_000),
      tool("t-done", "omp-ui_render_ui", { ui: "root = Card([])" }, { status: "done" }),
      assistant("a2", "Here it is.", { timestamp: 2_000 }),
    ]);
    expect(pinnedRows(doneEx).some((r) => r.item.id === "t-done")).toBe(true);

    const errEx = build([
      user("u3", "show", 1_000),
      tool("t-err", "omp-ui_render_ui", {}, { status: "error", resultText: "bad syntax" }),
      assistant("a3", "Fixed it.", { timestamp: 2_000 }),
    ]);
    expect(pinnedRows(errEx).some((r) => r.item.id === "t-err")).toBe(false);
    expect(firstWork(errEx)).not.toBeNull();
  });
});

describe("CleanExchangeReceipt request telemetry aggregation (issue #1625)", () => {
  const build = (items: RenderItem[]): CleanExchange =>
    buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
    })[0]!;

  it("aggregates providerRetries, longestSilenceMs, requestId, and slow intermediate ttftMs across turns", () => {
    const ex = build([
      user("u1", "go", 1_000),
      assistant("a1", "", {
        timestamp: 2_000,
        requestId: "req_1",
        ttftMs: 70_000,
        longestSilenceMs: 65_000,
        providerRetries: [{ at: 1500, attempt: 1, status: 529, delayMs: 2000 }],
      }),
      tool("t1", "read", { path: "a.ts" }, { status: "done" }),
      assistant("a2", "All set.", {
        timestamp: 3_000,
        requestId: "req_2",
        ttftMs: 1_200,
        longestSilenceMs: 80_000,
        providerRetries: [{ at: 2500, attempt: 1, status: 503, delayMs: 4000 }],
      }),
    ]);
    expect(ex.receipt.requestId).toBe("req_2");
    expect(ex.receipt.ttftMs).toBe(70_000);
    expect(ex.receipt.longestSilenceMs).toBe(80_000);
    expect(ex.receipt.providerRetries).toHaveLength(2);
    expect(ex.receipt.providerRetries?.map((r) => r.status)).toEqual([529, 503]);
  });
});

describe("buildCleanExchanges council wave pinning", () => {
  it("pins council host rows, omits merged trial rows, and excludes councilLaunch/trial from work toolCount", () => {
    const launch = {
      kind: "councilLaunch" as const,
      id: "launch-1",
      meta: {
        version: COUNCIL_LAUNCH_META_VERSION as 1,
        launchId: "c-1",
        mode: "review" as const,
        target: "local changes",
        round: 1,
        members: [{ name: "opus", model: "anthropic/claude-opus-4-6" }],
        trial: { name: "qwen", model: "litellm/Qwen3" },
      },
    };
    const voting = tool(
      "t-vote",
      "task",
      {
        context: "omp-ui council review.",
        tasks: [{ name: "council-opus", agent: COUNCIL_AGENT, model: "anthropic/claude-opus-4-6", task: "review" }],
      },
      { timestamp: 2_000 },
    );
    const trial = tool(
      "t-trial",
      "task",
      {
        context: "omp-ui council review.",
        tasks: [{ name: "council-qwen", agent: COUNCIL_AGENT, model: "litellm/Qwen3", task: "review" }],
      },
      { timestamp: 2_100 },
    );
    const items: RenderItem[] = [
      user("u1", "/council review", 1_000),
      launch,
      tool("t-trigger", "omp-ui_council", { review: true }, { timestamp: 1_500 }),
      voting,
      trial,
      assistant("a1", "Council synthesis.", { timestamp: 4_000 }),
    ];
    const councilWaves = buildCouncilWaves(items);
    const visibleRuns = simpleRuns(
      items.filter((i) => i.kind !== "councilLaunch" && !councilWaves.mergedTrialIds.has(i.id)),
    );
    const exchanges = buildCleanExchanges({
      items,
      runs: visibleRuns,
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
      councilWaves,
    });
    expect(exchanges).toHaveLength(1);
    const ex = exchanges[0]!;
    expect(pinnedRows(ex).map((r) => r.item.id)).toEqual(["t-vote"]);
    // Only the prep omp-ui_council trigger counts as folded work; voting + trial + launch do not.
    expect(firstWork(ex)?.toolCount).toBe(1);
    expect(replyBlocks(ex)[0]?.item.id).toBe("a1");
  });

  it("pins btwInject rows so they are never folded into ExchangeWorkDisclosure (#1828)", () => {
    const items: RenderItem[] = [
      user("u1", "Build feature", 1_000),
      tool("t1", "read", { path: "a.ts" }, { timestamp: 1_500 }),
      { kind: "btwInject", id: "bi-1", fingerprint: "1|focus", text: "Focus on tests", timestamp: 1_800 },
      assistant("a1", "Done.", { timestamp: 2_000 }),
    ];
    const exchanges = buildCleanExchanges({
      items,
      runs: simpleRuns(items),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive: false,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
    });
    expect(pinnedRows(exchanges[0]!).map((r) => r.item.id)).toEqual(["bi-1"]);
  });
});

describe("completed assistant replies preserved across continuations (issue #1874)", () => {
  const build = (items: RenderItem[], turnActive = false, visibleItems: RenderItem[] = items): CleanExchange =>
    buildCleanExchanges({
      items,
      runs: simpleRuns(visibleItems),
      nestedItems: new Map(),
      exchangeChanges: summarizeExchanges(items),
      exchangeAnchors: anchorsFor(items),
      turnActive,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set<string>(),
    })[0]!;

  it("keeps a completed answer visible when plan mode continues into a running ask call", () => {
    const u1 = user("u1", "What configs do we have for Qwen4?", 1_000);
    const aTc1 = assistant("a-tc1", "", { thinking: "List files", stopReason: "toolUse", timestamp: 2_000 });
    const t1 = tool("t1", "bash", { command: "ls models/" }, { timestamp: 3_000 });
    const t2 = tool("t2", "bash", { command: "cat models/qwen4.yml" }, { timestamp: 4_000 });
    const aAnswer = assistant("a-answer", "Three Qwen4 configs exist.", {
      thinking: "Summarize the 3 configs.",
      stopReason: "stop",
      timestamp: 10_000,
    });
    const aTc2 = assistant("a-tc2", "", {
      thinking: "Plan mode requires ask or propose.",
      stopReason: "toolUse",
      timestamp: 15_000,
    });
    const tAsk = tool("t-ask", "ask", { html: "<form/>" }, { status: "running", timestamp: 15_500 });

    const ex = build([u1, aTc1, t1, t2, aAnswer, aTc2, tAsk], true);
    expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "work:u1",
      "reply:a-answer",
      "work:a-answer:work",
      "pinned:t-ask",
    ]);

    const works = workBlocks(ex);
    expect(works).toHaveLength(2);
    expect(works[0]!.isWorking).toBe(false);
    expect(works[0]!.work.toolCount).toBe(2);
    expect(works[0]!.work.elapsedMs).toBe(9_000);
    expect(works[0]!.work.entries.map((e) => e.key)).toEqual(["a-tc1", "a-answer:thinking"]);

    expect(works[1]!.isWorking).toBe(false);
    expect(works[1]!.work.toolCount).toBe(0);
    expect(works[1]!.work.hasThinking).toBe(true);

    expect(replyBlocks(ex)).toHaveLength(1);
    expect(replyBlocks(ex)[0]!.item.id).toBe("a-answer");
    expect(replyBlocks(ex)[0]!.thinkingFolded).toBe(true);
    expect(replyBlocks(ex)[0]!.isLastReply).toBe(true);
  });

  it("keeps multiple completed replies and chronological per-phase work disclosures across wakes", () => {
    const u1 = user("u1", "Open PR and watch CI", 1_000);
    const t1 = tool("t1", "bash", { command: "gh pr create" }, { timestamp: 3_000 });
    const a1 = assistant("a1", "Opened PR #100; watching CI.", {
      stopReason: "stop",
      timestamp: 5_000,
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, total: 120, cost: 0.01 },
    });
    const wake: RenderItem = {
      kind: "asyncNotify",
      id: "wake-1",
      fingerprint: "pr-wait|REVIEW",
      reports: [
        {
          id: "pr-wait",
          type: "bash",
          pattern: "REVIEW",
          lines: ["Review arrived"],
          omitted: 0,
          running: false,
          stopped: false,
        },
      ],
    };
    const t2 = tool("t2", "edit", { path: "src/fix.ts" }, { timestamp: 20_000 });
    const a2 = assistant("a2", "Fixed review feedback.", {
      stopReason: "stop",
      timestamp: 25_000,
      usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0, total: 230, cost: 0.02 },
    });

    const ex = build([u1, t1, a1, wake, t2, a2], false);
    expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "work:u1",
      "reply:a1",
      "pinned:wake-1",
      "work:wake-1:work",
      "reply:a2",
    ]);
    const replies = replyBlocks(ex);
    expect(replies.map((r) => [r.item.id, r.isLastReply])).toEqual([
      ["a1", false],
      ["a2", true],
    ]);
    const works = workBlocks(ex);
    expect(works.map((w) => w.work.toolCount)).toEqual([1, 1]);
    expect(ex.receipt.usage?.total).toBe(350);
  });

  it("still collapses tool-calling commentary prose into work disclosures", () => {
    const u1 = user("u1", "Fix tests", 1_000);
    const aComment = assistant("a-comment", "Let me inspect the failing test.", {
      stopReason: "toolUse",
      timestamp: 2_000,
    });
    const t1 = tool("t1", "read", { path: "a.test.ts" }, { timestamp: 3_000 });
    const aFinal = assistant("a-final", "All tests pass.", { stopReason: "stop", timestamp: 5_000 });

    const ex = build([u1, aComment, t1, aFinal], false);
    expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual(["work:u1", "reply:a-final"]);
    expect(firstWork(ex)!.entries.map((e) => e.key)).toEqual(["a-comment"]);
  });

  it("preserves an earlier completed reply when a later phase is interrupted", () => {
    const u1 = user("u1", "List configs", 1_000);
    const t1 = tool("t1", "bash", { command: "ls" }, { timestamp: 2_000 });
    const a1 = assistant("a1", "Three configs exist.", { stopReason: "stop", timestamp: 4_000 });
    const t2 = tool("t2", "bash", { command: "propose plan" }, { status: "cancelled", timestamp: 8_000 });
    const aAbort = assistant("a-abort", "", {
      stopReason: "aborted",
      interrupted: true,
      userInterrupted: true,
      timestamp: 9_000,
    });

    const ex = build([u1, t1, a1, t2, aAbort], false);
    expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "work:u1",
      "reply:a1",
      "work:a1:work",
    ]);
    const works = workBlocks(ex);
    expect(works[0]!.work.interrupted).toBeUndefined();
    expect(works[1]!.work.interrupted).toBe(true);
  });

  it("emits a live trailing work block after a settled reply when the turn is still active", () => {
    const u1 = user("u1", "Check status", 1_000);
    const t1 = tool("t1", "read", { path: "a.ts" }, { timestamp: 2_000 });
    const a1 = assistant("a1", "Initial answer.", { stopReason: "stop", timestamp: 4_000 });

    const ex = build([u1, t1, a1], true);
    expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
      "work:u1",
      "reply:a1",
      "work:a1:work",
    ]);
    const works = workBlocks(ex);
    expect(works[0]!.isWorking).toBe(false);
    expect(works[1]!.isWorking).toBe(true);
    expect(works[1]!.work.liveStatus).toBe("Thinking…");
    expect(works[1]!.work.startedAtMs).toBe(4_000);
  });

  it("keeps per-phase full-history toolCount and elapsedMs accurate under tail-window slicing", () => {
    const u1 = user("u1", "Multi-phase", 1_000);
    const t1 = tool("t1", "read", { path: "1.ts" }, { timestamp: 2_000 });
    const a1 = assistant("a1", "Phase 1 done.", { stopReason: "stop", timestamp: 5_000 });
    const t2 = tool("t2", "read", { path: "2.ts" }, { timestamp: 10_000 });
    const t3 = tool("t3", "edit", { path: "2.ts" }, { timestamp: 14_000 });
    const a2 = assistant("a2", "Phase 2 done.", { stopReason: "stop", timestamp: 20_000 });

    const fullItems: RenderItem[] = [u1, t1, a1, t2, t3, a2];
    // Tail window starts mid-phase-2 at [t3, a2].
    const ex = build(fullItems, false, [t3, a2]);
    const works = workBlocks(ex);
    expect(works).toHaveLength(1);
    // Phase 2 has 2 tools (t2 + t3), NOT 3 (t1 belongs to phase 1), and elapsed from a1 (5_000) to a2 (20_000).
    expect(works[0]!.work.toolCount).toBe(2);
    expect(works[0]!.work.elapsedMs).toBe(15_000);
  });

  it("reconcileCleanExchanges preserves settled multi-block references across subsequent ticks", () => {
    const u1 = user("u1", "First", 1_000);
    const t1 = tool("t1", "read", { path: "a.ts" }, { timestamp: 2_000 });
    const a1 = assistant("a1", "Answer 1", { stopReason: "stop", timestamp: 3_000 });
    const t2 = tool("t2", "read", { path: "b.ts" }, { timestamp: 4_000 });
    const a2 = assistant("a2", "Answer 2", { stopReason: "stop", timestamp: 5_000 });
    const u2 = user("u2", "Second", 6_000);
    const a3Streaming = assistant("a3", "Working...", { streaming: true, timestamp: 7_000 });

    const items1: RenderItem[] = [u1, t1, a1, t2, a2, u2, a3Streaming];
    const prev = buildCleanExchanges({
      items: items1,
      runs: simpleRuns(items1),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items1),
      turnActive: true,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    const a3More = assistant("a3", "Working... more text", { streaming: true, timestamp: 7_500 });
    const items2: RenderItem[] = [u1, t1, a1, t2, a2, u2, a3More];
    const next = buildCleanExchanges({
      items: items2,
      runs: simpleRuns(items2),
      nestedItems: new Map(),
      exchangeChanges: new Map(),
      exchangeAnchors: anchorsFor(items2),
      turnActive: true,
      replyWrites: true,
      narrationEnabled: false,
      toolCardFollows: new Set(),
    });

    const reconciled = reconcileCleanExchanges(prev, next);
    expect(reconciled[0]!.blocks).toBe(prev[0]!.blocks);
    expect(reconciled[0]!.receipt).toBe(prev[0]!.receipt);
  });

  it("keeps truncated leading exchangeKey and pinned block identity stable as tail window slides and on loadOlder", () => {
    const u1 = user("u1", "Build chart", 1_000);
    const t1 = tool("t1", "read", { path: "a.ts" }, { timestamp: 2_000 });
    const t2 = tool("t2", "read", { path: "b.ts" }, { timestamp: 3_000 });
    const t3 = tool("t3", "read", { path: "c.ts" }, { timestamp: 4_000 });
    const ui1 = tool(
      "ui1",
      "omp-ui_render_ui",
      { title: "Chart", ui: 'root = Card([TextContent("ok")])' },
      { timestamp: 5_000 },
    );
    const a1 = assistant("a1", "Rendered chart.", { stopReason: "stop", timestamp: 6_000 });
    const u2 = user("u2", "Follow up", 7_000);
    const a2 = assistant("a2", "Working...", { streaming: true, timestamp: 8_000 });

    const fullItems: RenderItem[] = [u1, t1, t2, t3, ui1, a1, u2, a2];
    const buildWindow = (visible: RenderItem[]) =>
      buildCleanExchanges({
        items: fullItems,
        runs: simpleRuns(visible),
        nestedItems: new Map(),
        exchangeChanges: new Map(),
        exchangeAnchors: anchorsFor(visible),
        turnActive: true,
        replyWrites: true,
        narrationEnabled: false,
        toolCardFollows: new Set(),
      });

    const slice2 = buildWindow(fullItems.slice(2));
    const slice3 = buildWindow(fullItems.slice(3));
    const restored = buildWindow(fullItems);

    expect(slice2[0]!.key).toBe("u1");
    expect(slice3[0]!.key).toBe("u1");
    expect(restored[0]!.key).toBe("u1");

    expect(slice2[0]!.blocks[0]!.kind).toBe("work");
    expect(slice2[0]!.blocks[0]!.key).toBe("u1");
    expect(slice3[0]!.blocks[0]!.key).toBe("u1");
    expect(restored[0]!.blocks[0]!.key).toBe("u1");

    const reconciled = reconcileCleanExchanges(slice2, slice3);
    const prevUi = slice2[0]!.blocks.find((b) => b.kind === "pinned");
    const nextUi = reconciled[0]!.blocks.find((b) => b.kind === "pinned");
    const prevReply = slice2[0]!.blocks.find((b) => b.kind === "reply");
    const nextReply = reconciled[0]!.blocks.find((b) => b.kind === "reply");
    expect(prevUi).toBeDefined();
    expect(nextUi).toBe(prevUi);
    expect(prevReply).toBeDefined();
    expect(nextReply).toBe(prevReply);
  });

  describe("agent-to-agent IRC rows", () => {
    function build(items: RenderItem[], turnActive = false): CleanExchange[] {
      return buildCleanExchanges({
        items,
        runs: simpleRuns(items),
        nestedItems: new Map(),
        exchangeChanges: new Map(),
        exchangeAnchors: anchorsFor(items),
        turnActive,
        replyWrites: true,
        narrationEnabled: false,
        toolCardFollows: new Set(),
      });
    }

    it("groups a run of IRC rows into one irc block, never pinned or work", () => {
      const items: RenderItem[] = [
        user("u1", "Coordinate", 1_000),
        tool("t1", "read", { path: "a.ts" }, { timestamp: 2_000 }),
        irc("i1", "Channels", "channels done"),
        irc("i2", "Composer", "composer done"),
        irc("i3", "Pane", "pane done"),
        tool("t2", "read", { path: "b.ts" }, { timestamp: 3_000 }),
        assistant("a1", "All done.", { timestamp: 4_000 }),
      ];

      const ex = build(items)[0]!;
      const blocks = ircBlocks(ex);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]!.key).toBe("irc:i1");
      expect(blocks[0]!.rows.map((r) => r.item.id)).toEqual(["i1", "i2", "i3"]);
      expect(pinnedRows(ex).map((r) => r.item.id)).not.toContain("i1");
      expect(ex.blocks.findIndex((b) => b.kind === "irc")).toBeGreaterThan(
        ex.blocks.findIndex((b) => b.kind === "work" && b.work.containedIds.has("t1")),
      );
      expect(ex.blocks.findIndex((b) => b.kind === "irc")).toBeLessThan(
        ex.blocks.findIndex((b) => b.kind === "work" && b.work.containedIds.has("t2")),
      );
      for (const work of workBlocks(ex)) {
        for (const id of ["i1", "i2", "i3"]) {
          expect(work.work.containedIds.has(id)).toBe(false);
        }
      }
    });

    it("splits IRC runs around a pinned card and a surface reply in chronological order", () => {
      const ui = tool("ui1", HTML_ARTIFACT_TOOL_NAME, { title: "Chart", html: "<div>hi</div>" });
      const items: RenderItem[] = [
        user("u1", "Coordinate", 1_000),
        irc("i1", "Channels", "one"),
        irc("i2", "Composer", "two"),
        ui,
        irc("i3", "Pane", "three"),
        assistant("a1", "Interim.", { stopReason: "stop", timestamp: 2_000 }),
        irc("i4", "Core", "four"),
        assistant("a2", "Final.", { stopReason: "stop", timestamp: 3_000 }),
      ];

      const ex = build(items)[0]!;
      const kinds = ex.blocks.map((b) => b.kind);
      expect(ircBlocks(ex).map((b) => b.rows.map((r) => r.item.id))).toEqual([
        ["i1", "i2"],
        ["i3"],
        ["i4"],
      ]);
      expect(kinds.indexOf("irc")).toBeLessThan(kinds.indexOf("pinned"));
      expect(kinds.lastIndexOf("irc")).toBeGreaterThan(kinds.indexOf("pinned"));
      expect(kinds.indexOf("reply")).toBeGreaterThan(kinds.indexOf("pinned"));
      expect(ircBlocks(ex)[1]!.rows[0]!.item.id).toBe("i3");
      expect(pinnedRows(ex).map((r) => r.item.id)).toEqual(["ui1"]);
    });

    it("gives work phases split by an IRC run distinct keys and anchors", () => {
      const items: RenderItem[] = [
        user("u1", "Coordinate", 1_000),
        tool("t1", "read", { path: "a.ts" }, { timestamp: 2_000 }),
        irc("i1", "Channels", "one"),
        tool("t2", "read", { path: "b.ts" }, { timestamp: 4_000 }),
        assistant("a1", "Done.", { timestamp: 5_000 }),
      ];
      const ex = build(items)[0]!;
      const works = workBlocks(ex);
      expect(works).toHaveLength(2);
      expect(works[0]!.key).not.toBe(works[1]!.key);
      expect(ex.blocks.map((b) => `${b.kind}:${b.key}`)).toEqual([
        `work:${works[0]!.key}`,
        "irc:irc:i1",
        `work:${works[1]!.key}`,
        "reply:a1",
      ]);
    });

    it("emits a trailing IRC run with no following reply", () => {
      const items: RenderItem[] = [
        user("u1", "Coordinate", 1_000),
        assistant("a1", "Starting.", { timestamp: 2_000 }),
        tool("t1", "read", { path: "a.ts" }, { timestamp: 3_000 }),
        irc("i1", "Channels", "one"),
        irc("i2", "Pane", "two"),
      ];
      const ex = build(items, true)[0]!;
      expect(ex.blocks.at(-1)?.kind).toBe("irc");
      expect(ircBlocks(ex)[0]!.rows.map((r) => r.item.id)).toEqual(["i1", "i2"]);
    });

    it("preserves irc block identity on unrelated item changes and replaces it when a row is appended", () => {
      const base: RenderItem[] = [
        user("u1", "Coordinate", 1_000),
        irc("i1", "Channels", "one"),
        irc("i2", "Composer", "two"),
        assistant("a1", "Older.", { stopReason: "stop", timestamp: 2_000 }),
        user("u2", "Follow up", 3_000),
        assistant("a2", "Working...", { streaming: true, timestamp: 4_000 }),
      ];
      const prev = build(base, true);
      const churned: RenderItem[] = [
        ...base.slice(0, 5),
        assistant("a2", "Working... more", { streaming: true, timestamp: 4_500 }),
      ];
      const same = reconcileCleanExchanges(prev, build(churned, true));
      const prevIrc = ircBlocks(prev[0]!)[0]!;
      const sameIrc = ircBlocks(same[0]!)[0]!;
      expect(sameIrc).toBe(prevIrc);

      const appended: RenderItem[] = [
        ...churned.slice(0, 3),
        irc("i3", "Pane", "three"),
        ...churned.slice(3),
      ];
      const next = reconcileCleanExchanges(prev, build(appended, true));
      const nextIrc = ircBlocks(next[0]!)[0]!;
      expect(nextIrc).not.toBe(prevIrc);
      expect(nextIrc.rows.map((r) => r.item.id)).toEqual(["i1", "i2", "i3"]);
      expect(nextIrc.key).toBe("irc:i1");
    });
  });
});

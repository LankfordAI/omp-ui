import { describe, expect, it } from "vitest";
import { HTML_ARTIFACT_TOOL_NAME } from "@omp-ui/core/html-artifact";
import { buildCleanExchanges, type NestedToolNode, type TranscriptRun } from "./clean-exchange";
import { summarizeExchanges } from "./exchange-changes";
import type { AssistantItem, RenderItem, ToolItem, UserItem } from "./transcript";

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
    expect(ex.finalReply?.item.id).toBe("a2");
    expect(ex.finalReply?.thinkingFolded).toBe(true);
    expect(ex.work).not.toBeNull();
    expect(ex.work!.toolCount).toBe(2);
    expect(ex.work!.hasThinking).toBe(true);
    expect(ex.work!.elapsedMs).toBe(6_000);
    expect(ex.work!.rows.map((r) => (r.kind === "thinking" ? `thinking:${r.item.id}` : r.row.item.id))).toEqual([
      "a1",
      "t1",
      "t2",
      "thinking:a2",
    ]);
    expect(ex.work!.containedIds.has("a2")).toBe(true);
    expect(ex.work!.containedIds.has("t1")).toBe(true);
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

    expect(ex!.work).toBeNull();
    expect(ex!.finalReply?.item.id).toBe("a1");
  });

  it("keeps errors, ask, render_html artifacts, out:// replies, warnings, and bash replies visible on surface", () => {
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

    expect(ex!.pinnedRows.map((r) => r.item.id)).toEqual(["t-err", "t-ask", "t-out", "n-warn"]);
    expect(ex!.postReplyPinnedRows.map((r) => r.item.id)).toEqual(["t-art"]);
    expect(ex!.surfaceReplies).toEqual([{ itemId: "t-bash", replies: ["Bash progress"] }]);
    expect(ex!.finalReply?.item.id).toBe("a-final");
    expect(ex!.work!.rows.map((r) => (r.kind === "row" ? r.row.item.id : r.item.id))).toEqual([
      "t-bash",
      "n-info",
    ]);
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
    expect(ex!.work!.toolCount).toBe(3);
    expect(ex!.work!.elapsedMs).toBe(60_000);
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
    expect(ex!.work!.toolCount).toBe(3);
    expect(ex!.work!.containedIds.has("r1")).toBe(true);
    expect(ex!.work!.containedIds.has("r2")).toBe(true);
    expect(ex!.work!.containedIds.has("ev")).toBe(true);
    expect(ex!.work!.containedIds.has("child")).toBe(true);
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
    expect(ex!.finalReply).toBeNull();
    expect(ex!.work!.liveStatus).toBe("Running test suite");
    expect(ex!.work!.rows.map((r) => (r.kind === "row" ? r.row.item.id : r.item.id))).toEqual(["a1", "t1"]);
  });
});

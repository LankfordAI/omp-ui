import { describe, expect, it } from "vitest";
import type { DiffRow } from "@omp-ui/core/diff-rows";
import {
  exchangeTotals,
  groupExchangeFiles,
  splitDisplayPath,
  summarizeExchanges,
} from "./exchange-changes";
import type { RenderItem, ToolItem } from "./transcript";

function rows(spec: [DiffRow["kind"], string][]): DiffRow[] {
  return spec.map(([kind, text], i) => (kind === "meta" ? { kind, text } : { kind, lineNum: i + 1, text }));
}

function tool(
  id: string,
  diff: DiffRow[] | undefined,
  path?: string,
  perFileDiffs?: ToolItem["perFileDiffs"],
): ToolItem {
  return {
    kind: "tool",
    id,
    toolCallId: `${id}-call`,
    name: "edit",
    args: {},
    status: "done",
    ...(diff !== undefined ? { diff } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(perFileDiffs !== undefined ? { perFileDiffs } : {}),
  };
}

function user(id: string): RenderItem {
  return { kind: "user", id, text: "go" };
}

function assistant(id: string): RenderItem {
  return { kind: "assistant", id, text: "ok", thinking: "", narration: "", streaming: false };
}

describe("summarizeExchanges", () => {
  it("rolls up every diff card per exchange, keyed by anchor", () => {
    const items: RenderItem[] = [
      user("u1"),
      tool("t1", rows([["add", "a"], ["add", "b"], ["del", "c"]]), "src/a.ts"),
      tool("t2", rows([["del", "x"]]), "src/b.ts"),
      assistant("a1"),
      user("u2"),
      tool("t3", rows([["add", "new"]]), "src/c.ts"),
    ];
    const map = summarizeExchanges(items);
    expect([...map.keys()]).toEqual(["a1", "t3"]);

    const first = map.get("a1")!;
    expect(first.anchorId).toBe("a1");
    expect(first.entries.map((e) => e.itemId)).toEqual(["t1", "t2"]);
    expect(first.files).toBe(2);
    expect(exchangeTotals(first)).toEqual({ added: 2, removed: 2 });

    const second = map.get("t3")!;
    expect(second.files).toBe(1);
    expect(exchangeTotals(second)).toEqual({ added: 1, removed: 0 });
  });

  it("aliases the tool item's rows array instead of cloning it", () => {
    const diff = rows([["add", "a"]]);
    const map = summarizeExchanges([user("u1"), tool("t1", diff, "a.ts")]);
    expect(map.get("t1")!.entries[0]!.rows).toBe(diff);
  });

  it("keeps an exchange open across ambient marker/notice/irc rows", () => {
    const items: RenderItem[] = [
      user("u1"),
      tool("t1", rows([["add", "a"]]), "a.ts"),
      { kind: "marker", id: "m1", label: "turn" },
      { kind: "notice", id: "n1", text: "fyi" },
      { kind: "irc", id: "i1", from: "peer", text: "hey" },
      assistant("a1"),
      user("u2"),
    ];
    const map = summarizeExchanges(items);
    // One exchange, anchored at the content item after the ambient rows.
    expect([...map.keys()]).toEqual(["a1"]);
    expect(map.get("a1")!.entries.map((e) => e.itemId)).toEqual(["t1"]);
  });

  it("counts undefined paths once as one pseudo-file and dedupes real paths", () => {
    const items: RenderItem[] = [
      user("u1"),
      tool("t1", rows([["add", "a"]]), "src/a.ts"),
      tool("t2", rows([["del", "b"]]), "src/a.ts"),
      tool("t3", rows([["add", "c"]])),
      tool("t4", rows([["ctx", "d"]])),
    ];
    const map = summarizeExchanges(items);
    // src/a.ts (deduped) + one anonymous pseudo-file.
    expect(map.get("t4")!.files).toBe(2);
  });

  it("counts a zero-row entry as a file", () => {
    const map = summarizeExchanges([user("u1"), tool("t1", [], "a.ts")]);
    const changes = map.get("t1")!;
    expect(changes.files).toBe(1);
    expect(exchangeTotals(changes)).toEqual({ added: 0, removed: 0 });
  });

  it("omits exchanges without a diff-bearing card entirely", () => {
    const items: RenderItem[] = [
      user("u1"),
      assistant("a1"),
      tool("t1", undefined, "a.ts"), // a read card: no diff field
      user("u2"),
      assistant("a2"),
    ];
    expect(summarizeExchanges(items).size).toBe(0);
  });

  it("anchors on the last content item, even without its own diff", () => {
    const items: RenderItem[] = [
      user("u1"),
      tool("t1", rows([["add", "a"]]), "a.ts"),
      assistant("a1"),
      // A diff-less trailing tool card is still content: it becomes the anchor.
      tool("t2", undefined),
      { kind: "marker", id: "m1", label: "end" },
    ];
    const map = summarizeExchanges(items);
    expect([...map.keys()]).toEqual(["t2"]);
    expect(map.get("t2")!.entries.map((e) => e.itemId)).toEqual(["t1"]);
  });

  it("returns an empty map for an empty transcript", () => {
    expect(summarizeExchanges([]).size).toBe(0);
  });

  // Phase 2 (performance plan): totals moved out of the scan into a lazy
  // per-exchange reader. The reader sees every card of its exchange, however
  // far above the rendered window the oldest one sits — the scan is full-list
  // — and equal counts to the pre-Phase-2 eager numbers.
  it("counts rows for an exchange whose oldest card sits deep in history", () => {
    const items: RenderItem[] = [];
    // 200 settled exchanges of noise, then the measured one: its first card
    // is ~2,600 items above the tail window any view would slice.
    for (let i = 0; i < 200; i += 1) {
      items.push(user(`u${i}`), assistant(`a${i}`));
    }
    items.push(
      user("u-end"),
      tool("big-old", rows(Array.from({ length: 500 }, (_, i) => (i % 2 ? (["add", "x"] as [DiffRow["kind"], string]) : (["del", "y"] as [DiffRow["kind"], string])))), "src/old.ts"),
      tool("small-new", rows([["add", "z"]]), "src/new.ts"),
    );
    const changes = summarizeExchanges(items).get("small-new")!;
    expect(changes.files).toBe(2);
    expect(exchangeTotals(changes)).toEqual({ added: 251, removed: 250 });
  });

  it("keeps entries reference-equal to the item rows through the lazy reader", () => {
    const diff = rows([["add", "a"], ["del", "b"]]);
    const changes = summarizeExchanges([user("u1"), tool("t1", diff, "a.ts")]).get("t1")!;
    expect(changes.entries[0]!.rows).toBe(diff);
    // exchangeTotals reads through that same array; nothing cloned it.
    expect(exchangeTotals(changes)).toEqual({ added: 1, removed: 1 });
  });

  it("captures completed write tool calls that omit details.diff using args.content (#1429)", () => {
    const writeTool: ToolItem = {
      kind: "tool",
      id: "w1",
      toolCallId: "w1-call",
      name: "write",
      args: { path: "/tmp/cache_ttl_nagger.py", content: "#!/usr/bin/env python3\nprint('hi')\n" },
      status: "done",
    };
    const outReply: ToolItem = {
      kind: "tool",
      id: "w-out",
      toolCallId: "w-out-call",
      name: "write",
      args: { path: "out://reply.md", content: "hello" },
      status: "done",
    };
    const failedWrite: ToolItem = {
      kind: "tool",
      id: "w-err",
      toolCallId: "w-err-call",
      name: "write",
      args: { path: "/tmp/nope.py", content: "x = 1" },
      status: "error",
    };
    const items: RenderItem[] = [user("u1"), writeTool, outReply, failedWrite, assistant("a1")];
    const map = summarizeExchanges(items);
    const changes = map.get("a1");
    expect(changes).toBeDefined();
    expect(changes!.files).toBe(1);
    expect(changes!.entries).toHaveLength(1);
    expect(changes!.entries[0]!.path).toBe("/tmp/cache_ttl_nagger.py");
    expect(changes!.entries[0]!.op).toBe("create");
    expect(exchangeTotals(changes!)).toEqual({ added: 2, removed: 0 });
  });

  it("expands one multi-file edit call into one entry per file (#1455)", () => {
    const perFileDiffs: ToolItem["perFileDiffs"] = [
      { path: "src/a.ts", op: "update", rows: rows([["add", "a"], ["del", "b"]]) },
      { path: "src/b.ts", op: "update", rows: rows([["add", "c"]]) },
      { path: "src/c.ts", op: "update", rows: rows([["del", "d"]]) },
    ];
    const items: RenderItem[] = [user("u1"), tool("t1", undefined, undefined, perFileDiffs), assistant("a1")];
    const map = summarizeExchanges(items);
    const changes = map.get("a1")!;
    expect(changes.entries.map((e) => e.itemId)).toEqual(["t1#0", "t1#1", "t1#2"]);
    expect(changes.entries.map((e) => [e.toolCallId, e.fileIndex])).toEqual([
      ["t1-call", 0], ["t1-call", 1], ["t1-call", 2],
    ]);
    expect(changes.entries.map((e) => e.path)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(changes.files).toBe(3);
    expect(exchangeTotals(changes)).toEqual({ added: 2, removed: 2 });
    // No fake anonymous "diff" group when every file has a real path.
    expect(groupExchangeFiles(changes).map((g) => g.key)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
  });

  it("merges multi-file edit entries with a normal path'd edit in the same exchange", () => {
    const perFileDiffs: ToolItem["perFileDiffs"] = [
      { path: "src/a.ts", op: "update", rows: rows([["add", "a"]]) },
      { path: "src/b.ts", op: "update", rows: rows([["del", "b"]]) },
    ];
    const items: RenderItem[] = [
      user("u1"),
      tool("t1", undefined, undefined, perFileDiffs),
      tool("t2", rows([["add", "x"], ["del", "y"]]), "src/a.ts"),
      assistant("a1"),
    ];
    const changes = summarizeExchanges(items).get("a1")!;
    expect(changes.files).toBe(2);
    const grouped = groupExchangeFiles(changes);
    // src/a.ts accumulates entries from both cards; the badge shows 2.
    const aGroup = grouped.find((g) => g.key === "src/a.ts")!;
    expect(aGroup.entries.map((e) => e.itemId)).toEqual(["t1#0", "t2"]);
    expect(aGroup.entries).toHaveLength(2);
  });

  it("emits no entries from a multi-file card whose perFileDiffs is empty", () => {
    const map = summarizeExchanges([user("u1"), tool("t1", undefined, undefined, []), assistant("a1")]);
    expect(map.size).toBe(0);
  });

  it("keeps the anonymous diff fallback for URI-scheme paths inside perFileDiffs", () => {
    const perFileDiffs: ToolItem["perFileDiffs"] = [
      { path: "out://reply.md", op: "update", rows: rows([["add", "a"]]) },
    ];
    const changes = summarizeExchanges([user("u1"), tool("t1", undefined, undefined, perFileDiffs), assistant("a1")]).get("a1")!;
    expect(changes.entries).toHaveLength(1);
    expect(changes.entries[0]!.path).toBeUndefined();
    expect(changes.files).toBe(1);
    expect(groupExchangeFiles(changes).map((g) => g.key)).toEqual(["diff"]);
  });

  // Spawned-agent edits (#1653): entries read from a child transcript ride the
  // exchange that owns the spawning card.
  it("folds spawned-agent entries into the spawning card's exchange and raises files", () => {
    const task: ToolItem = { ...tool("t1", undefined), name: "task", taskSpawns: [{ index: 0, id: "A" }] };
    const spawnChanges = new Map([
      ["t1-call", [{ itemId: "A#0", spawnId: "A", path: "src/child.ts", rows: rows([["add", "x"]]) }]],
    ]);
    const map = summarizeExchanges([user("u1"), task, assistant("a1")], spawnChanges);
    const changes = map.get("a1")!;
    expect(changes.entries.map((e) => e.itemId)).toEqual(["A#0"]);
    expect(changes.files).toBe(1);
    expect(exchangeTotals(changes)).toEqual({ added: 1, removed: 0 });
  });

  it("groups a path both main and child touched into one file with summed counts", () => {
    const task: ToolItem = { ...tool("t1", undefined), name: "task", taskSpawns: [{ index: 0, id: "A" }] };
    const spawnChanges = new Map([
      [
        "t1-call",
        [
          { itemId: "main#0", path: "src/a.ts", rows: rows([["add", "m"]]) },
          { itemId: "A#0", spawnId: "A", path: "src/a.ts", rows: rows([["add", "c"], ["del", "o"]]) },
        ],
      ],
    ]);
    const changes = summarizeExchanges([user("u1"), task, assistant("a1")], spawnChanges).get("a1")!;
    expect(changes.files).toBe(1);
    const [group] = groupExchangeFiles(changes);
    expect(group).toMatchObject({ key: "src/a.ts", added: 2, removed: 1 });
    expect(exchangeTotals(changes)).toEqual({ added: 2, removed: 1 });
  });

  it("leaves derived totals identical when a touched host card re-merges the same cached ids", () => {
    // A host-card touch replaces taskSpawns with a fresh array; the merge keys
    // on toolCallId and contributes the same cached entry set exactly once.
    const before: ToolItem = { ...tool("t1", undefined), name: "task", taskSpawns: [{ index: 0, id: "A" }] };
    const after: ToolItem = { ...before, taskSpawns: [{ index: 0, id: "A" }] };
    const spawnChanges = new Map([
      ["t1-call", [{ itemId: "A#0", spawnId: "A", path: "src/child.ts", rows: rows([["add", "x"]]) }]],
    ]);
    const a = summarizeExchanges([user("u1"), before, assistant("a1")], spawnChanges).get("a1")!;
    const b = summarizeExchanges([user("u1"), after, assistant("a1")], spawnChanges).get("a1")!;
    expect(exchangeTotals(b)).toEqual(exchangeTotals(a));
    expect(b.files).toBe(a.files);
  });
});

describe("groupExchangeFiles", () => {
  it("groups multiple edits to the same file and sums line counts in first-seen order", () => {
    const items: RenderItem[] = [
      user("u1"),
      { ...tool("t1", rows([["add", "a"], ["add", "b"]]), "src/a.ts"), op: "create" },
      { ...tool("t2", rows([["del", "x"]]), "src/b.ts"), op: "update" },
      { ...tool("t3", rows([["add", "c"], ["del", "a"]]), "src/a.ts"), op: "update" },
      assistant("a1"),
    ];
    const changes = summarizeExchanges(items).get("a1")!;
    const grouped = groupExchangeFiles(changes);
    expect(grouped.map((g) => ({ key: g.key, op: g.op, added: g.added, removed: g.removed, count: g.entries.length }))).toEqual([
      { key: "src/a.ts", op: "create", added: 3, removed: 1, count: 2 },
      { key: "src/b.ts", op: "update", added: 0, removed: 1, count: 1 },
    ]);
  });
});

describe("splitDisplayPath", () => {
  it("strips matching projectCwd prefix and splits dir and basename", () => {
    expect(splitDisplayPath("/repo/app/src/components/View.tsx", "/repo/app")).toEqual({
      base: "View.tsx",
      dir: "src/components",
      full: "/repo/app/src/components/View.tsx",
    });
    expect(splitDisplayPath("README.md", "/repo/app")).toEqual({
      base: "README.md",
      dir: "",
      full: "README.md",
    });
  });
});

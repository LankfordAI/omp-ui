import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readBranchDiff, type RpcFrame } from "@omp-ui/core";
import { parseBranchDiff, turnFiles } from "@omp-ui/core/diff-rows";
import { branchReviewRevision, reviewRange, reviewRevision, type ReviewRange } from "@omp-ui/core/native-share-review";
import { resolveReviewSources } from "./native-review-source";
import { ownedSessionRecord } from "./test/fixtures";

let repo: string;
let root: string;
beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "omp-review-")));
  root = path.join(repo, "project");
  fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

function owner(messages: unknown[] = [], child: unknown[] = []) {
  const entry = { kind: "rpc-ui" as const, launchedCwd: root, observedSessionId: "actual", runtimeKey: "process", rpc: {} };
  const record = ownedSessionRecord({ projectCwd: root });
  const requests: RpcFrame[] = [];
  const manager = {
    liveEntry: () => entry,
    reviewBindingCurrent: (_tab: string, binding: { sessionId: string }) => binding.sessionId === entry.observedSessionId,
    async internalRpcRequest(_tab: string, cmd: RpcFrame): Promise<RpcFrame | null> {
      requests.push(cmd);
      const data = cmd.type === "get_state" ? { sessionId: entry.observedSessionId }
        : { messages: cmd.type === "get_messages" ? messages : child };
      return { type: "response", command: cmd.type, success: true, data };
    },
  };
  return { manager, record, entry, requests, read: (ranges: ReviewRange[]) =>
    resolveReviewSources(record.tabId, ranges, manager, record) };
}

it("proves separate sides, project-relative labels, deletions and stale patches from real Git", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q", "-b", "main");
  const file = path.join(root, "change");
  const prefix = "1\n2\n3\n4\n5\n6\n";
  fs.writeFileSync(file, prefix + "before");
  fs.writeFileSync(path.join(root, "gone"), "deleted\n");
  fs.writeFileSync(path.join(repo, "secret"), prefix + "hidden\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
  git("mv", "secret", "project/moved");
  fs.writeFileSync(path.join(root, "moved"), prefix + "changed\n");
  fs.unlinkSync(path.join(root, "gone"));
  fs.writeFileSync(file, prefix + "after");
  fs.writeFileSync(path.join(root, "fresh"), "untracked\n");
  fs.writeFileSync(path.join(root, "binary"), Buffer.from([0, 1, 2]));
  const diff = await readBranchDiff(root);
  const files = parseBranchDiff(diff.diff, diff.untracked);
  function select(name: string, side: "old" | "new") {
    const file = files.find((f) => f.path === `project/${name}`)!;
    const row = file.rows.findIndex((r) => r.kind === (side === "old" ? "del" : "add"));
    return reviewRange(file.rows, { kind: "branch", path: file.path }, branchReviewRevision(file, diff), side, row, row).range;
  }
  const { read } = owner();
  const old = select("change", "old");
  const next = select("change", "new");
  expect([old.startLine, next.startLine]).toEqual([7, 7]);
  const ranges = [old, next, select("gone", "old"), select("fresh", "new"), select("moved", "new")];
  fs.writeFileSync(path.join(root, "other"), "irrelevant");
  expect((await read(ranges)).results).toEqual([
    { status: "current", quote: "-before", path: "change" },
    { status: "current", quote: "+after", path: "change" },
    { status: "current", quote: "-deleted", path: "gone" },
    { status: "current", quote: "+untracked", path: "fresh" },
    { status: "unavailable", quote: null, path: "" },
  ]);
  const binary = await read([{ ...next, source: { kind: "branch", path: "project/binary" } }]);
  expect(binary.results[0]).toMatchObject({ status: "outdated", quote: null });
  const forged = await read([
    { ...next, source: { kind: "branch", path: "project/../secret" } },
    { ...next, quoteHash: old.quoteHash },
    { ...next, startLine: 1 },
  ]);
  expect(forged.results).toEqual([
    { status: "unavailable", quote: null, path: "" },
    { status: "outdated", quote: null, path: "change" },
    { status: "outdated", quote: null, path: "change" },
  ]);
  fs.writeFileSync(file, prefix + "later");
  fs.unlinkSync(path.join(root, "fresh"));
  expect((await read([next, ranges[3]!])).results).toEqual([
    { status: "outdated", quote: null, path: "change" }, { status: "outdated", quote: null, path: "fresh" },
  ]);
  if (process.platform !== "win32") {
    fs.unlinkSync(file);
    fs.symlinkSync("../elsewhere", file);
    expect((await read([next])).results[0]).toEqual({ status: "unavailable", path: "", quote: null });
  }
});

function tool(id: string, name: string, args: unknown, details: unknown) {
  return [
    { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
    { role: "toolResult", toolCallId: id, isError: false, details },
  ];
}

it("proves child provenance once and fingerprints historical edits without substituting current text", async () => {
  const file = path.join(root, "item");
  fs.writeFileSync(file, "present");
  const write = { path: file, content: "original" };
  const edit = { perFileResults: [{}, { path: "item", diff: "+1|second" }] };
  const child = tool("child-write", "write", write, {});
  const messages = [
    ...tool("first", "write", write, {}), ...tool("second", "edit", {}, edit),
    ...tool("spawn", "task", {}, { results: [{ id: "child" }] }),
  ];
  const { read, requests } = owner(messages, child);
  const ranges = ["first", "second", "child-write", "child-write"].map((toolCallId, i) => {
    const f = (i === 1 ? turnFiles("edit", {}, edit) : turnFiles("write", write, {}))[0]!;
    const source = { kind: "turn" as const, toolCallId, spawnId: i < 2 ? null : i === 2 ? "child" : "unknown", fileIndex: 0 };
    return reviewRange(f.rows, source, reviewRevision(f.rows, f.op, null), "new", 0, 0).range;
  });
  const { results } = await read([...ranges, ranges[2]!]);
  expect(results.map((r) => r.quote)).toEqual(["+original", "+second", "+original", null, "+original"]);
  expect(requests).toEqual([{ type: "get_state" }, { type: "get_messages" }, { type: "get_subagent_messages", subagentId: "child" }]);
  expect(results[0]!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  fs.writeFileSync(file, "moved on");
  expect((await read(ranges)).results[0]!.fingerprint).not.toBe(results[0]!.fingerprint);
  fs.unlinkSync(file);
  expect((await read(ranges)).results[0]).toEqual({ status: "outdated", path: "item", quote: null });
  expect((await owner().read(ranges)).results[0]).toEqual({ status: "unavailable", path: "", quote: null });
});

it("rejects ambiguous, failed, unfinished and out-of-scope Turn results", async () => {
  const file = path.join(root, "inside");
  fs.writeFileSync(file, "body");
  const args = { path: file, content: "body" };
  const [block, result] = tool("edit", "write", args, {});
  const f = turnFiles("write", args, {})[0]!;
  const source = { kind: "turn" as const, toolCallId: "edit", spawnId: null, fileIndex: 0 };
  const { range } = reviewRange(f.rows, source, reviewRevision(f.rows, f.op, null), "new", 0, 0);
  for (const history of [
    [block, block, result], [block, result, result], [block], [block, { ...result, isError: true }],
    ...["../secret", "inside/../inside", "./inside", ".git/config", "file:///secret", path.join(repo, "private")].map(
      (name) => tool("edit", "write", { ...args, path: name }, {}),
    ),
  ]) {
    expect((await owner(history).read([range])).results[0]).toEqual({ status: "unavailable", quote: null, path: "" });
  }
});

it("does not fall back to persisted identity on timeout or a session switch", async () => {
  const { read, entry, manager, record } = owner();
  record.sessionId = "persisted";
  expect((await read([])).binding.sessionId).toBe("actual");
  const stale = read([]);
  entry.observedSessionId = "replacement";
  await expect(stale).rejects.toThrow("Review unavailable");
  manager.internalRpcRequest = async () => null;
  await expect(read([])).rejects.toThrow("Review unavailable");
});

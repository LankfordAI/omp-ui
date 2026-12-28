import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import * as path from "node:path";
import { isObject, readBranchDiff, type OwnedSessionRecord } from "@omp-ui/core";
import { parseBranchDiff, turnFiles, type DiffFile, type DiffRow, type TurnFile } from "@omp-ui/core/diff-rows";
import { projectGuestRpcFrame, validateStrictGuestRelPath } from "@omp-ui/core/native-share";
import {
  branchReviewRevision, reviewRange, reviewRevision, sameReviewRange,
  type ReviewRange, type ReviewResolution,
} from "@omp-ui/core/native-share-review";
import { observedFrameSessionId } from "@omp-ui/core/rpc/control-frames";
import type { SessionManager } from "./session-manager";

interface Owner extends Pick<SessionManager, "internalRpcRequest" | "reviewBindingCurrent"> {
  liveEntry(tabId: string): { kind: "pty" } | {
    kind: "rpc-ui"; rpc: unknown; launchedCwd: string; observedSessionId?: string; runtimeKey: string;
  } | undefined;
}
type Result = ReviewResolution["results"][number];
const unavailable = (): Result => ({ status: "unavailable", path: "", quote: null });
const outdated = (path: string): Result => ({ status: "outdated", path, quote: null });

export function reviewRoot(record: OwnedSessionRecord | undefined): string | null {
  if (!record || record.mode !== "rpc-ui" || record.private || record.chat ||
      record.movedTo != null || record.settledAtMs != null) return null;
  return record.worktree?.path ?? record.projectCwd;
}

function relative(label: string): string {
  if (label.length > 1024 || /[\\:\x00-\x1f\x7f-\x9f\ufffd]/.test(label) ||
      label.split("/").some((s) => !s || s === "." || s.toLowerCase() === ".git")) {
    throw new Error("Invalid path");
  }
  return validateStrictGuestRelPath(label);
}

interface Target { label: string; absolute: string; missing: boolean }

/** Reject ambiguous components before path.relative can silently normalize them away. */
async function target(root: string, base: string, name: string): Promise<Target> {
  if (path.sep === "\\") name = name.replaceAll("\\", "/");
  const prefix = path.parse(name).root;
  const absolute = path.resolve(prefix || base, relative(name.slice(prefix.length)));
  const label = relative(path.relative(root, absolute).split(path.sep).join("/"));
  let cursor = root;
  for (const part of label.split("/")) {
    cursor = path.join(cursor, part);
    try {
      const stat = await fs.lstat(cursor);
      if (cursor === absolute ? !stat.isFile() : !stat.isDirectory()) throw new Error("Unsafe target");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { label, absolute, missing: true };
      throw error;
    }
  }
  if (await fs.realpath(absolute) !== absolute) throw new Error("Unsafe target");
  return { label, absolute, missing: false };
}

async function fingerprint(file: Target): Promise<string> {
  if (file.missing) return "missing";
  const handle = await fs.open(file.absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    const limit = 32 * 1024 * 1024;
    if (!before.isFile() || before.size > limit || await fs.realpath(file.absolute) !== file.absolute) {
      throw new Error("Unsupported target");
    }
    const digest = createHash("sha256");
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, end: limit })) {
      digest.update(chunk);
      size += chunk.length;
    }
    const after = await fs.lstat(file.absolute);
    if (before.size !== size || before.ino !== after.ino || before.dev !== after.dev ||
        before.ctimeMs !== after.ctimeMs) throw new Error("Target changed");
    return digest.digest("hex");
  } finally {
    await handle.close();
  }
}

function verify(range: ReviewRange, file: Target, rows: DiffRow[], revision: string): Result {
  if (range.revision !== revision) return outdated(file.label);
  try {
    const checked = reviewRange(rows, range.source, revision, range.side, range.firstRow, range.lastRow);
    if (sameReviewRange(checked.range, range)) return { status: "current", path: file.label, quote: checked.quote };
  } catch {
    // A previously selectable range may no longer have same-side endpoints.
  }
  return outdated(file.label);
}

async function branchReader(root: string, base: string | null) {
  const diff = await readBranchDiff(root, base, { strictRoot: true });
  if (!diff.repoRoot) return unavailable;
  const repo = await fs.realpath(diff.repoRoot);
  const files = new Map<string, DiffFile | null>();
  for (const file of parseBranchDiff(diff.diff, diff.untracked)) {
    files.set(file.path, files.has(file.path) ? null : file);
  }
  return async (range: ReviewRange, name: string): Promise<Result> => {
    const dest = await target(root, repo, relative(name));
    const file = files.get(name);
    if (file === undefined) return outdated(dest.label);
    if (!file) return unavailable();
    const old = file.renamedFrom ?? name;
    // Git's quoted paths and copy/rename headers cannot be guessed by splitting on spaces.
    if (file.patch && !file.patch.startsWith(`diff --git a/${old} b/${name}\n`)) return unavailable();
    if (file.renamedFrom) await target(root, repo, relative(file.renamedFrom));
    if (file.binary || (dest.missing && file.op !== "delete")) return outdated(dest.label);
    return verify(range, dest, file.rows, branchReviewRevision(file, diff));
  };
}

type Wire = Record<string, unknown>;
interface Call { block: Wire; result?: Wire; files?: TurnFile[] }

/** Index in transcript order. A duplicate call or result permanently poisons its ID. */
function completedCalls(messages: unknown[]): Map<string, Call | null> {
  const calls = new Map<string, Call | null>();
  for (const message of messages) {
    if (!isObject(message)) continue;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isObject(block) || block.type !== "toolCall" || typeof block.id !== "string" || !block.id.trim()) continue;
        calls.set(block.id, calls.has(block.id) ? null : { block });
      }
    } else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      const call = calls.get(message.toolCallId);
      if (!call || call.result || message.isError === true ||
          (message.toolName !== undefined && message.toolName !== call.block.name)) {
        calls.set(message.toolCallId, null);
      } else call.result = message;
    }
  }
  return calls;
}

async function turnReader(
  tabId: string, manager: Owner, ranges: readonly ReviewRange[], root: string, current: () => boolean,
) {
  const histories = new Map<string | null, Map<string, Call | null>>();
  async function read(id: string | null) {
    if (!current()) throw new Error("Stale session");
    const command = id === null ? { type: "get_messages" } : { type: "get_subagent_messages", subagentId: id };
    const response = await manager.internalRpcRequest(tabId, command);
    const frame = projectGuestRpcFrame(response, "", () => null);
    if (!isObject(frame) || frame.type !== "response" || frame.command !== command.type || frame.success !== true ||
        !isObject(frame.data) || !Array.isArray(frame.data.messages)) return;
    histories.set(id, completedCalls(frame.data.messages));
  }
  await read(null);
  const proven = new Set<string>();
  for (const call of histories.get(null)?.values() ?? []) {
    if (!call?.result || !/^(task|agent|agents)$/i.test(String(call.block.name))) continue;
    const details = call.result.details;
    if (!isObject(details)) continue;
    for (const rows of [details.progress, details.results]) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) if (isObject(row) && typeof row.id === "string") proven.add(row.id);
    }
  }
  const children = new Set<string>();
  for (const { source } of ranges) {
    if (source.kind === "turn" && source.spawnId && proven.has(source.spawnId)) children.add(source.spawnId);
  }
  if (children.size > 16) throw new Error("Too many child sources");
  const queue = children.values();
  async function worker() { for (const id of queue) await read(id); }
  await Promise.all([worker(), worker()]);
  const fingerprints = new Map<string, string>();
  return async (range: ReviewRange): Promise<Result> => {
    const source = range.source;
    if (source.kind !== "turn") return unavailable();
    const call = histories.get(source.spawnId)?.get(source.toolCallId);
    if (!call?.result || typeof call.block.name !== "string") return unavailable();
    call.files ??= turnFiles(call.block.name, call.block.arguments, call.result.details);
    const file = call.files[source.fileIndex];
    if (!file?.path || file.rows.some((row) => row.text.includes("\0"))) return unavailable();
    const dest = await target(root, root, file.path);
    if (dest.missing && file.op !== "delete") return outdated(dest.label);
    const result = verify(range, dest, file.rows, reviewRevision(file.rows, file.op, null));
    if (result.status === "current") {
      let stamp = fingerprints.get(dest.absolute);
      if (!stamp) {
        stamp = await fingerprint(dest);
        fingerprints.set(dest.absolute, stamp);
      }
      result.fingerprint = stamp;
    }
    return result;
  };
}

/** Trusted owner read only. Session identity never comes from a guest or a persisted hint. */
export async function resolveReviewSources(
  tabId: string, ranges: readonly ReviewRange[], manager: Owner, record: OwnedSessionRecord | undefined,
): Promise<ReviewResolution> {
  try {
    const root = reviewRoot(record);
    const entry = manager.liveEntry(tabId);
    if (!root || record?.tabId !== tabId || entry?.kind !== "rpc-ui" || !entry.rpc || entry.launchedCwd !== root ||
        ranges.length > 100) throw new Error("Invalid owner");
    const previous = entry.observedSessionId;
    const state = await manager.internalRpcRequest(tabId, { type: "get_state" });
    const sessionId = state?.command === "get_state" && state.success === true && observedFrameSessionId(state);
    if (!sessionId || sessionId === "shared" || (previous && previous !== sessionId)) throw new Error("Unknown session");
    const binding = { root, sessionId, runtimeKey: entry.runtimeKey };
    const current = () => manager.liveEntry(tabId) === entry && manager.reviewBindingCurrent(tabId, binding);
    if (!current()) throw new Error("Stale session");
    const results: Result[] = [];
    if (ranges.length) {
      const realRoot = await fs.realpath(root);
      const [branch, turn] = await Promise.all([
        ranges.some((r) => r.source.kind === "branch") ? branchReader(realRoot, record.worktree?.base ?? null) : null,
        ranges.some((r) => r.source.kind === "turn") ? turnReader(tabId, manager, ranges, realRoot, current) : null,
      ]);
      for (const range of ranges) {
        try {
          results.push(range.source.kind === "branch" ? await branch!(range, range.source.path) : await turn!(range));
        } catch {
          results.push(unavailable());
        }
      }
      if (await fs.realpath(root) !== realRoot || !current()) throw new Error("Stale session");
    }
    return { binding, results };
  } catch {
    throw new Error("Review unavailable");
  }
}

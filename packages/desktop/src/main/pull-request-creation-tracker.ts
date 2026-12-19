import {
  git,
  parseRemoteWebUrl,
  type OwnedSessionRecord,
  type PullRequestLink,
  type RpcFrame,
} from "@omp-ui/core";
import type { FrameObserver } from "./frame-observer";
import type { LiveEntry } from "./live-entry";

export interface PullRequestCreationTrackerDeps {
  sessions: () => readonly OwnedSessionRecord[];
  updateSession: (tabId: string, patch: Pick<OwnedSessionRecord, "pullRequests">) => unknown;
  broadcast: () => void;
  onPullRequestCaptured?: (tabId: string) => void;
  /** Resolves lowercased web origins ("https://host/owner/repo") for a project's git remotes. */
  resolveRepoWebUrls?: (projectCwd: string) => Promise<readonly string[]>;
}

interface PendingPrCreate {
  draft: boolean;
}

const GH_PR_CREATE_RE = /\bgh\s+pr\s+create\b/;
const GH_PR_DRAFT_RE = /(?:^|\s)(?:--draft|-d)(?=\s|$)/;
const PR_URL_RE = /https?:\/\/[^\s"'<>()]+?\/pull\/(\d+)(?=[/?#.,;:\s"'<>()]|$)/g;
const MAX_TRACKED_PRS = 10;

/** True when a bash command invokes `gh pr create`. */
export function isGhPrCreateCommand(command: string): boolean {
  return GH_PR_CREATE_RE.test(command);
}

/** True when the `gh pr create` segment of `command` passes `--draft` or `-d`. */
function isDraftPrCreateCommand(command: string): boolean {
  const match = GH_PR_CREATE_RE.exec(command);
  if (match === null) return false;
  // Isolate the `gh pr create ...` invocation up to the next shell command separator.
  const rest = command.slice(match.index + match[0].length);
  const segEnd = rest.search(/(?:&&|\|\||[;|\n])/);
  const segment = segEnd === -1 ? rest : rest.slice(0, segEnd);
  // Strip quoted strings so `--draft` / `-d` inside `--title` or `--body` does not match.
  const unquoted = segment.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, " ");
  return GH_PR_DRAFT_RE.test(unquoted);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractToolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!isObject(result)) return "";
  if (Array.isArray(result.content)) {
    const parts: string[] = [];
    for (const block of result.content) {
      if (isObject(block) && block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    return parts.join("\n");
  }
  return "";
}

interface ExtractedPrUrl {
  number: number;
  repoWebUrl: string;
  canonicalUrl: string;
}

function extractPrUrls(text: string): ExtractedPrUrl[] {
  const found: ExtractedPrUrl[] = [];
  const seen = new Set<string>();
  PR_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PR_URL_RE.exec(text)) !== null) {
    const rawUrl = match[0];
    const numStr = match[1];
    if (rawUrl === undefined || numStr === undefined) continue;
    const number = Number(numStr);
    if (!Number.isInteger(number) || number <= 0) continue;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    const pullIdx = parsed.pathname.lastIndexOf(`/pull/${numStr}`);
    if (pullIdx <= 0) continue;
    const repoPath = parsed.pathname.slice(0, pullIdx).replace(/^\/+/, "").replace(/\/+$/, "");
    if (parsed.hostname === "" || repoPath === "") continue;
    const repoWebUrl = `https://${parsed.hostname}/${repoPath}`.toLowerCase();
    const canonicalUrl = `https://${parsed.hostname}/${repoPath}/pull/${number}`;
    const key = `${repoWebUrl}#${number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ number, repoWebUrl, canonicalUrl });
  }
  return found;
}

async function defaultResolveRepoWebUrls(projectCwd: string): Promise<readonly string[]> {
  try {
    const stdout = await git(projectCwd, ["remote", "-v"]);
    const urls = new Set<string>();
    for (const line of stdout.split("\n")) {
      const match = /^\S+\s+(\S+)(?:\s|$)/.exec(line.trim());
      if (match === null) continue;
      const web = parseRemoteWebUrl(match[1] ?? "");
      if (web !== null) urls.add(web.toLowerCase());
    }
    return [...urls];
  } catch {
    return [];
  }
}

/**
 * Watches rpc-ui `bash` tool executions for `gh pr create` so pull requests
 * created in checkout sessions (and worktree sessions, before turn end) are
 * linked immediately on `OwnedSessionRecord.pullRequests` and refreshed by
 * `PullRequestPoller`.
 */
export class PullRequestCreationTracker implements FrameObserver {
  private readonly pendingCalls = new Map<string, Map<string, PendingPrCreate>>();
  private readonly resolveRepoWebUrls: (projectCwd: string) => Promise<readonly string[]>;

  constructor(private readonly deps: PullRequestCreationTrackerDeps) {
    this.resolveRepoWebUrls = deps.resolveRepoWebUrls ?? defaultResolveRepoWebUrls;
  }

  onFrame(tabId: string, frame: RpcFrame, entry: LiveEntry): void {
    if (entry.kind !== "rpc-ui") return;
    if (frame.type === "tool_execution_start") {
      if (frame.toolName !== "bash") return;
      const toolCallId = frame.toolCallId;
      const args = frame.args;
      if (typeof toolCallId !== "string" || !isObject(args) || typeof args.command !== "string") return;
      if (!isGhPrCreateCommand(args.command)) return;
      let calls = this.pendingCalls.get(tabId);
      if (calls === undefined) {
        calls = new Map<string, PendingPrCreate>();
        this.pendingCalls.set(tabId, calls);
      }
      calls.set(toolCallId, { draft: isDraftPrCreateCommand(args.command) });
      return;
    }

    if (frame.type === "tool_execution_end") {
      const toolCallId = frame.toolCallId;
      if (typeof toolCallId !== "string") return;
      const calls = this.pendingCalls.get(tabId);
      if (calls === undefined) return;
      const pending = calls.get(toolCallId);
      if (pending === undefined) return;
      calls.delete(toolCallId);
      if (calls.size === 0) this.pendingCalls.delete(tabId);
      if (frame.isError === true) return;
      const text = extractToolResultText(frame.result);
      const candidates = extractPrUrls(text);
      if (candidates.length === 0) return;
      void this.capture(tabId, candidates, pending.draft).catch((err) => {
        console.warn(`[pull-requests] ${tabId}: failed to capture created PR:`, err);
      });
    }
  }

  onExit(tabId: string): void {
    this.pendingCalls.delete(tabId);
  }

  dispose(tabId: string): void {
    this.pendingCalls.delete(tabId);
  }

  private async capture(tabId: string, candidates: readonly ExtractedPrUrl[], draft: boolean): Promise<void> {
    const initial = this.deps.sessions().find((s) => s.tabId === tabId);
    if (initial === undefined || initial.chat) return;
    const repoOrigins = new Set(
      (await this.resolveRepoWebUrls(initial.projectCwd)).map((u) => u.toLowerCase()),
    );
    if (repoOrigins.size === 0) return;

    const matched = candidates.filter((c) => repoOrigins.has(c.repoWebUrl));
    if (matched.length === 0) return;

    // Re-read the record after awaiting git remote resolution.
    const record = this.deps.sessions().find((s) => s.tabId === tabId);
    if (record === undefined || record.chat) return;

    const existingNumbers = new Set(record.pullRequests.map((l) => l.number));
    const additions: PullRequestLink[] = [];
    for (const item of matched) {
      if (existingNumbers.has(item.number)) continue;
      existingNumbers.add(item.number);
      additions.push({
        number: item.number,
        url: item.canonicalUrl,
        state: draft ? "draft" : "open",
        checks: null,
      });
    }
    if (additions.length === 0) return;

    const next = [...additions.reverse(), ...record.pullRequests].slice(0, MAX_TRACKED_PRS);
    this.deps.updateSession(tabId, { pullRequests: next });
    this.deps.broadcast();
    this.deps.onPullRequestCaptured?.(tabId);
  }
}

import { execFile } from "node:child_process";
import { withoutAppImageRuntime } from "./appimage-env";
import { withoutAgentEnv } from "./child-env";
import { git } from "./git";
import { branchPushRepository } from "./pr-url";
import type { GitRunner } from "./branches";
import type { PullRequestChecks, PullRequestLink, PullRequestState } from "./types";

/**
 * Pull requests linked to sessions (issue #985). omp-ui still holds no token
 * (the #414 rule): the lookup shells out to the user's own `gh`, which owns
 * authentication, host selection (github.com or a GitHub Enterprise host the
 * user logged into) and base-repository resolution. One GraphQL call answers
 * every branch of one repository; a branch with no PR answers an empty list.
 */

/** Branches per GraphQL call; one alias each. */
export const PR_BRANCHES_PER_QUERY = 40;
/** Total aliases (branch + number) per GraphQL call. */
export const PR_ALIASES_PER_QUERY = PR_BRANCHES_PER_QUERY;
/** Newest PRs kept per branch. */
const PRS_PER_BRANCH = 10;
const GH_TIMEOUT_MS = 20_000;

/**
 * Why a repository yielded no answer. `unauthenticated`: gh has no login for
 * the host (gh exits 4). `not-github`: no remote points at a host gh knows —
 * GitLab, a bare path, a host never logged into. `missing`: gh is not
 * installed. `failed`: anything else (a GitHub 5xx, a timeout, a bad answer),
 * which the next poll may not repeat.
 */
export type PullRequestLookupFailure = "unauthenticated" | "not-github" | "missing" | "failed";

export type PullRequestLookup =
  | { ok: true; byBranch: Map<string, PullRequestLink[]> }
  | { ok: false; reason: PullRequestLookupFailure; detail: string };

export type RepositoryPullRequestLookup =
  | {
      ok: true;
      byBranch: Map<string, PullRequestLink[]>;
      byNumber: Map<number, PullRequestLink>;
    }
  | { ok: false; reason: PullRequestLookupFailure; detail: string };

export interface GhResult {
  /** Exit code; null when the process never ran or was killed. */
  code: number | null;
  /** gh is not installed (spawn ENOENT). */
  missing?: boolean;
  stdout: string;
  stderr: string;
}

export type GhRunner = (cwd: string, args: string[]) => Promise<GhResult>;

/** Runs the user's `gh` in `cwd`, never prompting and never rejecting. Executor
 *  form: core's lib target predates `Promise.withResolvers`. */
export const runGh: GhRunner = (cwd, args) =>
  new Promise((resolve) => {
    execFile(
      "gh",
      args,
      {
        cwd,
        env: Object.assign(withoutAgentEnv(withoutAppImageRuntime()), {
          GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1",
        }),
        timeout: GH_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        // A numeric code is the exit status; ENOENT and kills carry none.
        const code = "code" in error && typeof error.code === "number" ? error.code : null;
        const missing = "code" in error && error.code === "ENOENT";
        resolve({ code, missing, stdout: stdout ?? "", stderr: stderr || error.message });
      },
    );
  });

function isPullRequestState(value: unknown): value is PullRequestState {
  return value === "open" || value === "draft" || value === "merged" || value === "closed";
}

function isPullRequestChecks(value: unknown): value is PullRequestChecks {
  return value === null || value === "passing" || value === "failing" || value === "pending";
}

function parseCommitOid(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[0-9a-f]{40,64}$/i.test(raw) ? raw.toLowerCase() : undefined;
}

function parseMergedAt(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

/** True when the record has linked PRs and every one of them is merged. */
export function allPullRequestsMerged(links: readonly PullRequestLink[]): boolean {
  return links.length > 0 && links.every((link) => link.state === "merged");
}

/** Persisted links: a malformed entry drops only itself; a non-array is []. */
export function parsePullRequestLinks(raw: unknown): PullRequestLink[] {
  if (!Array.isArray(raw)) return [];
  const links: PullRequestLink[] = [];
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    const { number, url, state } = entry;
    const checks = entry.checks ?? null;
    if (typeof number !== "number" || !Number.isInteger(number) || typeof url !== "string") continue;
    if (!isPullRequestState(state) || !isPullRequestChecks(checks)) continue;
    const headRefOid = parseCommitOid(entry.headRefOid);
    const mergedAtMs =
      typeof entry.mergedAtMs === "number" && Number.isFinite(entry.mergedAtMs)
        ? entry.mergedAtMs
        : undefined;
    links.push({
      number,
      url,
      state,
      checks,
      ...(headRefOid !== undefined ? { headRefOid } : {}),
      ...(mergedAtMs !== undefined ? { mergedAtMs } : {}),
    });
  }
  return links;
}

const PR_NODE_FIELDS =
  "number url state isDraft mergedAt headRefOid commits(last:1){nodes{commit{statusCheckRollup{state}}}}";

function repositoryQuery(branchCount: number, numberCount: number): string {
  const vars: string[] = [];
  const fields: string[] = [];
  for (let i = 0; i < branchCount; i++) {
    vars.push(`,$h${i}:String!`);
    fields.push(
      `b${i}:pullRequests(headRefName:$h${i},first:${PRS_PER_BRANCH},orderBy:{field:CREATED_AT,direction:DESC})` +
        `{nodes{${PR_NODE_FIELDS} headRepository{nameWithOwner}}}`,
    );
  }
  for (let j = 0; j < numberCount; j++) {
    vars.push(`,$n${j}:Int!`);
    fields.push(`n${j}:pullRequest(number:$n${j}){${PR_NODE_FIELDS}}`);
  }
  return `query($owner:String!,$name:String!${vars.join("")}){repository(owner:$owner,name:$name){${fields.join(" ")}}}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** GitHub's rollup state to the chip's three answers; null = no checks reported. */
function checksOf(node: Record<string, unknown>): PullRequestChecks {
  const commits = isObject(node.commits) && Array.isArray(node.commits.nodes) ? node.commits.nodes : [];
  const last = commits.at(-1);
  const commit = isObject(last) && isObject(last.commit) ? last.commit : null;
  const rollup = commit !== null && isObject(commit.statusCheckRollup) ? commit.statusCheckRollup.state : null;
  switch (rollup) {
    case "SUCCESS":
      return "passing";
    case "FAILURE":
    case "ERROR":
      return "failing";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return null;
  }
}

function stateOf(node: Record<string, unknown>): PullRequestState | null {
  switch (node.state) {
    case "OPEN":
      return node.isDraft === true ? "draft" : "open";
    case "MERGED":
      return "merged";
    case "CLOSED":
      return "closed";
    default:
      return null;
  }
}

/**
 * One alias's nodes to links. `headRepo` (lowercased `owner/repo`) drops a
 * same-named branch from someone else's fork; null keeps every node.
 */
export function parsePullRequestNodes(nodes: unknown, headRepo: string | null): PullRequestLink[] {
  if (!Array.isArray(nodes)) return [];
  const links: PullRequestLink[] = [];
  for (const node of nodes) {
    if (!isObject(node)) continue;
    const state = stateOf(node);
    if (state === null || typeof node.number !== "number" || typeof node.url !== "string") continue;
    if (!/^https?:\/\//.test(node.url)) continue;
    if (headRepo !== null) {
      const owner = isObject(node.headRepository) ? node.headRepository.nameWithOwner : null;
      if (typeof owner !== "string" || owner.toLowerCase() !== headRepo) continue;
    }
    const headRefOid = parseCommitOid(node.headRefOid);
    const mergedAtMs = state === "merged" ? parseMergedAt(node.mergedAt) : undefined;
    links.push({
      number: node.number,
      url: node.url,
      state,
      checks: checksOf(node),
      ...(headRefOid !== undefined ? { headRefOid } : {}),
      ...(mergedAtMs !== undefined ? { mergedAtMs } : {}),
    });
  }
  return links;
}

function classify(result: GhResult): { reason: PullRequestLookupFailure; detail: string } {
  const detail = result.stderr.trim().split("\n")[0] ?? "";
  if (result.missing === true) return { reason: "missing", detail };
  if (result.code === 4) return { reason: "unauthenticated", detail };
  if (/known GitHub host|no git remotes|not a git repository/i.test(result.stderr)) return { reason: "not-github", detail };
  return { reason: "failed", detail };
}

function extractRepository(stdout: string): { ok: true; repository: Record<string, unknown> } | { ok: false; detail: string } {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const data = isObject(parsed) && isObject(parsed.data) ? parsed.data : null;
    if (data === null || !isObject(data.repository)) return { ok: false, detail: "no repository in the answer" };
    return { ok: true, repository: data.repository };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

type AliasItem = { kind: "branch"; branch: string } | { kind: "number"; number: number };

/**
 * Batches branch-based (`pullRequests(headRefName:)`) and number-based
 * (`pullRequest(number:)`) lookups for one repository into the fewest
 * `gh api graphql` calls (at most `PR_ALIASES_PER_QUERY` aliases per call).
 */
export async function listRepositoryPullRequests(
  cwd: string,
  request: { branches?: readonly string[]; numbers?: readonly number[] },
  deps: { runGh?: GhRunner; runGit?: GitRunner } = {},
): Promise<RepositoryPullRequestLookup> {
  const gh = deps.runGh ?? runGh;
  const runGit = deps.runGit ?? git;
  const byBranch = new Map<string, PullRequestLink[]>();
  const byNumber = new Map<number, PullRequestLink>();

  const items: AliasItem[] = [];
  for (const branch of new Set(request.branches ?? [])) {
    items.push({ kind: "branch", branch });
  }
  for (const number of new Set(request.numbers ?? [])) {
    if (Number.isInteger(number) && number > 0) {
      items.push({ kind: "number", number });
    }
  }

  for (let start = 0; start < items.length; start += PR_ALIASES_PER_QUERY) {
    const chunk = items.slice(start, start + PR_ALIASES_PER_QUERY);
    const chunkBranches: string[] = [];
    const chunkNumbers: number[] = [];
    for (const item of chunk) {
      if (item.kind === "branch") chunkBranches.push(item.branch);
      else chunkNumbers.push(item.number);
    }

    const args = ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}"];
    chunkBranches.forEach((branch, i) => args.push("-f", `h${i}=${branch}`));
    chunkNumbers.forEach((number, j) => args.push("-F", `n${j}=${number}`));
    args.push("-f", `query=${repositoryQuery(chunkBranches.length, chunkNumbers.length)}`);

    const result = await gh(cwd, args);
    const extracted = extractRepository(result.stdout);
    if (!extracted.ok) {
      if (result.code !== 0) return { ok: false, ...classify(result) };
      return { ok: false, reason: "failed", detail: extracted.detail };
    }
    const { repository } = extracted;

    if (chunkBranches.length > 0) {
      const heads = await Promise.all(chunkBranches.map((branch) => branchPushRepository(cwd, branch, runGit)));
      chunkBranches.forEach((branch, i) => {
        const alias = repository[`b${i}`];
        const links = parsePullRequestNodes(isObject(alias) ? alias.nodes : null, heads[i] ?? null);
        if (links.length > 0) byBranch.set(branch, links);
      });
    }

    chunkNumbers.forEach((number, j) => {
      const alias = repository[`n${j}`];
      const [link] = parsePullRequestNodes(alias === null || alias === undefined ? [] : [alias], null);
      if (link !== undefined) byNumber.set(number, link);
    });
  }

  return { ok: true, byBranch, byNumber };
}

/**
 * Every PR whose head is one of `branches` in the repository checked out at
 * `cwd`, newest first per branch. A branch absent from the answer has none.
 */
export async function listBranchPullRequests(
  cwd: string,
  branches: readonly string[],
  deps: { runGh?: GhRunner; runGit?: GitRunner } = {},
): Promise<PullRequestLookup> {
  const result = await listRepositoryPullRequests(cwd, { branches }, deps);
  if (!result.ok) return result;
  return { ok: true, byBranch: result.byBranch };
}

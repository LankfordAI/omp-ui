import { describe, expect, it } from "vitest";
import {
  allPullRequestsMerged,
  listBranchPullRequests,
  listRepositoryPullRequests,
  parsePullRequestLinks,
  PR_ALIASES_PER_QUERY,
  type GhRunner,
} from "./pull-requests";
import type { GitRunner } from "./branches";

const node = (patch: Record<string, unknown> = {}) => ({
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  state: "OPEN",
  isDraft: false,
  headRepository: { nameWithOwner: "acme/app" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  ...patch,
});

// origin is the only remote and pushes to acme/app.
const runGit: GitRunner = async (_cwd, args) => {
  if (args[0] === "rev-parse") return "/repo\n";
  if (args[0] === "config") return "";
  if (args[0] === "remote" && args[1] === "get-url") return "git@github.com:acme/app.git\n";
  if (args[0] === "remote") return "origin\n";
  throw new Error(`unexpected git ${args.join(" ")}`);
};

describe("listBranchPullRequests (issue #985)", () => {
  it("maps each branch alias to links, drops same-named fork heads, and reads checks", async () => {
    const gh: GhRunner = async () => ({
      code: 0,
      stderr: "",
      stdout: JSON.stringify({
        data: {
          repository: {
            b0: { nodes: [node(), node({ number: 9, headRepository: { nameWithOwner: "someone/app" } })] },
            b1: { nodes: [node({ number: 3, state: "MERGED", mergedAt: "2026-12-18T06:47:01Z", commits: { nodes: [] } })] },
            b2: { nodes: [] },
          },
        },
      }),
    });
    const answer = await listBranchPullRequests("/repo", ["feat", "done", "none"], { runGh: gh, runGit });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.byBranch.get("feat")).toEqual([
      { number: 7, url: "https://github.com/acme/app/pull/7", state: "open", checks: "failing" },
    ]);
    expect(answer.byBranch.get("done")).toEqual([
      {
        number: 3,
        url: "https://github.com/acme/app/pull/7",
        state: "merged",
        checks: null,
        mergedAtMs: Date.parse("2026-12-18T06:47:01Z"),
      },
    ]);
    expect(answer.byBranch.has("none")).toBe(false);
  });

  it("extracts lowercased headRefOid and omits absent or malformed values", async () => {
    const upperSha = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";
    let capturedQuery = "";
    const gh: GhRunner = async (_cwd, args) => {
      capturedQuery = args.find((a) => a.startsWith("query=")) ?? "";
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          data: {
            repository: {
              b0: {
                nodes: [
                  node({ number: 10, state: "MERGED", headRefOid: upperSha }),
                  node({ number: 11, state: "MERGED", headRefOid: "not-a-sha" }),
                  node({ number: 12, state: "MERGED" }),
                ],
              },
            },
          },
        }),
      };
    };
    const answer = await listBranchPullRequests("/repo", ["feat"], { runGh: gh, runGit });
    expect(capturedQuery).toContain("mergedAt");
    expect(capturedQuery).toContain("headRefOid");
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.byBranch.get("feat")).toEqual([
      { number: 10, url: "https://github.com/acme/app/pull/7", state: "merged", checks: "failing", headRefOid: upperSha.toLowerCase() },
      { number: 11, url: "https://github.com/acme/app/pull/7", state: "merged", checks: "failing" },
      { number: 12, url: "https://github.com/acme/app/pull/7", state: "merged", checks: "failing" },
    ]);
  });

  it("reports a logged-out gh and a non-GitHub remote as distinct failures", async () => {
    const loggedOut: GhRunner = async () => ({ code: 4, stdout: "", stderr: "gh: To use GitHub CLI in automation, set the GH_TOKEN environment variable.\n" });
    expect(await listBranchPullRequests("/repo", ["a"], { runGh: loggedOut, runGit })).toMatchObject({ ok: false, reason: "unauthenticated" });
    const gitlab: GhRunner = async () => ({
      code: 1,
      stdout: "",
      stderr: "none of the git remotes configured for this repository point to a known GitHub host.",
    });
    expect(await listBranchPullRequests("/repo", ["a"], { runGh: gitlab, runGit })).toMatchObject({ ok: false, reason: "not-github" });
  });
});

describe("parsePullRequestLinks", () => {
  it("drops malformed entries, preserves valid headRefOid and mergedAtMs, and drops malformed values without dropping the link", () => {
    const validSha = "0123456789ABCDEF0123456789abcdef01234567";
    expect(
      parsePullRequestLinks([
        { number: 1, url: "https://x/1", state: "merged", checks: null, headRefOid: validSha, mergedAtMs: 1_700_000_000_000 },
        { number: "2", url: "https://x/2", state: "open", checks: null },
        { number: 3, url: "https://x/3", state: "weird", checks: null },
        { number: 4, url: "https://x/4", state: "draft", headRefOid: "short" },
        { number: 5, url: "https://x/5", state: "merged", checks: null, mergedAtMs: "not-a-number" },
        { number: 6, url: "https://x/6", state: "merged", checks: null, mergedAtMs: NaN },
        { number: 7, url: "https://x/7", state: "merged", checks: null, mergedAtMs: 0 },
      ]),
    ).toEqual([
      {
        number: 1,
        url: "https://x/1",
        state: "merged",
        checks: null,
        headRefOid: validSha.toLowerCase(),
        mergedAtMs: 1_700_000_000_000,
      },
      { number: 4, url: "https://x/4", state: "draft", checks: null },
      { number: 5, url: "https://x/5", state: "merged", checks: null },
      { number: 6, url: "https://x/6", state: "merged", checks: null },
      { number: 7, url: "https://x/7", state: "merged", checks: null, mergedAtMs: 0 },
    ]);
    expect(parsePullRequestLinks("nope")).toEqual([]);
  });
});

describe("allPullRequestsMerged", () => {
  it("is true only when non-empty and every link is merged", () => {
    const merged = { number: 1, url: "https://x/1", state: "merged" as const, checks: null };
    const open = { number: 2, url: "https://x/2", state: "open" as const, checks: null };
    expect(allPullRequestsMerged([])).toBe(false);
    expect(allPullRequestsMerged([merged])).toBe(true);
    expect(allPullRequestsMerged([merged, open])).toBe(false);
  });
});

describe("listRepositoryPullRequests", () => {
  it("batches both branches and numbers in a single GraphQL call", async () => {
    const calls: string[][] = [];
    const gh: GhRunner = async (_cwd, args) => {
      calls.push(args);
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          data: {
            repository: {
              b0: { nodes: [node({ number: 7, url: "https://github.com/acme/app/pull/7" })] },
              n0: node({
                number: 42,
                url: "https://github.com/acme/app/pull/42",
                state: "MERGED",
                mergedAt: "2026-12-19T10:00:00Z",
                commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
              }),
            },
          },
        }),
      };
    };
    const answer = await listRepositoryPullRequests(
      "/repo",
      { branches: ["feat"], numbers: [42] },
      { runGh: gh, runGit },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("h0=feat");
    expect(calls[0]).toContain("n0=42");
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.byBranch.get("feat")).toEqual([
      { number: 7, url: "https://github.com/acme/app/pull/7", state: "open", checks: "failing" },
    ]);
    expect(answer.byNumber.get(42)).toEqual({
      number: 42,
      url: "https://github.com/acme/app/pull/42",
      state: "merged",
      checks: "passing",
      mergedAtMs: Date.parse("2026-12-19T10:00:00Z"),
    });
  });

  it("consumes valid aliases when a PR number returns null with a partial GraphQL error", async () => {
    const gh: GhRunner = async () => ({
      code: 1,
      stderr: "gh: Could not resolve to a PullRequest with the number of 999.",
      stdout: JSON.stringify({
        data: {
          repository: {
            n0: node({ number: 12, url: "https://github.com/acme/app/pull/12", state: "OPEN", isDraft: true }),
            n1: null,
          },
        },
        errors: [{ type: "NOT_FOUND", path: ["repository", "n1"], message: "Could not resolve to a PullRequest" }],
      }),
    });
    const answer = await listRepositoryPullRequests("/repo", { numbers: [12, 999] }, { runGh: gh, runGit });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.byNumber.get(12)).toEqual({
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      state: "draft",
      checks: "failing",
    });
    expect(answer.byNumber.has(999)).toBe(false);
  });

  it("chunks combined branch + number aliases at PR_ALIASES_PER_QUERY", async () => {
    const calls: string[][] = [];
    const branches = Array.from({ length: PR_ALIASES_PER_QUERY - 5 }, (_, i) => `b-${i}`);
    const numbers = Array.from({ length: 10 }, (_, i) => 100 + i);
    const gh: GhRunner = async (_cwd, args) => {
      calls.push(args);
      const repo: Record<string, unknown> = {};
      for (const arg of args) {
        if (arg.startsWith("h")) {
          const [key] = arg.split("=");
          repo[`b${key!.slice(1)}`] = { nodes: [] };
        } else if (arg.startsWith("n")) {
          const [key, val] = arg.split("=");
          const num = Number(val);
          repo[`n${key!.slice(1)}`] = node({ number: num, url: `https://github.com/acme/app/pull/${num}` });
        }
      }
      return { code: 0, stderr: "", stdout: JSON.stringify({ data: { repository: repo } }) };
    };
    const answer = await listRepositoryPullRequests("/repo", { branches, numbers }, { runGh: gh, runGit });
    expect(calls).toHaveLength(2);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.byNumber.size).toBe(10);
    expect(answer.byNumber.get(109)?.number).toBe(109);
  });
});

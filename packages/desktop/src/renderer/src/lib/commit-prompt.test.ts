import { describe, expect, it } from "vitest";
import { commitPrompt, commitPushTarget, type CommitPromptInput } from "./commit-prompt";

const input: CommitPromptInput = {
  action: "commit",
  cwd: "/repo",
  branch: "feat/x",
  upstreamRef: "origin/feat/x",
  upstreamRemote: "origin",
  defaultRemote: "origin",
  defaultBranch: "main",
};

describe("commitPushTarget", () => {
  it("never pushes a feature branch to the default branch it was cut from", () => {
    const target = (branch: string, upstreamRef: string | null, upstreamRemote: string | null = "origin") =>
      commitPushTarget(branch, { upstreamRef, upstreamRemote });
    expect(target("feat/x", "origin/main")).toBeNull();
    expect(target("feat/x", "origin/feat/x")).toBe("origin/feat/x");
    expect(target("main", "origin/main")).toBe("origin/main");
    expect(target("x", "team/fork/x", "team/fork")).toBe("team/fork/x");
    // A shared suffix is not the same branch.
    expect(target("x", "origin/feat-x")).toBeNull();
    expect(target("x", "origin/feat/x")).toBeNull();
    // A local upstream (remote ".") is no push target.
    expect(target("x", "x", ".")).toBeNull();
    expect(target("feat/x", null, null)).toBeNull();
  });
});

describe("commitPrompt", () => {
  it("a plain commit forbids pushing", () => {
    const text = commitPrompt(input);
    expect(text).toContain("Do not push");
    expect(text).not.toContain("git push");
    expect(text).not.toContain("6. Open a pull request");
  });

  it("publishes an unpublished branch under its own name and opens the pull request", () => {
    const text = commitPrompt({ ...input, action: "commit-push-pr", upstreamRef: "origin/main" });
    expect(text).toContain("git push -u origin feat/x");
    expect(text).toContain("6. Open a pull request into");
  });

  it("pushes to the branch's own upstream", () => {
    expect(commitPrompt({ ...input, action: "commit-push" })).toMatch(/5\. Push the branch to .*origin\/feat\/x/);
  });
});

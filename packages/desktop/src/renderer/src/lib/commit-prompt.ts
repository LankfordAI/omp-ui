// The commit request the session card and Diff pane send to a session's agent.
import { withoutAccidentalKeywords } from "@omp-ui/core/magic-keywords";

export type CommitAction = "commit" | "commit-push" | "commit-push-pr";

export interface CommitPromptInput {
  action: CommitAction;
  cwd: string;
  branch: string;
  upstreamRef: string | null;
  upstreamRemote: string | null;
  defaultRemote: string | null;
  defaultBranch: string | null;
}

/**
 * The remote branch a push goes to, or null when the branch must be published
 * under its own name first. A branch cut from `origin/main` inherits that as
 * its upstream, and pushing there would land the work on the default branch,
 * so only an upstream of the same name counts (git's `push.default=simple`).
 */
export function commitPushTarget(
  branch: string,
  { upstreamRef, upstreamRemote }: Pick<CommitPromptInput, "upstreamRef" | "upstreamRemote">,
): string | null {
  return upstreamRef === `${upstreamRemote}/${branch}` ? upstreamRef : null;
}

export function commitPrompt(input: CommitPromptInput): string {
  const { action, cwd, branch, defaultRemote, defaultBranch } = input;
  const target = commitPushTarget(branch, input);
  return withoutAccidentalKeywords((q) => {
    const lines = [
      `Commit all uncommitted work in this checkout: ${q.inline(cwd)}, on branch ${q.inline(branch)}.`,
      "",
      "1. Run `git status` and read the full diff, including untracked files. If there is",
      "   nothing to commit, say so and stop.",
      "2. If an untracked file looks like a secret, a credential, or generated output that",
      "   should be ignored, stop and ask before staging anything.",
      "3. From the repository root, stage everything with `git add -A` and make one commit.",
      "   Follow this repository's commit message conventions: check its agent instructions",
      "   and recent `git log`. Say what changed and why.",
      "4. Let the hooks run. If one fails, fix only what it reports and try again. Never use",
      "   `--no-verify`, and do not amend, rebase, or reset.",
    ];
    if (action === "commit") {
      lines.push("5. Do not push and do not open a pull request.");
    } else {
      lines.push(
        target !== null
          ? `5. Push the branch to ${q.inline(target)}.`
          : `5. Publish the branch with ${q.inline(`git push -u ${defaultRemote ?? "origin"} ${branch}`)}.`,
        "   Never force-push. If the push is rejected, stop and report it.",
      );
    }
    if (action === "commit-push-pr" && defaultBranch !== null) {
      lines.push(
        `6. Open a pull request into ${q.inline(defaultBranch)}. If one is already open`,
        "   for this branch, leave it as it is.",
      );
    }
    lines.push(
      "",
      "Finish with the commit hash, its subject line, and the pull request link if there is one.",
    );
    return lines.join("\n");
  });
}

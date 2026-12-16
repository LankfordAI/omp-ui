import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, probeGitWorkTree } from "./git";

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function fixtureCommand(name: string, source: string): { cwd: string; env: NodeJS.ProcessEnv } {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "git-test-"));
  cleanups.push(cwd);
  const bin = path.join(cwd, "bin");
  fs.mkdirSync(bin);
  const command = path.join(bin, `git-${name}`);
  fs.writeFileSync(command, `#!${process.execPath}\n${source}\n`);
  fs.chmodSync(command, 0o755);
  return {
    cwd,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
  };
}

describe("git", () => {
  it("does not hand agent credentials from Git overlays to repository helpers", async () => {
    const fixture = fixtureCommand("fixture-env", `process.stdout.write(JSON.stringify([
      "OMP_UI_AGENT_PEER_TEST" in process.env, process.env.GIT_TERMINAL_PROMPT
    ]));`);
    const env = { ...fixture.env, OMP_UI_AGENT_PEER_TEST: "private", GIT_TERMINAL_PROMPT: "0" };
    const result = await git(fixture.cwd, ["fixture-env"], { env });
    expect(JSON.parse(result)).toEqual([false, "0"]);
  });

  it("normalizes trimmed stderr into a plain Error message", async () => {
    const fixture = fixtureCommand(
      "fixture-fail",
      'process.stderr.write("  normalized failure  \\n\\n"); process.exit(7);',
    );

    let failure: unknown;
    try {
      await git(fixture.cwd, ["fixture-fail"], { env: fixture.env });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("normalized failure");
    expect(Object.prototype.hasOwnProperty.call(failure, "code")).toBe(false);
  });

  it("reports the command and configured deadline when Git times out", async () => {
    // This integration exercises child_process's real timeout; fake timers cannot drive the OS process.
    const fixture = fixtureCommand(
      "fixture-hang",
      "setTimeout(() => process.exit(0), 100);",
    );

    await expect(
      git(os.tmpdir(), ["fixture-hang"], { timeoutMs: 20, env: fixture.env }),
    ).rejects.toThrow("git fixture-hang timed out after 20 ms");
  });
});

describe("probeGitWorkTree (#1581)", () => {
  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    cleanups.push(dir);
    return dir;
  }

  it("returns isGitRepo: true and the HEAD OID for a committed git repo", async () => {
    const dir = makeTempDir("git-probe-committed-");
    await git(dir, ["init"]);
    await git(dir, ["config", "user.email", "test@example.com"]);
    await git(dir, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
    await git(dir, ["add", "a.txt"]);
    await git(dir, ["commit", "-m", "init"]);

    const probed = await probeGitWorkTree(dir);
    expect(probed.isGitRepo).toBe(true);
    expect(probed.headCommit).toMatch(/^[0-9a-f]{40,64}$/i);
  });

  it("returns isGitRepo: true and headCommit: null for an unborn git repo", async () => {
    const dir = makeTempDir("git-probe-unborn-");
    await git(dir, ["init"]);

    expect(await probeGitWorkTree(dir)).toEqual({ isGitRepo: true, headCommit: null });
  });

  it("returns isGitRepo: false and headCommit: null for a bare git repo", async () => {
    const dir = makeTempDir("git-probe-bare-");
    await git(dir, ["init", "--bare"]);

    expect(await probeGitWorkTree(dir)).toEqual({ isGitRepo: false, headCommit: null });
  });

  it("returns isGitRepo: false and headCommit: null for a plain non-git directory", async () => {
    const dir = makeTempDir("git-probe-plain-");

    expect(await probeGitWorkTree(dir)).toEqual({ isGitRepo: false, headCommit: null });
  });
});

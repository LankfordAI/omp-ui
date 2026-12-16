import * as os from "node:os";
import { describe, expect, it } from "vitest";
import { runSecretExec } from "./secret-exec";

const NODE = process.execPath;

describe("runSecretExec (ADR-0105)", () => {
  it("runs with shell: false so shell metacharacters are passed literally", async () => {
    const res = await runSecretExec(
      {
        name: "tok",
        reason: null,
        argv: [NODE, "-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "a;echo pwned", "$(whoami)", "|cat"],
        cwd: null,
        deliver: { kind: "env", envVar: "MY_TEST_SECRET" },
        timeoutMs: 10_000,
      },
      Buffer.from("super-secret-canary-123"),
      { sessionCwd: os.tmpdir() },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual(["a;echo pwned", "$(whoami)", "|cat"]);
  });

  it("delivers exact bytes to stdin with and without trailing newline and scrubs echoed canary", async () => {
    const canary = "  stdin-canary-secret-42  ";
    const buf = Buffer.from(canary, "utf8");

    const withNl = await runSecretExec(
      {
        name: "stdin-nl",
        reason: null,
        argv: [
          NODE,
          "-e",
          `const data = require('fs').readFileSync(0, 'utf8');
           process.stdout.write('len=' + data.length + ' endsNl=' + data.endsWith('\\n') + ' echo=' + data);
           process.stderr.write('err=' + Buffer.from(data.slice(0, -1)).toString('base64'));`,
        ],
        cwd: null,
        deliver: { kind: "stdin", appendNewline: true },
        timeoutMs: 10_000,
      },
      buf,
      { sessionCwd: os.tmpdir() },
    );
    expect(withNl.ok).toBe(true);
    if (!withNl.ok) return;
    expect(withNl.exitCode).toBe(0);
    expect(withNl.stdout).toContain(`len=${canary.length + 1} endsNl=true echo=[REDACTED]`);
    expect(withNl.stdout).not.toContain(canary);
    expect(withNl.stderr).toBe("err=[REDACTED]");

    const withoutNl = await runSecretExec(
      {
        name: "stdin-raw",
        reason: null,
        argv: [
          NODE,
          "-e",
          "const data = require('fs').readFileSync(0, 'utf8'); process.stdout.write('len=' + data.length + ' endsNl=' + data.endsWith('\\n'));",
        ],
        cwd: null,
        deliver: { kind: "stdin", appendNewline: false },
        timeoutMs: 10_000,
      },
      buf,
      { sessionCwd: os.tmpdir() },
    );
    expect(withoutNl.ok).toBe(true);
    if (!withoutNl.ok) return;
    expect(withoutNl.stdout).toBe(`len=${canary.length} endsNl=false`);
  });

  it("delivers via validated env var while stripping provider API keys", async () => {
    const canary = "env-canary-secret-999";
    const res = await runSecretExec(
      {
        name: "env-secret",
        reason: null,
        argv: [
          NODE,
          "-e",
          "process.stdout.write(JSON.stringify({ hasSecret: process.env.DEPLOY_TOKEN === 'env-canary-secret-999', hasProvider: 'OPENAI_API_KEY' in process.env, hasAgent: 'OMP_UI_AGENT_MCP_TEST' in process.env, echoed: process.env.DEPLOY_TOKEN }))",
        ],
        cwd: null,
        deliver: { kind: "env", envVar: "DEPLOY_TOKEN" },
        timeoutMs: 10_000,
      },
      Buffer.from(canary, "utf8"),
      {
        sessionCwd: os.tmpdir(),
        env: { ...process.env, OPENAI_API_KEY: "sk-should-be-stripped", OMP_UI_AGENT_MCP_TEST: "private" },
      },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain(canary);
    expect(JSON.parse(res.stdout)).toEqual({
      hasSecret: true,
      hasProvider: false,
      hasAgent: false,
      echoed: "[REDACTED]",
    });
  });

  it("scrubs an echoed short secret from stdin before returning stdout", async () => {
    const secret = "abc12";
    const res = await runSecretExec(
      {
        name: "short-pin",
        reason: null,
        argv: [
          NODE,
          "-e",
          "const data = require('fs').readFileSync(0, 'utf8'); process.stdout.write('echo=' + data);",
        ],
        cwd: null,
        deliver: { kind: "stdin", appendNewline: false },
        timeoutMs: 10_000,
      },
      Buffer.from(secret, "utf8"),
      { sessionCwd: os.tmpdir() },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("echo=[REDACTED]");
    expect(res.stdout).not.toContain(secret);
  });

  it("kills the process tree on timeout and on AbortSignal", async () => {
    const timedOut = await runSecretExec(
      {
        name: "slow",
        reason: null,
        argv: [NODE, "-e", "setTimeout(() => {}, 30_000)"],
        cwd: null,
        deliver: { kind: "env", envVar: "UNUSED_SECRET" },
        timeoutMs: 250,
      },
      Buffer.from("secret-timeout-test"),
      { sessionCwd: os.tmpdir() },
    );
    expect(timedOut.ok).toBe(true);
    if (!timedOut.ok) return;
    expect(timedOut.timedOut).toBe(true);

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    const aborted = await runSecretExec(
      {
        name: "aborted",
        reason: null,
        argv: [NODE, "-e", "setTimeout(() => {}, 30_000)"],
        cwd: null,
        deliver: { kind: "env", envVar: "UNUSED_SECRET" },
        timeoutMs: 10_000,
      },
      Buffer.from("secret-abort-test"),
      { sessionCwd: os.tmpdir(), signal: ac.signal },
    );
    expect(aborted.ok).toBe(true);
    if (!aborted.ok) return;
    expect(aborted.aborted).toBe(true);
  });
});

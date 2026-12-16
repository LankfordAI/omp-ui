import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ptySpawn = vi.fn((...args: unknown[]) => {
  void args;
  return {
    pid: 4242,
    onData: () => ({ dispose: () => {} }),
    onExit: () => {},
    write: () => {},
    resize: () => {},
    kill: () => {},
  };
});
vi.mock("node-pty", () => ({ spawn: (...args: unknown[]) => ptySpawn(...args) as never }));

const dirs: string[] = [];

afterEach(() => {
  ptySpawn.mockClear();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

import { readEnvPath } from "./env-path";
import {
  defaultShell, normalizePtyKillSignal, ompLoginArgs, ompTuiArgs, ptyChunkToBuffer,
  spawnOmp, spawnOmpLogin, spawnOmpTui, spawnShell,
} from "./pty";

function spawnOmpArgs(opts: Omit<Parameters<typeof spawnOmp>[0], "lineageDir">): string[] {
  const lineageDir = fs.mkdtempSync(path.join(os.tmpdir(), "pty-lineage-"));
  dirs.push(lineageDir);
  spawnOmp({ ...opts, lineageDir });
  // Unix routes through the fd-sweep wrapper: the real argv is the tail
  // after the omp-fd-sweep sentinel (argv[1] is the omp path itself).
  const argv = ptySpawn.mock.lastCall![1] as string[];
  const sweep = argv.indexOf("omp-fd-sweep");
  return sweep === -1 ? argv : argv.slice(sweep + 2);
}

describe("spawnOmp args", () => {
  const base = {
    id: "tab-1",
    cwd: "/proj",
    ompPath: "/bin/omp",
    cols: 80,
    rows: 24,
  } as const;

  it("appends --resume after the lineage session dir", () => {
    const args = spawnOmpArgs({ ...base, resumeSessionId: "abc-123" });
    expect(args).toEqual([
      "--cwd",
      "/proj",
      "--session-dir",
      expect.stringContaining("pty-lineage-"),
      "--resume=abc-123",
    ]);
  });

  it("emits --restore instead of --resume when both ids are set (#872)", () => {
    const args = spawnOmpArgs({ ...base, resumeSessionId: "abc-123", restoreSessionId: "abc-123" });
    expect(args).toEqual([
      "--cwd",
      "/proj",
      "--session-dir",
      expect.stringContaining("pty-lineage-"),
      "--restore=abc-123",
    ]);
  });

  it("emits --restore alone for a restore without resume (#872)", () => {
    const args = spawnOmpArgs({ ...base, restoreSessionId: "def-456" });
    expect(args).toContain("--restore=def-456");
    expect(args.filter((a) => a.startsWith("--resume"))).toEqual([]);
  });

  it("passes --thinking auto after --model and omits it when unset (#843)", () => {
    // The overlay's defaultThinkingLevel key loses to the model catalog default in
    // omp's resolver, so --thinking is the only lever that sets omp's auto flag.
    expect(spawnOmpArgs({ ...base, model: "p/m", thinking: "auto", advisor: true })).toEqual([
      "--cwd",
      "/proj",
      "--session-dir",
      expect.stringContaining("pty-lineage-"),
      "--model",
      "p/m",
      "--thinking",
      "auto",
      "--advisor",
    ]);
    // Unset thinking leaves the argv byte-identical: the test above pins the full array.
  });
});

describe("defaultShell", () => {
  it("uses COMSPEC without shell arguments on Windows", () => {
    expect(defaultShell("win32", { COMSPEC: "C:\\Windows\\System32\\cmd.exe" })).toEqual({
      file: "C:\\Windows\\System32\\cmd.exe",
      args: [],
    });
  });

  it("falls back to cmd.exe when COMSPEC is absent", () => {
    expect(defaultShell("win32", {})).toEqual({ file: "cmd.exe", args: [] });
  });

  it("preserves the Unix login-shell invocation", () => {
    expect(defaultShell("linux", { SHELL: "/bin/zsh" })).toEqual({
      file: "/bin/zsh",
      args: ["-l"],
    });
  });
});

describe("ompTuiArgs", () => {
  it("runs the handoff TUI in the tab's cwd without a session", () => {
    expect(ompTuiArgs("/w")).toEqual(["--cwd", "/w", "--no-session"]);
  });

  it("keeps the handoff out of the tab's lineage", () => {
    // ADR-0003: a --session-dir or --resume here would make the errand a
    // sibling of the tab's own session.
    const args = ompTuiArgs("/w");
    expect(args).not.toContain("--session-dir");
    expect(args.some((arg) => arg.startsWith("--resume"))).toBe(false);
  });

  it("carries the dev/test spawn gate's selector as --model", () => {
    expect(ompTuiArgs("/w", "p/m:low")).toEqual([
      "--cwd",
      "/w",
      "--no-session",
      "--model",
      "p/m:low",
    ]);
  });
});

describe("spawnOmp env", () => {
  const base = {
    id: "tab-1",
    cwd: "/proj",
    ompPath: "/bin/omp",
    cols: 80,
    rows: 24,
  } as const;

  function spawnOmpEnv(opts: Omit<Parameters<typeof spawnOmp>[0], "lineageDir">): NodeJS.ProcessEnv {
    const lineageDir = fs.mkdtempSync(path.join(os.tmpdir(), "pty-lineage-"));
    dirs.push(lineageDir);
    spawnOmp({ ...opts, lineageDir });
    // node-pty's spawn(file, args, options); the options carry env. The mock
    // is untyped, so this shape is the documented IPty spawn options.
    const options = ptySpawn.mock.lastCall![2] as { env: NodeJS.ProcessEnv };
    return options.env;
  }

  it("keeps owner-only env out of shells, login, handoff and session PTYs even after overlays", () => {
    vi.stubEnv("OMP_UI_AGENT_CHANNEL_TEST", "owner-only");
    const providerEnv = { OMP_UI_AGENT_KEY_TEST: "reserved", OPENAI_API_KEY: "ordinary" };
    spawnShell(base);
    spawnOmpLogin({ ...base, providerId: "google-antigravity" });
    spawnOmpTui({ ...base, providerEnv });
    const session = spawnOmpEnv({ ...base, providerEnv, childEnv: { OMP_UI_AGENT_SOURCES: "private" } });
    for (const [, , opts] of ptySpawn.mock.calls) {
      const { env } = opts as { env: NodeJS.ProcessEnv };
      expect(Object.keys(env).filter((key) => /^OMP_UI_AGENT_/i.test(key))).toEqual([]);
      expect(env.COLORTERM).toBe("truecolor");
    }
    expect(session.OPENAI_API_KEY).toBe("ordinary");
    expect(process.env.OMP_UI_AGENT_CHANNEL_TEST).toBe("owner-only");
  });

  it("merges the private session's child-env pin over the base env (#1094)", () => {
    const env = spawnOmpEnv({ ...base, childEnv: { HINDSIGHT_AUTO_RETAIN: "false" } });
    expect(env.HINDSIGHT_AUTO_RETAIN).toBe("false");
    // The regular spawn environment still rides underneath the pin.
    expect(env.COLORTERM).toBe("truecolor");
    expect(readEnvPath(env)?.startsWith(path.dirname("/bin/omp"))).toBe(true);
  });

  it("leaves the env unpinned for an ordinary spawn", () => {
    // Hermetic: with any developer-exported value hidden, an ordinary spawn
    // carries no HINDSIGHT_AUTO_RETAIN of its own.
    const saved = process.env.HINDSIGHT_AUTO_RETAIN;
    delete process.env.HINDSIGHT_AUTO_RETAIN;
    try {
      const env = spawnOmpEnv({ ...base });
      expect("HINDSIGHT_AUTO_RETAIN" in env).toBe(false);
    } finally {
      if (saved !== undefined) process.env.HINDSIGHT_AUTO_RETAIN = saved;
    }
  });

  it("strips provider credentials from inheritance and delivers them only via providerEnv (finding 9)", () => {
    const saved = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "sk-or-inherited-value";
    try {
      // No providerEnv: the child never sees a key, even one main inherited.
      const bare = spawnOmpEnv({ ...base });
      expect("OPENROUTER_API_KEY" in bare).toBe(false);
      // With providerEnv: the overlay is the only delivery path.
      const injected = spawnOmpEnv({ ...base, providerEnv: { OPENROUTER_API_KEY: "sk-or-v1-0123456789abcdef" } });
      expect(injected.OPENROUTER_API_KEY).toBe("sk-or-v1-0123456789abcdef");
    } finally {
      if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved;
      else delete process.env.OPENROUTER_API_KEY;
    }
  });
});

describe("spawnOmpLogin args", () => {
  it("runs login with the provider id and nothing else (#1197)", () => {
    expect(ompLoginArgs("google-antigravity")).toEqual(["login", "google-antigravity"]);
  });

  it("spawns through the fd sweep with the omp child env, no model", () => {
    spawnOmpLogin({
      id: "provider-login:google-antigravity",
      cwd: "/home/user",
      ompPath: "/bin/omp",
      providerId: "google-antigravity",
      cols: 80,
      rows: 24,
    });
    const [, argv, options] = ptySpawn.mock.lastCall! as [
      string,
      string[],
      { env: NodeJS.ProcessEnv; cwd: string },
    ];
    // Unix routes through the fd-sweep wrapper: the real argv is the tail
    // after the omp-fd-sweep sentinel (argv[1] is the omp path itself).
    const sweep = argv.indexOf("omp-fd-sweep");
    const realArgv = sweep === -1 ? argv : argv.slice(sweep + 2);
    expect(realArgv).toEqual(["login", "google-antigravity"]);
    expect(options.cwd).toBe("/home/user");
    // Same env treatment as the handoff TUI: ompChildEnv + the xterm colour
    // hint; no model flag — login runs no turn (issue #1197).
    expect(options.env.COLORTERM).toBe("truecolor");
    expect(readEnvPath(options.env)?.startsWith(path.dirname("/bin/omp"))).toBe(true);
    expect(argv.join(" ")).not.toContain("--model");
  });
});

describe("normalizePtyKillSignal", () => {
  it("drops Unix signals for ConPTY termination", () => {
    expect(normalizePtyKillSignal("SIGKILL", "win32")).toBeUndefined();
    expect(normalizePtyKillSignal(undefined, "win32")).toBeUndefined();
  });

  it("forwards requested signals on Unix", () => {
    expect(normalizePtyKillSignal("SIGKILL", "linux")).toBe("SIGKILL");
    expect(normalizePtyKillSignal(undefined, "darwin")).toBeUndefined();
  });
});

describe("ptyChunkToBuffer", () => {
  it("encodes Windows string output as UTF-8", () => {
    expect(ptyChunkToBuffer("ConPTY ✓")).toEqual(Buffer.from("ConPTY ✓", "utf8"));
  });

  it("preserves raw Unix buffers", () => {
    const chunk = Buffer.from([0, 0xff, 0x41]);
    expect(ptyChunkToBuffer(chunk)).toBe(chunk);
  });
});

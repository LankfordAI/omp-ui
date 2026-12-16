import { EventEmitter } from "node:events";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readEnvPath } from "./env-path";
import {
  ompChildEnv,
  runOmpOnce,
  type OmpOneShotProcess,
  type OmpOneShotSpawn,
} from "./omp-process";

interface FakeOmp {
  spawn: OmpOneShotSpawn;
  stdout: PassThrough;
  stderr: PassThrough;
  exit(code: number | null): void;
  spawnError(error: Error): void;
  killed(): boolean;
  invocation(): { ompPath: string; argv: string[]; env: NodeJS.ProcessEnv };
}

function fakeOmp(): FakeOmp {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const events = new EventEmitter();
  let wasKilled = false;
  let invoked: { ompPath: string; argv: string[]; env: NodeJS.ProcessEnv } | undefined;
  const process: OmpOneShotProcess = {
    stdout,
    stderr,
    kill: () => {
      wasKilled = true;
    },
    onExit: (cb) => void events.on("exit", cb),
    onSpawnError: (cb) => void events.on("error", cb),
  };
  return {
    spawn: (ompPath, argv, env) => {
      invoked = { ompPath, argv, env };
      return process;
    },
    stdout,
    stderr,
    exit: (code) => void events.emit("exit", code),
    spawnError: (error) => void events.emit("error", error),
    killed: () => wasKilled,
    invocation: () => invoked!,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ompChildEnv", () => {
  it.each(["linux", "win32"] as const)("keeps agent credentials and configuration with the owner on %s", (platform) => {
    const owner = Object.freeze({
      OMP_UI_AGENT_KEY_EXAMPLE: "provider",
      OMP_UI_AGENT_CHANNEL_EXAMPLE: "channel",
      OMP_UI_AGENT_PEER_EXAMPLE: "peer",
      OMP_UI_AGENT_MCP_EXAMPLE: "mcp",
      OMP_UI_AGENT_MODELS: "models",
      OMP_UI_AGENT_CHANNELS: "channels",
      OMP_UI_AGENT_PEERS: "peers",
      OMP_UI_AGENT_WORKERS: "workers",
      OMP_UI_AGENT_SOURCES: "sources",
      Omp_Ui_Agent_Key_Mixed: "case alias",
      OMP_UI_AGENT_FUTURE_CONFIG: "future",
      OMP_UI_LITE_AGENTS: "1",
      OMP_AGENT_DIR: "ordinary",
      SSH_AUTH_SOCK: "socket",
    });
    const child = ompChildEnv(platform === "win32" ? "C:\\bin\\omp.exe" : "/bin/omp", owner, platform);
    expect(child).toEqual({
      ...(platform === "win32" ? { Path: "C:\\bin" } : { PATH: "/bin" }),
      OMP_AGENT_DIR: "ordinary", SSH_AUTH_SOCK: "socket",
    });
    expect(owner.OMP_UI_AGENT_KEY_EXAMPLE).toBe("provider");
  });

  it("copies the base environment and prepends the omp directory to PATH", () => {
    const base = { PATH: path.join("old", "bin"), KEEP: "yes" };
    const env = ompChildEnv(path.join("resolved", "bin", "omp"), base);

    expect(env).toEqual({
      PATH: [path.join("resolved", "bin"), base.PATH].join(path.delimiter),
      KEEP: "yes",
    });
    expect(env).not.toBe(base);
    expect(base.PATH).toBe(path.join("old", "bin"));
  });

  it("uses only the omp directory when the base has no PATH", () => {
    expect(readEnvPath(ompChildEnv(path.join("resolved", "bin", "omp"), {}))).toBe(
      path.join("resolved", "bin"),
    );
  });

  it("preserves mixed-case Path on Windows without adding a duplicate PATH key", () => {
    const base = { Path: "C:\\a;C:\\b", KEEP: "yes" };
    const env = ompChildEnv("C:\\Users\\u\\AppData\\Local\\omp\\omp.exe", base, "win32");

    expect(env).toEqual({
      Path: "C:\\Users\\u\\AppData\\Local\\omp;C:\\a;C:\\b",
      KEEP: "yes",
    });
    expect("PATH" in env).toBe(false);
    expect(base).toEqual({ Path: "C:\\a;C:\\b", KEEP: "yes" });
  });

  it("deduplicates mixed-case PATH variants on Windows", () => {
    const env = ompChildEnv(
      "C:\\Users\\u\\AppData\\Local\\omp\\omp.exe",
      { Path: "C:\\a", PATH: "C:\\b", path: "C:\\c" },
      "win32",
    );

    expect(env).toEqual({
      Path: "C:\\Users\\u\\AppData\\Local\\omp;C:\\a;C:\\b;C:\\c",
    });
    expect("PATH" in env).toBe(false);
    expect("path" in env).toBe(false);
  });

  it("uses only the omp directory on Windows when PATH is missing or empty", () => {
    expect(ompChildEnv("C:\\Users\\u\\AppData\\Local\\omp\\omp.exe", {}, "win32")).toEqual({
      Path: "C:\\Users\\u\\AppData\\Local\\omp",
    });
    expect(ompChildEnv("C:\\Users\\u\\AppData\\Local\\omp\\omp.exe", { Path: "" }, "win32")).toEqual({
      Path: "C:\\Users\\u\\AppData\\Local\\omp",
    });
  });

  it("leaves mixed-case Path untouched on POSIX", () => {
    expect(ompChildEnv("/opt/omp/bin/omp", { PATH: "/usr/bin", Path: "untouched" }, "linux")).toEqual({
      PATH: "/opt/omp/bin:/usr/bin",
      Path: "untouched",
    });
  });

  it.runIf(process.platform === "linux")(
    "puts the omp directory ahead of the launch PATH, not an AppImage mount",
    () => {
      const root = "/tmp/.mount_omp-uiAAAAAA";
      const base = {
        APPDIR: root,
        ARGV0: "/home/u/.local/bin/omp-ui.AppImage",
        PATH: `${root}:${root}/usr/sbin:/usr/bin`,
        LD_LIBRARY_PATH: `${root}/usr/lib`,
      };
      expect(ompChildEnv("/opt/omp/bin/omp", base)).toEqual({ PATH: "/opt/omp/bin:/usr/bin" });
    },
  );
});

describe("runOmpOnce", () => {
  it("passes argv and the child environment, drains stderr, and collects stdout", async () => {
    vi.useFakeTimers();
    const fake = fakeOmp();
    const argv = ["-p", "--", "prompt"];
    const result = runOmpOnce({
      ompPath: "/opt/omp/bin/omp",
      argv,
      providerEnv: { OPENAI_API_KEY: "ordinary", OMP_UI_AGENT_KEY_TEST: "reserved" },
      timeout: 1000,
      spawn: fake.spawn,
    });

    expect(fake.invocation().ompPath).toBe("/opt/omp/bin/omp");
    expect(fake.invocation().argv).toBe(argv);
    expect(fake.invocation().env.OPENAI_API_KEY).toBe("ordinary");
    expect(fake.invocation().env).not.toHaveProperty("OMP_UI_AGENT_KEY_TEST");
    expect(readEnvPath(fake.invocation().env)?.startsWith(`${path.dirname("/opt/omp/bin/omp")}${path.delimiter}`)).toBe(true);
    expect(fake.stderr.listenerCount("data")).toBe(1);
    fake.stderr.write("Working...");
    fake.stdout.write("first");
    fake.stdout.write(" second");
    fake.exit(0);

    await expect(result).resolves.toBe("first second");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([1, null])("returns null for an unsuccessful exit (%s)", async (code) => {
    vi.useFakeTimers();
    const fake = fakeOmp();
    const result = runOmpOnce({
      ompPath: "/bin/omp",
      argv: [],
      timeout: 1000,
      spawn: fake.spawn,
    });
    fake.stdout.write("ignored");
    fake.exit(code);

    await expect(result).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns null when spawning throws", async () => {
    await expect(
      runOmpOnce({
        ompPath: "/missing/omp",
        argv: [],
        timeout: 1000,
        spawn: () => {
          throw new Error("ENOENT");
        },
      }),
    ).resolves.toBeNull();
  });

  it("returns null for a spawn error event and clears the timeout", async () => {
    vi.useFakeTimers();
    const fake = fakeOmp();
    const result = runOmpOnce({
      ompPath: "/bin/omp",
      argv: [],
      timeout: 1000,
      spawn: fake.spawn,
    });
    fake.spawnError(new Error("ENOENT"));

    await expect(result).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("kills the child and returns null on timeout", async () => {
    vi.useFakeTimers();
    const fake = fakeOmp();
    const result = runOmpOnce({
      ompPath: "/bin/omp",
      argv: [],
      timeout: 90_000,
      spawn: fake.spawn,
    });

    await vi.advanceTimersByTimeAsync(90_000);
    await expect(result).resolves.toBeNull();
    expect(fake.killed()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

import { PassThrough } from "node:stream";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readEnvPath } from "../env-path";
import { RpcClient, type RpcChildProcess, type RpcSinks } from "./client";
import { MAX_RPC_REASSEMBLED_BYTES, serializeRpcCommand } from "./codec";

interface FakeProc {
  proc: RpcChildProcess;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: () => boolean;
  exit: (code: number | null) => void;
}

function fakeProc(): FakeProc {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let killed = false;
  let exitCb: ((code: number | null) => void) | undefined;
  return {
    proc: {
      stdin,
      stdout,
      stderr,
      kill: () => {
        killed = true;
      },
      onExit: (cb) => {
        exitCb = cb;
      },
      onSpawnError: () => {},
    },
    stdin,
    stdout,
    stderr,
    killed: () => killed,
    exit: (code) => exitCb?.(code),
  };
}

interface Harness {
  client: RpcClient;
  fake: FakeProc;
  frames: unknown[];
  errors: string[];
  exits: (number | null)[];
  stdinText: () => string;
  spawnArgs: string[];
  spawnEnv: NodeJS.ProcessEnv;
  lineageDir: string;
}

const lineageDirs: string[] = [];
function harness(opts: { resumeSessionId?: string; ompPath?: string; initialCommands?: object[] | (() => object[]); bare?: boolean; model?: string; thinking?: string; advisor?: boolean; childEnv?: NodeJS.ProcessEnv } = {}): Harness {
  const fake = fakeProc();
  const frames: unknown[] = [];
  const errors: string[] = [];
  const exits: (number | null)[] = [];
  let spawnArgs: string[] = [];
  let spawnEnv: NodeJS.ProcessEnv = {};
  const lineageDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-lineage-"));
  lineageDirs.push(lineageDir);
  const client = new RpcClient({
    cwd: "/proj",
    lineageDir,
    ompPath: opts.ompPath ?? "/opt/bun/bin/omp",
    resumeSessionId: opts.resumeSessionId,
    model: opts.model,
    thinking: opts.thinking,
    advisor: opts.advisor,
    initialCommands: opts.initialCommands,
    bare: opts.bare,
    childEnv: opts.childEnv,
    onFrame: (f) => frames.push(f),
    onExit: (c) => exits.push(c),
    onError: (m) => errors.push(m),
    spawnProcess: (_cmd, args, env) => {
      spawnArgs = args;
      spawnEnv = env;
      return fake.proc;
    },
  });
  return {
    client,
    fake,
    frames,
    errors,
    exits,
    stdinText: () => fake.stdin.read()?.toString() ?? "",
    spawnArgs,
    spawnEnv,
    lineageDir,
  };
}

function readyFrame(maxFrameBytes = 1_048_576): string {
  return `${JSON.stringify({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes })}\n`;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const dir of lineageDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("RpcClient spawn", () => {
  it("spawns with the rpc-ui args and shim-proofed PATH", () => {
    const h = harness({ ompPath: "/opt/bun/bin/omp" });
    expect(h.spawnArgs).toEqual([
      "--mode=rpc-ui",
      "--cwd",
      "/proj",
      "--session-dir",
      h.lineageDir,
    ]);
    expect(readEnvPath(h.spawnEnv)?.startsWith(path.dirname("/opt/bun/bin/omp"))).toBe(true);
  });

  it("excludes agent credentials from inherited and session-specific RPC environments", () => {
    vi.stubEnv("OMP_UI_AGENT_MCP_TEST", "owner-only");
    const h = harness({ childEnv: { OMP_UI_AGENT_PEER_TEST: "private", TMPDIR: "/session" } });
    expect(h.spawnEnv).not.toHaveProperty("OMP_UI_AGENT_MCP_TEST");
    expect(h.spawnEnv).not.toHaveProperty("OMP_UI_AGENT_PEER_TEST");
    expect(h.spawnEnv.TMPDIR).toBe("/session");
    expect(process.env.OMP_UI_AGENT_MCP_TEST).toBe("owner-only");
  });

  it("merges the private session's child-env pin over the base env (#1094)", () => {
    // The overlay alone loses to an exported HINDSIGHT_AUTO_RETAIN=true:
    // upstream's env-backed handle outranks every config layer, so the pin
    // must reach the child environment at spawn.
    const h = harness({ childEnv: { HINDSIGHT_AUTO_RETAIN: "false" } });
    expect(h.spawnEnv.HINDSIGHT_AUTO_RETAIN).toBe("false");
  });

  it("adds no HINDSIGHT_AUTO_RETAIN of its own for an ordinary spawn", () => {
    // Hermetic either way: a developer's own exported value rides the base
    // env untouched, and with nothing exported the key is simply absent.
    const saved = process.env.HINDSIGHT_AUTO_RETAIN;
    delete process.env.HINDSIGHT_AUTO_RETAIN;
    try {
      const h = harness();
      expect("HINDSIGHT_AUTO_RETAIN" in h.spawnEnv).toBe(false);
    } finally {
      if (saved !== undefined) process.env.HINDSIGHT_AUTO_RETAIN = saved;
    }
  });

  it("appends --resume when a session id is given", () => {
    const h = harness({ resumeSessionId: "abc-123" });
    expect(h.spawnArgs.at(-1)).toBe("--resume=abc-123");
  });

  it("passes a model selector with --model between --resume and --advisor", () => {
    // The dev/test spawn gate's selector must reach omp for a resumed session
    // too — transcript model beats modelRoles.default, so --model is the only lever.
    const h = harness({ resumeSessionId: "abc-123", advisor: true, model: "p/m" });
    expect(h.spawnArgs).toEqual([
      "--mode=rpc-ui",
      "--cwd",
      "/proj",
      "--session-dir",
      h.lineageDir,
      "--resume=abc-123",
      "--model",
      "p/m",
      "--advisor",
    ]);
  });
  it("passes --thinking auto after --model and omits it when unset (#843)", () => {
    // The overlay's defaultThinkingLevel key loses to the model catalog default in
    // omp's resolver, so --thinking is the only lever that sets omp's auto flag.
    const h = harness({ model: "p/m", thinking: "auto", advisor: true });
    expect(h.spawnArgs).toEqual([
      "--mode=rpc-ui",
      "--cwd",
      "/proj",
      "--session-dir",
      h.lineageDir,
      "--model",
      "p/m",
      "--thinking",
      "auto",
      "--advisor",
    ]);
    // Unset thinking leaves argv byte-identical: every test above pins the full array.
  });

  it("appends the six bare flags in order for a credential errand", () => {
    const h = harness({ bare: true });
    expect(h.spawnArgs).toEqual([
      "--mode=rpc-ui",
      "--cwd",
      "/proj",
      "--session-dir",
      h.lineageDir,
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--no-lsp",
      "--no-skills",
      "--no-rules",
    ]);
  });

  it("creates a missing lineage dir before spawning", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-lineage-"));
    lineageDirs.push(base);
    const lineageDir = path.join(base, "lineage", "omp-ui--x--11111111-2222-3333-4444-555555555555");
    const fake = fakeProc();
    new RpcClient({
      cwd: "/proj",
      lineageDir,
      ompPath: "/opt/bun/bin/omp",
      onFrame: () => {},
      onExit: () => {},
      onError: () => {},
      spawnProcess: () => fake.proc,
    });
    expect(fs.existsSync(lineageDir)).toBe(true);
  });
});

describe("RpcClient handshake", () => {
  it("answers ready with negotiate_protocol v2 and forwards ready", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    expect(h.stdinText()).toBe('{"type":"negotiate_protocol","protocolVersion":2}\n');
    expect(h.frames).toEqual([
      expect.objectContaining({ type: "ready", protocolVersion: 1 }),
    ]);
  });

  it("sends initial commands after negotiation and before forwarding ready", async () => {
    const command = { type: "prompt", id: "initial-plan", message: "/omp-ui-plan on html" };
    const h = harness({ initialCommands: [command] });

    h.fake.stdout.write(readyFrame());
    await tick();

    expect(h.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n' + JSON.stringify(command) + "\n",
    );
    expect(h.frames).toHaveLength(1);
  });

  it("resolves the latest cold command snapshot once, after negotiation and before forwarding ready", async () => {
    let snapshot = "enabled";
    const factory = vi.fn(() => {
      expect(h.stdinText()).toBe('{"type":"negotiate_protocol","protocolVersion":2}\n');
      expect(h.frames).toEqual([]);
      return [{ type: "prompt", message: snapshot }];
    });
    const h = harness({ initialCommands: factory });
    expect(factory).not.toHaveBeenCalled();
    expect(h.stdinText()).toBe("");
    snapshot = "disabled before ready";
    h.fake.stdout.write(readyFrame());
    await tick();
    expect(h.stdinText()).toBe('{"type":"prompt","message":"disabled before ready"}\n');
    expect(factory).toHaveBeenCalledTimes(1);
    h.fake.stdout.write(readyFrame());
    await tick();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(h.stdinText()).toBe("");
  });

  it.each([new Error("artifact library disabled"), "artifact library disabled"])(
    "reports a throwing cold factory through onError and kills without forwarding ready (%s)",
    async (error) => {
      const factory = vi.fn((): object[] => { throw error; });
      const h = harness({ initialCommands: factory });
      const onDeath = vi.fn();
      h.client.onDeath(onDeath);
      expect(() => h.fake.stdout.write(readyFrame())).not.toThrow();
      await tick();
      expect(factory).toHaveBeenCalledTimes(1);
      expect(h.errors).toEqual(["failed to prepare initial rpc-ui commands: artifact library disabled"]);
      expect(h.fake.killed()).toBe(true);
      expect(h.client.dead).toBe(true);
      expect(onDeath).toHaveBeenCalledTimes(1);
      expect(onDeath).toHaveBeenCalledWith(null);
      expect(h.frames).toEqual([]);
      expect(h.stdinText()).toBe('{"type":"negotiate_protocol","protocolVersion":2}\n');
      h.fake.stdout.write(readyFrame());
      await tick();
      expect(factory).toHaveBeenCalledTimes(1);
      expect(h.errors).toHaveLength(1);
    },
  );

  it("fires onInputFrame for every frame in input order, before forwarding (#688)", async () => {
    const fake = fakeProc();
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-lineage-"));
    lineageDirs.push(base);
    const seen: string[] = [];
    const typeOf = (f: unknown): string => String((f as { type?: unknown }).type);
    new RpcClient({
      cwd: "/proj",
      lineageDir: base,
      ompPath: "/opt/bun/bin/omp",
      onInputFrame: (f) => seen.push(`in:${typeOf(f)}`),
      onFrame: (f) => seen.push(`fwd:${typeOf(f)}`),
      onExit: () => {},
      onError: () => {},
      spawnProcess: () => fake.proc,
    });
    fake.stdout.write(readyFrame());
    await tick();
    fake.stdout.write(`${JSON.stringify({ type: "host_tool_call", id: "h1", toolName: "t", toolCallId: "c", arguments: {} })}\n`);
    await tick();
    // ready is intercepted for negotiation yet still reaches the input hook
    // first — an answerer must see every frame regardless of forwarding.
    expect(seen).toEqual([
      "in:ready",
      "fwd:ready",
      "in:host_tool_call",
      "fwd:host_tool_call",
    ]);
  });

  it("records supportsBashExcludeFromContext only on exact true from the ready frame (issue #1200)", async () => {
    const h = harness();
    expect(h.client.supportsBashExcludeFromContext).toBe(false);
    h.fake.stdout.write(
      `${JSON.stringify({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], supportsBashExcludeFromContext: true })}\n`,
    );
    await tick();
    expect(h.client.supportsBashExcludeFromContext).toBe(true);
  });

  it("keeps supportsBashExcludeFromContext false for a truthy non-boolean field", async () => {
    const h = harness();
    h.fake.stdout.write(
      `${JSON.stringify({ type: "ready", protocolVersion: 1, supportsBashExcludeFromContext: "yes" })}\n`,
    );
    await tick();
    expect(h.client.supportsBashExcludeFromContext).toBe(false);
  });

  it("adopts maxFrameBytes from the ready frame", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame(64));
    await tick();
    h.fake.stdout.write(`${"x".repeat(65)}\n`);
    await tick();
    expect(h.errors[0]).toMatch(/over 1 MiB cap|over .* cap/);
    expect(h.fake.killed()).toBe(true);
  });

  it("times out without a ready frame and includes the stderr tail", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write("some startup noise on stderr");
    await tick();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.errors[0]).toMatch(/no ready frame in 10 s/);
    expect(h.errors[0]).toMatch(/some startup noise/);
    expect(h.fake.killed()).toBe(true);
  });
});

// OMP ≥19 retries a transiently unreachable auth broker for a bounded window
// before self-exiting (upstream INITIAL_SNAPSHOT_RETRY_BUDGET_MS). These lines
// are its exact v19.0.0 stderr shapes, verified against the real binary.
describe("RpcClient auth-broker startup wait (issue #1230)", () => {
  const brokerNotice =
    "Waiting for auth broker at http://127.0.0.1:8765 (Auth broker request failed after 2 attempt(s)); retrying for up to 30s...\n";
  const phaseMarker = "Still starting after 10s — phase: discoverAuthStorage\n";

  it("keeps a broker-recovering child alive past the base deadline until ready lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write(brokerNotice);
    await tick();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(h.errors).toEqual([]);
    expect(h.fake.killed()).toBe(false);
    h.fake.stdout.write(readyFrame());
    await tick();
    expect(h.frames).toHaveLength(1);
    expect(h.errors).toEqual([]);
  });

  it("kills a broker-waiting child that never speaks ready, naming the extended deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write(brokerNotice);
    await tick();
    await vi.advanceTimersByTimeAsync(46_000);
    expect(h.errors[0]).toMatch(/no ready frame in 45 s/);
    expect(h.errors[0]).toMatch(/Waiting for auth broker/);
    expect(h.fake.killed()).toBe(true);
  });

  it("honours a stated budget other than 30 s instead of repinning", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write("Waiting for auth broker at http://b (x); retrying for up to 5s...\n");
    await tick();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(h.errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.errors[0]).toMatch(/no ready frame in 20 s/);
  });

  it("falls back to the 30 s window when the notice carries no parseable budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write("Waiting for auth broker at http://b (x)\n");
    await tick();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(h.errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(h.errors[0]).toMatch(/no ready frame in 45 s/);
  });

  it("extends on the discoverAuthStorage phase marker alone, before any notice", async () => {
    // A black-holed broker can delay the first retry failure past the base
    // deadline; the watchdog marker is the only evidence that lands at 10 s.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write(phaseMarker);
    await tick();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(h.errors).toEqual([]);
  });

  it("caps the extended wait below the renderer's 60 s boot-stall panel", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    // A hypothetically larger repinned budget must still die at the ceiling.
    h.fake.stderr.write("Waiting for auth broker at http://b (x); retrying for up to 120s...\n");
    await tick();
    await vi.advanceTimersByTimeAsync(56_000);
    expect(h.errors[0]).toMatch(/no ready frame in 55 s/);
    expect(h.fake.killed()).toBe(true);
  });

  it("reports the exit code when a broker-waiting child exits inside the extended window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stderr.write(brokerNotice);
    await tick();
    await vi.advanceTimersByTimeAsync(20_000);
    h.fake.exit(1);
    expect(h.errors[0]).toMatch(/omp exited with code 1/);
    expect(h.exits).toEqual([1]);
    // The cleared watchdog can't later pile a timeout verdict onto the exit.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.errors).toHaveLength(1);
  });

  it("never extends after ready lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    h.fake.stderr.write(brokerNotice);
    await tick();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.errors).toEqual([]);
    expect(h.fake.killed()).toBe(false);
  });
});

describe("RpcClient deferred arm (warm pool, issue #908)", () => {
  interface Deferred {
    client: RpcClient;
    fake: FakeProc;
    bootReady: () => number;
    deaths: (number | null)[];
    stdinText: () => string;
  }
  function deferredHarness(onBootReady?: () => void): Deferred {
    const fake = fakeProc();
    const lineageDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-lineage-"));
    lineageDirs.push(lineageDir);
    let readyCount = 0;
    const deaths: (number | null)[] = [];
    const client = new RpcClient({
      cwd: "/proj",
      lineageDir,
      ompPath: "/opt/bun/bin/omp",
      deferArm: true,
      onBootReady: () => {
        readyCount += 1;
        onBootReady?.();
      },
      // Inert-while-parked sinks: the ctor swaps these for no-ops; arm()
      // replaces them wholesale, so nothing here may ever fire.
      onFrame: () => {
        throw new Error("deferred sink fired before arm");
      },
      onExit: () => {},
      onError: () => {},
      spawnProcess: () => fake.proc,
    });
    client.onDeath((code) => deaths.push(code));
    return {
      client,
      fake,
      bootReady: () => readyCount,
      deaths,
      stdinText: () => fake.stdin.read()?.toString() ?? "",
    };
  }
  const recorder = (): { sinks: RpcSinks; seen: string[]; errors: string[] } => {
    const seen: string[] = [];
    const errors: string[] = [];
    const typeOf = (f: unknown): string => String((f as { type?: unknown }).type);
    return {
      seen,
      errors,
      sinks: {
        onInputFrame: (f) => seen.push(`in:${typeOf(f)}`),
        onFrame: (f) => seen.push(`fwd:${typeOf(f)}`),
        onExit: () => {},
        onError: (msg) => errors.push(msg),
      },
    };
  };

  it("parks a warm boot with zero wire bytes and zero forwarding", async () => {
    const d = deferredHarness();
    expect(d.client.armed).toBe(false);
    d.fake.stdout.write(readyFrame());
    d.fake.stdout.write(
      `${JSON.stringify({ type: "extension_ui_request", id: "e1", extensionPath: "/x.ts", method: "capabilities", params: {} })}\n`,
    );
    await tick();
    // Boot reached ready, yet the child consumed nothing and the inert sinks
    // (which throw if touched) stayed untouched.
    expect(d.stdinText()).toBe("");
    expect(d.bootReady()).toBe(1);
    expect(d.client.armed).toBe(false);
  });

  it("arm negotiates, flushes the rail, then replays parked frames in input order", async () => {
    const d = deferredHarness();
    const command = { type: "prompt", id: "omp-ui-host-tools-1", message: "/tools" };
    d.fake.stdout.write(readyFrame());
    d.fake.stdout.write(
      `${JSON.stringify({ type: "extension_ui_request", id: "e1", extensionPath: "/x.ts", method: "capabilities", params: {} })}\n`,
    );
    await tick();
    const rec = recorder();
    d.client.arm(rec.sinks, [command]);
    // Exactly the cold-spawn write sequence: negotiate, then rail.
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n' + JSON.stringify(command) + "\n",
    );
    // Replay keeps the input-order contract: the answerer sees every parked
    // frame before forwarding — boot-time extension_ui_requests need answers.
    expect(rec.seen).toEqual(["in:ready", "fwd:ready", "in:extension_ui_request", "fwd:extension_ui_request"]);
    expect(d.client.armed).toBe(true);
  });

  it("resolves the latest warm snapshot exactly once on an already-ready arm", async () => {
    const d = deferredHarness();
    let snapshot = "enabled at boot";
    const factory = vi.fn(() => [{ type: "set_host_tools", tools: [], snapshot }]);
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(factory).not.toHaveBeenCalled();
    expect(d.stdinText()).toBe("");
    snapshot = "disabled before adoption";
    const rec = recorder();
    d.client.arm(rec.sinks, factory);
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n' +
      '{"type":"set_host_tools","tools":[],"snapshot":"disabled before adoption"}\n',
    );
    expect(rec.seen).toEqual(["in:ready", "fwd:ready"]);
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(d.stdinText()).toBe("");
  });

  it("holds a warm factory armed before ready until the actual handshake edge", async () => {
    const d = deferredHarness();
    const rec = recorder();
    let snapshot = "old";
    const factory = vi.fn(() => [{ type: "prompt", message: snapshot }]);
    d.client.arm(rec.sinks, factory);
    expect(factory).not.toHaveBeenCalled();
    expect(d.stdinText()).toBe("");
    snapshot = "latest";
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n{"type":"prompt","message":"latest"}\n',
    );
    expect(factory).toHaveBeenCalledTimes(1);
    expect(rec.seen).toEqual(["in:ready", "fwd:ready"]);
  });

  it("also keeps the array rail behind ready when armed while boot is pending", async () => {
    const d = deferredHarness();
    d.client.arm(recorder().sinks, [{ type: "prompt", message: "array rail" }]);
    expect(d.stdinText()).toBe("");
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n{"type":"prompt","message":"array rail"}\n',
    );
  });

  it.each([false, true])("makes a throwing warm factory fatal without an uncaught error (ready=%s)", async (ready) => {
    const d = deferredHarness();
    const rec = recorder();
    if (ready) {
      d.fake.stdout.write(readyFrame());
      await tick();
    }
    const factory = vi.fn((): object[] => { throw new Error("artifact library disabled"); });
    expect(() => d.client.arm(rec.sinks, factory)).not.toThrow();
    if (!ready) {
      expect(factory).not.toHaveBeenCalled();
      expect(d.stdinText()).toBe("");
      expect(() => d.fake.stdout.write(readyFrame())).not.toThrow();
      await tick();
    }
    expect(factory).toHaveBeenCalledTimes(1);
    expect(rec.errors).toEqual(["failed to prepare initial rpc-ui commands: artifact library disabled"]);
    expect(rec.seen.filter((entry) => entry.startsWith("fwd:"))).toEqual([]);
    expect(d.client.dead).toBe(true);
    expect(d.fake.killed()).toBe(true);
    expect(d.deaths).toEqual([null]);
    expect(d.stdinText()).toBe('{"type":"negotiate_protocol","protocolVersion":2}\n');
  });

  it("does not forward the pending ready if adoption in onBootReady rejects its factory", async () => {
    const rec = recorder();
    const d: Deferred = deferredHarness(() => d.client.arm(rec.sinks, () => { throw new Error("gate changed"); }));
    expect(() => d.fake.stdout.write(readyFrame())).not.toThrow();
    await tick();
    expect(rec.seen).toEqual([]);
    expect(rec.errors).toEqual(["failed to prepare initial rpc-ui commands: gate changed"]);
    expect(d.client.dead).toBe(true);
  });

  it("parks pre-ready boot requests after adoption so answerers cannot write before negotiation", async () => {
    const d = deferredHarness();
    const rec = recorder();
    const factory = vi.fn(() => [{ type: "prompt", message: "initial rail" }]);
    d.fake.stdout.write('{"type":"extension_ui_request","id":"boot-request"}\n');
    await tick();
    d.client.arm({ ...rec.sinks, onInputFrame: (frame) => {
      rec.sinks.onInputFrame?.(frame);
      if (frame.type === "extension_ui_request") d.client.send({ type: "extension_ui_response", id: frame.id });
    } }, factory);
    expect(d.client.armed).toBe(true);
    expect(rec.seen).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
    expect(d.stdinText()).toBe("");
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n' +
      '{"type":"prompt","message":"initial rail"}\n' +
      '{"type":"extension_ui_response","id":"boot-request"}\n',
    );
    expect(factory).toHaveBeenCalledTimes(1);
    expect(rec.seen).toEqual(["in:extension_ui_request", "fwd:extension_ui_request", "in:ready", "fwd:ready"]);
  });

  it("adopts synchronously on the warm ready edge without replaying ready or its factory twice", async () => {
    const rec = recorder();
    const factory = vi.fn(() => [{ type: "prompt", message: "adopted on ready" }]);
    const d: Deferred = deferredHarness(() => d.client.arm(rec.sinks, factory));
    d.fake.stdout.write(readyFrame());
    await tick();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(rec.seen).toEqual(["in:ready", "fwd:ready"]);
    expect(d.stdinText()).toBe(
      '{"type":"negotiate_protocol","protocolVersion":2}\n{"type":"prompt","message":"adopted on ready"}\n',
    );
  });

  it("forwards live frames to the armed sinks after replay", async () => {
    const d = deferredHarness();
    d.fake.stdout.write(readyFrame());
    await tick();
    const rec = recorder();
    d.client.arm(rec.sinks, []);
    rec.seen.length = 0;
    d.fake.stdout.write(`${JSON.stringify({ type: "message_start", role: "assistant" })}\n`);
    await tick();
    expect(rec.seen).toEqual(["in:message_start", "fwd:message_start"]);
  });

  it("refuses to arm twice or to arm the dead", () => {
    const d = deferredHarness();
    const rec = recorder();
    d.client.arm(rec.sinks, []);
    expect(() => d.client.arm(rec.sinks, [])).toThrow(/already armed/);
    const dead = deferredHarness();
    dead.fake.exit(0);
    expect(dead.client.dead).toBe(true);
    expect(() => dead.client.arm(recorder().sinks, [])).toThrow(/dead/);
  });

  it("a parked child that dies before adoption fires onDeath with its code", () => {
    const d = deferredHarness();
    d.fake.exit(137);
    expect(d.deaths).toEqual([137]);
    expect(d.client.dead).toBe(true);
  });

  it("a parked child that never speaks ready times out and dies", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const d = deferredHarness();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.fake.killed()).toBe(true);
    expect(d.deaths).toEqual([null]);
  });

  it("kill() while parked discards the queue and leaves nothing deliverable", async () => {
    const d = deferredHarness();
    d.fake.stdout.write(readyFrame());
    await tick();
    d.client.kill();
    expect(d.fake.killed()).toBe(true);
    expect(d.client.dead).toBe(true);
    expect(d.stdinText()).toBe("");
  });
});

describe("RpcClient framing", () => {
  it("reassembles rpc_chunks across split writes", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    const payload = JSON.stringify({ type: "big", text: "z".repeat(200) });
    const bytes = Buffer.from(payload, "utf8");
    const half = Math.ceil(bytes.length / 2);
    const chunk = (index: number, part: Buffer) =>
      `${JSON.stringify({ type: "rpc_chunk", chunkId: "c", index, count: 2, byteLength: bytes.length, data: part.toString("base64") })}\n`;
    // Split mid-line across two writes.
    const first = chunk(0, bytes.subarray(0, half));
    h.fake.stdout.write(first.slice(0, 10));
    await tick();
    expect(h.frames).toHaveLength(1); // only ready so far
    h.fake.stdout.write(first.slice(10));
    await tick();
    expect(h.frames).toHaveLength(1);
    h.fake.stdout.write(chunk(1, bytes.subarray(half)));
    await tick();
    expect(h.frames).toHaveLength(2);
    expect(h.frames[1]).toEqual(JSON.parse(payload));
  });

  it("kills on an out-of-order chunk index", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    h.fake.stdout.write(
      `${JSON.stringify({ type: "rpc_chunk", chunkId: "c", index: 1, count: 2, byteLength: 4, data: "eA==" })}\n`,
    );
    await tick();
    expect(h.errors[0]).toMatch(/starts at index 1/);
    expect(h.fake.killed()).toBe(true);
  });

  it("kills when a line exceeds the frame cap", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame(32));
    await tick();
    h.fake.stdout.write(`${"y".repeat(40)}\n`);
    await tick();
    expect(h.errors[0]).toMatch(/cap/);
    expect(h.fake.killed()).toBe(true);
  });

  it("kills when the buffer grows past the cap with no newline", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame(32));
    await tick();
    h.fake.stdout.write("y".repeat(40)); // no newline
    await tick();
    expect(h.errors[0]).toMatch(/no newline/);
    expect(h.fake.killed()).toBe(true);
  });
});

describe("RpcClient lifecycle", () => {
  it("send writes one NDJSON line", async () => {
    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    h.client.send({ type: "prompt", message: "hi", id: "1" });
    await tick();
    expect(h.stdinText()).toContain('{"type":"prompt","message":"hi","id":"1"}\n');
  });

  it("enforces the 64 MiB outbound RPC input cap in serializeRpcCommand and RpcClient.send (#1483)", async () => {
    const exactPayload = "a".repeat(100 - '{"type":"p","m":""}'.length);
    const atCap = serializeRpcCommand({ type: "p", m: exactPayload }, 100);
    expect(atCap.ok).toBe(true);
    if (atCap.ok) {
      expect(atCap.byteLength).toBe(100);
      expect(atCap.line.endsWith("\n")).toBe(true);
    }
    // Multi-byte UTF-8 counts bytes, not UTF-16 code units.
    const overCap = serializeRpcCommand({ type: "p", m: `${exactPayload}é` }, 100);
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) {
      expect(overCap.byteLength).toBe(102);
      expect(overCap.error).toContain("RPC input limit");
    }

    const h = harness();
    h.fake.stdout.write(readyFrame());
    await tick();
    // Drain the initial negotiate_protocol frame so we can verify nothing new is written.
    h.stdinText();
    const oversized = { type: "prompt", id: "big-1", message: "x".repeat(MAX_RPC_REASSEMBLED_BYTES) };
    expect(h.client.send(oversized)).toBe(false);
    await tick();
    expect(h.stdinText()).toBe("");
    h.client.kill();
  });

  it("reports a non-zero exit with the stderr tail, then onExit", async () => {
    const h = harness();
    h.fake.stderr.write("boom happened");
    await tick();
    h.fake.exit(1);
    expect(h.errors[0]).toMatch(/exited with code 1/);
    expect(h.errors[0]).toMatch(/boom happened/);
    expect(h.exits).toEqual([1]);
  });

  it("does not error on a clean exit", () => {
    const h = harness();
    h.fake.exit(0);
    expect(h.errors).toEqual([]);
    expect(h.exits).toEqual([0]);
  });

  it("kill() stops the process without an error", () => {
    const h = harness();
    h.client.kill();
    expect(h.fake.killed()).toBe(true);
    expect(h.errors).toEqual([]);
  });

  it("swallows stdin EPIPE when the child closes stdin before exit settles (#1382)", () => {
    const h = harness();
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    expect(() => h.fake.stdin.emit("error", epipe)).not.toThrow();
    expect(h.errors).toEqual([]);
    h.fake.stdin.destroy();
    expect(() => h.client.send({ type: "get_state" })).not.toThrow();
    h.client.kill();
  });
});

describe("stderr lines (issue #970)", () => {
  it("replays complete lines already printed, then reports each new line once across chunk splits", async () => {
    const h = harness();
    h.fake.stderr.write("Warning: Default model p/x not found. Using p/y\nConnec");
    await tick();
    const lines: string[] = [];
    // A warm-adopted client registers after boot: the printed warning still arrives, the partial line does not.
    h.client.onStderrLine((line) => lines.push(line));
    expect(lines).toEqual(["Warning: Default model p/x not found. Using p/y"]);
    h.fake.stderr.write("ted to MCP server: rea.\n\nlast");
    await tick();
    expect(lines).toEqual(["Warning: Default model p/x not found. Using p/y", "Connected to MCP server: rea."]);
    h.client.kill();
  });
});

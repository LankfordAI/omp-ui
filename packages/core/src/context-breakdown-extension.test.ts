import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_BREAKDOWN_COMMAND, CONTEXT_BREAKDOWN_STATUS_KEY } from "./context-breakdown";
import {
  contextBreakdownExtensionPath,
  writeContextBreakdownExtension,
} from "./context-breakdown-extension";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-breakdown-"));
  dirs.push(dir);
  return dir;
}

interface PublishedBreakdown {
  available: boolean;
  unavailable?: string;
  categories?: Array<{ id: string; label: string; tokens: number }>;
  usedTokens?: number;
  freeTokens?: number;
  autoCompactBufferTokens?: number;
  contextWindow?: number;
  thresholdTokens?: number;
  snapcompactSavedTokens?: number;
  archiveFrames?: number;
  occupancySource?: "server" | "estimate";
  serverMeasuredTokens?: number;
  fetchedAtMs?: number;
}

interface Harness {
  published: PublishedBreakdown[];
  arm: () => Promise<void>;
  commandWith: (args: string) => Promise<void>;
  fireTurnEnd: () => Promise<void>;
  fireEvent: (event: string, ctx?: Record<string, unknown>) => Promise<void>;
  latest: () => PublishedBreakdown;
}

function executableExtension(
  ctxFields: Record<string, unknown>,
  options: { rejectEvents?: readonly string[] } = {},
): Harness {
  const file = writeContextBreakdownExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  typecheckGeneratedExtension(file);
  const output = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", output)(loaded, loaded.exports);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated extension has no default factory");

  let handler:
    | ((args: string, ctx: Record<string, unknown>) => Promise<void>)
    | undefined;
  const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => void>();
  const published: PublishedBreakdown[] = [];
  const ui = {
    setStatus: (key: string, text: string | undefined): void => {
      expect(key).toBe(CONTEXT_BREAKDOWN_STATUS_KEY);
      if (text) published.push(JSON.parse(text) as PublishedBreakdown);
    },
  };
  factory({
    on: (event: string, fn: (event: unknown, ctx: Record<string, unknown>) => void): void => {
      if (options.rejectEvents?.includes(event)) throw new Error("unknown event: " + event);
      handlers.set(event, fn);
    },
    registerCommand: (name: string, options: { handler: typeof handler }): void => {
      expect(name).toBe(CONTEXT_BREAKDOWN_COMMAND);
      handler = options.handler;
    },
  });

  const ctx = { ui, ...ctxFields };
  return {
    published,
    arm: async () => {
      if (!handler) throw new Error("generated extension did not register its command");
      await handler("", ctx);
    },
    commandWith: async (args: string) => {
      if (!handler) throw new Error("generated extension did not register its command");
      await handler(args, ctx);
    },
    fireTurnEnd: async () => {
      const handler = handlers.get("turn_end");
      if (!handler) throw new Error("generated extension did not subscribe to turn_end");
      handler({}, ctx);
      // The event publish is fire-and-forget; drain the microtask chain.
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    },
    fireEvent: async (event, eventCtx) => {
      const handler = handlers.get(event);
      if (!handler) throw new Error("generated extension did not subscribe to " + event);
      // Copy own properties and getters so a fixture with `get ompVersion()`
      // keeps its live bindings on the event context.
      const merged = Object.create(Object.getPrototypeOf(ctx)) as Record<string, unknown>;
      for (const key of Reflect.ownKeys(ctx)) {
        const desc = Object.getOwnPropertyDescriptor(ctx, key)!;
        Object.defineProperty(merged, key, desc);
      }
      if (eventCtx !== undefined) Object.assign(merged, eventCtx);
      handler({}, merged);
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    },
    latest: () => {
      const value = published.at(-1);
      if (!value) throw new Error("generated extension published no snapshot");
      return value;
    },
  };
}

const BREAKDOWN = {
  model: { id: "some-model" },
  contextWindow: 200_000,
  categories: [
    { id: "systemPrompt", label: "System prompt", tokens: 5_000 },
    { id: "systemTools", label: "System tools", tokens: 12_000 },
    { id: "systemContext", label: "System context", tokens: 2_000 },
    { id: "instructionFiles", label: "Instruction files", tokens: 800 },
    { id: "skills", label: "Skills", tokens: 1_200 },
    { id: "messages", label: "Messages", tokens: 40_000 },
  ],
  usedTokens: 61_000,
  autoCompactBufferTokens: 13_500,
  freeTokens: 125_500,
  thresholdTokens: 186_500,
  snapcompact: { savedTokens: 4_096, visionCapable: true },
};

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeContextBreakdownExtension", () => {
  it("writes the extension into the lineage dir, creating it when absent", () => {
    const dir = path.join(tempLineage(), "fresh");
    const file = writeContextBreakdownExtension(dir);
    expect(file).toBe(contextBreakdownExtensionPath(dir));
    expect(fs.existsSync(file)).toBe(true);
  });

  it("publishes the full breakdown on an armed command", async () => {
    const h = executableExtension({
      getContextBreakdown: async () => BREAKDOWN,
    });
    await h.arm();
    const snap = h.latest();
    expect(snap).toMatchObject({
      available: true,
      usedTokens: 61_000,
      freeTokens: 125_500,
      autoCompactBufferTokens: 13_500,
      contextWindow: 200_000,
      thresholdTokens: 186_500,
      snapcompactSavedTokens: 4_096,
    });
    expect(snap.categories).toEqual(BREAKDOWN.categories);
    expect(typeof snap.fetchedAtMs).toBe("number");
  });

  it("publishes unavailable when the omp build has no breakdown API", async () => {
    const h = executableExtension({});
    await h.arm();
    const snap = h.latest();
    expect(snap.available).toBe(false);
    expect(snap.unavailable).toContain("19.4.7");
  });

  it("publishes unavailable when the host has no session", async () => {
    const h = executableExtension({ getContextBreakdown: async () => undefined });
    await h.arm();
    expect(h.latest()).toMatchObject({ available: false });
    expect(h.latest().unavailable).toContain("no session");
  });

  it("publishes unavailable when the read throws", async () => {
    const h = executableExtension({
      getContextBreakdown: async () => {
        throw new Error("tokenizer exploded");
      },
    });
    await h.arm();
    expect(h.latest()).toMatchObject({ available: false });
    expect(h.latest().unavailable).toContain("tokenizer exploded");
  });

  it("drops a malformed category entry but keeps the rest", async () => {
    const h = executableExtension({
      getContextBreakdown: async () => ({
        ...BREAKDOWN,
        categories: [
          { id: "systemPrompt", label: "System prompt", tokens: 1 },
          { id: "broken" }, // no label: drops
          null,
          { id: "messages", label: "Messages", tokens: -5 },
        ],
      }),
    });
    await h.arm();
    expect(h.latest().categories).toEqual([
      { id: "systemPrompt", label: "System prompt", tokens: 1 },
      { id: "messages", label: "Messages", tokens: 0 },
    ]);
  });

  it("republishes at turn end but respects the floor against a double blink", async () => {
    let reads = 0;
    const h = executableExtension({
      getContextBreakdown: async () => {
        reads += 1;
        return BREAKDOWN;
      },
    });
    await h.arm();
    expect(reads).toBe(1);
    // The arm just published: the floor blocks an immediate turn end.
    await h.fireTurnEnd();
    expect(reads).toBe(1);
    // Past the floor, the next turn end reads again: fake timers advance the
    // mocked Date.now as well, no stubbing of the clock itself.
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(16_000);
      await h.fireTurnEnd();
    } finally {
      vi.useRealTimers();
    }
    expect(reads).toBe(2);
  });

  it("throws on unknown command args instead of silently republishing", async () => {
    const h = executableExtension({ getContextBreakdown: async () => BREAKDOWN });
    await expect(h.commandWith("bogus")).rejects.toThrow(/unsupported command args/);
    expect(h.published).toHaveLength(0);
  });
});

describe("server-measured occupancy source (issue #1900)", () => {
  const MODEL = { provider: "anthropic", id: "claude-sonnet-4-6" };
  const assistant = (usage: Record<string, unknown>, stopReason?: string) => ({
    type: "message",
    message: {
      role: "assistant",
      provider: MODEL.provider,
      model: MODEL.id,
      stopReason: stopReason ?? "stop",
      usage,
    },
  });
  const branchOf = (...entries: unknown[]): { getBranch: () => unknown[] } => ({ getBranch: () => entries });
  const baseFields = (branch: { getBranch: () => unknown[] }, version: unknown = "19.8.14") => ({
    getContextBreakdown: async () => BREAKDOWN,
    model: MODEL,
    sessionManager: branch,
    ompVersion: version,
  });

  it("publishes an explicit server anchor with its floored contextTokens", async () => {
    const h = executableExtension(
      baseFields(
        branchOf(
          { type: "message", message: { role: "user" } },
          assistant({ contextTokens: 82_123.7, contextTokensSource: "server" }),
        ),
      ),
    );
    await h.arm();
    expect(h.latest()).toMatchObject({ occupancySource: "server", serverMeasuredTokens: 82_123 });
  });

  it("publishes estimate when the newest assistant explicitly estimates", async () => {
    const h = executableExtension(
      baseFields(branchOf(assistant({ contextTokens: 9_000, contextTokensSource: "estimate" }))),
    );
    await h.arm();
    expect(h.latest()).toMatchObject({ occupancySource: "estimate" });
    expect(h.latest()).not.toHaveProperty("serverMeasuredTokens");
  });

  it("lets a newer error or aborted assistant invalidate an older server anchor", async () => {
    for (const stopReason of ["error", "aborted"]) {
      const h = executableExtension(
        baseFields(
          branchOf(
            assistant({ contextTokens: 70_000, contextTokensSource: "server" }),
            assistant({ contextTokens: 0 }, stopReason),
          ),
        ),
      );
      await h.arm();
      expect(h.latest()).not.toHaveProperty("occupancySource");
      expect(h.latest()).not.toHaveProperty("serverMeasuredTokens");
    }
  });

  it("stops at compaction and reset_boundary before the anchor", async () => {
    for (const boundary of ["compaction", "reset_boundary"]) {
      const h = executableExtension(
        baseFields(
          branchOf(
            assistant({ contextTokens: 70_000, contextTokensSource: "server" }),
            { type: boundary },
            { type: "message", message: { role: "user" } },
          ),
        ),
      );
      await h.arm();
      expect(h.latest()).not.toHaveProperty("occupancySource");
    }
  });

  it("omits the marker when source is missing, tokens are missing, or the model mismatches", async () => {
    const cases = [
      assistant({ contextTokens: 70_000 }),
      assistant({ contextTokensSource: "server" }),
      assistant({ contextTokens: 0, contextTokensSource: "server" }),
      { ...assistant({ contextTokens: 70_000, contextTokensSource: "server" }), message: { role: "assistant", provider: "openai", model: "gpt-5", usage: { contextTokens: 70_000, contextTokensSource: "server" } } },
    ];
    for (const entry of cases) {
      const h = executableExtension(baseFields(branchOf(entry)));
      await h.arm();
      expect(h.latest()).not.toHaveProperty("occupancySource");
    }
  });

  it("calls a prototype getBranch method with its sessionManager receiver intact", async () => {
    class Manager {
      readonly branch = [assistant({ contextTokens: 70_000, contextTokensSource: "server" })];
      getBranch(): unknown[] {
        return this.branch;
      }
    }
    const h = executableExtension(baseFields(new Manager()));
    await h.arm();
    expect(h.latest().occupancySource).toBe("server");
  });

  it("omits the marker on pre-19.8.12 versions and when the version, model, or getBranch is absent", async () => {
    const anchor = branchOf(assistant({ contextTokens: 70_000, contextTokensSource: "server" }));
    for (const fields of [
      { ...baseFields(anchor), ompVersion: "19.8.11" },
      { ...baseFields(anchor), ompVersion: undefined },
      { getContextBreakdown: async () => BREAKDOWN, sessionManager: anchor, ompVersion: "19.8.14" },
      { getContextBreakdown: async () => BREAKDOWN, model: MODEL, ompVersion: "19.8.14" },
      { getContextBreakdown: async () => BREAKDOWN, model: MODEL, sessionManager: { getBranch: () => null }, ompVersion: "19.8.14" },
    ]) {
      const h = executableExtension(fields);
      await h.arm();
      expect(h.latest()).not.toHaveProperty("occupancySource");
    }
  });

  it("clears a stale server label on session and compaction boundary events", async () => {
    let branch = [assistant({ contextTokens: 70_000, contextTokensSource: "server" })] as unknown[];
    const h = executableExtension({
      getContextBreakdown: async () => BREAKDOWN,
      model: MODEL,
      sessionManager: { getBranch: () => branch },
      ompVersion: "19.8.14",
    });
    await h.arm();
    expect(h.latest().occupancySource).toBe("server");

    await h.fireEvent("session_switch", { ompVersion: "19.8.11" });
    expect(h.latest()).not.toHaveProperty("occupancySource");

    branch = [assistant({ contextTokensSource: "estimate" })];
    await h.fireEvent("session.compacting", {
      ompVersion: "19.8.14",
      sessionManager: { getBranch: () => branch },
    });
    expect(h.latest().occupancySource).toBe("estimate");
  });

  it("keeps the server occupancy marker when a turn_end event carries only ui", async () => {
    const file = writeContextBreakdownExtension(tempLineage(), "19.8.14");
    const source = fs.readFileSync(file, "utf8");
    typecheckGeneratedExtension(file);
    const output = transpileGeneratedExtension(source, "cjs");
    const loaded = { exports: {} as { default?: (api: unknown) => void } };
    Function("module", "exports", output)(loaded, loaded.exports);
    const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => void>();
    let command: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;
    loaded.exports.default!({
      on: (event: string, fn: (event: unknown, ctx: Record<string, unknown>) => void) => handlers.set(event, fn),
      registerCommand: (_name: string, options: { handler: typeof command }) => { command = options.handler; },
    });
    const published: PublishedBreakdown[] = [];
    const ui = {
      setStatus: (key: string, text: string | undefined) => {
        if (text) published.push(JSON.parse(text) as PublishedBreakdown);
      },
    };
    await command!("", {
      ui,
      getContextBreakdown: async () => BREAKDOWN,
      model: MODEL,
      sessionManager: { getBranch: () => [assistant({ contextTokensSource: "estimate" })] },
    });
    expect(published.at(-1)?.occupancySource).toBe("estimate");
    handlers.get("turn_end")!({}, { ui });
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    expect(published.at(-1)?.occupancySource).toBe("estimate");
  });

  it("drops the cached context on a ui-only boundary event so a stale server label cannot linger", async () => {
    const file = writeContextBreakdownExtension(tempLineage(), "19.8.14");
    const source = fs.readFileSync(file, "utf8");
    typecheckGeneratedExtension(file);
    const output = transpileGeneratedExtension(source, "cjs");
    const loaded = { exports: {} as { default?: (api: unknown) => void } };
    Function("module", "exports", output)(loaded, loaded.exports);
    const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => void>();
    let command: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;
    loaded.exports.default!({
      on: (event: string, fn: (event: unknown, ctx: Record<string, unknown>) => void) => handlers.set(event, fn),
      registerCommand: (_name: string, options: { handler: typeof command }) => { command = options.handler; },
    });
    const published: PublishedBreakdown[] = [];
    const ui = {
      setStatus: (key: string, text: string | undefined) => {
        if (text) published.push(JSON.parse(text) as PublishedBreakdown);
      },
    };
    await command!("", {
      ui,
      getContextBreakdown: async () => BREAKDOWN,
      model: MODEL,
      sessionManager: { getBranch: () => [assistant({ contextTokens: 70_000, contextTokensSource: "server" })] },
    });
    expect(published.at(-1)?.occupancySource).toBe("server");
    handlers.get("session.compacting")!({}, { ui });
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    expect(published.at(-1)).not.toHaveProperty("occupancySource");
  });

  it("keeps the pi receiver on a prototype on() method", async () => {
    const file = writeContextBreakdownExtension(tempLineage());
    const source = fs.readFileSync(file, "utf8");
    typecheckGeneratedExtension(file);
    const output = transpileGeneratedExtension(source, "cjs");
    const loaded = { exports: {} as { default?: (api: unknown) => void } };
    Function("module", "exports", output)(loaded, loaded.exports);
    const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => void>();
    class Api {
      constructor(private readonly sink: Map<string, (event: unknown, ctx: Record<string, unknown>) => void>) {}
      on(event: string, fn: (event: unknown, ctx: Record<string, unknown>) => void): void {
        this.sink.set(event, fn);
      }
      registerCommand(): void {}
    }
    loaded.exports.default!(new Api(handlers));
    expect(handlers.has("turn_end")).toBe(true);
    expect(handlers.has("session_compact")).toBe(true);
  });

  it("uses the baked host version when the extension context has no ompVersion", async () => {
    const file = writeContextBreakdownExtension(tempLineage(), "19.8.14");
    const source = fs.readFileSync(file, "utf8");
    typecheckGeneratedExtension(file);
    const output = transpileGeneratedExtension(source, "cjs");
    const loaded = { exports: {} as { default?: (api: unknown) => void } };
    Function("module", "exports", output)(loaded, loaded.exports);
    const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => void>();
    let command: ((args: string, ctx: Record<string, unknown>) => Promise<void>) | undefined;
    loaded.exports.default!({
      on: (event: string, fn: (event: unknown, ctx: Record<string, unknown>) => void) => handlers.set(event, fn),
      registerCommand: (_name: string, options: { handler: typeof command }) => { command = options.handler; },
    });
    const published: PublishedBreakdown[] = [];
    const ctx = {
      ui: { setStatus: (key: string, text: string | undefined) => { if (text) published.push(JSON.parse(text) as PublishedBreakdown); } },
      getContextBreakdown: async () => BREAKDOWN,
      model: MODEL,
      sessionManager: { getBranch: () => [assistant({ contextTokens: 70_000, contextTokensSource: "server" })] },
    };
    await command!("", ctx);
    expect(published.at(-1)?.occupancySource).toBe("server");
    expect(published.at(-1)?.serverMeasuredTokens).toBe(70_000);
  });

  it("registers the remaining boundary handlers when a host rejects one event name", async () => {
    const h = executableExtension(
      { getContextBreakdown: async () => BREAKDOWN, model: MODEL, ompVersion: "19.8.11" },
      { rejectEvents: ["session_start", "session_switch", "session_branch"] },
    );
    await h.arm();
    await h.fireEvent("session_compact", { ompVersion: "19.8.11" });
    expect(h.latest().available).toBe(true);
  });

  it("publishes archiveFrames from the newest assistant reply and clears them after compaction", async () => {
    let branch: unknown[] = [
      { type: "message", message: { role: "assistant", contextSnapshot: { archiveFrames: 4 } } },
    ];
    const h = executableExtension({
      getContextBreakdown: async () => BREAKDOWN,
      model: MODEL,
      ompVersion: "19.8.16",
      sessionManager: { getBranch: () => branch },
    });
    await h.arm();
    expect(h.latest().archiveFrames).toBe(4);

    branch = [
      { type: "message", message: { role: "assistant", contextSnapshot: { archiveFrames: 4 } } },
      { type: "compaction" },
    ];
    await h.arm();
    expect(h.latest().archiveFrames).toBeUndefined();

    branch = [
      { type: "message", message: { role: "assistant" } },
    ];
    await h.arm();
    expect(h.latest().archiveFrames).toBeUndefined();
  });
});

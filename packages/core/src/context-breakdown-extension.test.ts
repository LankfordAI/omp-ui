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
  fetchedAtMs?: number;
}

interface Harness {
  published: PublishedBreakdown[];
  arm: () => Promise<void>;
  commandWith: (args: string) => Promise<void>;
  fireTurnEnd: () => Promise<void>;
  latest: () => PublishedBreakdown;
}

function executableExtension(ctxFields: Record<string, unknown>): Harness {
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
  let turnEnd: ((event: unknown, ctx: Record<string, unknown>) => void) | undefined;
  const published: PublishedBreakdown[] = [];
  const ui = {
    setStatus: (key: string, text: string | undefined): void => {
      expect(key).toBe(CONTEXT_BREAKDOWN_STATUS_KEY);
      if (text) published.push(JSON.parse(text) as PublishedBreakdown);
    },
  };
  factory({
    on: (event: string, fn: typeof turnEnd): void => {
      if (event === "turn_end") turnEnd = fn;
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
      if (!turnEnd) throw new Error("generated extension did not subscribe to turn_end");
      turnEnd({}, ctx);
      // The turn-end publish is fire-and-forget; drain the microtask chain.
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

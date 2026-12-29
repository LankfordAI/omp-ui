import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS_COMMAND, LIMITS_STATUS_KEY, parseLimits } from "./limits";
import { limitsExtensionPath, writeLimitsExtension } from "./limits-extension";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-limits-"));
  dirs.push(dir);
  return dir;
}

interface PublishedLimits {
  available: boolean;
  unavailable?: string;
  provider?: string | null;
  windows?: unknown[];
  bankedResets?: number;
  subscriptionPlan?: string;
  quotaLimited?: {
    limited: number;
    total: number;
    resetsAtMs: number | null;
    accounts: Array<{ label: string; resetsAtMs: number | null }>;
  };
  fetchedAtMs?: number;
}

function executableExtension(session: Record<string, unknown>) {
  class FakeAgentSession {
    promptCalls = 0;
    async prompt(): Promise<void> {
      this.promptCalls += 1;
    }
  }
  Object.assign(FakeAgentSession.prototype, session);

  const file = writeLimitsExtension(tempLineage());
  const source = fs.readFileSync(file, "utf8");
  const output = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  Function("module", "exports", output)(loaded, loaded.exports);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated extension has no default factory");

  let handler:
    | ((args: string, ctx: { ui: { setStatus: (key: string, text: string | undefined) => void } }) => Promise<void>)
    | undefined;
  const published: PublishedLimits[] = [];
  factory({
    pi: { AgentSession: FakeAgentSession },
    registerCommand: (name: string, options: { handler: typeof handler }): void => {
      expect(name).toBe(LIMITS_COMMAND);
      handler = options.handler;
    },
  });

  const callHandler = async (): Promise<void> => {
    if (!handler) throw new Error("generated extension did not register its command");
    await handler("", {
      ui: {
        setStatus: (key, text): void => {
          expect(key).toBe(LIMITS_STATUS_KEY);
          if (text) published.push(JSON.parse(text) as PublishedLimits);
        },
      },
    });
  };
  return {
    FakeAgentSession,
    published,
    arm: (): Promise<void> => callHandler(),
    latest: (): PublishedLimits => {
      const value = published.at(-1);
      if (!value) throw new Error("generated extension published no snapshot");
      return value;
    },
    // The prompt wrapper fetches fire-and-forget; drain the microtask chain
    // until its publish lands (fake timers never schedule a macrotask here).
    flush: async (): Promise<void> => {
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const REPORTS = [
  {
    provider: "anthropic",
    limits: [
      {
        label: "5 hour",
        amount: { usedFraction: 0.325 },
        window: { resetsAt: 1_761_700_000_000 },
        scope: { windowId: "anthropic:5h" },
      },
      // Neither a percent nor a reset time: omp's own rule drops it.
      { label: "empty", scope: { windowId: "anthropic:none" } },
    ],
    resetCredits: { availableCount: 2 },
  },
  { provider: "openai", limits: [{ label: "week", bucket: { utilization: 41 } }] },
];

describe("writeLimitsExtension", () => {
  it("writes the extension into the lineage dir, creating it when absent", () => {
    const dir = path.join(tempLineage(), "fresh");
    const file = writeLimitsExtension(dir);
    expect(file).toBe(limitsExtensionPath(dir));
    expect(fs.existsSync(file)).toBe(true);
  });

  it("emits the wire constants both sides agree on", () => {
    const source = fs.readFileSync(writeLimitsExtension(tempLineage()), "utf8");
    expect(source).toContain(JSON.stringify(LIMITS_STATUS_KEY));
    expect(source).toContain(JSON.stringify(LIMITS_COMMAND));
  });

  it("is rewritten on every spawn, so a stale build cannot outvote the contract", () => {
    const dir = tempLineage();
    fs.writeFileSync(limitsExtensionPath(dir), "// stale build\n");
    expect(fs.readFileSync(writeLimitsExtension(dir), "utf8")).not.toContain("stale");
  });

  it("writes a strict TypeScript extension omp can load", () => {
    typecheckGeneratedExtension(writeLimitsExtension(tempLineage()));
  });
});

describe("generated limits extension", () => {
  it("publishes the current provider's windows through fetchUsageReports", async () => {
    let fetches = 0;
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: async () => {
        fetches += 1;
        return REPORTS;
      },
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(fetches).toBe(1);
    expect(harness.latest()).toEqual({
      available: true,
      provider: "anthropic",
      windows: [
        { id: "anthropic:5h", label: "5 hour", percent: 32.5, resetsAtMs: 1_761_700_000_000 },
      ],
      bankedResets: 2,
      fetchedAtMs: expect.any(Number),
    });
  });

  it("publishes an empty snapshot when the provider has no report", async () => {
    const harness = executableExtension({
      model: { provider: "mistral" },
      fetchUsageReports: async () => REPORTS,
    });
    const session = new harness.FakeAgentSession();
    await session.prompt();
    await harness.flush();
    await harness.arm();
    expect(harness.latest()).toMatchObject({
      available: true,
      provider: "mistral",
      windows: [],
      bankedResets: 0,
    });
  });

  it("names the wait for a live session when the command lands before any prompt", async () => {
    const harness = executableExtension({ model: { provider: "anthropic" } });
    // The arm's pull runs before any prompt captured a root session; its
    // publish must be the honest "not yet", never a fabricated snapshot.
    await harness.arm();
    expect(harness.published.at(-1)).toEqual({
      available: false,
      unavailable: "no active omp session",
    });
  });

  it("publishes an empty snapshot when the model is unreadable", async () => {
    const harness = executableExtension({
      fetchUsageReports: async () => REPORTS,
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest()).toMatchObject({ available: true, provider: null, windows: [] });
  });

  it("degrades to a published unavailable reason when fetchUsageReports is absent", async () => {
    const harness = executableExtension({ model: { provider: "anthropic" } });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest()).toEqual({
      available: false,
      unavailable: "this omp build does not report provider usage",
    });
  });

  it("publishes the failure reason instead of throwing into the agent", async () => {
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: () => {
        throw new Error("auth expired");
      },
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await expect(session.prompt()).resolves.toBeUndefined();
    expect(harness.latest()).toMatchObject({ available: false });
    expect(String(harness.latest().unavailable)).toContain("auth expired");
  });

  it("re-probes at a turn end only past the five-minute cooldown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    let fetches = 0;
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: async () => {
        fetches += 1;
        return REPORTS;
      },
    });
    const session = new harness.FakeAgentSession();
    // The first prompt binds the root before the arm fetches; the wrapper
    // cannot publish while its ui channel is unbound.
    await session.prompt();
    await harness.flush();
    await harness.arm();
    expect(fetches).toBe(1);
    await session.prompt();
    await harness.flush();
    expect(fetches).toBe(1);
    vi.setSystemTime(new Date("2026-10-01T12:04:59Z"));
    await session.prompt();
    await harness.flush();
    expect(fetches).toBe(1);
    vi.setSystemTime(new Date("2026-10-01T12:05:01Z"));
    await session.prompt();
    await harness.flush();
    expect(fetches).toBe(2);
  });

  it("selects the freshest report when one provider stores several accounts", async () => {
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: async () => [
        {
          provider: "anthropic",
          fetchedAtMs: 1_000,
          limits: [{ label: "5 hour", amount: { usedFraction: 0.9 } }],
        },
        {
          provider: "anthropic",
          fetchedAtMs: 2_000,
          limits: [{ label: "5 hour", amount: { usedFraction: 0.1 } }],
        },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest().windows).toEqual([
      { id: "5 hour", label: "5 hour", percent: 10, resetsAtMs: null },
    ]);
  });

  it("publishes the selected report's subscription plan for every plan value", async () => {
    for (const plan of ["Max 5x", "Max 20x", "Pro", "Team", "Enterprise"]) {
      const harness = executableExtension({
        model: { provider: "anthropic" },
        fetchUsageReports: async () => [
          {
            provider: "anthropic",
            limits: [{ label: "5 hour", amount: { usedFraction: 0.5 } }],
            metadata: { subscriptionPlan: plan },
          },
        ],
      });
      const session = new harness.FakeAgentSession();
      await harness.arm();
      await session.prompt();
      await harness.flush();
      expect(harness.latest().subscriptionPlan).toBe(plan);
    }
  });

  it("publishes no plan key for an older report without metadata", async () => {
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: async () => [
        { provider: "anthropic", limits: [{ label: "5 hour", amount: { usedFraction: 0.5 } }] },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect("subscriptionPlan" in harness.latest()).toBe(false);
  });

  it("takes the plan only from the account whose windows it shows", async () => {
    // Two stored accounts: the freshest report has no plan; the stale one is
    // Max 20x. The snapshot must stay quiet, never borrow the other plan.
    const harness = executableExtension({
      model: { provider: "anthropic" },
      fetchUsageReports: async () => [
        {
          provider: "anthropic",
          fetchedAtMs: 1_000,
          limits: [{ label: "5 hour", amount: { usedFraction: 0.9 } }],
          metadata: { subscriptionPlan: "Max 20x" },
        },
        {
          provider: "anthropic",
          fetchedAtMs: 2_000,
          limits: [{ label: "5 hour", amount: { usedFraction: 0.1 } }],
        },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest().windows).toEqual([
      { id: "5 hour", label: "5 hour", percent: 10, resetsAtMs: null },
    ]);
    expect("subscriptionPlan" in harness.latest()).toBe(false);
  });

  it("publishes the identity-matched account's plan when several report", async () => {
    const harness = executableExtension({
      model: { provider: "anthropic" },
      oauth: { identity: () => "a@b.c" },
      fetchUsageReports: async () => [
        {
          provider: "anthropic",
          fetchedAtMs: 2_000,
          email: "z@y.x",
          limits: [{ label: "5 hour", amount: { usedFraction: 0.1 } }],
          metadata: { subscriptionPlan: "Enterprise" },
        },
        {
          provider: "anthropic",
          fetchedAtMs: 1_000,
          email: "a@b.c",
          limits: [{ label: "5 hour", amount: { usedFraction: 0.9 } }],
          metadata: { subscriptionPlan: "Pro" },
        },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest().subscriptionPlan).toBe("Pro");
    expect(harness.latest().windows).toEqual([
      { id: "5 hour", label: "5 hour", percent: 90, resetsAtMs: null },
    ]);
  });

  it("aggregates partial 1/3 retry-after exhaustion with soonest future reset and excludes synthetic retry-after windows", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-10-01T12:00:00Z").getTime();
    vi.setSystemTime(now);
    const harness = executableExtension({
      model: { provider: "openai-codex", id: "gpt-5.3-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          fetchedAt: now,
          notes: [],
          metadata: { credentialId: 1, email: "a@example.com" },
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "openai-codex" },
              window: { id: "retry-after", label: "Retry-after", resetsAt: now + 30 * 60_000 },
              amount: { usedFraction: 1, unit: "unknown" },
              status: "exhausted",
            },
          ],
        },
        {
          provider: "openai-codex",
          fetchedAt: now,
          notes: [],
          metadata: { credentialId: 2, email: "b@example.com" },
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "openai-codex" },
              window: { id: "retry-after", label: "Retry-after" },
              amount: { usedFraction: 0, unit: "unknown" },
              status: "ok",
            },
          ],
        },
        {
          provider: "openai-codex",
          fetchedAt: now,
          notes: [],
          metadata: { credentialId: 3, email: "c@example.com" },
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "openai-codex" },
              window: { id: "retry-after", label: "Retry-after" },
              amount: { usedFraction: 0, unit: "unknown" },
              status: "ok",
            },
          ],
        },
        // Non-retry-after report for same provider must NOT inflate total.
        {
          provider: "openai-codex",
          fetchedAt: now,
          limits: [{ label: "5 hour", amount: { usedFraction: 0.4 }, scope: { windowId: "5h" } }],
        },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest().quotaLimited).toEqual({
      limited: 1,
      total: 3,
      resetsAtMs: now + 30 * 60_000,
      accounts: [{ label: "a@example.com", resetsAtMs: now + 30 * 60_000 }],
    });
    expect(harness.latest().windows).toEqual([]);
  });

  it("aggregates 2/2 all blocked sorted by soonest reset and preserves non-retry-after real windows", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-10-01T12:00:00Z").getTime();
    vi.setSystemTime(now);
    const harness = executableExtension({
      model: { provider: "anthropic", id: "claude-sonnet-4" },
      fetchUsageReports: async () => [
        {
          provider: "anthropic",
          fetchedAt: now,
          metadata: { credentialId: 7 },
          limits: [
            {
              label: "5 hour",
              amount: { usedFraction: 0.8 },
              window: { id: "5h", resetsAt: now + 120 * 60_000 },
              scope: { windowId: "anthropic:5h" },
            },
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "anthropic" },
              window: { id: "retry-after", label: "Retry-after", resetsAt: now + 45 * 60_000 },
              amount: { usedFraction: 1, unit: "unknown" },
              status: "exhausted",
            },
          ],
        },
        {
          provider: "anthropic",
          fetchedAt: now,
          metadata: { accountId: "acct-early" },
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "anthropic" },
              window: { id: "retry-after", label: "Retry-after", resetsAt: now + 10 * 60_000 },
              amount: { usedFraction: 1, unit: "unknown" },
              status: "exhausted",
            },
          ],
        },
      ],
    });
    const session = new harness.FakeAgentSession();
    await harness.arm();
    await session.prompt();
    await harness.flush();
    expect(harness.latest().quotaLimited).toEqual({
      limited: 2,
      total: 2,
      resetsAtMs: now + 10 * 60_000,
      accounts: [
        { label: "acct-early", resetsAtMs: now + 10 * 60_000 },
        { label: "Account #7", resetsAtMs: now + 45 * 60_000 },
      ],
    });
    expect(harness.latest().windows).toEqual([
      { id: "anthropic:5h", label: "5 hour", percent: 80, resetsAtMs: now + 120 * 60_000 },
    ]);
  });

  it("matches model-scoped retry-after limits case-insensitively and ignores non-matching models", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-10-01T12:00:00Z").getTime();
    vi.setSystemTime(now);
    const reports = [
      {
        provider: "google-gemini-cli",
        fetchedAt: now,
        metadata: { email: "user@example.com" },
        limits: [
          {
            id: "retry-after:gemini-2.5-pro",
            label: "Retry-after (gemini-2.5-pro)",
            scope: { provider: "google-gemini-cli", modelId: "Gemini-2.5-Pro" },
            window: { id: "retry-after", label: "Retry-after", resetsAt: now + 20 * 60_000 },
            amount: { usedFraction: 1, unit: "unknown" },
            status: "exhausted",
          },
        ],
      },
    ];

    const matching = executableExtension({
      model: { provider: "google-gemini-cli", id: "gemini-2.5-pro" },
      fetchUsageReports: async () => reports,
    });
    const s1 = new matching.FakeAgentSession();
    await matching.arm();
    await s1.prompt();
    await matching.flush();
    expect(matching.latest().quotaLimited).toEqual({
      limited: 1,
      total: 1,
      resetsAtMs: now + 20 * 60_000,
      accounts: [{ label: "user@example.com", resetsAtMs: now + 20 * 60_000 }],
    });

    const otherModel = executableExtension({
      model: { provider: "google-gemini-cli", id: "gemini-2.5-flash" },
      fetchUsageReports: async () => reports,
    });
    const s2 = new otherModel.FakeAgentSession();
    await otherModel.arm();
    await s2.prompt();
    await otherModel.flush();
    expect("quotaLimited" in otherModel.latest()).toBe(false);

    const noModel = executableExtension({
      model: { provider: "google-gemini-cli" },
      fetchUsageReports: async () => reports,
    });
    const s3 = new noModel.FakeAgentSession();
    await noModel.arm();
    await s3.prompt();
    await noModel.flush();
    expect("quotaLimited" in noModel.latest()).toBe(false);
  });

  it("matches unscoped global retry-after limits even when model id is absent, and omits zero-limited pools", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-10-01T12:00:00Z").getTime();
    vi.setSystemTime(now);
    const unscoped = executableExtension({
      model: { provider: "openai-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          fetchedAt: now,
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "openai-codex" },
              window: { id: "retry-after", label: "Retry-after", resetsAt: now + 15 * 60_000 },
              amount: { usedFraction: 1, unit: "unknown" },
              status: "exhausted",
            },
          ],
        },
      ],
    });
    const s1 = new unscoped.FakeAgentSession();
    await unscoped.arm();
    await s1.prompt();
    await unscoped.flush();
    expect(unscoped.latest().quotaLimited).toEqual({
      limited: 1,
      total: 1,
      resetsAtMs: now + 15 * 60_000,
      accounts: [{ label: "Account #1", resetsAtMs: now + 15 * 60_000 }],
    });

    const zeroLimited = executableExtension({
      model: { provider: "openai-codex", id: "gpt-5.3-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          fetchedAt: now,
          limits: [
            {
              id: "retry-after",
              label: "Retry-after",
              scope: { provider: "openai-codex" },
              window: { id: "retry-after", label: "Retry-after" },
              amount: { usedFraction: 0, unit: "unknown" },
              status: "ok",
            },
          ],
        },
      ],
    });
    const s2 = new zeroLimited.FakeAgentSession();
    await zeroLimited.arm();
    await s2.prompt();
    await zeroLimited.flush();
    expect("quotaLimited" in zeroLimited.latest()).toBe(false);
  });

  it("publishes purchased credits for paying and capped accounts and omits empty credits", async () => {
    const paying = executableExtension({
      model: { provider: "openai-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          limits: [],
          credits: {
            balance: "42.500",
            hasCredits: true,
            unlimited: false,
            overageLimitReached: false,
            spendCapReached: false,
            funding: "credits",
          },
        },
      ],
    });
    const s1 = new paying.FakeAgentSession();
    await paying.arm();
    await s1.prompt();
    await paying.flush();
    expect(parseLimits(JSON.stringify(paying.latest()))?.credits).toEqual({
      balance: "42.500",
      unlimited: false,
      capReached: false,
      funding: "credits",
    });

    const capped = executableExtension({
      model: { provider: "openai-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          limits: [],
          credits: {
            balance: "bad-value",
            hasCredits: false,
            unlimited: false,
            spendCapReached: true,
            funding: "bogus",
          },
        },
      ],
    });
    const s2 = new capped.FakeAgentSession();
    await capped.arm();
    await s2.prompt();
    await capped.flush();
    expect(parseLimits(JSON.stringify(capped.latest()))?.credits).toEqual({
      balance: null,
      unlimited: false,
      capReached: true,
      funding: "unknown",
    });

    const empty = executableExtension({
      model: { provider: "openai-codex" },
      fetchUsageReports: async () => [
        {
          provider: "openai-codex",
          limits: [],
          credits: {
            balance: "0.00",
            hasCredits: false,
            unlimited: false,
            overageLimitReached: false,
            spendCapReached: false,
            funding: "included",
          },
        },
      ],
    });
    const s3 = new empty.FakeAgentSession();
    await empty.arm();
    await s3.prompt();
    await empty.flush();
    expect(parseLimits(JSON.stringify(empty.latest()))?.credits).toBeUndefined();
  });
});

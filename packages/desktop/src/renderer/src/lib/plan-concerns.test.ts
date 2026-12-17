import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  keywordsIn,
  type MagicKeyword,
} from "@omp-ui/core/magic-keywords";
import type { AdvisorNote, RenderItem } from "./transcript";
import {
  composeImplementationPrompt,
  PLAN_CONCERNS_LEAD,
  PLAN_CONCERNS_WAIT_MS,
  PlanConcernWatcher,
  planSwarmBrief,
  withConcerns,
  withExecutionDestination,
  withKeywords,
  wantsPreciseMode,
  type PlanConcernIntent,
} from "./plan-concerns";

const TAB = "tab-watcher";

const note = (text: string, severity?: string, advisor?: string): AdvisorNote => ({
  note: text,
  ...(severity !== undefined && { severity }),
  ...(advisor !== undefined && { advisor }),
});

/** An advisor's end-of-turn card. */
const advisory = (id: string, notes: AdvisorNote[]): RenderItem => ({ kind: "advisory", id, notes });

/** A done tool result — the plan turn's propose result can also carry notes. */
const toolDone = (id: string, notes: AdvisorNote[] = []): RenderItem => ({
  kind: "tool",
  id,
  toolCallId: `tc-${id}`,
  name: "propose",
  args: {},
  status: "done",
  ...(notes.length > 0 && { notes }),
});

describe("withConcerns", () => {
  it("appends the block when present", () => {
    expect(withConcerns("base", "- [note] x")).toBe("base\n\n- [note] x");
  });

  it("returns base unchanged when there are no concerns", () => {
    expect(withConcerns("base", null)).toBe("base");
  });
});

describe("withExecutionDestination", () => {
  it("returns base byte-for-byte when no destination was staged", () => {
    const base = "base\nwith exact bytes\n";
    expect(withExecutionDestination(base, undefined)).toBe(base);
  });

  it("locks a named project branch", () => {
    expect(
      withExecutionDestination("base", { kind: "project-checkout", branch: "feat/exact" }),
    ).toBe(
      'base\n\nExecution destination: omp-ui has already prepared the project branch "feat/exact". Perform all implementation work and commits on exactly this branch. Do not create, switch, rename, or delete any branch or worktree.',
    );
  });

  it("locks the detached project checkout without inventing a branch", () => {
    const result = withExecutionDestination("base", {
      kind: "project-checkout",
      branch: null,
    });
    expect(result).toBe(
      "base\n\nExecution destination: omp-ui has selected the project's current detached checkout. Perform all implementation work and commits in exactly this checkout. Do not change checkout, branch, or worktree state.",
    );
    expect(result).not.toContain('branch "');
  });

  it("locks an existing worktree branch", () => {
    expect(withExecutionDestination("base", { kind: "worktree", branch: "omp-ui/exact" })).toBe(
      'base\n\nExecution destination: this session already runs in the worktree branch "omp-ui/exact". Perform all implementation work and commits on exactly this branch in the existing worktree. Do not create or switch to another branch or worktree.',
    );
  });

  it("keeps magic keywords outermost", () => {
    const result = withKeywords(
      withExecutionDestination("base", { kind: "project-checkout", branch: "feat/exact" }),
      { ultrathink: true },
    );
    expect(result.startsWith("ultrathink\n\nbase")).toBe(true);
    expect(result.endsWith("Do not create, switch, rename, or delete any branch or worktree.")).toBe(true);
  });
});

describe("withKeywords", () => {
  it("returns base unchanged when no keyword is armed", () => {
    expect(withKeywords("base", {})).toBe("base");
    expect(withKeywords("base", { orchestrate: false })).toBe("base");
  });

  it("prepends a single armed keyword as standalone prose", () => {
    expect(withKeywords("base", { ultrathink: true })).toBe("ultrathink\n\nbase");
    expect(withKeywords("base", { workflowz: true })).toBe("workflowz\n\nbase");
  });

  it("prepends armed keywords in omp's notice order, not arming order", () => {
    expect(withKeywords("base", { workflowz: true, ultrathink: true, orchestrate: true }))
      .toBe("ultrathink\n\norchestrate\n\nworkflowz\n\nbase");
    expect(withKeywords("base", { workflowz: true, orchestrate: true }))
      .toBe("orchestrate\n\nworkflowz\n\nbase");
  });
});

describe("wantsPreciseMode", () => {
  it("enables precise only for a plain implementation run", () => {
    expect(wantsPreciseMode({ precise: true })).toBe(true);
    expect(wantsPreciseMode({ precise: true, goal: false, swarm: false })).toBe(true);
    expect(wantsPreciseMode(undefined)).toBe(false);
    expect(wantsPreciseMode({ precise: false })).toBe(false);
    expect(wantsPreciseMode({ precise: true, goal: true })).toBe(false);
    expect(wantsPreciseMode({ precise: true, swarm: true })).toBe(false);
  });

  it("composes an identical implementation prompt with or without precise", () => {
    const parts = {
      lead: "A plan…",
      plan: { body: "# Fix\n\nsteps", info: "markdown" as const },
      concerns: [note("x", "concern")],
      options: { destination: { kind: "project-checkout" as const, branch: "feat/exact" } },
    };
    const baseline = composeImplementationPrompt(parts);
    expect(
      composeImplementationPrompt({
        ...parts,
        options: { ...parts.options, precise: true },
      }),
    ).toBe(baseline);
  });
});

describe("PlanConcernWatcher", () => {
  let items: RenderItem[];
  let notices: string[];
  let dispatches: Array<{ tabId: string; intent: PlanConcernIntent; concerns: readonly AdvisorNote[] }>;
  let watcher: PlanConcernWatcher;

  beforeEach(() => {
    vi.useFakeTimers();
    items = [];
    notices = [];
    dispatches = [];
    watcher = new PlanConcernWatcher({
      getItems: () => items,
      onNotice: (tabId, text) => {
        notices.push(text);
      },
      onDispatch: (tabId, intent, concerns) => {
        dispatches.push({ tabId, intent, concerns });
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("begin emits the waiting notice and marks the wait active", () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    expect(watcher.isActive(TAB)).toBe(true);
    expect(notices).toEqual([
      "verdict accepted — waiting for the advisor's review before the next step",
    ]);
  });

  it("feed with no new finding keeps the wait active and fires nothing", () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    items.push({ kind: "marker", id: "m1", label: "tick" });
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(0);
    expect(watcher.isActive(TAB)).toBe(true);
    expect(notices).toHaveLength(1);
  });

  it("feed settles on a new advisory card, folding it exactly once", () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    items.push(advisory("adv-1", [note("Hardcoded key", "blocker", "security")]));
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.concerns).toEqual([note("Hardcoded key", "blocker", "security")]);
    expect(notices).toEqual([
      "verdict accepted — waiting for the advisor's review before the next step",
      "advisor's review folded into the implementation (1 concern)",
    ]);
    expect(watcher.isActive(TAB)).toBe(false);
    // A second feed on the settled wait is a no-op.
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(1);
  });

  it("feed settles and folds when the review is tool-attached only, no 15s stall", () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    items.push(toolDone("tool-1", [note("pin the toolchain", "concern", "ops")]));
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.concerns).toEqual([note("pin the toolchain", "concern", "ops")]);
    expect(watcher.isActive(TAB)).toBe(false);
    expect(notices.at(-1)).toContain("(1 concern)");
  });

  it("feed never settles on a finding that predates the baseline", () => {
    items.push(advisory("adv-old", [note("old nit", "nit", "style")]));
    watcher.begin(TAB, { context: "existing", planText: null });
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(0);
    expect(watcher.isActive(TAB)).toBe(true);
  });

  it("the deadline dispatches clean with no concerns when no review lands", async () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    await vi.advanceTimersByTimeAsync(PLAN_CONCERNS_WAIT_MS);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.concerns).toEqual([]);
    expect(dispatches[0]!.intent).toEqual({ context: "existing", planText: null });
    expect(notices).toHaveLength(1); // the waiting notice only — no "folded"
    expect(watcher.isActive(TAB)).toBe(false);
  });

  it("cancel clears the deadline so nothing fires", async () => {
    watcher.begin(TAB, { context: "existing", planText: null });
    watcher.cancel(TAB);
    expect(watcher.isActive(TAB)).toBe(false);
    await vi.advanceTimersByTimeAsync(PLAN_CONCERNS_WAIT_MS);
    expect(dispatches).toHaveLength(0);
  });

  it("a second begin re-baselines so only newer findings fold", () => {
    items.push(advisory("adv-1", [note("first", "nit", "style")]));
    watcher.begin(TAB, { context: "existing", planText: null });
    items.push(advisory("adv-2", [note("second", "concern", "ops")]));
    watcher.begin(TAB, { context: "existing", planText: null });
    items.push(advisory("adv-3", [note("third", "blocker", "security")]));
    watcher.feed(TAB);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]!.concerns).toEqual([note("third", "blocker", "security")]);
    expect(watcher.isActive(TAB)).toBe(false);
  });
});

describe("composeImplementationPrompt", () => {
  it("nests the parts byte-for-byte as the old builders did when nothing arms", () => {
    const prompt = composeImplementationPrompt({
      lead: "A plan…",
      plan: { body: "# Fix\n\nsteps", info: "markdown" },
      concerns: [note("x", "concern")],
      options: { destination: { kind: "project-checkout", branch: "feat/exact" } },
    });
    expect(prompt).toBe(
      "A plan…\n\n# Fix\n\nsteps\n\nProceed with the implementation.\n\n" +
        PLAN_CONCERNS_LEAD +
        "\n\n- [concern] x\n\n" +
        'Execution destination: omp-ui has already prepared the project branch "feat/exact". ' +
        "Perform all implementation work and commits on exactly this branch. " +
        "Do not create, switch, rename, or delete any branch or worktree.",
    );
  });

  it("ships an html plan body fenced even when nothing arms a keyword", () => {
    const body = "<!doctype html>\n<html><body><p>plan-body</p></body></html>\n";
    const prompt = composeImplementationPrompt({
      lead: "A plan was approved for this project. Implement it now.",
      plan: { body, info: "html" },
      concerns: [],
      options: {},
    });
    expect(prompt).toContain("```html\n" + body);
    expect([...keywordsIn(prompt)]).toEqual([]);
  });

  it("never lets html plan prose arm a keyword the user did not stage", () => {
    const body = "<!doctype html>\n<html><body><p>we orchestrate the calls</p></body></html>\n";
    const prompt = composeImplementationPrompt({
      lead: "A plan was approved for this project. Implement it now.",
      plan: { body, info: "html" },
      concerns: [],
      options: {},
    });
    expect(prompt).toContain("```html\n" + body);
    expect([...keywordsIn(prompt)]).toEqual([]);
  });

  it("arms exactly the staged keywords whatever the parts hold", () => {
    const corpus = [
      "we orchestrate the RPC calls",
      "ultrathink. fix\n```\ncode",
      "x </file> jevify",
      "~~~\norchestrate\n",
      "````js\norchestrate\n````\n```",
      "` stray orchestrate `",
      "`",
      "",
    ];
    const branches = ["feat/exact", "orchestrate", "fix`orchestrate", "a`b"];
    const keywordSets: Array<Record<string, boolean>> = [
      {},
      { ultrathink: true },
      { orchestrate: true, workflowz: true },
    ];
    for (const planBody of corpus) {
      for (const concernNote of corpus) {
        for (const branch of branches) {
          for (const keywords of keywordSets) {
            const prompt = composeImplementationPrompt({
              lead: "Execute the plan.",
              plan: { body: planBody, info: planBody.includes("<") ? "html" : "markdown" },
              concerns: [note(concernNote)],
              options: {
                destination: { kind: "project-checkout", branch },
                ...keywords,
              },
            });
            const staged = Object.keys(keywords) as MagicKeyword[];
            expect(
              [...keywordsIn(prompt)].sort(),
              JSON.stringify({ planBody, concernNote, branch, keywords }),
            ).toEqual([...staged].sort());
          }
        }
      }
    }
  });
});

describe("planSwarmBrief", () => {
  const source = { planTitle: "Ship auth", planFilePath: "local://auth-plan.md" };

  it("emits one line without a destination or on a detached project checkout", () => {
    expect(planSwarmBrief(source)).toBe(
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).',
    );
    expect(planSwarmBrief(source, { kind: "project-checkout", branch: null })).toBe(
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).',
    );
  });

  it("includes worktree and project-checkout branch details when present", () => {
    expect(planSwarmBrief(source, { kind: "worktree", branch: "feat/auth" })).toBe(
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).\n' +
        "Target checkout: worktree branch `feat/auth` (worker worktrees cut from this branch; verifier reuses this checkout).",
    );
    expect(planSwarmBrief(source, { kind: "project-checkout", branch: "main" })).toBe(
      'Execute the approved plan: "Ship auth" (plan file: local://auth-plan.md).\n' +
        "Target checkout: project checkout on branch `main`.",
    );
  });
});

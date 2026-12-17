import type { PlanImplementationSource, SwarmRoleModels } from "@omp-ui/core/types";
import {
  inertBlock,
  type KeywordQuoting,
  type MagicKeyword,
  VERBATIM_QUOTING,
  withoutAccidentalKeywords,
} from "@omp-ui/core/magic-keywords";
import { collectNewConcerns, renderConcernsBlock } from "./advisor-concerns";
import type { ModelInfo } from "./rpc-types";
import type { AdvisorNote, RenderItem } from "./transcript";

/**
 * Where an approved plan is implemented, chosen on the review pane.
 * Moved here from store.ts (was `export type PlanExecutionContext`) so this
 * module owns the whole plan-execute handoff.
 */
export type PlanExecutionContext = "existing" | "compacted" | "fresh" | "worktree";

/** How long after a plan verdict to let the drafting turn's advisor review land. */
export const PLAN_CONCERNS_WAIT_MS = 15_000;

/** The instruction lead on the plan-execution fold. */
export const PLAN_CONCERNS_LEAD = "The advisor flagged these concerns about the plan. Address them:";

/** Appends the advisor block to a dispatch prompt, when there is one. */
export function withConcerns(base: string, concerns: string | null): string {
  return concerns ? `${base}\n\n${concerns}` : base;
}

/** The checkout that plan review prepared for the implementation. */
export type PlanExecutionDestination =
  | { kind: "project-checkout"; branch: string | null }
  | { kind: "worktree"; branch: string };

/** Appends the prepared checkout as the implementation prompt's final contract. */
export function withExecutionDestination(
  base: string,
  destination: PlanExecutionDestination | undefined,
  quote: KeywordQuoting = VERBATIM_QUOTING,
): string {
  if (destination === undefined) return base;
  if (destination.kind === "worktree") {
    return `${base}\n\nExecution destination: this session already runs in the worktree branch ${quote.inline(JSON.stringify(destination.branch))}. Perform all implementation work and commits on exactly this branch in the existing worktree. Do not create or switch to another branch or worktree.`;
  }
  if (destination.branch === null) {
    return `${base}\n\nExecution destination: omp-ui has selected the project's current detached checkout. Perform all implementation work and commits in exactly this checkout. Do not change checkout, branch, or worktree state.`;
  }
  return `${base}\n\nExecution destination: omp-ui has already prepared the project branch ${quote.inline(JSON.stringify(destination.branch))}. Perform all implementation work and commits on exactly this branch. Do not create, switch, rename, or delete any branch or worktree.`;
}

/**
 * Everything the review pane stages for the implementation dispatch. Undefined
 * fields keep the receiving session's current value; the modal always sends
 * the full staged tuple, legacy callers send none.
 */
export interface PlanExecutionOptions {
  /** Fold the advisor's plan-turn review into the implementation prompt (default true). */
  addressAdvisor?: boolean;
  /** Exact checkout prepared by plan review; appended as the final prompt contract. */
  destination?: PlanExecutionDestination;
  /** Prepend omp's `ultrathink` magic keyword to the implementation prompt. */
  ultrathink?: boolean;
  /** Prepend omp's `orchestrate` magic keyword to the implementation prompt. */
  orchestrate?: boolean;
  /** Prepend omp's `workflowz` magic keyword to the implementation prompt. */
  workflowz?: boolean;
  /** Arm omp goal mode on the executing session after the implementation prompt. */
  goal?: boolean;
  /**
   * Enable omp precise mode on the executing Build session before the
   * implementation prompt. Ignored when goal or swarm is set.
   */
  precise?: boolean;
  /** Start the implementation session as a swarm coordinator instead of sending a plain prompt. */
  swarm?: boolean;
  /** Link the fresh/worktree implementation session back to this read-only planner for autonomous review (issue #1690). */
  linkedReview?: boolean;
  /**
   * When true (swarm armed, user did not override model/thinking in the modal,
   * and a coordinator role default is configured), skip applyStagedParams
   * model/thinking writes so SwarmManager.start() applies the configured
   * coordinator role default cleanly.
   */
  swarmUseRoleModel?: boolean;
  /** Per-role model overrides for this swarm run; omitted or all-null inherits defaults. */
  swarmRoleModels?: Partial<SwarmRoleModels>;
  /** Optional spend cap in USD for the started swarm; null = uncapped. */
  swarmSpendCapUsd?: number | null;
  /** Staged main model; applied to the receiving session when it differs. */
  model?: ModelInfo | null;
  /** Staged main thinking level; applied when it differs. */
  thinkingLevel?: string | null;
  /** Staged advisor flag; a change on a live same-session context relaunches it. */
  advisor?: boolean;
  /** Staged advisor `model[:level]` selector; null defers to omp's modelRoles.advisor. */
  advisorModel?: string | null;
  /**
   * Dedicated worktree for a "worktree" context spawn: the branch is cut from
   * baseRef (null = the project checkout's HEAD) under the app's worktrees
   * root. With baseBranch (issue #405) that branch is created from baseRef
   * first and the session branch is cut from it, so it becomes the recorded
   * base. Set only when context is "worktree"; ignored by every other
   * context; null when the planning checkout is reused.
   */
  worktree?: { branch: string; baseRef: string | null; baseBranch: string | null } | null;
}

/**
 * Precise mode is staged only for a plain implementation run. Goal owns the
 * session mode slot and refuses precise; swarm uses multiple sessions, so
 * precise would cover only the coordinator. The modal prevents combining
 * them; this keeps legacy callers deterministic.
 */
export function wantsPreciseMode(options: PlanExecutionOptions | undefined): boolean {
  return (
    options?.precise === true &&
    options?.goal !== true &&
    options?.swarm !== true
  );
}

/** Warn notice appended to the receiving session when precise could not be enabled. */
export const PRECISE_UNAVAILABLE_NOTICE =
  "precise mode could not be enabled — the implementation prompt was sent without it";

/** The keywords plan review can stage, in omp's notice order. */
export const STAGED_KEYWORDS = ["ultrathink", "orchestrate", "workflowz"] as const satisfies readonly MagicKeyword[];

export type StagedKeyword = (typeof STAGED_KEYWORDS)[number];

/**
 * Prepends the armed magic keywords. omp builds each hidden notice from the
 * keyword in the prompt text itself, so each word must lead as standalone
 * prose — blank-line separation keeps the ported LEFT/RIGHT boundary rules
 * (@omp-ui/core/magic-keywords) matching. The order is fixed to omp's notice-push
 * order (AgentSession.#createMagicKeywordNotices: ultrathink, orchestrate,
 * workflow), never the order the switches were flipped, so the dispatched
 * prompt is deterministic. `jevify` (bulk classification) is not a
 * plan-implementation mode, so plan review never stages it.
 */
export function withKeywords(
  base: string,
  keywords: Pick<PlanExecutionOptions, "ultrathink" | "orchestrate" | "workflowz">,
): string {
  const lead = STAGED_KEYWORDS.filter((k) => keywords[k] === true).join("\n\n");
  return lead === "" ? base : `${lead}\n\n${base}`;
}

/**
 * The objective an armed plan dispatch creates on the executing session (the
 * "Run as goal" switch). One construction shared by both dispatch paths and
 * their tests so the goal text is deterministic: the plan's title and
 * artifact, never plan prose — prose in a goal objective would be a second
 * surface that can arm magic keywords.
 */
export function planGoalObjective(
  source: Pick<PlanImplementationSource, "planTitle" | "planFilePath">,
): string {
  return (
    `Execute the approved plan: "${source.planTitle}" ` +
    `(plan file: ${source.planFilePath}). Complete every item.`
  );
}

/**
 * Compact Markdown brief posted as board #1 when a plan is dispatched as a
 * swarm. Full plan text rides in `kickoffContext`, never in `posts.jsonl`.
 */
export function planSwarmBrief(
  source: Pick<PlanImplementationSource, "planTitle" | "planFilePath">,
  destination?: PlanExecutionDestination,
): string {
  const firstLine = `Execute the approved plan: "${source.planTitle}" (plan file: ${source.planFilePath}).`;
  if (destination === undefined) return firstLine;
  if (destination.kind === "worktree") {
    return `${firstLine}\nTarget checkout: worktree branch \`${destination.branch}\` (worker worktrees cut from this branch; verifier reuses this checkout).`;
  }
  if (destination.branch !== null) {
    return `${firstLine}\nTarget checkout: project checkout on branch \`${destination.branch}\`.`;
  }
  return firstLine;
}

export interface ImplementationPromptParts {
  lead: string;
  /** Fresh sessions only: the seeded plan and its fence info. */
  plan: { body: string; info: "markdown" | "html" } | null;
  concerns: readonly AdvisorNote[];
  options: PlanExecutionOptions | undefined;
}

/**
 * The one place an implementation prompt is built. Composed verbatim first;
 * when the verbatim bytes would arm a keyword the user never typed — a plan
 * saying "we orchestrate the RPC calls", a branch name, a concerns note —
 * every un-authored field rebuilds inert-quoted. The staged keywords then
 * lead, so the armed set is exactly what review switched on. An html plan
 * body is fenced in both passes: the transcript's plan viewer renders a
 * settled ```html fence, inertBlock's fence cannot be escaped from inside
 * the document, and the fence masks the body for keyword detection.
 */
export function composeImplementationPrompt(parts: ImplementationPromptParts): string {
  const body = withoutAccidentalKeywords((q) => {
    // An html body always ships fenced: the transcript's plan viewer renders a
    // settled ```html fence (Markdown.tsx Block case), inertBlock's fence cannot
    // be escaped from inside the document, and the fence masks the body for
    // keyword detection. Markdown stays verbatim; inert rebuilds still fence.
    const planBlock =
      parts.plan === null
        ? null
        : parts.plan.info === "html"
          ? inertBlock(parts.plan.body, "html")
          : q.block(parts.plan.body, parts.plan.info);
    const head =
      planBlock === null
        ? parts.lead
        : `${parts.lead}\n\n${planBlock}\n\nProceed with the implementation.`;
    return withExecutionDestination(
      withConcerns(head, renderConcernsBlock(parts.concerns, PLAN_CONCERNS_LEAD, q)),
      parts.options?.destination,
      q,
    );
  });
  return withKeywords(body, parts.options ?? {});
}

export interface PlanConcernIntent {
  context: PlanExecutionContext;
  planText: string | null;
  /** Accepted proposal provenance captured before the review pane is cleared. */
  readonly planImplementationSource?: Readonly<PlanImplementationSource>;
  options?: PlanExecutionOptions;
}

export interface PlanConcernCallbacks {
  /** Transcript notice ("verdict accepted — waiting…", "…folded (N concerns)"). */
  onNotice(tabId: string, text: string): void;
  /** Fire the implementation dispatch once a review (or the deadline) settles. */
  onDispatch(tabId: string, intent: PlanConcernIntent, concerns: readonly AdvisorNote[]): void;
}

interface ActiveWait {
  intent: PlanConcernIntent;
  baseline: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Holds an approve-verdict's dispatch for the drafting turn's advisor review.
 * The review gate blocks inside the plan turn, so the review lands only after
 * the verdict; this waits, bounded, for the first new concern and then fires
 * the dispatch — forced clean by the deadline if none lands. Owns its timers,
 * so the store just begins/feeds/cancels; per-tab map, same pattern as the
 * store's termWriters/rpcBooting.
 */
export class PlanConcernWatcher {
  private active = new Map<string, ActiveWait>();

  constructor(
    private callbacks: PlanConcernCallbacks & { getItems(tabId: string): RenderItem[] },
    private deadlineMs: number = PLAN_CONCERNS_WAIT_MS,
  ) {}

  begin(tabId: string, intent: PlanConcernIntent): void {
    this.cancel(tabId); // a re-verdict re-baselines, never stacks waits
    const baseline = this.callbacks.getItems(tabId).length;
    const timer = setTimeout(() => this.settle(tabId), this.deadlineMs);
    this.active.set(tabId, { intent, baseline, timer });
    this.callbacks.onNotice(
      tabId,
      "verdict accepted — waiting for the advisor's review before the next step",
    );
  }

  /** Called on every transcript frame; settles the moment a new concern lands. */
  feed(tabId: string): void {
    const wait = this.active.get(tabId);
    if (!wait) return;
    if (collectNewConcerns(this.callbacks.getItems(tabId), wait.baseline).length === 0) return;
    this.settle(tabId);
  }

  isActive(tabId: string): boolean {
    return this.active.has(tabId);
  }

  cancel(tabId: string): void {
    const wait = this.active.get(tabId);
    if (!wait) return;
    clearTimeout(wait.timer);
    this.active.delete(tabId);
  }

  /** Settle fires once: clear the timer and entry, then fold + dispatch. */
  private settle(tabId: string): void {
    const wait = this.active.get(tabId);
    if (!wait) return;
    this.cancel(tabId);
    const notes = collectNewConcerns(this.callbacks.getItems(tabId), wait.baseline);
    if (notes.length > 0) {
      this.callbacks.onNotice(
        tabId,
        `advisor's review folded into the implementation (${notes.length} concern${notes.length === 1 ? "" : "s"})`,
      );
    }
    this.callbacks.onDispatch(tabId, wait.intent, notes);
  }
}

// Frame reduction slice tests (moved verbatim from store.test.ts for #295).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAGIC_KEYWORDS } from "@omp-ui/core/magic-keywords";
import type {
  AppUpdateState,
  BackendState,
  OmpUpdateState,
  ProviderOAuthState,
  RemoteState,
} from "@omp-ui/core/types";
import type { McpEndpointState } from "@omp-ui/core/mcp-endpoint";
import type { WebhooksState } from "@omp-ui/core/webhook";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import type { LivePhase, LiveSnapshot } from "@omp-ui/core/live-voice";
import { LIVE_ORPHAN_SETTLE_MS } from "@omp-ui/core/live-voice";
import {
  ADVISOR_REPLY_CAP_NOTICE,
  ADVISOR_REPLY_LEAD,
  ADVISOR_REPLY_SETTLE_MS,
} from "../../lib/advisor-reply";
import {
  STALL_CONTINUE_CAP_NOTICE,
  STALL_CONTINUE_LEAD,
  STALL_CONTINUE_REPETITION_LEAD,
  STALL_CONTINUE_SETTLE_MS,
} from "../../lib/stall-continue";
import { PLAN_STATUS_KEY } from "@omp-ui/core/plan";
import { MCP_RUNTIME_STATUS_KEY } from "@omp-ui/core/mcp-status";
import { CAPABILITIES_STATUS_KEY } from "@omp-ui/core/capabilities";
import {
  SESSION_SPEND_STATUS_KEY,
  emptySpendTotals,
  type SessionSpendSnapshot,
} from "@omp-ui/core/session-spend";
import { COMPOSER_PREDICTIONS_STATUS_KEY } from "@omp-ui/core/composer-predictions";
import { STEP_SUMMARIES_STATUS_KEY } from "@omp-ui/core/step-summaries";
import {
  AUTORESEARCH_STATUS_KEY,
  AUTORESEARCH_WIDGET_KEY,
  EXPERIMENT_PROPOSAL_SENTINEL,
  type AutoresearchSnapshot,
} from "@omp-ui/core/autoresearch";
import { queueChipCount } from "../../lib/queue-chip";
import { emptySessionRuntime } from "../../lib/rpc-types";
import { commandItem, type NoticeItem, type RenderItem, type ToolItem } from "../../lib/transcript";
import { ASYNC_JOBS_STATUS_KEY, ASYNC_JOBS_SNAPSHOT_VERSION } from "@omp-ui/core/async-jobs";
import { COUNCIL_AGENT } from "@omp-ui/core/council";
import { resetSpawnChangesForTests } from "../../lib/subagent-changes";
import {
  backendState as makeBackendState,
  rpcTabState,
  tabInfo,
} from "../../test/fixtures";
import { h } from "../../test/store-harness";
import { createMachinery, isTabPainting, peekTabRuntime, resetTabRuntimesForTests } from "./shared";
import { HANDOFF_SOURCE_GRACE_MS, type LifecycleSlice } from "./lifecycle";
import type { RpcTabState, UiStore } from "../types";
import { reduceAgentEvent } from "./reduce-agent-event";
import type { ObservedTabRuntime } from "./reduce-agent-event";
// The shared bridge mock predates the acknowledged plan-answer channel (issue
// #312 follow-up): an HTML gate settles only through it, so install it here.
// Markdown gates never reach it and keep their direct `rpcSend` semantics.
const answerPlanReviewMock = vi.fn(async () => ({ status: "accepted" as const }));
Object.assign(h.mockBackend, { answerPlanReview: answerPlanReviewMock });
/** A gated HTML proposal carries the artifact's SHA-256 (64 lowercase hex). */
const SOURCE_HASH = "1f3c".repeat(16);

describe("reduceAgentEvent", () => {
  const runtime = (slashCommandItems = new Map<string, string>()): ObservedTabRuntime => ({
    quietWedgeNotified: false,
    timedOutCommands: [],
    pendingTurnKeywords: [],
    keywordInputBatchStarted: false,
    pendingNotices: [],
    liveRecap: [],
    livePendingFeedback: [],
    slashCommandItems,
    lastFrameAt: 1_000,
    capabilitiesGeneration: 0,
    planReadSequence: 0,
    vibeRequests: new Map(),
    preciseRequests: new Map(),
    sideCommandRequests: new Map(),
  });

  it("returns agent_start intents without mutating its inputs", () => {
    const tab = rpcTabState({
      status: "ready",
      lastTurn: { stopReason: "error" },
      activeTurnKeywords: ["ultrathink"],
    });
    const slashCommandItems = new Map([["request-1", "item-1"]]);
    const observedRuntime = runtime(slashCommandItems);
    observedRuntime.pendingTurnKeywords = ["workflowz"];
    observedRuntime.keywordInputBatchStarted = true;

    const reduced = reduceAgentEvent(tab, observedRuntime, {
      type: "agent_start",
    });

    expect(tab.status).toBe("ready");
    expect(tab.lastTurn).toEqual({ stopReason: "error" });
    expect(tab.activeTurnKeywords).toEqual(["ultrathink"]);
    expect(observedRuntime.pendingTurnKeywords).toEqual(["workflowz"]);
    expect(observedRuntime.keywordInputBatchStarted).toBe(true);
    expect(slashCommandItems).toEqual(
      new Map([["request-1", "item-1"]]),
    );
    expect(reduced.patch.rpc).toMatchObject({
      status: "running",
      lastTurn: undefined,
      activeTurnKeywords: [],
    });
    expect(reduced.patch.runtime.slashCommandItems).toEqual(new Map());
    expect(reduced.patch.runtime.pendingTurnKeywords).toEqual([]);
    expect(reduced.patch.runtime.keywordInputBatchStarted).toBe(false);
    expect(reduced.effects.map(({ phase, type }) => `${phase}:${type}`)).toEqual([
      "before-commit:feed-concern-watcher",
      "before-commit:feed-advisor-reply-watcher",
      "after-commit:restart-stream-stall-timer",
      "after-commit:clear-queue-settle-timer",
      "after-commit:settle-slash-command-items",
    ]);
  });

  it("leaves agent state unchanged for an unknown event type", () => {
    const frame = { type: "future_event", payload: { opaque: true } };
    const reduced = reduceAgentEvent(rpcTabState(), runtime(), frame);

    expect(reduced.patch).toEqual({ runtime: { lastFrameAt: 1_000 } });
    expect(reduced.transcript).toEqual({ frame, stall: null });
  });

  // Issue #1192: `isTerminal: false` marks a loop pause inside an open run.
  // None of the end-of-run handling may fire: the tab stays "running" (Stop
  // stays available), keywords stay live, and no title/usage/stall effect
  // lands. The waiting level (#1204) is the only state a pause moves.
  describe("non-terminal agent_end pauses", () => {
    const runningTab = (): RpcTabState =>
      rpcTabState({
        status: "running",
        activeTurnKeywords: ["ultrathink"],
        lastTurn: { stopReason: "toolUse" },
      });

    it("keeps the tab running with no end-of-run effects and sets the waiting level", () => {
      const reduced = reduceAgentEvent(runningTab(), runtime(), {
        type: "agent_end",
        isTerminal: false,
        awaitingAsyncWork: true,
      });

      expect(reduced.patch.rpc).toMatchObject({ awaitingAsyncWork: true });
      expect(reduced.patch.rpc).not.toHaveProperty("status");
      expect(reduced.patch.rpc).not.toHaveProperty("activeTurnKeywords");
      const endOfRun = reduced.effects.filter(
        (effect) =>
          effect.type === "rename-session" ||
          effect.type === "refresh-usage" ||
          effect.type === "refresh-branch-diff" ||
          effect.type === "settle-browser-pane-close" ||
          effect.type === "trigger-stall-continue",
      );
      expect(endOfRun).toEqual([]);
    });

    it("leaves the waiting flag off a pause queued input can also wake", () => {
      const reduced = reduceAgentEvent(runningTab(), runtime(), {
        type: "agent_end",
        isTerminal: false,
      });
      expect(reduced.patch.rpc).toBeUndefined();
    });

    it("clears the waiting level when a later pause can no longer blame background work", () => {
      const tab = { ...runningTab(), awaitingAsyncWork: true };
      const reduced = reduceAgentEvent(tab, runtime(), {
        type: "agent_end",
        isTerminal: false,
      });
      expect(reduced.patch.rpc).toMatchObject({ awaitingAsyncWork: undefined });
    });

    it("keeps the stall-continue trigger keyed off the turn for a pause", () => {
      // lastTurn says this run's loop ended on toolUse — never a stall; and
      // even a stall-classified last turn must not auto-continue mid-run.
      const tab = { ...runningTab(), lastTurn: { stopReason: "error", errorMessage: "boom", errorId: 0 } };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_end", isTerminal: false });
      expect(reduced.effects.some((e) => e.type === "trigger-stall-continue")).toBe(false);
    });

    it("settles exactly like the legacy wire on the terminal end", () => {
      const tab = { ...runningTab(), awaitingAsyncWork: true };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_end" });
      expect(reduced.patch.rpc).toMatchObject({
        status: "ready",
        activeTurnKeywords: [],
        awaitingAsyncWork: undefined,
      });
      const types = reduced.effects.map((effect) => effect.type);
      expect(types).toContain("refresh-usage");
      expect(types).toContain("settle-browser-pane-close");
    });

    it("agent_start clears a stale waiting level with the turn", () => {
      const tab = { ...runningTab(), awaitingAsyncWork: true };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_start" });
      expect(reduced.patch.rpc).toMatchObject({
        status: "running",
        awaitingAsyncWork: undefined,
      });
    });

    it("agent_start leaves the key absent when nothing was waiting", () => {
      const reduced = reduceAgentEvent(runningTab(), runtime(), { type: "agent_start" });
      expect(reduced.patch.rpc).not.toHaveProperty("awaitingAsyncWork");
    });
  });

  // Issue #1667 (omp 19.4.10): the run parks at a turn boundary until its
  // advisors catch up, announcing it with `advisor_catchup_start` naming the
  // reviewers and releasing it with `advisor_catchup_end`. The wait is tab
  // activity state — no transcript item lands; the HUD reads the field.
  describe("advisor catch-up waits", () => {
    it("records the named advisors the run is parked on", () => {
      const reduced = reduceAgentEvent(rpcTabState(), runtime(), {
        type: "advisor_catchup_start",
        advisors: ["critic", "sentinel"],
      });
      expect(reduced.patch.rpc).toMatchObject({ advisorCatchup: ["critic", "sentinel"] });
      expect(reduced.transcript.stall).toBeNull();
    });

    it("records an empty wait for the roster-less default advisor", () => {
      const reduced = reduceAgentEvent(rpcTabState(), runtime(), {
        type: "advisor_catchup_start",
        advisors: [],
      });
      expect(reduced.patch.rpc).toMatchObject({ advisorCatchup: [] });
    });

    it("reads a malformed advisors list as empty rather than throwing", () => {
      const reduced = reduceAgentEvent(rpcTabState(), runtime(), {
        type: "advisor_catchup_start",
        advisors: "critic",
      });
      expect(reduced.patch.rpc).toMatchObject({ advisorCatchup: [] });
    });

    it("clears the wait on the matching end frame", () => {
      const tab = { ...rpcTabState(), advisorCatchup: ["critic"] };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "advisor_catchup_end" });
      expect(reduced.patch.rpc).toMatchObject({ advisorCatchup: undefined });
    });

    it("leaves the field absent when an end lands with no open wait", () => {
      // A tab that joined the stream mid-park never saw the start: a bare end
      // must not mark an unrelated state as newly cleared.
      const reduced = reduceAgentEvent(rpcTabState(), runtime(), { type: "advisor_catchup_end" });
      expect(reduced.patch.rpc).toBeUndefined();
    });

    it("agent_start clears a stale wait with the turn", () => {
      const tab = { ...rpcTabState({ status: "ready" }), advisorCatchup: ["critic"] };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_start" });
      expect(reduced.patch.rpc).toMatchObject({
        status: "running",
        advisorCatchup: undefined,
      });
    });

    it("a terminal agent_end clears a wait whose end frame never landed", () => {
      const tab = { ...rpcTabState({ status: "running" }), advisorCatchup: ["critic"] };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_end" });
      expect(reduced.patch.rpc).toMatchObject({
        status: "ready",
        advisorCatchup: undefined,
      });
    });

    it("a paused loop end leaves the wait alone (the park is not a pause)", () => {
      const tab = { ...rpcTabState({ status: "running" }), advisorCatchup: ["critic"] };
      const reduced = reduceAgentEvent(tab, runtime(), { type: "agent_end", isTerminal: false });
      // Nothing else about this frame moves tab state either — no patch at all.
      expect(reduced.patch.rpc).toBeUndefined();
    });
  });

  it("persists a concrete thinking_level_changed frame (no configured field)", () => {
    const tab = rpcTabState({
      status: "ready",
      model: { id: "m1", name: "M1", provider: "p" },
    });
    const reduced = reduceAgentEvent(tab, runtime(), {
      type: "thinking_level_changed",
      thinkingLevel: "high",
    });
    expect(reduced.patch.rpc).toMatchObject({
      session: { thinkingLevel: "high", thinkingConfigured: null },
    });
    expect(
      reduced.effects.some((effect) => effect.type === "set-session-model"),
    ).toBe(true);
  });

  it("paints an auto frame's resolution but never persists it", () => {
    // The trap: persisting a classification output would convert the session
    // from auto to a pinned level and re-pin it on the next resume.
    const tab = rpcTabState({
      status: "ready",
      model: { id: "m1", name: "M1", provider: "p" },
      session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
    });
    const reduced = reduceAgentEvent(tab, runtime(), {
      type: "thinking_level_changed",
      thinkingLevel: "xhigh",
      configured: "auto",
      resolved: "xhigh",
    });
    expect(reduced.patch.rpc).toMatchObject({
      session: { thinkingLevel: "xhigh", thinkingConfigured: "auto" },
    });
    expect(
      reduced.effects.some((effect) => effect.type === "set-session-model"),
    ).toBe(false);
  });

  describe("live voice Auto-title (issue #803)", () => {
    const delegationFrame = (content: unknown) => ({
      type: "message_start",
      message: {
        role: "custom",
        customType: "live-delegation",
        display: true,
        attribution: "agent",
        content,
      },
    });
    const ownerRuntime = (): ObservedTabRuntime => ({
      ...runtime(),
      liveVoiceOwner: true,
    });

    it("arms from the spoken text only where live voice was started", () => {
      const spoken = "Add a CSV export to the reports page";
      const spokenArmed = reduceAgentEvent(
        rpcTabState(),
        ownerRuntime(),
        delegationFrame(spoken),
      );
      expect(
        spokenArmed.effects.filter((effect) => effect.type === "arm-delegated-title"),
      ).toEqual([{ phase: "after-commit", type: "arm-delegated-title", prompt: spoken }]);
      const blocksArmed = reduceAgentEvent(
        rpcTabState(),
        ownerRuntime(),
        delegationFrame([{ type: "text", text: "Add a CSV export" }]),
      );
      expect(
        blocksArmed.effects.filter((effect) => effect.type === "arm-delegated-title"),
      ).toEqual([
        { phase: "after-commit", type: "arm-delegated-title", prompt: "Add a CSV export" },
      ]);

      // Non-owner renderers, already-armed/renamed tabs, and silent audio
      // never arm a title from the delegation frame.
      expect(
        reduceAgentEvent(rpcTabState(), runtime(), delegationFrame(spoken)).effects.some(
          (effect) => effect.type === "arm-delegated-title",
        ),
      ).toBe(false);
      expect(
        reduceAgentEvent(
          rpcTabState({ hasRenamed: true }),
          ownerRuntime(),
          delegationFrame(spoken),
        ).effects.some((effect) => effect.type === "arm-delegated-title"),
      ).toBe(false);
      expect(
        reduceAgentEvent(
          rpcTabState({ initialPrompt: "Fix the login redirect" }),
          ownerRuntime(),
          delegationFrame(spoken),
        ).effects.some((effect) => effect.type === "arm-delegated-title"),
      ).toBe(false);
      expect(
        reduceAgentEvent(rpcTabState(), ownerRuntime(), delegationFrame("   ")).effects.some(
          (effect) => effect.type === "arm-delegated-title",
        ),
      ).toBe(false);
    });

    it("fires at the first assistant message the digest can read", () => {
      const tab = rpcTabState({ initialPrompt: "Add a CSV export", hasRenamed: false });
      const pendingRuntime = (): ObservedTabRuntime => ({
        ...runtime(),
        delegatedTitlePending: true,
      });
      const assistantEnd = (content: unknown) => ({
        type: "message_end",
        message: { role: "assistant", content },
      });

      // Tool calls alone leave omp's digest empty: no shot, and the arm
      // stays pending for a later message or the agent_end safety net.
      const toolOnly = reduceAgentEvent(
        tab,
        pendingRuntime(),
        assistantEnd([{ type: "toolCall", id: "t1", name: "read", arguments: {} }]),
      );
      expect(
        toolOnly.effects.some((effect) => effect.type === "dispatch-early-title"),
      ).toBe(false);
      expect(toolOnly.patch.runtime.delegatedTitlePending).toBeUndefined();

      for (const content of [
        [{ type: "thinking", thinking: "The user wants a CSV export." }],
        [{ type: "text", text: "Adding it now." }],
      ]) {
        const reduced = reduceAgentEvent(tab, pendingRuntime(), assistantEnd(content));
        expect(
          reduced.effects.some((effect) => effect.type === "dispatch-early-title"),
        ).toBe(true);
        expect(reduced.patch.runtime.delegatedTitlePending).toBe(false);
      }
    });

    it("never fires a prompt-armed shot at message_end", () => {
      // A tab armed by its own send path (issue #795) has no pending flag;
      // its shot already went out at the user message_start.
      const tab = rpcTabState({ initialPrompt: "Fix the login redirect" });
      const reduced = reduceAgentEvent(tab, runtime(), {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Redirect fixed." }] },
      });
      expect(
        reduced.effects.some((effect) => effect.type === "dispatch-early-title"),
      ).toBe(false);
    });

    it("hands a pending arm to the turn end", () => {
      const tab = rpcTabState({ initialPrompt: "Add a CSV export", hasRenamed: false });
      const reduced = reduceAgentEvent(
        tab,
        { ...runtime(), delegatedTitlePending: true },
        { type: "agent_end" },
      );
      expect(
        reduced.effects.some((effect) => effect.type === "rename-session"),
      ).toBe(true);
      expect(reduced.patch.runtime.delegatedTitlePending).toBe(false);
    });
  });

  describe("replan auto-title refresh detection (issue #804)", () => {
    const todoEnd = (result: object, isError = false) => ({
      type: "tool_execution_end",
      toolName: "todo",
      isError,
      result,
    });
    const emitsRefresh = (frame: object): boolean =>
      reduceAgentEvent(rpcTabState(), runtime(), frame).effects.some(
        (effect) => effect.type === "refresh-auto-title",
      );

    it("emits the refresh for a todo init result", () => {
      expect(
        emitsRefresh(
          todoEnd({
            content: [],
            details: { op: "init", phases: [{ title: "Ship", todos: [] }], storage: "file" },
          }),
        ),
      ).toBe(true);
    });

    it("stays quiet for an errored call, a refine, another tool, or no details", () => {
      const init = {
        op: "init",
        phases: [{ title: "Ship", todos: [] }],
        storage: "file",
      };
      expect(emitsRefresh(todoEnd({ content: [], details: init }, true))).toBe(false);
      expect(
        emitsRefresh(todoEnd({ content: [], details: { ...init, op: "refine" } })),
      ).toBe(false);
      expect(
        reduceAgentEvent(rpcTabState(), runtime(), {
          type: "tool_execution_end",
          toolName: "write",
          isError: false,
          result: { content: [], details: init },
        }).effects.some((effect) => effect.type === "refresh-auto-title"),
      ).toBe(false);
      // `onTodoResultDetails` validates the phases array before consulting
      // op; a details-less or phases-less result is not a replan.
      expect(emitsRefresh(todoEnd({ content: [] }))).toBe(false);
      expect(emitsRefresh(todoEnd({ content: [], details: { op: "init" } }))).toBe(false);
    });
  });
});

describe("authoritative running-input keywords (issue #726)", () => {
  const frame = (event: object) => h.useStore.getState().handleRpcFrame(h.TAB, event);
  const tab = () => h.useStore.getState().rpc[h.TAB]!;
  const notice = (id: string, type = "message_start") => frame({
    type,
    message: { role: "custom", customType: `${id}-notice`, display: false, content: "hidden keyword instruction" },
  });
  const user = (text = "ordinary input") => frame({
    type: "message_start",
    message: { role: "user", content: [{ type: "text", text }] },
  });
  const activate = (id = "ultrathink") => {
    frame({ type: "agent_start" });
    frame({ type: "turn_start" });
    notice(id);
    user();
  };

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "ready" }) } });
  });

  it.each(MAGIC_KEYWORDS)("stages $id-notice until user consumption and activates $word", ({ id, word }) => {
    frame({ type: "agent_start" });
    frame({ type: "turn_start" });
    const empty = tab().activeTurnKeywords;
    const items = tab().items;
    notice(id);
    notice(id, "message_end");
    notice(id);
    notice(id, "message_end");
    expect(tab().activeTurnKeywords).toBe(empty);
    expect(tab().items).toBe(items);
    // No capability or prose inference: the authoritative notice is enough.
    expect(tab().capabilities).toBeNull();
    user("ordinary input without any magic word");
    expect(tab().activeTurnKeywords).toEqual([word]);
    notice("jevify", "message_end");
    user();
    expect(tab().activeTurnKeywords).toEqual([word]);
  });

  it.each([
    { role: "custom", customType: "ultrathink-notice", display: true },
    { role: "custom", customType: "ultrathink-notice" },
    { role: "custom", customType: "ultrathink-notice", display: "false" },
    { role: "assistant", customType: "ultrathink-notice", display: false },
    { role: "custom", customType: "workflowz-notice", display: false },
    { role: "custom", customType: "ULTRATHINK-notice", display: false },
    { role: "custom", customType: "ultrathink-notice-extra", display: false },
  ])("ignores non-authoritative notice payload %j", (message) => {
    frame({ type: "agent_start" });
    frame({ type: "message_start", message: { ...message, content: "ultrathink" } });
    user("ultrathink orchestrate workflowz jevify");
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("deduplicates notice words and canonicalizes reverse-order input", () => {
    frame({ type: "agent_start" });
    for (const { id } of [...MAGIC_KEYWORDS].reverse()) {
      notice(id);
      notice(id);
      notice(id, "message_end");
    }
    user();
    expect(tab().activeTurnKeywords).toEqual(MAGIC_KEYWORDS.map(({ word }) => word));
  });

  it("unions later consumed users in one batch without clearing on message_end", () => {
    activate("jevify");
    notice("workflow");
    notice("orchestrate");
    notice("jevify");
    user();
    expect(tab().activeTurnKeywords).toEqual(["orchestrate", "workflowz", "jevify"]);
    notice("ultrathink");
    notice("chillax");
    user();
    expect(tab().activeTurnKeywords).toEqual(MAGIC_KEYWORDS.map(({ word }) => word));
    const active = tab().activeTurnKeywords;
    frame({ type: "message_end", message: { role: "user", content: "ordinary" } });
    user();
    expect(tab().activeTurnKeywords).toBe(active);
  });

  it("replaces the previous consumed input on an ordinary follow-up in the same run", () => {
    activate();
    frame({ type: "turn_start" });
    expect(tab().activeTurnKeywords).toEqual(["ultrathink"]);
    user("orchestrate appears in prose, but no notice was emitted");
    expect(tab().status).toBe("running");
    expect(tab().activeTurnKeywords).toEqual([]);
    frame({ type: "turn_start" });
    notice("workflow");
    user();
    expect(tab().activeTurnKeywords).toEqual(["workflowz"]);
  });

  it("preserves the active array through tool-only turns, streaming, retries and compaction", () => {
    activate();
    const active = tab().activeTurnKeywords;
    const unrelated = [
      { type: "message_start", message: { role: "assistant", content: [] } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x" } },
      { type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [] } },
      { type: "tool_execution_start", toolCallId: "t-726", toolName: "bash", args: {} },
      { type: "tool_execution_end", toolCallId: "t-726", toolName: "bash", result: { content: [] }, isError: false },
      { type: "turn_start" },
      { type: "message_start", message: { role: "toolResult", content: [] } },
      { type: "auto_retry_start", attempt: 1, maxAttempts: 2, delayMs: 1, errorMessage: "retry" },
      { type: "auto_retry_end", success: true },
      { type: "auto_compaction_start" },
      { type: "auto_compaction_end", aborted: true },
      { type: "future_event" },
    ];
    for (const event of unrelated) {
      frame(event);
      expect(tab().activeTurnKeywords).toBe(active);
    }
  });

  it("turn_start drops unconsumed staging but preserves the current effect", () => {
    activate();
    notice("workflow");
    const active = tab().activeTurnKeywords;
    frame({ type: "turn_start" });
    expect(tab().activeTurnKeywords).toBe(active);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("does not infer activation from queue snapshots or prompt acknowledgments", () => {
    frame({ type: "agent_start" });
    frame({ type: "queue_update", steering: ["ultrathink"], followUp: ["workflowz"] });
    frame({ type: "response", id: "accept-726", command: "prompt", success: true, data: { agentInvoked: true } });
    frame({ type: "session_info_update", queuedMessageCount: 2, isStreaming: true });
    expect(tab().activeTurnKeywords).toEqual([]);
    user("ultrathink workflowz");
    expect(tab().activeTurnKeywords).toEqual([]);
    notice("workflow");
    user();
    const active = tab().activeTurnKeywords;
    frame({ type: "queue_update", steering: ["jevify"], followUp: ["orchestrate"] });
    frame({ type: "response", id: "accept-again-726", command: "prompt", success: true });
    expect(tab().activeTurnKeywords).toBe(active);
  });

  it("isolates subagent notices, users and terminal boundaries from root keywords", () => {
    activate();
    const active = tab().activeTurnKeywords;
    // Roster throttles are process-scoped; this proof owns its own process key.
    const isolatedTab = `${h.TAB}-keywords-726`;
    h.useStore.setState((s) => ({ rpc: { ...s.rpc, [isolatedTab]: tab() } }));
    for (const event of [
      { type: "agent_start" },
      { type: "turn_start" },
      { type: "message_start", message: { role: "custom", customType: "jevify-notice", display: false, content: "hidden" } },
      { type: "message_start", message: { role: "user", content: "jevify" } },
      { type: "agent_end" },
    ]) {
      h.useStore.getState().handleRpcFrame(isolatedTab, {
        type: "subagent_event", payload: { id: "child-726", agent: "child", event },
      });
      expect(h.useStore.getState().rpc[isolatedTab]!.activeTurnKeywords).toBe(active);
    }
    user();
    expect(tab().activeTurnKeywords).toBe(active);
  });

  it.each(["stop", "error", "aborted"])("clears all keyword state at agent_end after %s", (stopReason) => {
    activate();
    frame({ type: "message_end", message: { role: "assistant", stopReason, content: [] } });
    expect(tab().activeTurnKeywords).toEqual(["ultrathink"]);
    notice("workflow");
    frame({ type: "agent_end" });
    expect(tab().activeTurnKeywords).toEqual([]);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("agent_end also clears keywords when status was already ready", () => {
    activate();
    notice("workflow");
    h.useStore.setState({ rpc: { [h.TAB]: { ...tab(), status: "ready" } } });
    frame({ type: "agent_end" });
    expect(tab().activeTurnKeywords).toEqual([]);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("agent_start clears the previous active input and staged notice", () => {
    activate();
    notice("workflow");
    frame({ type: "agent_start" });
    expect(tab().activeTurnKeywords).toEqual([]);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("fatal process errors clear the active effect and discard staged notices", () => {
    activate();
    notice("workflow");
    frame({ type: "omp_ui_error", message: "process stopped" });
    expect(tab().activeTurnKeywords).toEqual([]);
    expect(tab().status).toBe("error");
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it.each([
    {},
    { agentInvoked: true },
    { data: { agentInvoked: true } },
  ])("settling prompt_result %j clears all keyword state", (result) => {
    activate();
    notice("workflow");
    frame({ type: "prompt_result", ...result });
    expect(tab().status).toBe("ready");
    expect(tab().activeTurnKeywords).toEqual([]);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it.each([{ agentInvoked: false }, { data: { agentInvoked: false } }])("non-agent prompt_result %j preserves active and pending input", (result) => {
    activate();
    const active = tab().activeTurnKeywords;
    notice("workflow");
    frame({ type: "prompt_result", ...result });
    expect(tab().status).toBe("running");
    expect(tab().activeTurnKeywords).toBe(active);
    user();
    expect(tab().activeTurnKeywords).toEqual(["ultrathink", "workflowz"]);
  });

  it.each(["session_info_update", "config_update"])("%s preserves null-to-id materialization and clears actual replacement", (type) => {
    activate();
    notice("workflow");
    const active = tab().activeTurnKeywords;
    frame({ type, sessionId: "session-726-first" });
    expect(tab().activeTurnKeywords).toBe(active);
    user();
    expect(tab().activeTurnKeywords).toEqual(["ultrathink", "workflowz"]);
    notice("jevify");
    frame({ type, sessionId: "session-726-first" });
    expect(tab().activeTurnKeywords).toEqual(["ultrathink", "workflowz"]);
    frame({ type, sessionId: "session-726-replacement" });
    expect(tab().activeTurnKeywords).toEqual([]);
    user();
    expect(tab().activeTurnKeywords).toEqual([]);
  });

  it("failed RPC commands and abort acknowledgment preserve active and staged input", async () => {
    activate();
    notice("workflow");
    const active = tab().activeTurnKeywords;
    const failed = h.useStore.getState().rpcCommand(h.TAB, { type: "get_state" }, { quiet: true });
    const rejection = expect(failed).rejects.toThrow("RPC failed");
    h.respond(h.TAB, h.sent.at(-1)!.cmd, "RPC failed", false);
    await rejection;
    expect(tab().activeTurnKeywords).toBe(active);
    const abort = h.useStore.getState().abortAgent(h.TAB);
    expect(tab().activeTurnKeywords).toBe(active);
    h.respond(h.TAB, h.sent.at(-1)!.cmd, {});
    await abort;
    expect(tab().activeTurnKeywords).toBe(active);
    user();
    expect(tab().activeTurnKeywords).toEqual(["ultrathink", "workflowz"]);
  });
});

describe("async-notify pane feed (issue #1235)", () => {
  const frame = (event: object) => h.useStore.getState().handleRpcFrame(h.TAB, event);
  const tab = () => h.useStore.getState().rpc[h.TAB]!;
  const message = {
    role: "custom",
    customType: "async-notify",
    content: "<system-notice>ERROR boom</system-notice>",
    display: true,
    attribution: "agent",
    timestamp: 1_000,
    details: {
      reports: [
        { id: "bg_1", type: "bash", pattern: "ERROR", lines: ["ERROR boom"], omitted: 2, running: true, stopped: false },
        { id: "web", type: "service", pattern: "FATAL", lines: ["FATAL down"], omitted: 0, running: true, stopped: false },
      ],
    },
  };

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "ready" }) } });
  });

  it("feeds the pane once per delivery — start alone feeds nothing, end folds both sources", () => {
    frame({ type: "message_start", message });
    expect(tab().asyncNotices).toEqual({});
    frame({ type: "message_end", message });
    const notices = tab().asyncNotices;
    expect(Object.keys(notices).sort()).toEqual(["bash:bg_1", "service:web"]);
    expect(notices["bash:bg_1"]).toMatchObject({ lines: ["ERROR boom"], omitted: 2, running: true });
    // And the transcript card: one per delivery, no second one from the pair.
    const cards = tab().items.filter((i) => i.kind === "asyncNotify");
    expect(cards).toHaveLength(1);
  });

  it("a second delivery appends its lines to the same source", () => {
    frame({ type: "message_end", message });
    frame({
      type: "message_end",
      message: {
        ...message,
        timestamp: 2_000,
        details: { reports: [{ id: "bg_1", type: "bash", pattern: "ERROR", lines: ["ERROR again"], omitted: 0, running: false, stopped: true }] },
      },
    });
    expect(tab().asyncNotices["bash:bg_1"]).toMatchObject({
      lines: ["ERROR boom", "ERROR again"],
      running: false,
      stopped: true,
      omitted: 2,
    });
  });

  it("a malformed reports payload feeds nothing and cards nothing", () => {
    frame({ type: "message_end", message: { ...message, details: {} } });
    expect(tab().asyncNotices).toEqual({});
    expect(tab().items.filter((i) => i.kind === "asyncNotify")).toEqual([]);
  });
});

describe("handleRpcFrame routing", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  it("omp_ui_error records a fatal process failure", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, {
        type: "omp_ui_error",
        message: "handshake failed",
      });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("error");
    expect(tab.failure).toMatchObject({
      message: "handshake failed",
      kind: "process",
      fatal: true,
      sessionStatus: "error",
      recovery: expect.stringMatching(/Resume the session/),
    });
  });

  it("omp_ui_error carries the unrestoreable model marker (issue #774)", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, {
        type: "omp_ui_error",
        message: "omp exited with code 1; stderr: Could not restore model p/dead",
        failedModel: "p/dead",
      });
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toMatchObject({ failedModel: "p/dead" });
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "omp_ui_error", message: "process stopped" });
    expect(h.useStore.getState().rpc[h.TAB]!.failure).not.toHaveProperty("failedModel");
  });

  it("a successful loud command cannot clear a fatal process failure", async () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "omp_ui_error", message: "process gone" });
    const fatal = h.useStore.getState().rpc[h.TAB]!.failure;
    const command = h.useStore.getState().setThinkingLevel(h.TAB, "high");
    h.respond(h.TAB, h.sent.pop()!.cmd, {});
    await command;
    expect(h.useStore.getState().rpc[h.TAB]!.failure).toBe(fatal);
  });

  it("agent_end refreshes get_state and get_session_stats", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(true);
    // get_session_stats carries the HUD cost/token totals; without this the
    // boot-time snapshot (a fresh session reads $0) lingers forever.
    expect(h.sent.some((s) => s.cmd.type === "get_session_stats")).toBe(true);
  });

  // Issue #1192/#1204 end to end through the frame feed: the pause leaves the
  // tab running (the composer's Stop stays live), publishes the waiting
  // level, and issues none of the end-of-run commands; the terminal end
  // settles like any pre-flag wire end.
  it("non-terminal agent_end keeps the tab working and waits; the terminal end settles", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "running" }) } });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "agent_end",
      isTerminal: false,
      awaitingAsyncWork: true,
    });
    const paused = h.useStore.getState().rpc[h.TAB]!;
    expect(paused.status).toBe("running");
    expect(paused.awaitingAsyncWork).toBe(true);
    // No end-of-run traffic: usage refresh and diff re-read ride only the
    // terminal boundary (and so, in the sidebar, the run's Working placement).
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "get_session_stats")).toBe(false);

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    const woken = h.useStore.getState().rpc[h.TAB]!;
    expect(woken.status).toBe("running");
    expect(woken.awaitingAsyncWork).toBeUndefined();

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end", isTerminal: true });
    const done = h.useStore.getState().rpc[h.TAB]!;
    expect(done.status).toBe("ready");
    expect(done.awaitingAsyncWork).toBeUndefined();
  });

  it("agent_end bumps the session project's diff revision (issue #711)", () => {
    h.useStore.setState({
      state: h.stateWithRecord("session-711"),
      branchDiffRevision: {},
    });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().branchDiffRevision["/p"]).toBe(1);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().branchDiffRevision["/p"]).toBe(2);
  });

  it("agent_end settles a deferred browser-pane close only under agent custody (#786)", () => {
    const seedPane = (agent: "detached" | "attached", agentOpened: boolean): void => {
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            status: "running",
            browserPane: {
              ...rpcTabState().browserPane,
              open: true,
              agentOpened,
              state: {
                url: "https://example.test/",
                title: "Example",
                loading: false,
                canGoBack: false,
                canGoForward: false,
                alive: true,
                agent,
              },
            },
          }),
        },
      });
    };
    // Detached at turn end with custody: the deferred close lands.
    seedPane("detached", true);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().rpc[h.TAB]!.browserPane.open).toBe(false);
    expect(h.mockBackend.browserPaneSetOpen).toHaveBeenLastCalledWith(h.TAB, false);

    // The agent re-attached before the turn ended: the pane stays.
    seedPane("attached", true);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().rpc[h.TAB]!.browserPane.open).toBe(true);

    // A pane the user opened is never collapsed by the settle.
    seedPane("detached", false);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().rpc[h.TAB]!.browserPane.open).toBe(true);
  });

  it("agent_start flips status to running; prompt_result back to ready", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("running");
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "prompt_result" });
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
  });

  it("a prompt_result that invoked no agent leaves a running turn running (#692)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "prompt_result", agentInvoked: false });
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("running");
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "prompt_result", agentInvoked: true });
    expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
  });

  describe("prompt_result outcome (issue #952)", () => {
    const CAP_TEXT =
      "Cost cap reached: this session spent $1.00 of its $0.50 cap (--max-cost / session.maxCost), so the next model request was not sent.";
    const tab = () => h.useStore.getState().rpc[h.TAB]!;
    const notices = () => tab().items.filter((i): i is NoticeItem => i.kind === "notice");
    const result = (status: string, error?: Record<string, unknown>) =>
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "prompt_result",
        id: "p1",
        agentInvoked: true,
        status,
        ...(error !== undefined ? { error } : {}),
      });

    it("a cost_cap result records omp's stop text, settles ready, and adds no notice", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      result("error", { message: CAP_TEXT, retryable: false, code: "cost_cap" });
      expect(tab().costCap?.message).toBe(CAP_TEXT);
      expect(tab().status).toBe("ready");
      expect(notices()).toEqual([]);
    });

    it("the next agent_start clears the stop", () => {
      result("error", { message: CAP_TEXT, retryable: false, code: "cost_cap" });
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      expect(tab().costCap ?? undefined).toBeUndefined();
    });

    it("any other error outcome shows omp's message as one error notice", () => {
      result("error", { message: "provider rejected the request", retryable: false });
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toMatchObject({
        level: "error",
        text: "provider rejected the request",
      });
      expect(tab().costCap ?? undefined).toBeUndefined();
    });

    it("quotes the provider request id from lastTurn on a non-stall error notice (issue #1291)", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "provider rejected the request",
          requestId: "req_01Refused",
        },
      });
      result("error", { message: "provider rejected the request", retryable: false });
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toMatchObject({
        level: "error",
        text: "provider rejected the request. Provider request id: req_01Refused.",
      });
    });

    it("ignores a blank requestId on the assistant message (issue #1291)", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "provider rejected the request",
          requestId: "   ",
        },
      });
      expect(tab().lastTurn?.requestId).toBeUndefined();
      result("error", { message: "provider rejected the request", retryable: false });
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toMatchObject({
        level: "error",
        text: "provider rejected the request",
      });
    });

    it("an error outcome after a stream-stall turn adds no second notice", () => {
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            lastTurn: {
              stopReason: "error",
              errorMessage: "stream stalled while waiting for the next event",
            },
          }),
        },
      });
      result("error", { message: "stream stalled while waiting for the next event" });
      expect(notices()).toEqual([]);
    });

    it.each(["completed", "aborted"])("a %s outcome adds nothing and arms no stop", (status) => {
      result(status);
      expect(notices()).toEqual([]);
      expect(tab().costCap ?? undefined).toBeUndefined();
    });
  });

  describe("queue_update and the queue count (issues #714, #1003)", () => {
    const getStateCalls = () => h.sent.filter((s) => s.cmd.type === "get_state");
    const seedQueue = (key: string, count: number, steering: string[], followUp: string[]) =>
      h.useStore.setState({
        rpc: {
          [key]: rpcTabState({
            status: "ready",
            session: { ...emptySessionRuntime(), queuedMessageCount: count, queuedMessages: { steering, followUp } },
          }),
        },
      });
    const chip = (key: string) => queueChipCount(h.useStore.getState().rpc[key]!.session);

    it("lists omp's queue; only get_state's reply moves the count", async () => {
      seedQueue(h.TAB, 5, [], []);
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "queue_update",
        steering: ["s1"],
        followUp: ["f1", "f2"],
      });
      const session = h.useStore.getState().rpc[h.TAB]!.session;
      expect(session.queuedMessages).toEqual({ steering: ["s1"], followUp: ["f1", "f2"] });
      expect(session.queuedMessageCount).toBe(5);
      // The count covers advisor cards and deferred items the list omits.
      h.respond(h.TAB, getStateCalls().at(-1)!.cmd, { queuedMessageCount: 4 });
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[h.TAB]!.session.queuedMessageCount).toBe(4);
    });

    it("clears the chip when a parked row is withdrawn while idle", async () => {
      const key = `${h.TAB}-parked-edit`;
      seedQueue(key, 1, [], ["f1"]);
      // omp emits this queue_update and nothing else: no turn boundary
      // refresh will ever re-read the count.
      h.useStore.getState().handleRpcFrame(key, { type: "queue_update", steering: [], followUp: [] });
      h.respond(key, getStateCalls().at(-1)!.cmd, {
        queuedMessageCount: 0,
        queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
      });
      await h.flushMicrotasks();
      expect(chip(key)).toBe(0);
    });

    it("re-reads once more when the queue changes again mid-read", async () => {
      const key = `${h.TAB}-mid-read`;
      seedQueue(key, 2, [], ["f1", "f2"]);
      h.useStore.getState().handleRpcFrame(key, { type: "queue_update", steering: [], followUp: ["f2"] });
      h.useStore.getState().handleRpcFrame(key, { type: "queue_update", steering: [], followUp: [] });
      expect(getStateCalls()).toHaveLength(1);
      // The first reply's snapshot predates the second change.
      h.respond(key, getStateCalls()[0]!.cmd, { queuedMessageCount: 1 });
      await h.flushMicrotasks();
      expect(getStateCalls()).toHaveLength(2);
      h.respond(key, getStateCalls()[1]!.cmd, { queuedMessageCount: 0 });
      await h.flushMicrotasks();
      expect(chip(key)).toBe(0);
      expect(getStateCalls()).toHaveLength(2);
    });
  });

  it("refreshes get_state and get_session_stats live on message_end while the agent runs", () => {
    h.useStore.setState({
      rpc: { [`${h.TAB}-live`]: rpcTabState({ status: "running" }) },
    });
    h.useStore.getState().handleRpcFrame(`${h.TAB}-live`, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "first turn" }],
      },
    });
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(true);
    // Spend lives on get_session_stats — without this tick the HUD cost
    // counter freezes for the whole run and only moves at agent_end.
    expect(h.sent.some((s) => s.cmd.type === "get_session_stats")).toBe(true);
  });

  it("throttles a burst of message_ends to one live usage snapshot", () => {
    h.useStore.setState({
      rpc: { [`${h.TAB}-burst`]: rpcTabState({ status: "running" }) },
    });
    const end = (text: string) =>
      h.useStore.getState().handleRpcFrame(`${h.TAB}-burst`, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    end("a");
    end("b");
    end("c");
    expect(h.sent.filter((s) => s.cmd.type === "get_state")).toHaveLength(1);
    expect(h.sent.filter((s) => s.cmd.type === "get_session_stats")).toHaveLength(
      1,
    );
  });

  it("does not refresh get_state on message_end while idle", () => {
    h.useStore.setState({
      rpc: { [`${h.TAB}-idle`]: rpcTabState({ status: "ready" }) },
    });
    h.useStore.getState().handleRpcFrame(`${h.TAB}-idle`, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
    });
    expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
  });

  describe("queue settle re-fetch (issue #181)", () => {
    const getStateCalls = () =>
      h.sent.filter((s) => s.cmd.type === "get_state");

    /** Fires agent_end mid-run and answers the immediate get_state refresh. */
    const endTurnWithCount = async (key: string, count: number) => {
      h.useStore.getState().handleRpcFrame(key, { type: "agent_end" });
      h.respond(key, getStateCalls().at(-1)!.cmd, {
        queuedMessageCount: count,
      });
      await h.flushMicrotasks();
    };

    it("re-fetches once when a turn ends with a nonzero queue count", async () => {
      vi.useFakeTimers();
      try {
        const key = `${h.TAB}-settle-once`;
        h.useStore.setState({
          rpc: { [key]: rpcTabState({ status: "running" }) },
        });
        await endTurnWithCount(key, 1);
        expect(getStateCalls()).toHaveLength(1);
        expect(h.useStore.getState().rpc[key]!.session.queuedMessageCount).toBe(
          1,
        );
        // omp-side settle work (advice reclaim, deferred flush) can land just
        // after agent_end — one delayed re-fetch catches it.
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS);
        await h.flushMicrotasks();
        expect(getStateCalls()).toHaveLength(2);
        // The re-fetch settles the count; no further polling once it clears.
        h.respond(key, getStateCalls().at(-1)!.cmd, { queuedMessageCount: 0 });
        await h.flushMicrotasks();
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS * 4);
        await h.flushMicrotasks();
        expect(getStateCalls()).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not re-fetch when the turn ends with an empty queue", async () => {
      vi.useFakeTimers();
      try {
        const key = `${h.TAB}-settle-empty`;
        h.useStore.setState({
          rpc: { [key]: rpcTabState({ status: "running" }) },
        });
        await endTurnWithCount(key, 0);
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS * 2);
        await h.flushMicrotasks();
        expect(getStateCalls()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("cancels the settle timer when a new turn starts", async () => {
      vi.useFakeTimers();
      try {
        const key = `${h.TAB}-settle-cancel`;
        h.useStore.setState({
          rpc: { [key]: rpcTabState({ status: "running" }) },
        });
        await endTurnWithCount(key, 1);
        h.useStore.getState().handleRpcFrame(key, { type: "agent_start" });
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS * 2);
        await h.flushMicrotasks();
        expect(getStateCalls()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("re-fetches when the agent_end get_state itself fails", async () => {
      vi.useFakeTimers();
      try {
        const key = `${h.TAB}-settle-fail`;
        h.useStore.setState({
          rpc: { [key]: rpcTabState({ status: "running" }) },
        });
        // Seed a nonzero last-known count through one clean cycle.
        await endTurnWithCount(key, 1);
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS);
        await h.flushMicrotasks();
        h.respond(key, getStateCalls().at(-1)!.cmd, { queuedMessageCount: 1 });
        await h.flushMicrotasks();
        // The next turn's closing refresh is lost: the settle timer is the
        // one retry, or the stale count would freeze in the composer.
        h.useStore.getState().handleRpcFrame(key, { type: "agent_start" });
        h.useStore.getState().handleRpcFrame(key, { type: "agent_end" });
        h.respond(key, getStateCalls().at(-1)!.cmd, "unavailable", false);
        await h.flushMicrotasks();
        await vi.advanceTimersByTimeAsync(h.QUEUE_SETTLE_REFRESH_MS);
        await h.flushMicrotasks();
        expect(getStateCalls()).toHaveLength(4);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("folds session events into render items", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "yo" }] },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({ kind: "user", text: "yo" }),
    ]);
  });

  it("queues dialog extension requests", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "e1",
      method: "confirm",
      title: "sure?",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toHaveLength(1);
  });

  it("queues the multi-question ask and dismisses it on its timeout cancel (issue #1234)", () => {
    // The probed frame shape: questions, no title. A timeout answers omp's
    // defaults on its side and emits cancel{targetId} — the card leaves with
    // no reply, exactly the rule #1191 pins for the other dialogs.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "ask1",
      method: "ask",
      questions: [{ id: "db", question: "Which?", options: [{ label: "SQLite" }] }],
    });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toHaveLength(1);
    h.sent.length = 0;
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "c1",
      method: "cancel",
      targetId: "ask1",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  // omp settled these dialogs on its own (aborted approval, timed-out ask)
  // and says so with a fresh-id cancel frame naming the target (issue #1191).
  describe("extension cancel frames (issue #1191)", () => {
    const cancelFrame = (id: string, targetId?: unknown): Record<string, unknown> => ({
      type: "extension_ui_request",
      id,
      method: "cancel",
      ...(targetId !== undefined ? { targetId } : {}),
    });

    it("drops the queued dialog the cancel targets and answers nothing", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "d1",
        method: "confirm",
        title: "sure?",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toHaveLength(1);
      h.sent.length = 0;
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c1", "d1"));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.extensionQueue).toEqual([]);
      // No reply — omp already dropped its pending request when it sent the
      // cancel; no marker — the card disappearing is the whole event.
      expect(h.sent).toEqual([]);
      expect(tab.items).toEqual([]);
    });

    it("leaves other queued dialogs untouched and keeps their order", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "d1",
        method: "confirm",
        title: "first?",
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "d2",
        method: "select",
        title: "second?",
        options: ["a", "b"],
      });
      h.sent.length = 0;
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c1", "d1"));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.extensionQueue).toEqual([
        expect.objectContaining({ id: "d2" }),
      ]);
      expect(h.sent).toEqual([]);
    });

    it("dismisses the held approval card and answers nothing", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "a1",
        method: "select",
        title: "Allow tool: Bash\nls -la",
        options: ["Approve", "Deny"],
      });
      expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toMatchObject({
        frame: { id: "a1" },
      });
      h.sent.length = 0;
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c1", "a1"));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.approvalPrompt).toBeNull();
      expect(h.sent).toEqual([]);
      expect(tab.items).toEqual([]);
    });

    it("dismisses a held experiment proposal without answering or replying", () => {
      h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })], experimentDialog: null });
      try {
        const frame = {
          type: "extension_ui_request",
          id: "prop-1",
          method: "select",
          title:
            EXPERIMENT_PROPOSAL_SENTINEL +
            JSON.stringify({
              goal: "faster",
              metric: "t",
              unit: "ms",
              direction: "lower",
              command: null,
              scopePaths: [],
              offLimits: [],
              constraints: [],
              maxIterations: null,
              brief: null,
            }),
          options: ["launch", "revise"],
        };
        h.useStore.getState().handleRpcFrame(h.TAB, frame);
        expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).not.toBeNull();
        h.sent.length = 0;
        h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c1", "prop-1"));
        expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).toBeNull();
        expect(h.sent).toEqual([]);
      } finally {
        h.useStore.setState({ tabs: [], experimentDialog: null });
      }
    });

    it("ignores a cancel for an unknown target or with no usable targetId", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "d1",
        method: "confirm",
        title: "sure?",
      });
      h.sent.length = 0;
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c1", "zz"));
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c2", 7));
      h.useStore.getState().handleRpcFrame(h.TAB, cancelFrame("c3"));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.extensionQueue).toHaveLength(1);
      expect(h.sent).toEqual([]);
      expect(tab.items).toEqual([]);
    });
  });

  it("routes an approval select to the approval card, never the queue (issue #681)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a1",
      method: "select",
      title: "Allow tool: Bash\nOrigin: MCP server tool\nls -la",
      options: ["Approve", "Deny"],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.extensionQueue).toHaveLength(0);
    expect(tab.approvalPrompt).toMatchObject({
      frame: { id: "a1" },
      prompt: { toolName: "Bash", origin: "mcp", details: ["ls -la"] },
    });
  });

  it("leaves an extension-faked approval wording in the generic queue (issue #681)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a2",
      method: "select",
      title: "Allow tool: Something",
      options: ["Approve", "Deny", "Always for this session"],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.approvalPrompt).toBeNull();
    expect(tab.extensionQueue).toHaveLength(1);
  });

  it("routes the three-option approval shape keeping its session label (issue #883)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a3",
      method: "select",
      title: "Allow tool: Bash",
      options: ["Approve", "Approve Bash for this session", "Deny"],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.approvalPrompt!.prompt.sessionLabel).toBe("Approve Bash for this session");
    expect(tab.extensionQueue).toHaveLength(0);
  });

  it("routes the grant-shaped Ask and remember select with its grants (issue #950)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a4",
      method: "select",
      title: "Allow tool: read\n/p/src/main.ts",
      options: [
        "Approve Directory: /p/src",
        "Approve File",
        "Always Approve Directory: /p/src",
        "Always Approve File",
        "Approve Once",
        "Deny",
      ],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.approvalPrompt!.prompt.grants).toEqual([
      { scope: "folder", label: "Approve Directory: /p/src", alwaysLabel: "Always Approve Directory: /p/src" },
      { scope: "target", label: "Approve File", alwaysLabel: "Always Approve File" },
    ]);
    expect(tab.extensionQueue).toHaveLength(0);
  });

  it("holds the oldest approval while parallel calls stack (issue #681)", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a1",
      method: "select",
      title: "Allow tool: Bash\nls",
      options: ["Approve", "Deny"],
    });
    store.handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a2",
      method: "select",
      title: "Allow tool: Edit\nedit",
      options: ["Approve", "Deny"],
    });
    // The older frame stays answerable; the second is already counted by main
    // and reconciles in once the first is answered.
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toMatchObject({ frame: { id: "a1" } });
    expect(h.useStore.getState().answerApprovalPrompt(h.TAB, "once")).toBe(true);
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "extension_ui_response",
      id: "a1",
      value: "Approve",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.approvalPrompt).toBeNull();
  });

  it("records a setWidget's text in extensionStatus AND still answers it", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "e2",
      method: "setWidget",
      widgetKey: "ctx",
      widgetLines: ["ctx 12%", "cost $0.10"],
    });
    // omp blocks on the reply — recording the text must not replace answering.
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "extension_ui_response",
      id: "e2",
      cancelled: true,
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.extensionStatus).toEqual({ ctx: "ctx 12%\ncost $0.10" });
    expect(tab.extensionQueue).toHaveLength(0);
    // Displayed text is not transcript noise.
    expect(tab.items).toHaveLength(0);
  });

  it("records setStatus text and clears a widget when its lines go away", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "e3",
      method: "setStatus",
      statusKey: "advisor",
      statusText: "reviewing",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionStatus).toEqual({
      advisor: "reviewing",
    });
    store.handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "e4",
      method: "setStatus",
      statusKey: "advisor",
      statusText: undefined,
    });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionStatus).toEqual({});
  });

  it("accepts newer session-spend snapshots per process (issue #866)", () => {
    const publish = (patch: Partial<SessionSpendSnapshot>): void => {
      const snapshot: SessionSpendSnapshot = {
        version: 1,
        processKey: "omp-ui-proc-1",
        revision: 1,
        available: true,
        unavailable: null,
        sessionFile: "/s/root.jsonl",
        main: emptySpendTotals(),
        subagents: emptySpendTotals(),
        total: { ...emptySpendTotals(), cost: 1 },
        transcripts: 0,
        cacheWarm: emptySpendTotals(),
        ...patch,
      };
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: `spend-${snapshot.processKey}-${snapshot.revision}`,
        method: "setStatus",
        statusKey: SESSION_SPEND_STATUS_KEY,
        statusText: JSON.stringify(snapshot),
      });
    };
    const spend = () => h.useStore.getState().rpc[h.TAB]!.sessionSpend;
    publish({ revision: 3, total: { ...emptySpendTotals(), cost: 2 } });
    expect(spend()?.total.cost).toBe(2);
    // A lower revision from the same process is stale.
    publish({ revision: 2, total: { ...emptySpendTotals(), cost: 9 } });
    expect(spend()?.total.cost).toBe(2);
    // A new process replaces regardless of revision.
    publish({ processKey: "omp-ui-proc-2", revision: 1, total: { ...emptySpendTotals(), cost: 0.5 } });
    expect(spend()?.processKey).toBe("omp-ui-proc-2");
    expect(spend()?.total.cost).toBe(0.5);
  });

  it("accepts newer composer-predictions snapshots per process (issue #1239)", () => {
    const publish = (patch: Record<string, unknown>): void => {
      const snapshot = {
        version: 1,
        processKey: "omp-ui-proc-1",
        revision: 1,
        available: true,
        unavailable: null,
        result: null,
        ...patch,
      };
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: `pred-${snapshot.processKey}-${snapshot.revision}`,
        method: "setStatus",
        statusKey: COMPOSER_PREDICTIONS_STATUS_KEY,
        statusText: JSON.stringify(snapshot),
      });
    };
    const predictions = () => h.useStore.getState().rpc[h.TAB]!.composerPredictions;
    publish({ revision: 3, result: { requestId: "r1", ok: true, choices: ["Ship it"] } });
    expect(predictions()?.result).toEqual({ requestId: "r1", ok: true, choices: ["Ship it"] });
    // A lower revision from the same process is stale.
    publish({ revision: 2 });
    expect(predictions()?.revision).toBe(3);
    // A new process replaces regardless of revision.
    publish({ processKey: "omp-ui-proc-2", revision: 1, available: false, unavailable: "settings-off" });
    expect(predictions()?.processKey).toBe("omp-ui-proc-2");
    expect(predictions()?.available).toBe(false);
    // A malformed publish leaves the last good snapshot standing.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "pred-bad",
      method: "setStatus",
      statusKey: COMPOSER_PREDICTIONS_STATUS_KEY,
      statusText: "{not json",
    });
    expect(predictions()?.processKey).toBe("omp-ui-proc-2");
  });

  it("accepts newer step-summaries snapshots per process and never leaks to extensionStatus (#1689)", () => {
    const publish = (patch: Record<string, unknown>): void => {
      const snapshot = {
        version: 1,
        processKey: "omp-ui-proc-1",
        revision: 1,
        available: true,
        unavailable: null,
        enabled: true,
        sessionId: "sess-1",
        captions: { "1700000001000": "Read config.ts" },
        ...patch,
      };
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: `step-${snapshot.processKey}-${snapshot.revision}`,
        method: "setStatus",
        statusKey: STEP_SUMMARIES_STATUS_KEY,
        statusText: JSON.stringify(snapshot),
      });
    };
    const summaries = () => h.useStore.getState().rpc[h.TAB]!.stepSummaries;
    publish({ revision: 2, captions: { "1700000001000": "Read config.ts and verified schema" } });
    expect(summaries()?.captions).toEqual({ "1700000001000": "Read config.ts and verified schema" });
    expect(h.useStore.getState().rpc[h.TAB]!.extensionStatus[STEP_SUMMARIES_STATUS_KEY]).toBeUndefined();
    // Lower revision from same process is ignored.
    publish({ revision: 1, captions: { "1700000001000": "Stale" } });
    expect(summaries()?.revision).toBe(2);
    // New process replaces regardless of revision.
    publish({ processKey: "omp-ui-proc-2", revision: 1, enabled: false, captions: {} });
    expect(summaries()?.processKey).toBe("omp-ui-proc-2");
    expect(summaries()?.enabled).toBe(false);
    // Malformed payload leaves last good snapshot standing.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "step-bad",
      method: "setStatus",
      statusKey: STEP_SUMMARIES_STATUS_KEY,
      statusText: "{bad json",
    });
    expect(summaries()?.processKey).toBe("omp-ui-proc-2");
  });

  it("auto-cancels a non-status extension request with a marker", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "e5",
      method: "notify",
      message: "hi",
    });
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "extension_ui_response",
      id: "e5",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({
        kind: "marker",
        label: "extension notify auto-cancelled",
      }),
    ]);
  });

  it("open_url opens the system browser, confirms, and stamps a marker", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "u1",
      method: "open_url",
      url: "https://auth.example.com/login?state=1",
    });
    expect(h.openedUrls).toEqual(["https://auth.example.com/login?state=1"]);
    expect(h.sent.pop()!.cmd).toEqual({
      type: "extension_ui_response",
      id: "u1",
      confirmed: true,
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({
        kind: "marker",
        label: "opened browser: https://auth.example.com",
      }),
    ]);
  });

  it("open_url without a url string is cancelled, never opened", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "u2",
      method: "open_url",
    });
    expect(h.openedUrls).toHaveLength(0);
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "extension_ui_response",
      id: "u2",
      cancelled: true,
    });
  });

  it("claims the plan status frame as state, not as displayed text", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p1",
      method: "setStatus",
      statusKey: "omp-ui:plan",
      statusText: JSON.stringify({
        enabled: true,
        planFilePath: "local://a-plan.md",
        planAbsPath: "/lineage/local/a-plan.md",
        approved: false,
      }),
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.plan).toMatchObject({
      enabled: true,
      planFilePath: "local://a-plan.md",
    });
    // Plan state drives the toggle; it must never leak into the status chips.
    expect(tab.extensionStatus).toEqual({});
  });

  it("ignores malformed PLAN_STATUS_KEY payloads and non-setStatus frames (#1457)", () => {
    const validPlan = {
      enabled: true,
      planFilePath: "local://keep-plan.md",
      planAbsPath: "/lineage/local/keep-plan.md",
      approved: false,
      processKey: "P1",
      revision: 1,
    };
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p-valid",
      method: "setStatus",
      statusKey: PLAN_STATUS_KEY,
      statusText: JSON.stringify(validPlan),
    });
    expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: true, processKey: "P1", revision: 1 });

    // Malformed setStatus text must not clobber retained plan status.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p-bad",
      method: "setStatus",
      statusKey: PLAN_STATUS_KEY,
      statusText: "not-json",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: true, processKey: "P1", revision: 1 });

    // setWidget, setTitle, and id-fallback frames must not mutate rpc.plan.
    const spoofedFrames = [
      { type: "extension_ui_request", id: "w1", method: "setWidget", widgetKey: PLAN_STATUS_KEY, widgetLines: [JSON.stringify({ enabled: false })] },
      { type: "extension_ui_request", id: "t1", method: "setTitle", widgetKey: PLAN_STATUS_KEY, title: JSON.stringify({ enabled: false }) },
      { type: "extension_ui_request", id: PLAN_STATUS_KEY, method: "setStatus", statusText: JSON.stringify({ enabled: false }) },
    ];
    for (const frame of spoofedFrames) {
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
    }
    expect(h.useStore.getState().rpc[h.TAB]!.plan).toMatchObject({ enabled: true, processKey: "P1", revision: 1 });
  });

  it("claims the advisor-stats frame as state, not as displayed text", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "a1",
      method: "setStatus",
      statusKey: "omp-ui:advisorStats",
      statusText: JSON.stringify({
        available: true,
        configured: true,
        active: true,
        model: "openrouter/anthropic/claude-opus-5",
        contextWindow: 200000,
        contextTokens: 40123,
        cost: 0.41,
        totalTokens: 900000,
      }),
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.advisorStats).toMatchObject({
      available: true,
      cost: 0.41,
      contextTokens: 40123,
      contextWindow: 200000,
    });
    // Advisor stats are state, never a status chip.
    expect(tab.extensionStatus).toEqual({});
    expect(tab.advisorStats?.active).toBe(true);
  });

  describe("provider quota readout (issue #673)", () => {
    it("claims the limits frame as state, not as displayed text", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "lim1",
        method: "setStatus",
        statusKey: "omp-ui:limits",
        statusText: JSON.stringify({
          available: true,
          provider: "anthropic",
          windows: [
            { id: "anthropic:5h", label: "5 hour", percent: 32, resetsAtMs: 1_761_700_000_000 },
          ],
          bankedResets: 1,
          fetchedAtMs: 1_761_600_000_000,
        }),
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.limits).toMatchObject({
        available: true,
        provider: "anthropic",
        bankedResets: 1,
        windows: [{ id: "anthropic:5h", percent: 32 }],
      });
      // Quota windows are state, never a status chip.
      expect(tab.extensionStatus).toEqual({});
    });

    it("claims the context-breakdown frame as state, not as displayed text (#1611)", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "bd1",
        method: "setStatus",
        statusKey: "omp-ui:contextBreakdown",
        statusText: JSON.stringify({
          available: true,
          categories: [
            { id: "systemPrompt", label: "System prompt", tokens: 5_000 },
            { id: "messages", label: "Messages", tokens: 40_000 },
          ],
          usedTokens: 45_000,
          freeTokens: 125_500,
          autoCompactBufferTokens: 13_500,
          contextWindow: 200_000,
          thresholdTokens: 186_500,
          fetchedAtMs: 1_761_600_000_000,
        }),
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.contextBreakdown).toMatchObject({
        available: true,
        usedTokens: 45_000,
        contextWindow: 200_000,
        categories: [
          { id: "systemPrompt", label: "System prompt", tokens: 5_000 },
          { id: "messages", label: "Messages", tokens: 40_000 },
        ],
      });
      // The split is state, never a status chip.
      expect(tab.extensionStatus).toEqual({});
    });

    it("clears the breakdown to an unavailable read without a chip", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "bd2",
        method: "setStatus",
        statusKey: "omp-ui:contextBreakdown",
        statusText: JSON.stringify({ available: false, unavailable: "this omp build exposes no context breakdown API (needs omp 19.4.7)" }),
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.contextBreakdown?.available).toBe(false);
      expect(tab.extensionStatus).toEqual({});
    });

    it("sets the wait chip from the UsageLimit bit without touching the stall path", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "agent_start",
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 10,
        delayMs: 3000,
        errorId: 0x0008_0000,
        errorMessage: "429 rate limit exceeded",
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.quotaEvent).toMatchObject({ kind: "wait", delayMs: 3000 });
      // The Timeout-bit stall notice stays out: this is not a stream stall.
      expect(tab.stallCount).toBe(0);
      expect(tab.items.filter((i) => i.kind === "notice")).toEqual([]);
    });

    it("upgrades the chip to rotation when a recovery names a credential switch", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 1000,
        errorId: 0x0008_0000,
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_end",
        success: true,
        attempt: 2,
        retryErrors: [
          { errorId: 0x0008_0000, retryRecovery: { recovery: "credential" } },
        ],
      });
      expect(h.useStore.getState().rpc[h.TAB]!.quotaEvent).toMatchObject({
        kind: "rotation",
      });
    });

    it("keeps the wait kind when the recovery only waited", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_end",
        success: true,
        attempt: 2,
        retryErrors: [{ retryRecovery: { recovery: "wait" } }],
      });
      expect(h.useStore.getState().rpc[h.TAB]!.quotaEvent).toMatchObject({
        kind: "wait",
      });
    });

    it("clears the chip at the next agent_start", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 1000,
        errorId: 0x0008_0000,
      });
      expect(h.useStore.getState().rpc[h.TAB]!.quotaEvent).toMatchObject({ kind: "wait" });
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
      expect(h.useStore.getState().rpc[h.TAB]!.quotaEvent).toBeUndefined();
    });

    it("leaves quotaEvent absent for a retry with neither signal", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "connection reset",
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_end",
        success: true,
        attempt: 1,
        retryErrors: [{ retryRecovery: { recovery: "plain" } }],
      });
      expect(
        h.useStore.getState().rpc[h.TAB]!.quotaEvent ?? null,
      ).toBeNull();
    });
  });

  describe("credential fallback chip state (issue #1032)", () => {
    const getStateCalls = () => h.sent.filter((s) => s.cmd.type === "get_state");

    it("claims a credential-reasoned retry_fallback_applied as chip state", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "retry_fallback_applied",
        from: "nokeyprov/gpt",
        to: "otherprov/gpt",
        role: "nokeyprov/gpt",
        reason: "no credential for nokeyprov",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.credentialFallback).toEqual({
        from: "nokeyprov/gpt",
        to: "otherprov/gpt",
      });
    });

    it("leaves the chip unset for a non-credential fallback reason", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "retry_fallback_applied",
        from: "a/m",
        to: "b/m",
        reason: "Request failed: overloaded",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.credentialFallback ?? null).toBeNull();
    });

    it.each([
      { label: "missing from", frame: { type: "retry_fallback_applied", to: "b/m", reason: "no credential for a" } },
      { label: "non-string reason", frame: { type: "retry_fallback_applied", from: "a/m", to: "b/m", reason: 42 } },
    ])("leaves the chip unset for a malformed frame ($label)", ({ frame }) => {
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
      expect(h.useStore.getState().rpc[h.TAB]!.credentialFallback ?? null).toBeNull();
    });

    it("re-reads get_state quietly on model_changed", () => {
      // #1032: omp's switch and its revert emit nothing but a bare
      // model_changed — get_state is the only truth carrier.
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "model_changed" });
      expect(getStateCalls()).toHaveLength(1);
      expect(getStateCalls()[0]!.cmd).toMatchObject({ type: "get_state" });
    });

    it("keeps the chip while the converged model is still the fallback candidate", async () => {
      const key = `${h.TAB}-fallback-keep`;
      h.useStore.setState({
        rpc: { [key]: rpcTabState({ status: "ready", credentialFallback: { from: "a/m", to: "b/m" } }) },
      });
      h.useStore.getState().handleRpcFrame(key, { type: "model_changed" });
      h.respond(key, getStateCalls().at(-1)!.cmd, { model: { id: "m", name: "m", provider: "b" } });
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[key]!.credentialFallback).toEqual({ from: "a/m", to: "b/m" });
    });

    it("clears the chip once the converged model is no longer the fallback candidate", async () => {
      const key = `${h.TAB}-fallback-clear`;
      h.useStore.setState({
        rpc: { [key]: rpcTabState({ status: "ready", credentialFallback: { from: "a/m", to: "b/m" } }) },
      });
      h.useStore.getState().handleRpcFrame(key, { type: "model_changed" });
      // omp reverted the pin's credential and switched back to a/m.
      h.respond(key, getStateCalls().at(-1)!.cmd, { model: { id: "m", name: "m", provider: "a" } });
      await h.flushMicrotasks();
      expect(h.useStore.getState().rpc[key]!.credentialFallback).toBeNull();
    });
  });

  // Issue #1238: the surfaces read the method off the refresh-lifecycle
  // frames themselves; an 18.22.x frame carries none and may never flip the
  // readout, and nothing is inferred from token counts.
  describe("cache-warming method observation (issue #1238)", () => {
    it("records the method a v19 refresh frame reports", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "cache_warming_start",
        phase: "idle",
        method: "prewarm",
        provider: "anthropic",
        model: "claude",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBe("prewarm");
      // The matching end frame carries the same method and may advance it
      // when a later refresh switched (a refused prewarm falls back to replay).
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "cache_warming_end",
        phase: "idle",
        method: "replay",
        provider: "anthropic",
        model: "claude",
        outcome: "hit",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBe("replay");
    });

    it("leaves the readout untouched for a frame without a method", () => {
      h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ cacheWarming: "prewarm" }) } });
      // The 18.22.x wire: same frames, no method field. Neither sets nor clears.
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "cache_warming_start",
        phase: "streaming",
        provider: "anthropic",
        model: "claude",
      });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "cache_warming_end",
        phase: "streaming",
        provider: "anthropic",
        model: "claude",
        outcome: "miss",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBe("prewarm");
      h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "cache_warming_start",
        phase: "streaming",
        provider: "anthropic",
        model: "claude",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBeNull();
    });

    it.each(["session_info_update", "config_update"])(
      "%s drops a method that described the predecessor session",
      (type) => {
        h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ cacheWarming: "prewarm" }) } });
        h.useStore.getState().handleRpcFrame(h.TAB, { type, sessionId: "s-before" });
        expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBe("prewarm");
        h.useStore.getState().handleRpcFrame(h.TAB, { type, sessionId: "s-after" });
        expect(h.useStore.getState().rpc[h.TAB]!.cacheWarming).toBeNull();
      },
    );
  });

  describe("MCP runtime failure state", () => {
    const statusFrame = (statusText: string, id = "mcp-status") => ({
      type: "extension_ui_request",
      id,
      method: "setStatus",
      statusKey: MCP_RUNTIME_STATUS_KEY,
      statusText,
    });

    it("derives one warning per new auth and connection failure", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame(JSON.stringify({
        pendingServers: [],
        connectedServers: [],
        failedServers: [
          { serverName: "oauth-broken", kind: "auth" },
          { serverName: "offline", kind: "connection" },
        ],
      })));

      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.items).toEqual([
        expect.objectContaining({
          kind: "notice",
          level: "warn",
          text: "MCP server “oauth-broken” failed authentication and is absent from this live session. Open the MCP manager, authenticate through omp’s TUI, then reload MCP in this session.",
        }),
        expect.objectContaining({
          kind: "notice",
          level: "warn",
          text: "MCP server “offline” failed to connect and is absent from this live session. Open the MCP manager to inspect its configuration, then reload MCP in this session.",
        }),
      ]);
      expect(tab.mcpStatus?.failedServers).toHaveLength(2);
      expect(tab.extensionStatus).toEqual({});
    });

    it("deduplicates repeated snapshots and clears active failure state on connection", () => {
      const failed = JSON.stringify({
        pendingServers: [],
        connectedServers: [],
        failedServers: [{ serverName: "remote", kind: "auth" }],
      });
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame(failed, "first"));
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame(failed, "repeat"));
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame(JSON.stringify({
        pendingServers: [],
        connectedServers: ["remote"],
        failedServers: [],
      }), "connected"));

      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.items.filter((item) => item.kind === "notice")).toHaveLength(1);
      expect(tab.mcpStatus).toEqual({
        pendingServers: [],
        connectedServers: ["remote"],
        failedServers: [],
      });
    });

    it("claims malformed status without changing state or creating a generic chip", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame("{not-json"));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.mcpStatus).toBeNull();
      expect(tab.items).toEqual([]);
      expect(tab.extensionStatus).toEqual({});
    });

    it("updates and warns a background tab", () => {
      h.useStore.setState({ activeTabId: "another-tab" });
      h.useStore.getState().handleRpcFrame(h.TAB, statusFrame(JSON.stringify({
        pendingServers: [],
        connectedServers: [],
        failedServers: [{ serverName: "background", kind: "connection" }],
      })));
      expect(h.useStore.getState().rpc[h.TAB]!.mcpStatus?.failedServers).toEqual([
        { serverName: "background", kind: "connection" },
      ]);
      expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
    });
    it("clears process-scoped status and notices when the tab boots again", async () => {
      const relaunchTab = "mcp-relaunch-tab";
      const state = h.stateWithRecord("session-1");
      state.projects[0]!.sessions[0]!.tabId = relaunchTab;
      h.backendState = state;
      h.useStore.setState({
        state,
        rpc: {
          [relaunchTab]: rpcTabState({
            items: [{ kind: "notice", id: "old-mcp-notice", text: "old" }],
            mcpStatus: {
              pendingServers: [],
              connectedServers: [],
              failedServers: [{ serverName: "old-process", kind: "auth" }],
            },
          }),
        },
      });

      await h.driveBoot(relaunchTab);

      expect(h.useStore.getState().rpc[relaunchTab]!.mcpStatus).toBeNull();
      expect(h.useStore.getState().rpc[relaunchTab]!.items).toEqual([]);
    });
  });

  describe("capability roster frames (issue #374)", () => {
    /** A published roster: skills are the only section this suite inspects. */
    const roster = (
      processKey: string,
      revision: number,
      skills: string[],
    ): string =>
      JSON.stringify({
        version: 1,
        processKey,
        sessionId: "sess-1",
        revision,
        updatedAt: 1_700_000_000_000 + revision,
        ompVersion: "18.0.4",
        skillCommandsEnabled: true,
        skills: {
          status: "available",
          items: skills.map((name) => ({
            name,
            description: `${name} description`,
            descriptionTruncated: false,
            filePath: `/skills/${name}/SKILL.md`,
            source: "project",
            scope: "project",
            hidden: false,
          })),
        },
        tools: { status: "unavailable", reason: "read-failed" },
        magicKeywords: { status: "unavailable", reason: "missing-api" },
      });

    const publish = (statusText: string): void =>
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "capabilities",
        method: "setStatus",
        statusKey: CAPABILITIES_STATUS_KEY,
        statusText,
      });

    const loaded = () => {
      const tab = h.useStore.getState().rpc[h.TAB]!;
      const section = tab.capabilities?.skills;
      return {
        tab,
        processKey: tab.capabilities?.processKey ?? null,
        skills:
          section?.status === "available"
            ? section.items.map((skill) => skill.name)
            : null,
      };
    };

    it("replaces the roster wholesale instead of merging publishes", () => {
      publish(roster("proc-1", 1, ["alpha", "beta"]));
      publish(roster("proc-1", 2, ["gamma"]));
      const { tab, skills } = loaded();
      expect(skills).toEqual(["gamma"]);
      expect(tab.capabilitiesLoad).toBe("available");
    });

    it("drops a same-process publish that is not newer", () => {
      publish(roster("proc-1", 5, ["current"]));
      publish(roster("proc-1", 5, ["equal revision"]));
      publish(roster("proc-1", 4, ["older revision"]));
      expect(loaded().skills).toEqual(["current"]);
    });

    it("replaces on a new process identity even at a lower revision", () => {
      publish(roster("proc-1", 9, ["old process"]));
      publish(roster("proc-2", 1, ["new process"]));
      const { tab, processKey, skills } = loaded();
      expect(processKey).toBe("proc-2");
      expect(skills).toEqual(["new process"]);
      expect(tab.capabilities?.revision).toBe(1);
    });

    it("publishes state only: no row, chip, or dialog entry", () => {
      publish(roster("proc-1", 1, ["alpha"]));
      const { tab } = loaded();
      expect(tab.items).toEqual([]);
      expect(tab.extensionStatus).toEqual({});
      expect(tab.extensionQueue).toEqual([]);
    });

    it("keeps the retained roster when a payload will not parse", () => {
      publish(roster("proc-1", 1, ["alpha"]));
      publish('{"version":1,"processKey":"proc-1","revision":2');
      publish(roster("proc-1", 2, ["beta"]).replace('"available"', '"present"'));
      const { tab, skills } = loaded();
      expect(skills).toEqual(["alpha"]);
      expect(tab.capabilities?.revision).toBe(1);
    });
  });

  describe("autoresearch bridge frames (ADR-0030)", () => {
    const snapshot = (patch: Partial<AutoresearchSnapshot> = {}): AutoresearchSnapshot => ({
      version: 1,
      processKey: "proc-1",
      sessionId: "sess-1",
      revision: 1,
      available: true,
      unavailable: null,
      mode: "on",
      goal: "make the benchmark faster",
      goalTruncated: false,
      lastTool: null,
      proposeUnavailable: null,
      ...patch,
    });
    let frameSeq = 0;
    const publish = (value: AutoresearchSnapshot | string): void =>
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: `autoresearch-${++frameSeq}`,
        method: "setStatus",
        statusKey: AUTORESEARCH_STATUS_KEY,
        statusText: typeof value === "string" ? value : JSON.stringify(value),
      });

    it("claims the snapshot as tab state, never as a status chip", () => {
      publish(snapshot({ revision: 3 }));
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.autoresearch).toMatchObject({ processKey: "proc-1", revision: 3, mode: "on" });
      expect(tab.extensionStatus).toEqual({});
      expect(tab.items).toEqual([]);
      expect(tab.extensionQueue).toEqual([]);
    });

    it("drops a same-process publish that is not newer, keeps a malformed one from reading as off", () => {
      publish(snapshot({ revision: 5, mode: "on" }));
      publish(snapshot({ revision: 5, mode: "off" }));
      publish(snapshot({ revision: 4, mode: "off" }));
      publish("{ not json");
      expect(h.useStore.getState().rpc[h.TAB]!.autoresearch).toMatchObject({ revision: 5, mode: "on" });
      // A replacement bridge — a respawn — starts over at its own revision 1.
      publish(snapshot({ processKey: "proc-2", revision: 1, mode: "off" }));
      expect(h.useStore.getState().rpc[h.TAB]!.autoresearch).toMatchObject({ processKey: "proc-2", mode: "off" });
    });

    it("swallows omp's autoresearch dashboard widget but still answers it", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "w-autoresearch",
        method: "setWidget",
        widgetKey: AUTORESEARCH_WIDGET_KEY,
        widgetLines: ["autoresearch: on", "run 3"],
      });
      expect(h.sent.pop()!.cmd).toMatchObject({
        type: "extension_ui_response",
        id: "w-autoresearch",
        cancelled: true,
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.extensionStatus).toEqual({});
      expect(tab.items).toEqual([]);
      // Any other widget keeps the ordinary status-chip path.
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "w-ctx",
        method: "setWidget",
        widgetKey: "ctx",
        widgetLines: ["ctx 12%"],
      });
      expect(h.useStore.getState().rpc[h.TAB]!.extensionStatus).toEqual({ ctx: "ctx 12%" });
    });

    it("re-reads a project's experiments the Lab already holds when the mode or tool activity changes", () => {
      const loadExperiments = vi.fn(async () => {});
      const previous = h.useStore.getState().loadExperiments;
      h.useStore.setState({
        tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/project" })],
        experiments: {
          "/project": { load: "ready", result: null, detail: {}, error: null, revision: 1 },
        },
        loadExperiments,
      });
      try {
        // The first snapshot this tab sees is itself a change.
        publish(snapshot({ revision: 1, mode: "off" }));
        expect(loadExperiments).toHaveBeenCalledTimes(1);
        // A newer publish that changes nothing the DB could reflect is not.
        publish(snapshot({ revision: 2, mode: "off" }));
        expect(loadExperiments).toHaveBeenCalledTimes(1);
        publish(snapshot({ revision: 3, mode: "on" }));
        expect(loadExperiments).toHaveBeenCalledTimes(2);
        publish(snapshot({
          revision: 4,
          mode: "on",
          lastTool: { name: "log_experiment", at: 1_700_000_000_000, isError: false },
        }));
        expect(loadExperiments).toHaveBeenCalledTimes(3);
        expect(loadExperiments).toHaveBeenLastCalledWith("/project", null);
        // A project nobody has read yet is not read on a frame's behalf: the
        // Lab and the HUD chip make the first read when they mount.
        h.useStore.setState({ experiments: {} });
        publish(snapshot({ revision: 5, mode: "off" }));
        expect(loadExperiments).toHaveBeenCalledTimes(3);
      } finally {
        h.useStore.setState({ loadExperiments: previous, experiments: {}, tabs: [] });
      }
    });
  });

  describe("experiment proposal frames (issue #567)", () => {
    const proposalBody = {
      goal: "faster",
      metric: "t",
      unit: "ms",
      direction: "lower",
      command: null,
      scopePaths: [],
      offLimits: [],
      constraints: [],
      maxIterations: null,
      brief: null,
    };
    let frameSeq = 0;
    const selectFrame = (title: string): Record<string, unknown> => ({
      type: "extension_ui_request",
      id: `propose-${++frameSeq}`,
      method: "select",
      title,
      options: ["launch", "revise"],
    });
    const seedTab = (): void => {
      h.useStore.setState({ tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" })], experimentDialog: null });
    };
    afterEach(() => {
      h.useStore.setState({ tabs: [], experimentDialog: null });
    });

    it("routes a sentinel select to the dialog, never the generic queue", () => {
      seedTab();
      const frame = selectFrame(EXPERIMENT_PROPOSAL_SENTINEL + JSON.stringify(proposalBody));
      h.sent.length = 0;
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.experimentProposal).toMatchObject({ proposal: proposalBody, frame });
      expect(tab.extensionQueue).toEqual([]);
      expect(h.sent).toEqual([]);
      expect(h.useStore.getState().experimentDialog).toEqual({
        projectCwd: "/p",
        instanceId: null,
        proposalTabId: h.TAB,
      });
    });

    it("falls through to the generic queue on a malformed sentinel payload", () => {
      seedTab();
      const frame = selectFrame(EXPERIMENT_PROPOSAL_SENTINEL + "{not json");
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.experimentProposal).toBeNull();
      expect(tab.extensionQueue).toEqual([frame]);
    });

    it("holds a second proposal while a dialog is open instead of replacing it", () => {
      seedTab();
      const first = selectFrame(EXPERIMENT_PROPOSAL_SENTINEL + JSON.stringify(proposalBody));
      h.useStore.getState().handleRpcFrame(h.TAB, first);
      h.useStore.setState({ experimentDialog: { projectCwd: "/other", instanceId: null } });
      const second = selectFrame(EXPERIMENT_PROPOSAL_SENTINEL + JSON.stringify(proposalBody));
      h.useStore.getState().handleRpcFrame(h.TAB, second);
      expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).toMatchObject({ frame: second });
      expect(h.useStore.getState().experimentDialog).toEqual({ projectCwd: "/other", instanceId: null });
    });

    it("holds a replayed frame once without re-opening a closed dialog", () => {
      seedTab();
      const frame = selectFrame(EXPERIMENT_PROPOSAL_SENTINEL + JSON.stringify(proposalBody));
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
      h.useStore.setState({ experimentDialog: null });
      h.useStore.getState().handleRpcFrame(h.TAB, frame);
      // Same frame id: held once. A dialog the user closed for this proposal
      // is not forced back open by a replay — hydration is the summary's job.
      expect(h.useStore.getState().rpc[h.TAB]!.experimentProposal).toMatchObject({ frame });
      expect(h.useStore.getState().experimentDialog).toBeNull();
    });
  });

  describe("provider stream stall notices (issue #100)", () => {
    const stallFrame = {
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 10,
      delayMs: 2000,
      errorMessage:
        "OpenAI responses stream stalled while waiting for the next event",
    };

    it("reports idle watchdog time from the last model-stream checkpoint", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        const store = h.useStore.getState();
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "x" },
        });
        vi.setSystemTime(1_000_000 + 123_000);
        h.useStore.getState().handleRpcFrame(h.TAB, stallFrame);
        const last = h.useStore.getState().rpc[h.TAB]!.items.at(-1);
        expect(last).toMatchObject({ kind: "notice", level: "warn" });
        if (last?.kind !== "notice") return;
        expect(last.text).toContain(
          "idle watchdog fired after 2m 03s since streaming text",
        );
        expect(last.text).toContain(
          "Upstream error: OpenAI responses stream stalled while waiting for the next event",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not let local tool frames replace the last model checkpoint", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        const store = h.useStore.getState();
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "toolcall_end" },
        });
        vi.setSystemTime(1_120_000);
        store.handleRpcFrame(h.TAB, {
          type: "tool_execution_start",
          toolCallId: "t1",
        });
        vi.setSystemTime(1_123_000);
        store.handleRpcFrame(h.TAB, {
          type: "tool_execution_update",
          toolCallId: "t1",
        });
        store.handleRpcFrame(h.TAB, stallFrame);
        const last = h.useStore.getState().rpc[h.TAB]!.items.at(-1);
        if (last?.kind !== "notice") return;
        expect(last.text).toContain(
          "2m 03s since tool-call arguments complete",
        );
        expect(last.text).not.toContain("running tools");
      } finally {
        vi.useRealTimers();
      }
    });

    it("increments the per-tab stall counter across stalls", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        h.useStore.getState().handleRpcFrame(h.TAB, stallFrame);
        vi.setSystemTime(1_100_000);
        h.useStore.getState().handleRpcFrame(h.TAB, { ...stallFrame, attempt: 2 });
        const notices = h.useStore
          .getState()
          .rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
        expect(notices).toHaveLength(2);
        if (notices[0]?.kind !== "notice" || notices[1]?.kind !== "notice")
          return;
        expect(notices[0].text).toContain("provider stream stall #1");
        expect(notices[1].text).toContain("provider stream stall #2");
      } finally {
        vi.useRealTimers();
      }
    });

    it("quotes the provider request id the failed turn carried (issue #1291)", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        // omp 19.1.1 keeps Anthropic's request-id on the assistant message;
        // the reducer carries it onto lastTurn and the stall notice quotes it.
        h.useStore.getState().handleRpcFrame(h.TAB, {
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: "Stream idle: no event from the provider",
            errorId: 397312, // 0x4000 timeout bit set
            requestId: "req_01AbCd",
          },
        });
        expect(h.useStore.getState().rpc[h.TAB]!.lastTurn).toMatchObject({ requestId: "req_01AbCd" });
        vi.setSystemTime(1_100_000);
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
        const notice = h.useStore
          .getState()
          .rpc[h.TAB]!.items.filter((i) => i.kind === "notice")
          .at(-1);
        expect(notice?.kind).toBe("notice");
        if (notice?.kind !== "notice") return;
        expect(notice.text).toContain("provider stream stall #1");
        expect(notice.text).toContain("Provider request id: req_01AbCd.");
      } finally {
        vi.useRealTimers();
      }
    });

    it("stays silent for a non-stall retry (no Timeout bit, no watchdog message)", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 10,
        delayMs: 2000,
        errorMessage: "429 rate limit",
      });
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.items.filter((i) => i.kind === "notice")).toEqual([]);
      const last = tab.items[tab.items.length - 1];
      expect(last).toMatchObject({
        kind: "marker",
        label: "auto-retry 1/10 started — retrying in 2.0s",
      });
    });

    it("admits an unknown stage when only the Timeout bit is available", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 10,
        delayMs: 2000,
        errorId: 0x0006_0000,
      });
      const notice = h.useStore
        .getState()
        .rpc[h.TAB]!.items.find((i) => i.kind === "notice");
      if (notice?.kind !== "notice") return;
      expect(notice.level).toBe("warn");
      expect(notice.text).toContain("supplied no watchdog stage");
      expect(notice.text).not.toContain("Upstream error:");
    });

    it("distinguishes first-event from idle and avoids unsupported attribution", () => {
      h.useStore.getState().handleRpcFrame(h.TAB, {
        ...stallFrame,
        errorMessage:
          "OpenAI responses stream timed out while waiting for the first event",
      });
      h.useStore.getState().handleRpcFrame(h.TAB, stallFrame);
      const notices = h.useStore
        .getState()
        .rpc[h.TAB]!.items.filter((i) => i.kind === "notice");
      if (notices[0]?.kind !== "notice" || notices[1]?.kind !== "notice")
        return;
      expect(notices[0].text).toContain("first-event watchdog fired");
      expect(notices[1].text).toContain("idle watchdog fired");
      for (const notice of notices) {
        expect(notice.text).not.toContain("defaults to 2m");
        expect(notice.text).not.toContain("provider leg");
        expect(notice.text).not.toContain("proxy or upstream model");
      }
    });
  });

  it("refreshAdvisorStats asks the extension over a slash command", async () => {
    const tab = h.useStore.getState().rpc[h.TAB]!;
    h.useStore.setState({
      rpc: {
        [h.TAB]: {
          ...tab,
          commands: [{ name: "omp-ui-advisor-stats", description: "", source: "extension" }],
        },
      },
    });
    const pending = h.useStore.getState().refreshAdvisorStats(h.TAB);
    const entry = h.sent.pop()!;
    expect(entry.cmd).toMatchObject({
      type: "prompt",
      message: "/omp-ui-advisor-stats",
    });
    // The extension answers by publishing a setStatus frame, not a response —
    // settle the command so the method promise resolves.
    h.respond(h.TAB, entry.cmd, {});
    await pending;
  });

  it("routes a plan review to the review pane instead of the generic dialog", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p2",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "add auth",
          planFilePath: "local://auth-plan.md",
          planAbsPath: "/lineage/local/auth-plan.md",
        }),
      options: ["approve", "refine"],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.planReview?.request).toMatchObject({
      planFilePath: "local://auth-plan.md",
    });
    expect(tab.extensionQueue).toHaveLength(0);
    // The agent is blocked on this select — nothing may answer it early.
    expect(h.sent.some((s) => s.cmd.type === "extension_ui_response")).toBe(
      false,
    );
  });

  it("reads one file and flags an html plan for iframe rendering", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p2h",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "add auth",
          planFilePath: "local://auth-plan.html",
          planAbsPath: "/lineage/local/auth-plan.html",
        }),
    });
    await h.flushMicrotasks();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    // The html file IS the plan — one read, and planHtml is only the flag that
    // says "render this text in an iframe", never a second document.
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledTimes(1);
    expect(tab.planText).toBe("<h1>Plan</h1>");
    expect(tab.planHtml).toBe("<h1>Plan</h1>");
  });

  it("leaves planHtml null for a markdown plan", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p2m",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "add auth",
          planFilePath: "local://auth-plan.md",
          planAbsPath: "/lineage/local/auth-plan.md",
        }),
    });
    await h.flushMicrotasks();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(h.mockBackend.readPlanFile).toHaveBeenCalledTimes(1);
    expect(tab.planText).toBe("# Plan\n\nstep one\n");
    expect(tab.planHtml).toBeNull();
  });

  it("clears both plan fields when an html plan cannot be read", async () => {
    h.mockBackend.readPlanFile.mockRejectedValueOnce(new Error("ENOENT"));
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p2f",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "add auth",
          planFilePath: "local://auth-plan.html",
          planAbsPath: "/lineage/local/auth-plan.html",
        }),
    });
    await h.flushMicrotasks();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    // A failed read must not leave the pane flagged for iframe rendering with
    // nothing to render — the review itself stays open either way.
    expect(tab.planText).toBeNull();
    expect(tab.planHtml).toBeNull();
    expect(tab.planReview).not.toBeNull();
  });

  it("executing a review answers with the execute verdict and closes the pane", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p3",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().executePlan(h.TAB, "existing");
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "p3", value: "execute" });
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).toBeNull();
    await h.flushMicrotasks();
  });

  it("executing in the existing session queues an implementation prompt there", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p3b",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().executePlan(h.TAB, "existing", {
      destination: { kind: "project-checkout", branch: "feature/selected" },
    });
    const prompt = h.sent.find(
      (s) =>
        s.tabId === h.TAB &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("execute the approved plan"),
    );
    expect(prompt).toBeDefined();
    // followUp queues the prompt until the just-accepted plan turn ends, so it
    // races nothing — the implementer runs after the planner stops.
    expect(prompt!.cmd.streamingBehavior).toBe("followUp");
    expect(String(prompt!.cmd.message)).toMatch(
      /Execution destination: omp-ui has already prepared the project branch "feature\/selected"\..*Do not create, switch, rename, or delete any branch or worktree\.$/s,
    );
    await h.flushMicrotasks();
  });

  it("holds the implementation prompt until the session reports Build after execute (issue #165)", async () => {
    // The proposing session published armed status; the verdict's exit frame
    // is still in flight when the verdict is answered.
    h.useStore.setState((s) => ({
      rpc: {
        ...s.rpc,
        [h.TAB]: {
          ...s.rpc[h.TAB]!,
          plan: {
            enabled: true,
            planFilePath: "local://p.md",
            planAbsPath: "/p.md",
            approved: false,
          },
        },
      },
    }));
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p3c",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().executePlan(h.TAB, "existing");
    // Verdict landed, but no implementation prompt yet — it waits for Build.
    expect(h.sent.find((s) => s.cmd.type === "prompt")).toBeUndefined();
    // The extension's in-process exit publishes its status frame.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "st1",
      method: "setStatus",
      statusKey: PLAN_STATUS_KEY,
      statusText: JSON.stringify({
        enabled: false,
        planFilePath: null,
        planAbsPath: null,
        approved: true,
      }),
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) =>
        s.tabId === h.TAB &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("execute the approved plan"),
    );
    expect(prompt).toBeDefined();
    await h.flushMicrotasks();
  });

  it("forces plan mode off before dispatching when the verdict's exit never publishes (issue #165)", async () => {
    vi.useFakeTimers();
    try {
      h.useStore.setState((s) => ({
        rpc: {
          ...s.rpc,
          [h.TAB]: {
            ...s.rpc[h.TAB]!,
            plan: {
              enabled: true,
              planFilePath: "local://p.md",
              planAbsPath: "/p.md",
              approved: false,
            },
          },
        },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "p3d",
        method: "select",
        title:
          "omp-ui:plan-review:" +
          JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
      });
      h.useStore.getState().executePlan(h.TAB, "existing");
      // No exit frame ever arrives; the bounded wait expires and the mode
      // command is sent directly.
      await vi.advanceTimersByTimeAsync(15_000);
      await h.flushMicrotasks();
      const off = h.sent.find(
        (s) =>
          s.tabId === h.TAB &&
          s.cmd.type === "prompt" &&
          String(s.cmd.message) === "/omp-ui-plan off",
      );
      expect(off).toBeDefined();
      // The forced exit answers with its status frame; implementation follows.
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "st2",
        method: "setStatus",
        statusKey: PLAN_STATUS_KEY,
        statusText: JSON.stringify({
          enabled: false,
          planFilePath: null,
          planAbsPath: null,
          approved: true,
        }),
      });
      await h.flushMicrotasks();
      expect(
        h.sent.find(
          (s) =>
            s.tabId === h.TAB &&
            s.cmd.type === "prompt" &&
            String(s.cmd.message).includes("execute the approved plan"),
        ),
      ).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refining a review answers with the refine verdict and sends no prompt", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p4",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().refinePlan(h.TAB);
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "p4", value: "refine" });
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
  });

  it("refining with notes steers the planner with the requested changes", async () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p4b",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    h.useStore.getState().refinePlan(h.TAB, { text: "drop the API layer" });
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.cmd.streamingBehavior).toBe("steer");
    expect(prompt!.cmd.message).toContain("drop the API layer");
    await h.flushMicrotasks();
  });

  it("executing in a fresh session spawns a new tab seeded with the plan", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p7",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "t",
          planFilePath: "local://p.md",
          planAbsPath: "/lineage/local/p.md",
        }),
    });
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      destination: { kind: "project-checkout", branch: "feature/fresh" },
    });
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "p7", value: "execute" });
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    // Boot the fresh tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) =>
        s.tabId === "fresh-tab" &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("# Plan"),
    );
    expect(prompt).toBeDefined();
    expect(prompt!.cmd.message).toContain("Implement it now");
    expect(String(prompt!.cmd.message)).toMatch(
      /Execution destination: omp-ui has already prepared the project branch "feature\/fresh"\..*Do not create, switch, rename, or delete any branch or worktree\.$/s,
    );
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.some(
          (item) =>
            item.kind === "notice" && item.text.includes("implementation dispatched"),
        ),
    ).toBe(false);

    h.respond("fresh-tab", prompt!.cmd, {});
    await h.flushMicrotasks();

    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledOnce();
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.some(
          (item) =>
            item.kind === "notice" && item.text.includes("implementation dispatched"),
        ),
    ).toBe(true);
    await rearmHandoffSource();
  });

  it("keeps waiting for the fresh tab through a mid-spawn non-live record (#622)", async () => {
    // Regression on the #595 settle predicate: a broadcast landing while the
    // new session is still spawning (the planning session's own turn end is
    // the usual one) shows the registered-but-not-yet-live record as
    // dormant/missing. That is a boot-transition artifact, not a settled
    // process — the seed prompt must still be dispatched once the tab is
    // ready.
    const spawn = h.deferred<{ tabId: string }>();
    h.mockBackend.spawnSession.mockReturnValueOnce(spawn.promise);
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p622",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    const spawning = h.stateWithRecord(null);
    spawning.projects[0]!.sessions.push({
      ...spawning.projects[0]!.sessions[0]!,
      tabId: "fresh-tab",
      sessionId: null,
      live: "missing",
    });
    h.useStore.setState({ state: spawning });
    // The spawn answer lands while that stale snapshot is the newest the
    // store has: the readiness wait must not read it as a settled process.
    spawn.resolve({ tabId: "fresh-tab" });
    await h.flushMicrotasks();
    // The spawn completes: the record turns live and the tab reaches ready.
    const booted = h.stateWithRecord(null);
    booted.projects[0]!.sessions.push({
      ...booted.projects[0]!.sessions[0]!,
      tabId: "fresh-tab",
      sessionId: "fresh-session-1",
      live: "live",
    });
    h.useStore.setState({
      state: booted,
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready" }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) =>
        s.tabId === "fresh-tab" &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("Implement it now"),
    );
    expect(prompt).toBeDefined();
    if (prompt !== undefined) h.respond("fresh-tab", prompt.cmd, {});
    await h.flushMicrotasks();
    await rearmHandoffSource();
  });

  it("a non-live record flutter after a live broadcast never settles the launch wait (#622)", async () => {
    // A latched variant of the settle predicate ("count non-live only once
    // live was first observed") would pass the straight mid-spawn case yet
    // still drop the prompt through a relaunch/kill window. The contract is
    // stricter than any record-reading variant: an unmarked non-live record
    // is never a settled process — the exited map is the only death signal.
    const spawn = h.deferred<{ tabId: string }>();
    h.mockBackend.spawnSession.mockReturnValueOnce(spawn.promise);
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p622b",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
    });
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    spawn.resolve({ tabId: "fresh-tab" });
    await h.flushMicrotasks();
    const recordIn = (live: "live" | "dormant") => {
      const next = h.stateWithRecord(null);
      next.projects[0]!.sessions.push({
        ...next.projects[0]!.sessions[0]!,
        tabId: "fresh-tab",
        sessionId: null,
        live,
      });
      return next;
    };
    // A booting child reads live, then a kill/relaunch window reads dormant
    // with no exit mark, then live again — and only then does the tab boot.
    h.useStore.setState({ state: recordIn("live") });
    h.useStore.setState({ state: recordIn("dormant") });
    // Drain: a predicate that wrongly settles here resolves the wait NOW,
    // while the tab is still un-booted — which is the whole failure shape.
    await h.flushMicrotasks();
    h.useStore.setState({
      state: recordIn("live"),
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready" }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) =>
        s.tabId === "fresh-tab" &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("Implement it now"),
    );
    expect(prompt).toBeDefined();
    if (prompt !== undefined) h.respond("fresh-tab", prompt.cmd, {});
    await h.flushMicrotasks();
    await rearmHandoffSource();
  });

  it("surfaces a fresh implementation whose session never finishes starting (#622)", async () => {
    // The regression's real disguise was silence: the readiness wait expiring
    // with the tab still starting is the one abort with no failure banner and
    // no exit notice, so it must leave a transcript notice on the planning
    // session — any future break of this family then self-reports.
    vi.useFakeTimers();
    try {
      const spawn = h.deferred<{ tabId: string }>();
      h.mockBackend.spawnSession.mockReturnValueOnce(spawn.promise);
      h.useStore.setState({ state: h.stateWithRecord(null) });
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "p622t",
        method: "select",
        title:
          "omp-ui:plan-review:" +
          JSON.stringify({ title: "t", planFilePath: "local://p.md" }),
      });
      await vi.advanceTimersByTimeAsync(0);
      h.useStore.getState().executePlan(h.TAB, "fresh");
      await vi.advanceTimersByTimeAsync(0);
      spawn.resolve({ tabId: "fresh-tab" });
      await vi.advanceTimersByTimeAsync(0);
      // The boot never reports: the 15 s readiness window expires with the
      // tab still starting.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(
        h.sent.some((s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt"),
      ).toBe(false);
      expect(
        h.useStore
          .getState()
          .rpc[h.TAB]!.items.some(
            (item) =>
              item.kind === "notice" &&
              item.text.includes("not dispatched"),
          ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds a fresh session with an html plan's spec, not its stylesheet", async () => {
    const htmlPlan = [
      "<!doctype html>",
      "<html><head><style>",
      "  h1 { color: rebeccapurple; }",
      "</style></head>",
      "<body><h1>Ship the auth rewrite</h1></body>",
      "</html>",
    ].join("\n");
    h.mockBackend.readPlanFile.mockResolvedValueOnce(htmlPlan);
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p7h",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "t",
          planFilePath: "local://p-plan.html",
          planAbsPath: "/lineage/local/p-plan.html",
          // A gated HTML request always carries the validated artifact hash.
          sourceHash: SOURCE_HASH,
        }),
    });
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    // An HTML gate answers only through the acknowledged path, and only while
    // the surface's preparation is ready for this source identity (§6).
    h.useStore.getState().setPlanReadiness(h.TAB, {
      sourceKey: h.useStore.getState().rpc[h.TAB]!.planSourceKey!,
      status: "ready",
      identity: SOURCE_HASH,
    });
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    expect(answerPlanReviewMock).toHaveBeenCalledWith(
      h.TAB,
      "p7h",
      "execute",
      SOURCE_HASH,
    );
    // Boot the fresh tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt",
    );
    expect(prompt).toBeDefined();
    // The implementer needs the spec inline; the presentation layer is pure
    // token cost in a prompt.
    expect(String(prompt!.cmd.message)).toContain("Ship the auth rewrite");
    expect(String(prompt!.cmd.message)).not.toContain("rebeccapurple");
    await h.flushMicrotasks();
  });

  /** An advisor review card as it lands over the live stream. */
  const advisorReviewFrame = (
    note: string,
    severity: string,
    advisor: string,
  ) => ({
    type: "message_end",
    message: {
      role: "custom",
      customType: "advisor",
      content: "<advisory/>",
      details: { notes: [{ note, severity, advisor }] },
    },
  });

  /** Opens a readable Markdown gate; callers await the read before fresh execution. */
  const openReview = (id: string) => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id,
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({ title: "t", planFilePath: "local://p.md", planAbsPath: "/lineage/local/p.md" }),
    });
  };

  const dispatchFreshSeed = async (
    id: string,
    freshPatch: Partial<Parameters<typeof rpcTabState>[0]> = {},
  ): Promise<(typeof h.sent)[number]> => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview(id);
    await h.flushMicrotasks();
    const reviewedText = h.useStore.getState().rpc[h.TAB]!.planText;
    expect(reviewedText).toBe("# Plan\n\nstep one\n");
    expect(h.useStore.getState().rpc[h.TAB]!.planSourceKey).not.toBeNull();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    expect(h.useStore.getState().rpc[h.TAB]!).toMatchObject({
      planReview: null, planText: null, planHtml: null, planSourceKey: null, planReadiness: null,
    });
    await h.flushMicrotasks();
    h.useStore.setState((state) => ({
      rpc: {
        ...state.rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null, ...freshPatch }),
      },
    }));
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt",
    );
    if (prompt === undefined) throw new Error("fresh implementation seed was not sent");
    expect(String(prompt.cmd.message)).toContain(reviewedText!);
    return prompt;
  };

  const rearmHandoffSource = async (): Promise<void> => {
    const prompt = h.useStore.getState().sendPrompt(h.TAB, "test handoff cleanup", "prompt");
    const command = h.sent.at(-1);
    if (command?.tabId === h.TAB && command.cmd.type === "prompt") {
      h.respond(h.TAB, command.cmd, {});
    }
    await prompt;
  };

  it.each(["fresh", "worktree"] as const)("focuses the selected second %s destination instead of the previous worktree", async (context) => {
    const previousId = "previous-worktree";
    const freshId = "second-implementation";
    const snapshot = h.stateWithRecord(null);
    const source = snapshot.projects[0]!.sessions[0]!;
    const previous = {
      ...source,
      tabId: previousId,
      launchedAt: "2026-10-09T10:00:00.000Z",
      worktree: { path: "/wt/previous", branch: "omp-ui/previous", base: "main" },
      planImplementationSource: { sourceTabId: h.TAB, planTitle: "t", planFilePath: "local://p.md" },
    };
    snapshot.projects[0]!.sessions = [previous, source];
    h.useStore.setState((state) => ({
      state: snapshot,
      tabs: [tabInfo({ tabId: h.TAB, projectCwd: "/p" }), tabInfo({ tabId: previousId, projectCwd: "/p" })],
      activeTabId: h.TAB,
      handedOffFor: {},
      observedPlanHandoffs: { [h.TAB]: previousId },
      rpc: { ...state.rpc, [previousId]: rpcTabState({ live: { phase: null, levels: null, turns: [], ended: true, error: null, connectionId: "previous-call" } }) },
    }));
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: freshId });
    openReview(`second-${context}`);
    await h.flushMicrotasks();
    const reviewedText = h.useStore.getState().rpc[h.TAB]!.planText;
    h.useStore.getState().executePlan(h.TAB, context, context === "worktree" ? {
      worktree: { branch: "omp-ui/second", baseRef: "main", baseBranch: null },
      destination: { kind: "worktree", branch: "omp-ui/second" },
    } : undefined);
    await h.flushMicrotasks();
    expect(h.useStore.getState().activeTabId).toBe(freshId);
    h.useStore.setState((state) => ({ rpc: { ...state.rpc, [freshId]: rpcTabState({ status: "ready" }) } }));
    await h.flushMicrotasks();
    const seed = h.sent.find((entry) => entry.tabId === freshId && entry.cmd.type === "prompt")!;
    expect(String(seed.cmd.message)).toContain(reviewedText!);
    h.respond(freshId, seed.cmd, {});
    await h.flushMicrotasks();
    expect(h.useStore.getState().activeTabId).toBe(freshId);
    expect(h.useStore.getState().handedOffFor[h.TAB]).toBe(freshId);
    expect(h.sent.some((entry) => entry.tabId === previousId && entry.cmd.type === "live_connect")).toBe(false);
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, freshId);
    await rearmHandoffSource();
  });

  it("Run as goal on a fresh spawn arms the goal on the new tab after the accepted seed (issue #846)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "goal-fresh" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("handoff-goal-fresh");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", { goal: true });
    await h.flushMicrotasks();
    h.useStore.setState((state) => ({
      rpc: { ...state.rpc, "goal-fresh": rpcTabState({ status: "ready" }) },
    }));
    await h.flushMicrotasks();
    const seed = h.sent.find(
      (entry) => entry.tabId === "goal-fresh" && entry.cmd.type === "prompt",
    )!;
    expect(seed).toBeDefined();
    // The create frame waits for the seed ack.
    expect(h.sent.some((e) => e.tabId === "goal-fresh" && e.cmd.type === "goal")).toBe(false);
    h.respond("goal-fresh", seed.cmd, {});
    await h.flushMicrotasks();
    const goal = h.sent.find((e) => e.tabId === "goal-fresh" && e.cmd.type === "goal");
    expect(goal!.cmd).toMatchObject({
      type: "goal",
      op: "create",
      objective: 'Execute the approved plan: "t" (plan file: local://p.md). Complete every item.',
    });
    h.respond("goal-fresh", goal!.cmd, {});
    await h.flushMicrotasks();
    await rearmHandoffSource();
  });

  it("does not hibernate after a fresh spawn failure or readiness timeout (issue #283)", async () => {
    h.mockBackend.spawnSession.mockRejectedValueOnce(new Error("spawn failed"));
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("handoff-spawn-failure");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "never-ready" });
      openReview("handoff-ready-timeout");
      await h.flushMicrotasks();
      h.useStore.getState().executePlan(h.TAB, "fresh");
      await h.flushMicrotasks();
      await vi.advanceTimersByTimeAsync(15_000);
      await h.flushMicrotasks();
      expect(
        h.sent.some((entry) => entry.tabId === "never-ready" && entry.cmd.type === "prompt"),
      ).toBe(false);
      expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("executing in a worktree session spawns in a dedicated checkout (issue #313)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "wt-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p-wt",
      method: "select",
      title:
        "omp-ui:plan-review:" +
        JSON.stringify({
          title: "t",
          planFilePath: "local://p.md",
          planAbsPath: "/lineage/local/p.md",
        }),
    });
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      worktree: { branch: "omp-ui/cafebabe", baseRef: "main", baseBranch: null },
      destination: { kind: "worktree", branch: "omp-ui/cafebabe" },
    });
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "p-wt", value: "execute" });
    await h.flushMicrotasks();
    // The worktree spec rides the same spawn as the plan provenance.
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/cafebabe", baseRef: "main", baseBranch: null } },
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    // Boot the worktree tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState((state) => ({
      rpc: {
        ...state.rpc,
        "wt-tab": rpcTabState({ status: "ready", planText: null }),
      },
    }));
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === "wt-tab" && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message)).toContain("# Plan\n\nstep one\n");
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();

    h.respond("wt-tab", prompt!.cmd, {});
    await h.flushMicrotasks();
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "wt-tab");
    // The handoff notice names the worktree dispatch, not the plain fresh one.
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.some(
          (item) =>
            item.kind === "notice" &&
            item.text.includes("implementation dispatched to a fresh worktree session"),
        ),
    ).toBe(true);
    await rearmHandoffSource();
  });

  it("a refused worktree add alerts, sends no prompt, and hibernates nothing (issue #313)", async () => {
    h.mockBackend.spawnSession.mockRejectedValueOnce(
      new Error("fatal: a branch named 'omp-ui/cafebabe' already exists"),
    );
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("p-wt-refused");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      worktree: { branch: "omp-ui/cafebabe", baseRef: "main", baseBranch: null },
    });
    await h.flushMicrotasks();
    // The verdict answers the gate before the add is refused, so the plan is
    // already settled "executed"; the failure then rides the spawn-failure
    // contract: an error notice, no seed prompt, no hibernate.
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "p-wt-refused", value: "execute" });
    expect(h.errorMessages()).toEqual(["fatal: a branch named 'omp-ui/cafebabe' already exists"]);
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
  });

  const REUSE_WT = { path: "/wt/reuse", branch: "omp-ui/deadbeef", base: "main" };

  it("a fresh dispatch from a worktree planning session reuses the planning checkout (issue #316)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null, "live", REUSE_WT) });
    openReview("handoff-reuse-fresh");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      destination: { kind: "worktree", branch: "omp-ui/deadbeef" },
    });
    await h.flushMicrotasks();
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "handoff-reuse-fresh", value: "execute" });
    // The spawn reuses the planning checkout — no mint spec alongside.
    expect(h.mockBackend.spawnSession.mock.calls.at(-1)![0]).toEqual({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: { reuse: REUSE_WT },
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    // Boot the fresh tab to ready and let the seed prompt land.
    h.useStore.setState((state) => ({
      rpc: {
        ...state.rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    }));
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message)).toContain("# Plan\n\nstep one\n");
    h.respond("fresh-tab", prompt!.cmd, {});
    await h.flushMicrotasks();
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    // The handoff notice names the in-worktree dispatch.
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.some(
          (item) =>
            item.kind === "notice" &&
            item.text.includes("implementation dispatched to a fresh session in this worktree"),
        ),
    ).toBe(true);
    await rearmHandoffSource();
  });

  it("a worktree dispatch keeping the planning branch reuses the checkout (issue #316)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "wt-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null, "live", REUSE_WT) });
    openReview("handoff-reuse-worktree");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      worktree: { branch: "omp-ui/deadbeef", baseRef: "main", baseBranch: null },
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession.mock.calls.at(-1)![0]).toEqual({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: { reuse: REUSE_WT },
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
  });

  it("a worktree dispatch renaming the branch still mints (issue #316)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "wt-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null, "live", REUSE_WT) });
    openReview("handoff-rename-mint");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "worktree", {
      worktree: { branch: "omp-ui/renamed", baseRef: "main", baseBranch: null },
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession.mock.calls.at(-1)![0]).toEqual({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: { mint: { branch: "omp-ui/renamed", baseRef: "main", baseBranch: null } },
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
  });

  it("a vanished reused checkout alerts, seeds nothing, and hibernates nothing (issue #316)", async () => {
    h.mockBackend.spawnSession.mockRejectedValueOnce(
      new Error(
        "the planning session's worktree checkout is gone — delete the planning session from the sidebar",
      ),
    );
    h.useStore.setState({ state: h.stateWithRecord(null, "live", REUSE_WT) });
    openReview("handoff-reuse-gone");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    // The verdict answers the gate before the spawn is refused, so the plan
    // is already settled "executed"; the failure then rides the spawn-failure
    // contract: an error notice, no seed prompt, no hibernate.
    const response = h.sent.find((s) => s.cmd.type === "extension_ui_response");
    expect(response?.cmd).toMatchObject({ id: "handoff-reuse-gone", value: "execute" });
    expect(h.errorMessages()).toEqual([
      "the planning session's worktree checkout is gone — delete the planning session from the sidebar",
    ]);
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
  });

  it.each([
    ["set_model", { model: { id: "new", name: "New", provider: "provider" } }],
    ["set_thinking_level", { thinkingLevel: "high" }],
  ])("does not seed or hibernate after %s setup fails (issue #283)", async (command, options) => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview(`handoff-${command}`);
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", options);
    await h.flushMicrotasks();
    h.useStore.setState((state) => ({
      rpc: {
        ...state.rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    }));
    await h.flushMicrotasks();
    const setupCommand = h.sent.find(
      (entry) => entry.tabId === "fresh-tab" && entry.cmd.type === command,
    );
    expect(setupCommand).toBeDefined();
    h.respond("fresh-tab", setupCommand!.cmd, "setup failed", false);
    await h.flushMicrotasks();

    expect(
      h.sent.some((entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt"),
    ).toBe(false);
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
  });

  it("does not hibernate or claim dispatch when the seed command fails (issue #283)", async () => {
    const prompt = await dispatchFreshSeed("handoff-seed-failure");
    h.respond("fresh-tab", prompt.cmd, "seed rejected", false);
    await h.flushMicrotasks();

    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
    expect(
      h.useStore
        .getState()
        .rpc[h.TAB]!.items.some(
          (item) =>
            item.kind === "notice" && item.text.includes("implementation dispatched"),
        ),
    ).toBe(false);
  });

  it("suppresses a second advisor reply while source hibernation is unresolved (issue #283)", async () => {
    vi.useFakeTimers();
    const hibernation = h.deferred<boolean>();
    h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => hibernation.promise);
    try {
      h.useStore.setState({
        state: h.stateWithRecord(null),
        rpc: {
          [h.TAB]: rpcTabState({
            advisorStats: {
              available: true,
              configured: true,
              active: true,
              model: "advisor",
              subscription: false,
              contextWindow: 200_000,
              contextTokens: 0,
              cost: 0,
              totalTokens: 0, advisors: [], configWarnings: [],
            },
          }),
        },
      });
      h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
      openReview("handoff-advisor-race");
      await h.flushMicrotasks();
      h.useStore.getState().executePlan(h.TAB, "fresh");
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("first finding", "concern", "advisor"));
      await h.flushMicrotasks();
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          "fresh-tab": rpcTabState({ status: "ready", planText: null }),
        },
      }));
      await h.flushMicrotasks();
      const seed = h.sent.find(
        (entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt",
      );
      expect(seed).toBeDefined();
      h.respond("fresh-tab", seed!.cmd, {});
      await h.flushMicrotasks();
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");

      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("late finding", "concern", "advisor"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS * 2);
      await h.flushMicrotasks();
      expect(h.sent.some((entry) => entry.tabId === h.TAB && entry.cmd.type === "prompt")).toBe(
        false,
      );
    } finally {
      hibernation.resolve(false);
      await rearmHandoffSource();
      vi.useRealTimers();
    }
  });

  it("suppresses stall auto-continue after a successful fresh seed (issue #283)", async () => {
    vi.useFakeTimers();
    const hibernation = h.deferred<boolean>();
    h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => hibernation.promise);
    try {
      const seed = await dispatchFreshSeed("handoff-stall");
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "partial" }],
          stopReason: "error",
          errorMessage: "OpenAI responses stream stalled while waiting for the next event",
          errorId: 397312,
        },
      });
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
      await h.flushMicrotasks();

      expect(
        h.sent.some(
          (entry) => entry.tabId === h.TAB && entry.cmd.message === STALL_CONTINUE_LEAD,
        ),
      ).toBe(false);
    } finally {
      hibernation.resolve(false);
      await rearmHandoffSource();
      vi.useRealTimers();
    }
  });

  it.each([
    ["false result", async () => false],
    ["rejection", async () => Promise.reject(new Error("transport failed"))],
  ])("keeps source automation suppressed after backend %s (issue #283)", async (_case, result) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.mockBackend.hibernatePlanSource.mockImplementationOnce(result);
    try {
      const seed = await dispatchFreshSeed(`handoff-${_case}`);
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("late", "concern", "advisor"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS * 2);
      await h.flushMicrotasks();

      expect(
        h.sent.filter((entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt"),
      ).toHaveLength(1);
      expect(h.sent.some((entry) => entry.tabId === h.TAB && entry.cmd.type === "prompt")).toBe(
        false,
      );
      // Issue #840: an unconfirmed reap warns the implementation exactly
      // once — no retry, no second seed, no voice carry-over.
      expect(
        h.useStore
          .getState()
          .rpc["fresh-tab"]!.items.filter(
            (item) => item.kind === "notice" && item.level === "warn",
          ),
      ).toHaveLength(1);
      expect(h.mockBackend.settleSession).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      await rearmHandoffSource();
      vi.useRealTimers();
    }
  });

  it("a manual source prompt re-enables advisor replies after handoff (issue #283)", async () => {
    vi.useFakeTimers();
    h.mockBackend.hibernatePlanSource.mockResolvedValueOnce(false);
    try {
      const seed = await dispatchFreshSeed("handoff-manual-resume");
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      const manual = h.useStore.getState().sendPrompt(h.TAB, "new human direction", "prompt");
      const manualCommand = h.sent.find(
        (entry) => entry.tabId === h.TAB && entry.cmd.message === "new human direction",
      );
      h.respond(h.TAB, manualCommand!.cmd, {});
      await expect(manual).resolves.toBe(true);
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("review human work", "concern", "advisor"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
      await h.flushMicrotasks();

      expect(
        h.sent.some(
          (entry) =>
            entry.tabId === h.TAB &&
            entry.cmd.type === "prompt" &&
            String(entry.cmd.message).includes("review human work"),
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("booting the source re-enables advisor replies after handoff (issue #283)", async () => {
    vi.useFakeTimers();
    h.mockBackend.hibernatePlanSource.mockResolvedValueOnce(false);
    try {
      const seed = await dispatchFreshSeed("handoff-boot-resume");
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      h.sent.length = 0;
      await h.driveBoot(h.TAB);
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("review resumed work", "concern", "advisor"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
      await h.flushMicrotasks();

      expect(
        h.sent.some(
          (entry) =>
            entry.tabId === h.TAB &&
            entry.cmd.type === "prompt" &&
            String(entry.cmd.message).includes("review resumed work"),
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // Issue #844: the non-voice reap waits for the source's verdict turn to
  // end (or the bounded grace), so the planner gets a close-out window.
  it("defers the reap until the source's verdict turn ends (issue #844)", async () => {
    const seed = await dispatchFreshSeed("handoff-deferred");
    h.useStore.setState((state) => ({
      rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
    }));
    h.respond("fresh-tab", seed.cmd, {});
    await h.flushMicrotasks();
    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
  });

  it("caps the close-out window and reaps a run-away source anyway (issue #844)", async () => {
    vi.useFakeTimers();
    try {
      const seed = await dispatchFreshSeed("handoff-grace-cap");
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(HANDOFF_SOURCE_GRACE_MS + 1);
      await h.flushMicrotasks();
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    } finally {
      await rearmHandoffSource();
      vi.useRealTimers();
    }
  });

  it("a human prompt during the close-out window cancels the deferred reap (issue #844)", async () => {
    vi.useFakeTimers();
    try {
      const seed = await dispatchFreshSeed("handoff-rearm-window");
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();

      await rearmHandoffSource();
      await vi.advanceTimersByTimeAsync(HANDOFF_SOURCE_GRACE_MS + 1);
      await h.flushMicrotasks();
      expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
      expect(
        h.useStore
          .getState()
          .rpc["fresh-tab"]!.items.some(
            (item) => item.kind === "notice" && item.level === "warn",
          ),
      ).toBe(false);

      // The source is handed back: its advisor replies flow again.
      h.useStore.setState((state) => ({
        rpc: { ...state.rpc, [h.TAB]: { ...state.rpc[h.TAB]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("review re-armed work", "concern", "advisor"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
      await h.flushMicrotasks();
      expect(
        h.sent.some(
          (entry) =>
            entry.tabId === h.TAB &&
            entry.cmd.type === "prompt" &&
            String(entry.cmd.message).includes("review re-armed work"),
        ),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never requests source hibernation for existing or compacted execution (issue #283)", async () => {
    openReview("handoff-existing");
    h.useStore.getState().executePlan(h.TAB, "existing");
    openReview("handoff-compacted");
    h.useStore.getState().executePlan(h.TAB, "compacted");
    await h.flushMicrotasks();

    expect(h.mockBackend.hibernatePlanSource).not.toHaveBeenCalled();
  });

  describe("live-voice carry-over on a fresh handoff (issues #808, #840)", () => {
    const withVersion = (ompVersion: string | null): CapabilitySnapshot =>
      ({ ompVersion }) as unknown as CapabilitySnapshot;
    const liveSnap = (phase: LivePhase | null, ended = false): LiveSnapshot => ({
      phase,
      levels: null,
      turns: [],
      ended,
      error: null,
      connectionId: null,
    });

    /** Performs the source-side half of a confirmed reap: main's
     *  `onSessionHibernated` reaches the renderer before `hibernatePlanSource`
     *  resolves true, so tests that report success discard the runtime for
     *  real through the same teardown the hibernated event drives. */
    const teardownSource = (): void => {
      (h.useStore.getState() as UiStore & LifecycleSlice).teardownProcess(h.TAB, 0, true);
    };

    /** Dispatches a fresh execute with `live` seeded on the planning tab. */
    const dispatchWithLive = async (
      id: string,
      live: LiveSnapshot | null,
      freshPatch: Partial<Parameters<typeof rpcTabState>[0]> = {},
    ): Promise<void> => {
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          [h.TAB]: rpcTabState({
            capabilities: withVersion("18.14.0"),
            live,
          }),
        },
      }));
      await dispatchFreshSeed(id, {
        capabilities: withVersion("18.14.0"),
        ...freshPatch,
      });
      const sourceRuntime = peekTabRuntime(h.TAB)!;
      sourceRuntime.liveVoiceOwner = live !== null;
      sourceRuntime.liveArmed = live !== null && !live.ended && live.phase !== "error";
    };

    /** Acknowledges the pending implementation seed. */
    const ackSeed = async (): Promise<void> => {
      const seed = h.sent.find(
        (entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt",
      )!;
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
    };

    /** Answers every command dispatched after the call, in waves. */
    const settleSends = async (): Promise<void> => {
      let cursor = h.sent.length;
      for (let wave = 0; wave < 3; wave++) {
        await h.flushMicrotasks();
        for (const { tabId, cmd } of h.sent.slice(cursor)) {
          h.respond(tabId, cmd, {});
        }
        cursor = h.sent.length;
      }
      await h.flushMicrotasks();
    };

    const liveVerbs = () =>
      h.sent
        .filter((s) => s.cmd.type === "live_stop" || s.cmd.type === "live_connect")
        .map((s) => ({ tabId: s.tabId, type: s.cmd.type }));

    const warnNotices = () =>
      h.useStore
        .getState()
        .rpc["fresh-tab"]!.items.filter(
          (item) => item.kind === "notice" && item.level === "warn",
        );

    it.each(["listening", null] as const)("carries the owned capture across the reaped source (%s)", async (phase) => {
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(async () => {
        await Promise.resolve();
        teardownSource();
        return true;
      });
      await dispatchWithLive("carry-active", liveSnap(phase));
      await ackSeed();
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
      // Issue #840: the seed ACK triggers exactly one reap request, and a
      // confirmed exit is the terminal boundary — the source runtime is
      // gone by the time the destination's voice starts.
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledTimes(1);
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
      expect(peekTabRuntime(h.TAB)).toBeUndefined();
      expect(warnNotices()).toHaveLength(0);
      const start = h.sent.find(
        (entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "live_connect",
      )!;
      h.respond("fresh-tab", start.cmd, {});
      await h.flushMicrotasks();
      // #811: the voice follows the handoff — the source's armed intent
      // clears, so the parked tab never resumes on a later visit, and the
      // destination owns the call (AC 8).
      expect(h.useStore.getState().liveVoice[h.TAB]).toBeUndefined();
      expect(h.useStore.getState().liveVoice["fresh-tab"]).toEqual({
        armed: true,
        parked: false,
        pending: false,
        talking: false,
      });
    });
    it("requests the reap at the seed ACK, before capabilities resolve or the stop is acknowledged (issue #840)", async () => {
      const reap = h.deferred<boolean>();
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => reap.promise);
      await dispatchWithLive("carry-deferred-reap", liveSnap("listening"), {
        capabilities: null,
      });
      await ackSeed();
      // The ACK alone already sent the reap and released the microphone;
      // neither the unresolved destination capabilities nor the unacknowledged
      // live_stop gate the request.
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
      reap.resolve(true);
      teardownSource();
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          "fresh-tab": { ...state.rpc["fresh-tab"]!, capabilities: withVersion("18.14.0") },
        },
      }));
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
    });

    it("does not join an in-flight source park before the destination start (issue #840)", async () => {
      await dispatchWithLive("carry-pending-park", liveSnap("listening"));
      const parking = h.useStore.getState().switchLiveVoice(h.TAB, { mode: "park" });
      await h.flushMicrotasks();
      await ackSeed();
      // The reap moots every source-side acknowledgment: the destination
      // starts while the park's live_stop is still unacknowledged, and the
      // fire-and-forget stop never double-dispatches the park's stop.
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
      const stop = h.sent.find((entry) => entry.tabId === h.TAB && entry.cmd.type === "live_stop");
      h.respond(h.TAB, stop!.cmd, {});
      await parking;
      await h.flushMicrotasks();
      expect(
        h.sent.filter((entry) => entry.tabId === h.TAB && entry.cmd.type === "live_stop"),
      ).toHaveLength(1);
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
    });

    it("warns once, keeps the source live and suppressed, and carries no voice when the reap fails (issue #840)", async () => {
      h.mockBackend.hibernatePlanSource.mockResolvedValueOnce(false);
      await dispatchWithLive("carry-reap-false", liveSnap("listening"));
      await ackSeed();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
      expect(liveVerbs().filter((entry) => entry.type === "live_connect")).toHaveLength(0);
      expect(warnNotices()).toHaveLength(1);
      // No retry, no re-seed: one reap request and one seed, and the source
      // process is left running (its runtime untouched by any teardown).
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledTimes(1);
      expect(
        h.sent.filter((entry) => entry.tabId === "fresh-tab" && entry.cmd.type === "prompt"),
      ).toHaveLength(1);
      expect(peekTabRuntime(h.TAB)).toBeDefined();
    });

    it("cancels the carry-over when the source re-arms during the capability wait (issue #840)", async () => {
      // A source that takes voice back while the destination's capabilities
      // are still landing owns a live call again — the carry-over must not
      // steal it.
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(async () => {
        await Promise.resolve();
        peekTabRuntime(h.TAB)!.liveArmed = true;
        return true;
      });
      await dispatchWithLive("carry-rearm-source", liveSnap("listening"), {
        capabilities: null,
      });
      await ackSeed();
      await h.flushMicrotasks();
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          "fresh-tab": { ...state.rpc["fresh-tab"]!, capabilities: withVersion("18.14.0") },
        },
      }));
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
    });

    it("cancels the carry-over when a replacement source runtime boots during the reap (issue #840)", async () => {
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(async () => {
        await Promise.resolve();
        teardownSource();
        // A frame for the exited tab re-creates its runtime slot — the same
        // fresh identity bootRpcTab would install — proving the source that
        // comes back is not the runtime the ACK snapshotted.
        h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
        return true;
      });
      await dispatchWithLive("carry-source-reboot", liveSnap("listening"));
      await ackSeed();
      await h.flushMicrotasks();
      expect(peekTabRuntime(h.TAB)).toBeDefined();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
    });

    it("cancels the carry-over when the destination runtime is discarded during the reap (issue #840)", async () => {
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(async () => {
        await Promise.resolve();
        teardownSource();
        resetTabRuntimesForTests();
        return true;
      });
      await dispatchWithLive("carry-dest-discarded", liveSnap("listening"));
      await ackSeed();
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
    });

    it("does not start in the background when focus leaves while the reap is pending", async () => {
      const reap = h.deferred<boolean>();
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => reap.promise);
      await dispatchWithLive("carry-focus-during-reap", liveSnap("listening"));
      await ackSeed();
      h.useStore.setState({ activeTabId: "previous-implementation" });
      reap.resolve(true);
      teardownSource();
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
      expect(h.useStore.getState().activeTabId).toBe("previous-implementation");
    });

    it("carries voice when focus returns before the exit confirms", async () => {
      const reap = h.deferred<boolean>();
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => reap.promise);
      await dispatchWithLive("carry-focus-return", liveSnap("listening"));
      await ackSeed();
      h.useStore.setState({ activeTabId: "previous-implementation" });
      h.useStore.setState({ activeTabId: "fresh-tab" });
      reap.resolve(true);
      teardownSource();
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
    });

    it("lets an explicit destination start win over the carry-over (issue #840)", async () => {
      const reap = h.deferred<boolean>();
      h.mockBackend.hibernatePlanSource.mockImplementationOnce(() => reap.promise);
      await dispatchWithLive("carry-explicit-start", liveSnap("listening"));
      await ackSeed();
      // The user presses Play before the exit confirms; the carry-over then
      // finds the destination's call already in flight and stands down.
      void h.useStore.getState().startLiveVoice("fresh-tab");
      await h.flushMicrotasks();
      reap.resolve(true);
      teardownSource();
      await h.flushMicrotasks();
      expect(liveVerbs()).toEqual([
        { tabId: h.TAB, type: "live_stop" },
        { tabId: "fresh-tab", type: "live_connect" },
      ]);
    });

    it("does not stop or carry a source call owned by another renderer", async () => {
      await dispatchWithLive("carry-nonowner", liveSnap("listening"));
      peekTabRuntime(h.TAB)!.liveVoiceOwner = false;
      await ackSeed();
      await settleSends();
      expect(liveVerbs()).toEqual([]);
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    });

    it("carries nothing when the planning session has no live snapshot", async () => {
      await dispatchWithLive("carry-silent", null);
      await ackSeed();
      await settleSends();

      expect(liveVerbs()).toEqual([]);
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    });

    it("carries nothing when the user stopped the session mid-spawn", async () => {
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          [h.TAB]: rpcTabState({
            capabilities: withVersion("18.14.0"),
            live: liveSnap("listening"),
          }),
        },
      }));
      h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
      h.useStore.setState({ state: h.stateWithRecord(null) });
      openReview("carry-stopped");
      await h.flushMicrotasks();
      h.useStore.getState().executePlan(h.TAB, "fresh");
      await h.flushMicrotasks();
      // The user ends the live session while the fresh tab is still booting.
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end", error: null });
      h.useStore.setState((state) => ({
        rpc: {
          ...state.rpc,
          "fresh-tab": rpcTabState({
            status: "ready",
            planText: null,
            capabilities: withVersion("18.14.0"),
          }),
        },
      }));
      await h.flushMicrotasks();
      await ackSeed();
      await settleSends();

      expect(liveVerbs()).toEqual([]);
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    });

    it("carries nothing on an error-phase snapshot", async () => {
      await dispatchWithLive("carry-error", liveSnap("error"));
      await ackSeed();
      await settleSends();

      expect(liveVerbs()).toEqual([]);
      expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
    });

    it("still releases the source microphone when the fresh omp is below the gate", async () => {
      vi.useFakeTimers();
      try {
        await dispatchWithLive("carry-old-omp", liveSnap("listening"), {
          capabilities: withVersion("18.4.0"),
        });
        await ackSeed();
        // #840: the source is reaped regardless of destination support, so
        // its microphone is released even though no start can follow — only
        // the 5 s deadline closes the capability wait.
        await vi.advanceTimersByTimeAsync(5_000);
        await h.flushMicrotasks();

        expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
        expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
      } finally {
        vi.useRealTimers();
      }
    });

    it("releases the source when destination capabilities never resolve", async () => {
      vi.useFakeTimers();
      try {
        await dispatchWithLive("carry-no-version", liveSnap("listening"), {
          capabilities: null,
        });
        await ackSeed();
        // The 5 s gate deadline is the only thing keeping the carry-over open.
        await vi.advanceTimersByTimeAsync(5_000);
        await h.flushMicrotasks();

        expect(liveVerbs()).toEqual([{ tabId: h.TAB, type: "live_stop" }]);
        expect(h.mockBackend.hibernatePlanSource).toHaveBeenCalledWith(h.TAB, "fresh-tab");
      } finally {
        vi.useRealTimers();
      }
    });
    it("the carried destination call starts with its microphone closed and stays open through the seed turn", async () => {
      await dispatchWithLive("carry-hold-to-talk", liveSnap("listening"));
      const seed = h.sent.find(
        (s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt",
      )!;
      h.respond("fresh-tab", seed.cmd, {});
      await h.flushMicrotasks();
      const sourceStop = h.sent.find(
        (s) => s.tabId === h.TAB && s.cmd.type === "live_stop",
      )!;
      h.respond(h.TAB, sourceStop.cmd, {});
      await h.flushMicrotasks();
      const destFrames = h.sent.filter((s) => s.tabId === "fresh-tab");
      const startIndex = destFrames.findIndex((s) => s.cmd.type === "live_connect");
      expect(startIndex).toBeGreaterThanOrEqual(0);
      // Hold-to-talk (ADR-0070): the pre-mute follows the start on the wire.
      const preMute = destFrames[startIndex + 1];
      expect(preMute?.cmd).toMatchObject({ type: "live_mute", muted: true });
      h.respond("fresh-tab", destFrames[startIndex]!.cmd, {});
      h.respond("fresh-tab", preMute!.cmd, {});
      await h.flushMicrotasks();
      h.useStore.setState({ activeTabId: "fresh-tab" });
      const sentBeforeTurn = h.sent.length;
      // The typed seed turn finishes with no delegation frame: the call is
      // still open, so omp speaks the answer itself — nothing parks or wakes.
      h.useStore.getState().handleRpcFrame("fresh-tab", {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Migrated the schema" }] },
      });
      h.useStore.getState().handleRpcFrame("fresh-tab", { type: "agent_end" });
      await h.flushMicrotasks();
      expect(
        h.sent
          .slice(sentBeforeTurn)
          .filter(
            (s) =>
              s.tabId === "fresh-tab" &&
              (s.cmd.type === "live_stop" || s.cmd.type === "live_connect"),
          ),
      ).toEqual([]);
      expect(peekTabRuntime("fresh-tab")?.livePendingFeedback).toEqual([]);
    });
  });

  it("holds execute for the drafting turn's advisor review, then folds its concerns", async () => {
    // Fake timers for the whole test: the same review that feeds the fold also
    // arms the idle auto-reply, and only a fake clock can advance past its
    // settle window to prove the fold's dispatch stays the only prompt.
    vi.useFakeTimers();
    try {
      // Configured advisor = a review of the plan turn is on its way after the verdict.
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            advisorStats: {
              available: true,
              configured: true,
              active: true,
              model: "m",
              subscription: false,
              contextWindow: 200000,
              contextTokens: 0,
              cost: 0,
              totalTokens: 0, advisors: [], configWarnings: [],
            },
          }),
        },
      });
      openReview("c1");
      h.useStore.getState().executePlan(h.TAB, "existing");
      // The verdict lands immediately — omp's agent is blocked on it.
      const verdict = h.sent.find((s) => s.cmd.type === "extension_ui_response");
      expect(verdict!.cmd).toMatchObject({ id: "c1", value: "execute" });
      // …but the implementation waits for the review: the turn that produced the
      // plan is still ending, so its review cannot have landed yet.
      expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
      // The advisor reviews the now-finished plan turn.
      h.useStore
        .getState()
        .handleRpcFrame(
          h.TAB,
          advisorReviewFrame("Hardcoded key", "blocker", "security"),
        );
      await h.flushMicrotasks();
      const prompt = h.sent.find(
        (s) =>
          s.tabId === h.TAB &&
          s.cmd.type === "prompt" &&
          String(s.cmd.message).includes("execute the approved plan"),
      );
      expect(prompt).toBeDefined();
      expect(String(prompt!.cmd.message)).toContain("advisor flagged");
      expect(String(prompt!.cmd.message)).toContain("Hardcoded key");
      expect(String(prompt!.cmd.message)).toContain("[blocker]");
      const tab = h.useStore.getState().rpc[h.TAB]!;
      expect(tab.items.at(-1)).toMatchObject({
        kind: "notice",
        text: expect.stringContaining("1 concern"),
      });
      // The fold already answered this review; the auto-reply must not send a second.
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS * 2);
      await h.flushMicrotasks();
      expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a review that lands on an idle session with a follow-up prompt", async () => {
    // The armed settle timer must be the fake one, so install before the frame.
    vi.useFakeTimers();
    try {
      // The production frame sequence, and it is load-bearing: an advisory can
      // only follow a turn, so `agent_end` always precedes it. The watcher feed
      // runs *before* that frame's status patch (store.ts), so the tab still
      // reads `running` there — which is exactly what baselines the cursor onto
      // the `agent finished` marker and leaves the next frame's advisory above
      // it. Feeding the advisory first would instead seed the baseline past it,
      // as a resumed tab's history correctly is.
      h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "running" }) } });
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      expect(h.useStore.getState().rpc[h.TAB]!.status).toBe("ready");
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("Do it now", "concern", "ops"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    const replies = h.sent.filter((s) => s.cmd.type === "prompt");
    expect(replies).toHaveLength(1);
    // followUp keeps the reply on the same session without restarting its turn.
    expect(replies[0]!.cmd).toMatchObject({ streamingBehavior: "followUp" });
    expect(String(replies[0]!.cmd.message)).toContain("Do it now");
    expect(String(replies[0]!.cmd.message)).toContain("[concern]");
    // The transcript says why a prompt nobody typed appeared.
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    const announcement = items.find(
      (i) => i.kind === "notice" && /answering it \(1 finding\)/.test(i.text),
    );
    expect(announcement).toBeDefined();
  });

  it("sends nothing when the session has advisor auto-reply switched off", async () => {
    vi.useFakeTimers();
    try {
      // Same production sequence as the case above, so the only thing
      // suppressing the reply here is the opt-out.
      h.useStore.setState({
        rpc: { [h.TAB]: rpcTabState({ status: "running", advisorReply: false }) },
      });
      h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
      h.useStore
        .getState()
        .handleRpcFrame(h.TAB, advisorReviewFrame("Do it now", "concern", "ops"));
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    expect(h.sent.some((s) => s.cmd.type === "prompt")).toBe(false);
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("answering it")),
    ).toBe(false);
  });

  it("executes immediately, and reads no transcript, when the fold is off", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          items: [
            {
              kind: "advisory",
              id: "advisory-stale",
              notes: [
                {
                  note: "old unrelated nit",
                  severity: "nit",
                  advisor: "style",
                },
              ],
            },
          ],
          advisorStats: {
            available: true,
            configured: true,
            active: true,
            model: "m",
            subscription: false,
            contextWindow: 200000,
            contextTokens: 0,
            cost: 0,
            totalTokens: 0, advisors: [], configWarnings: [],
          },
        }),
      },
    });
    openReview("c2");
    h.useStore.getState().executePlan(h.TAB, "existing", { addressAdvisor: false });
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    // Stale pre-verdict advisories are never folded onto a fresh verdict.
    expect(String(prompt!.cmd.message)).not.toContain("old unrelated nit");
  });

  it("skips the wait entirely when the session has no configured advisor", () => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ advisorStats: null }) } });
    openReview("c3");
    h.useStore.getState().executePlan(h.TAB, "existing");
    expect(h.sent.find((s) => s.cmd.type === "prompt")).toBeDefined();
  });

  it("refine stays immediate: user notes steer at once, never waiting on a review", () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          advisorStats: {
            available: true,
            configured: true,
            active: true,
            model: "m",
            subscription: false,
            contextWindow: 200000,
            contextTokens: 0,
            cost: 0,
            totalTokens: 0, advisors: [], configWarnings: [],
          },
        }),
      },
    });
    openReview("c4");
    h.useStore.getState().refinePlan(h.TAB, { text: "drop the API layer" });
    expect(
      h.sent.find((s) => s.cmd.type === "extension_ui_response")!.cmd,
    ).toMatchObject({
      id: "c4",
      value: "refine",
    });
    // The planner revises in this same turn (the extension tells it to), so
    // there is no review to wait for — the user's notes steer immediately.
    const steer = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(steer!.cmd.streamingBehavior).toBe("steer");
    expect(String(steer!.cmd.message)).toContain("drop the API layer");
  });

  it("times out the execute concern wait and implements without concerns", async () => {
    vi.useFakeTimers();
    try {
      h.useStore.setState({
        rpc: {
          [h.TAB]: rpcTabState({
            advisorStats: {
              available: true,
              configured: true,
              active: true,
              model: "m",
              subscription: false,
              contextWindow: 200000,
              contextTokens: 0,
              cost: 0,
              totalTokens: 0, advisors: [], configWarnings: [],
            },
          }),
        },
      });
      openReview("c5");
      h.useStore.getState().executePlan(h.TAB, "existing");
      // The review never lands; the bounded deadline settles the wait.
      await vi.advanceTimersByTimeAsync(15_000);
      await h.flushMicrotasks();
      const prompt = h.sent.find(
        (s) =>
          s.tabId === h.TAB &&
          s.cmd.type === "prompt" &&
          String(s.cmd.message).includes("execute the approved plan"),
      );
      expect(prompt).toBeDefined();
      expect(String(prompt!.cmd.message)).not.toContain("advisor flagged");
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds a fresh implementation session with the folded concerns", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          advisorStats: {
            available: true,
            configured: true,
            active: true,
            model: "m",
            subscription: false,
            contextWindow: 200000,
            contextTokens: 0,
            cost: 0,
            totalTokens: 0, advisors: [], configWarnings: [],
          },
        }),
      },
    });
    openReview("c6");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    expect(h.useStore.getState().rpc[h.TAB]!.planReview).toBeNull();
    h.useStore
      .getState()
      .handleRpcFrame(
        h.TAB,
        advisorReviewFrame("pin the toolchain", "concern", "ops"),
      );
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    // Boot the fresh tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) =>
        s.tabId === "fresh-tab" &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("Implement it now"),
    );
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message)).toContain("pin the toolchain");
    await h.flushMicrotasks();
  });

  it("fresh implementation spawns with the app default advisor when none is staged (issue #174)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({
      tabId: "fresh-default-on",
    });
    h.useStore.setState({
      state: { ...h.stateWithRecord(null), defaultAdvisor: true },
      advisorDefaults: { "/p": { enabled: false, model: null } },
    });
    openReview("d1");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-default-on": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
  });

  it("fresh implementation defaults the advisor off against omp config when none is staged (issue #174)", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({
      tabId: "fresh-default-off",
    });
    h.useStore.setState({
      state: h.stateWithRecord(null),
      advisorDefaults: { "/p": { enabled: true, model: null } },
    });
    openReview("d2");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh");
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-default-off": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
  });

  /** Staged model with efforts, distinct from anything seeded on the tab. */
  const MODEL_X = {
    id: "mx",
    name: "MX",
    provider: "p2",
    thinking: { efforts: ["low", "high"] },
  };

  it("prepends the orchestrate keyword to the implementation prompt (existing context)", async () => {
    openReview("o1");
    h.useStore.getState().executePlan(h.TAB, "existing", { orchestrate: true });
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("orchestrate\n\n")).toBe(true);
  });

  it("prepends the ultrathink keyword to the implementation prompt (existing context)", async () => {
    openReview("o1u");
    h.useStore.getState().executePlan(h.TAB, "existing", { ultrathink: true });
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("ultrathink\n\n")).toBe(true);
  });

  it("prepends armed keywords in notice order, not arming order", async () => {
    openReview("o1w");
    h.useStore.getState().executePlan(h.TAB, "existing", { workflowz: true, ultrathink: true });
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("ultrathink\n\nworkflowz\n\n")).toBe(true);
  });

  it("leaves the keyword off by default", async () => {
    openReview("o2");
    h.useStore.getState().executePlan(h.TAB, "existing");
    await h.flushMicrotasks();
    const prompt = h.sent.find((s) => s.tabId === h.TAB && s.cmd.type === "prompt");
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("orchestrate")).toBe(false);
  });

  it("prepends the orchestrate keyword to a fresh session's seed", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("o3");
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", { orchestrate: true });
    await h.flushMicrotasks();
    // Boot the fresh tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt",
    );
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("orchestrate\n\n")).toBe(true);
    expect(String(prompt!.cmd.message)).toContain("# Plan\n\nstep one\n");
  });

  it("prepends the workflowz keyword to a fresh session's seed", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("o3w");
    // Let the plan file read resolve so executePlan captures the plan text.
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", { workflowz: true });
    await h.flushMicrotasks();
    // Boot the fresh tab to ready — resolves the spawn's readiness wait.
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const prompt = h.sent.find(
      (s) => s.tabId === "fresh-tab" && s.cmd.type === "prompt",
    );
    expect(prompt).toBeDefined();
    expect(String(prompt!.cmd.message).startsWith("workflowz\n\n")).toBe(true);
    expect(String(prompt!.cmd.message)).toContain("# Plan\n\nstep one\n");
  });

  it("applies staged model and thinking level before the same-session prompt", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low" },
        }),
      },
    });
    openReview("m1");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      model: MODEL_X,
      thinkingLevel: "high",
      advisor: false,
      advisorModel: null,
    });
    await h.flushMicrotasks();
    const onTab = (s: (typeof h.sent)[number]) => s.tabId === h.TAB;
    // The staged pair applies over RPC first; each awaited command stalls the
    // chain until the test answers it.
    const setModel = h.sent.find((s) => onTab(s) && s.cmd.type === "set_model");
    expect(setModel?.cmd).toMatchObject({ provider: "p2", modelId: "mx" });
    h.respond(h.TAB, setModel!.cmd, {});
    await h.flushMicrotasks();
    // setModel re-reads get_state so the fastMode fields and the runtime
    // converge; the staged chain waits on that re-read.
    const stateRead = h.sent.find((s) => onTab(s) && s.cmd.type === "get_state");
    expect(stateRead).toBeDefined();
    h.respond(h.TAB, stateRead!.cmd, {});
    await h.flushMicrotasks();
    const setLevel = h.sent.find(
      (s) => onTab(s) && s.cmd.type === "set_thinking_level",
    );
    expect(setLevel?.cmd).toMatchObject({ level: "high" });
    h.respond(h.TAB, setLevel!.cmd, {});
    await h.flushMicrotasks();
    const modelIdx = h.sent.findIndex(
      (s) => onTab(s) && s.cmd.type === "set_model",
    );
    const levelIdx = h.sent.findIndex(
      (s) => onTab(s) && s.cmd.type === "set_thinking_level",
    );
    const promptIdx = h.sent.findIndex(
      (s) =>
        onTab(s) &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("execute the approved plan"),
    );
    expect(modelIdx).toBeGreaterThanOrEqual(0);
    expect(modelIdx).toBeLessThan(levelIdx);
    expect(levelIdx).toBeLessThan(promptIdx);
    // setModel persists the then-current level first; setThinkingLevel
    // re-persists with the new one, so the last call carries the final pair.
    expect(h.mockBackend.setSessionModel).toHaveBeenLastCalledWith(
      h.TAB,
      "p2/mx",
      "high",
    );
  });

  it("an unchanged staged tuple is a no-op", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low" },
        }),
      },
    });
    openReview("m2");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "low",
      advisor: false,
      advisorModel: null,
    });
    await h.flushMicrotasks();
    expect(h.sent.some((s) => s.cmd.type === "set_model")).toBe(false);
    expect(h.sent.some((s) => s.cmd.type === "set_thinking_level")).toBe(false);
    expect(h.mockBackend.setSessionAdvisor).not.toHaveBeenCalled();
    // Staging what is already live must preserve today's behavior exactly.
    const prompt = h.sent.find(
      (s) =>
        s.tabId === h.TAB &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("execute the approved plan"),
    );
    expect(prompt).toBeDefined();
  });

  it("an advisor change relaunches the session before dispatching", async () => {
    h.useStore.setState({
      state: h.stateWithRecord(null),
      rpc: { [h.TAB]: rpcTabState() },
    });
    openReview("a1");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      advisor: true,
      advisorModel: "openrouter/a/b:high",
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/a/b:high",
    );
    const implementationPrompt = () =>
      h.sent.find(
        (s) =>
          s.tabId === h.TAB &&
          s.cmd.type === "prompt" &&
          String(s.cmd.message).includes("execute the approved plan"),
      );
    // The relaunch parked the tab at "starting" — the prompt waits on readiness.
    expect(implementationPrompt()).toBeUndefined();
    h.useStore.setState({
      rpc: { [h.TAB]: { ...h.useStore.getState().rpc[h.TAB]!, status: "ready" } },
    });
    await h.flushMicrotasks();
    const prompt = implementationPrompt();
    expect(prompt).toBeDefined();
    // A relaunched session has no plan turn in flight, so the prompt steers.
    expect(prompt!.cmd.streamingBehavior).toBe("steer");
  });

  it("a failed advisor relaunch never dispatches the prompt", async () => {
    h.useStore.setState({
      state: h.stateWithRecord(null),
      rpc: { [h.TAB]: rpcTabState() },
    });
    openReview("a2");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      advisor: true,
      advisorModel: "openrouter/a/b:high",
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.setSessionAdvisor).toHaveBeenCalledWith(
      h.TAB,
      true,
      "openrouter/a/b:high",
    );
    h.useStore.setState({
      rpc: { [h.TAB]: { ...h.useStore.getState().rpc[h.TAB]!, status: "error" } },
    });
    await h.flushMicrotasks();
    expect(
      h.sent.some(
        (s) =>
          s.cmd.type === "prompt" &&
          String(s.cmd.message).includes("execute the approved plan"),
      ),
    ).toBe(false);
  });

  it("a fresh session receives the staged advisor tuple and model", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("a3");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      advisor: true,
      advisorModel: "openrouter/a/b:high",
      model: MODEL_X,
      thinkingLevel: "high",
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.spawnSession).toHaveBeenCalledWith({
      origin: "new",
      projectCwd: "/p",
      mode: "rpc-ui",
      advisor: true,
      advisorModel: "openrouter/a/b:high",
      cols: 80,
      rows: 24,
      worktree: null,
      planMode: false,
      planImplementationSource: {
        sourceTabId: h.TAB,
        planTitle: "t",
        planFilePath: "local://p.md",
      },
    });
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const onFresh = (s: (typeof h.sent)[number]) => s.tabId === "fresh-tab";
    const setModel = h.sent.find((s) => onFresh(s) && s.cmd.type === "set_model");
    expect(setModel?.cmd).toMatchObject({ provider: "p2", modelId: "mx" });
    h.respond("fresh-tab", setModel!.cmd, {});
    await h.flushMicrotasks();
    // The staged setModel re-reads get_state (issue #777) before the chain
    // sends the staged thinking level.
    const freshStateRead = h.sent.find((s) => onFresh(s) && s.cmd.type === "get_state");
    expect(freshStateRead).toBeDefined();
    h.respond("fresh-tab", freshStateRead!.cmd, {});
    await h.flushMicrotasks();
    const setLevel = h.sent.find(
      (s) => onFresh(s) && s.cmd.type === "set_thinking_level",
    );
    expect(setLevel?.cmd).toMatchObject({ level: "high" });
    h.respond("fresh-tab", setLevel!.cmd, {});
    await h.flushMicrotasks();
    const modelIdx = h.sent.findIndex(
      (s) => onFresh(s) && s.cmd.type === "set_model",
    );
    const levelIdx = h.sent.findIndex(
      (s) => onFresh(s) && s.cmd.type === "set_thinking_level",
    );
    const promptIdx = h.sent.findIndex(
      (s) => onFresh(s) && s.cmd.type === "prompt",
    );
    expect(modelIdx).toBeGreaterThanOrEqual(0);
    expect(modelIdx).toBeLessThan(levelIdx);
    expect(levelIdx).toBeLessThan(promptIdx);
  });

  it("a staged auto level dispatches set_thinking_level auto on the existing session", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    openReview("auto-existing");
    h.useStore.getState().executePlan(h.TAB, "existing", {
      model: { id: "m1", name: "M1", provider: "p" },
      thinkingLevel: "auto",
      advisor: false,
      advisorModel: null,
    });
    await h.flushMicrotasks();
    const onTab = (s: (typeof h.sent)[number]) => s.tabId === h.TAB;
    const setLevel = h.sent.find(
      (s) => onTab(s) && s.cmd.type === "set_thinking_level",
    );
    expect(setLevel?.cmd).toMatchObject({ level: "auto" });
    h.respond(h.TAB, setLevel!.cmd, {});
    await h.flushMicrotasks();
    const levelIdx = h.sent.findIndex(
      (s) => onTab(s) && s.cmd.type === "set_thinking_level",
    );
    const promptIdx = h.sent.findIndex(
      (s) =>
        onTab(s) &&
        s.cmd.type === "prompt" &&
        String(s.cmd.message).includes("execute the approved plan"),
    );
    expect(levelIdx).toBeGreaterThanOrEqual(0);
    expect(levelIdx).toBeLessThan(promptIdx);
    expect(h.mockBackend.setSessionModel).toHaveBeenLastCalledWith(
      h.TAB,
      "p/m1",
      "auto",
    );
  });

  it("a fresh session receives a staged auto level before the implementation prompt", async () => {
    h.mockBackend.spawnSession.mockResolvedValueOnce({ tabId: "fresh-tab" });
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openReview("auto-fresh");
    await h.flushMicrotasks();
    h.useStore.getState().executePlan(h.TAB, "fresh", {
      advisor: false,
      advisorModel: null,
      thinkingLevel: "auto",
    });
    await h.flushMicrotasks();
    h.useStore.setState({
      rpc: {
        ...h.useStore.getState().rpc,
        "fresh-tab": rpcTabState({ status: "ready", planText: null }),
      },
    });
    await h.flushMicrotasks();
    const onFresh = (s: (typeof h.sent)[number]) => s.tabId === "fresh-tab";
    const setLevel = h.sent.find(
      (s) => onFresh(s) && s.cmd.type === "set_thinking_level",
    );
    expect(setLevel?.cmd).toMatchObject({ level: "auto" });
    h.respond("fresh-tab", setLevel!.cmd, {});
    await h.flushMicrotasks();
    const levelIdx = h.sent.findIndex(
      (s) => onFresh(s) && s.cmd.type === "set_thinking_level",
    );
    const promptIdx = h.sent.findIndex(
      (s) => onFresh(s) && s.cmd.type === "prompt",
    );
    expect(levelIdx).toBeGreaterThanOrEqual(0);
    expect(levelIdx).toBeLessThan(promptIdx);
  });

  it("still shows a plain select dialog when the title is not a plan review", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_ui_request",
      id: "p5",
      method: "select",
      title: "pick one",
      options: ["a", "b"],
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.planReview).toBeNull();
    expect(tab.extensionQueue).toHaveLength(1);
  });

  it("answers stray host_tool_call with an error result", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "host_tool_call", id: "h1", name: "x" });
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "host_tool_result",
      id: "h1",
      isError: true,
      result: { content: [{ type: "text", text: expect.any(String) }] },
    });
  });

  it("answers host_uri_request instead of leaving the agent blocked", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, {
        type: "host_uri_request",
        id: "u1",
        operation: "read",
        url: "db://x",
      });
    expect(h.sent.pop()!.cmd).toMatchObject({
      type: "host_uri_result",
      id: "u1",
      isError: true,
      error: "omp-ui could not answer this URI request",
    });
  });

  it("stays silent on host cancel frames", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "host_tool_cancel", id: "c1", targetId: "h1" });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "host_uri_cancel", id: "c2", targetId: "u1" });
    expect(h.sent).toHaveLength(0);
  });

  it("command_output attaches to the newest running command row", () => {
    const first = commandItem("usage", "");
    const second = commandItem("context", "");
    h.useStore.setState({
      rpc: { [h.TAB]: rpcTabState({ items: [first, second] }) },
    });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "command_output", text: "out-1" });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "command_output", text: "out-2" });
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(items[0]).toBe(first);
    expect(items[1]).toMatchObject({ id: second.id, output: "out-1\nout-2" });
  });

  it("command_output with no running command row falls back to a notice", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "command_output", text: "stray reply" });
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "notice",
      text: "stray reply",
      level: "info",
    });
  });

  it("command_output accumulation is capped, head-preserving", () => {
    const item = commandItem("usage", "");
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ items: [item] }) } });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "command_output", text: "x".repeat(64 * 1024) });
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, { type: "command_output", text: "tail" });
    const updated = h.useStore.getState().rpc[h.TAB]!.items[0]!;
    expect(updated.kind).toBe("command");
    const output = updated.kind === "command" ? updated.output! : "";
    expect(output.length).toBeLessThanOrEqual(64 * 1024 + 24);
    expect(output.startsWith("xxx")).toBe(true);
    expect(output.endsWith("… output truncated")).toBe(true);
  });

  it("available_commands_update replaces the command palette", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "available_commands_update",
      commands: [
        { name: "stats", description: "show stats", source: "builtin" },
        {
          name: "model",
          aliases: ["m"],
          description: "pick model",
          source: "builtin",
        },
        { name: 42 },
      ],
    });
    const { commands } = h.useStore.getState().rpc[h.TAB]!;
    expect(commands.map((c) => c.name)).toEqual(["stats", "model"]);
    expect(commands[1]).toMatchObject({
      aliases: ["m"],
      description: "pick model",
    });
  });

  it("extension_error surfaces as a rose-worthy error notice", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "extension_error",
      extensionPath: "/ext/foo.ts",
      error: "boom",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({
        kind: "notice",
        text: "boom",
        level: "error",
        source: "/ext/foo.ts",
      }),
    ]);
  });

  it("subagent frames mark the transcript and refresh the roster", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "subagent_lifecycle",
      payload: { id: "s1", agent: "scout", status: "started", index: 0 },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([
      expect.objectContaining({
        kind: "marker",
        label: "subagent scout: started",
        tone: "copper",
      }),
    ]);
    expect(h.sent.some((s) => s.cmd.type === "get_subagents")).toBe(true);
  });

  it("thinking_level_changed patches the session as well as the transcript", () => {
    h.useStore
      .getState()
      .handleRpcFrame(h.TAB, {
        type: "thinking_level_changed",
        thinkingLevel: "max",
      });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.session.thinkingLevel).toBe("max");
    expect(tab.items).toEqual([
      expect.objectContaining({ kind: "marker", label: "thinking level: max" }),
    ]);
  });

  it("a configured:auto frame updates the pill state without touching the record", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "thinking_level_changed",
      thinkingLevel: "xhigh",
      configured: "auto",
      resolved: "xhigh",
    });
    await h.flushMicrotasks();
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.session.thinkingLevel).toBe("xhigh");
    expect(tab.session.thinkingConfigured).toBe("auto");
    expect(h.mockBackend.setSessionModel).not.toHaveBeenCalled();

    // The concrete follow-up frame (the user picked a level) persists as before.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "thinking_level_changed",
      thinkingLevel: "medium",
    });
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[h.TAB]!.session.thinkingConfigured).toBeNull();
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(h.TAB, "p/m1", "medium");
  });

  it("session_info_update and config_update merge into session/model", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "session_info_update",
      title: "Renamed",
      sessionId: "sess-9",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.session.sessionId).toBe("sess-9");
    store.handleRpcFrame(h.TAB, {
      type: "config_update",
      model: { id: "m2", name: "M Two", provider: "openai" },
      thinkingLevel: "low",
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.model).toMatchObject({ id: "m2", provider: "openai" });
    // A partial frame must not wipe what get_state already established.
    expect(tab.session).toMatchObject({
      sessionId: "sess-9",
      thinkingLevel: "low",
    });
  });

  it("a config_update keeps seeded fast-mode fields and patches the ones it carries", () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          session: { ...emptySessionRuntime(), fastModeEnabled: true, fastModeActive: true },
        }),
      },
    });
    // Today's frame carries neither key: the absent-key rule holds both.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "config_update",
      model: { id: "m2", name: "M Two", provider: "openai" },
      thinkingLevel: "low",
    });
    let session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(true);
    expect(session.fastModeActive).toBe(true);
    // A frame that DOES carry one patches it and keeps the rest.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "config_update",
      fastModeActive: false,
    });
    session = h.useStore.getState().rpc[h.TAB]!.session;
    expect(session.fastModeEnabled).toBe(true);
    expect(session.fastModeActive).toBe(false);
  });

  it("a config_update under auto persists the selector, not the frame's resolved level", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          model: { id: "m1", name: "M1", provider: "p" },
          session: { ...emptySessionRuntime(), thinkingLevel: "low", thinkingConfigured: "auto" },
        }),
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "config_update",
      model: { id: "m2", name: "M Two", provider: "p" },
      thinkingLevel: "low",
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.setSessionModel).toHaveBeenCalledWith(h.TAB, "p/m2", "auto");
  });
});

describe("btw frames (issue #775)", () => {
  const btwRecord = (patch: Record<string, unknown> = {}) => ({
    id: "t1",
    question: "why?",
    answer: "because",
    status: "complete",
    createdAt: 1,
    updatedAt: 2,
    leafId: null,
    ...patch,
  });

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  const items = (): unknown[] => h.useStore.getState().rpc[h.TAB]?.items ?? [];
  const snap = () => h.useStore.getState().rpc[h.TAB]?.sideQuestions;

  it("a btw_record patches the snapshot and adds no transcript item", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_record", record: btwRecord() });
    expect(snap()?.topics).toMatchObject([{ id: "t1", answer: "because", status: "complete" }]);
    expect(items()).toEqual([]);
  });

  it("deltas stream into the running answer and the final record wins", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: btwRecord({ status: "running", answer: "", updatedAt: 3 }),
    });
    expect(snap()?.active).toEqual({ topicId: "t1", question: "why?", answer: "" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_delta", recordId: "t1", delta: "par" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_delta", recordId: "t1", delta: "tial" });
    expect(snap()?.topics[0]?.answer).toBe("partial");
    expect(snap()?.active?.answer).toBe("partial");
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: btwRecord({ status: "complete", answer: "the full answer", updatedAt: 4 }),
    });
    expect(snap()?.topics[0]).toMatchObject({ answer: "the full answer", status: "complete" });
    expect(snap()?.active).toBeNull();
    expect(items()).toEqual([]);
  });

  it("a delta for an unknown id and a malformed record change nothing", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_delta", recordId: "ghost", delta: "x" });
    expect(snap()).toBeNull();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_record", record: { bogus: true } });
    expect(snap()).toBeNull();
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "btw_delta", recordId: "t1" });
    expect(snap()).toBeNull();
    expect(items()).toEqual([]);
  });

  it("captures btw_record.inject on completed turns and ignores empty or non-string inject (issue #1578)", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: btwRecord({ status: "complete", answer: "Prose.\n<inject>Stop now.</inject>", updatedAt: 4 }),
      inject: "Stop now.",
    });
    expect(snap()?.topics[0]?.turns[0]?.inject).toBe("Stop now.");

    // Empty or non-string inject leaves turn.inject undefined without dropping the record.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: btwRecord({ id: "t2", status: "complete", answer: "No steer.", updatedAt: 5 }),
      inject: "   ",
    });
    expect(snap()?.topics.find((t) => t.id === "t2")?.turns[0]?.inject).toBeUndefined();

    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "btw_record",
      record: btwRecord({ id: "t3", status: "complete", answer: "Still fine.", updatedAt: 6 }),
      inject: 42,
    });
    expect(snap()?.topics.find((t) => t.id === "t3")?.turns[0]?.inject).toBeUndefined();
    expect(items()).toEqual([]);
  });
});

describe("live voice frames (issue #778)", () => {
  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  const items = (): unknown[] => h.useStore.getState().rpc[h.TAB]?.items ?? [];
  const live = () => h.useStore.getState().rpc[h.TAB]?.live ?? null;

  it("a phase frame patches the snapshot and adds no transcript item", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    expect(live()).toMatchObject({ phase: "connecting", ended: false, error: null });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    expect(live()?.phase).toBe("listening");
    expect(items()).toEqual([]);
  });

  it("an unknown phase value keeps the previous phase", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "dreaming" });
    expect(live()?.phase).toBe("listening");
  });

  it("levels clamp into [0, 1] and patch without transcript rows", () => {
    h.useStore.getState().reportLiveLevels(h.TAB, 1.5, -1);
    expect(live()?.levels).toEqual({ input: 1, output: 0 });
    expect(items()).toEqual([]);
  });

  it("transcript turns replace by (role, turn) and never become rows", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 0, text: "he", final: false,
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 0, text: "hello", final: true,
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 0, text: "hi", final: true,
    });
    expect(live()?.turns).toEqual([
      { role: "assistant", turn: 0, text: "hello", final: true },
      { role: "user", turn: 0, text: "hi", final: true },
    ]);
    expect(items()).toEqual([]);
  });

  it("a live_end frame marks the end and carries the error", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "speaking" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end", error: "boom" });
    expect(live()).toMatchObject({ phase: "speaking", ended: true, error: "boom" });
    expect(items()).toEqual([]);
  });

  it("a live_end without error keeps error null", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end" });
    expect(live()).toMatchObject({ ended: true, error: null });
  });

  it("a new connecting after live_end reopens the session", () => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_end", error: "boom" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "connecting" });
    expect(live()).toMatchObject({ phase: "connecting", ended: false, error: null });
  });

  // #817: every final transcript frame persists to disk under the call's
  // connection; partials never write, and a snapshot without a minted
  // connection has nothing honest to file under, so nothing dispatches.
  it("a final transcript frame appends to the persisted history once", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301" },
        }),
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 2, text: "hello", final: true,
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.liveTranscriptAppend).toHaveBeenCalledTimes(1);
    expect(h.mockBackend.liveTranscriptAppend).toHaveBeenCalledWith(
      h.TAB,
      "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
      { role: "assistant", turn: 2, text: "hello" },
    );
  });

  it("a partial frame and a connection-less final append nothing", async () => {
    h.useStore.setState({
      rpc: {
        [h.TAB]: rpcTabState({
          live: { phase: "listening", levels: null, turns: [], ended: false, error: null, connectionId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301" },
        }),
      },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 0, text: "hel", final: false,
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "user", turn: 0, text: "hi", final: true,
    });
    await h.flushMicrotasks();
    // The partial never writes; the user final does (finals write).
    expect(h.mockBackend.liveTranscriptAppend).toHaveBeenCalledTimes(1);
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "live_transcript", role: "assistant", turn: 0, text: "orphan", final: true,
    });
    await h.flushMicrotasks();
    // No connectionId minted: nothing dispatches.
    expect(h.mockBackend.liveTranscriptAppend).toHaveBeenCalledTimes(1);
  });
});

describe("live voice park/resume frames (issue #811)", () => {
  // Same store-level convention as the #778 suite: real actions seed the
  // runtime (owner + armed ride the live_start ack), frames drive the rest.
  const withVersion = (ompVersion: string): CapabilitySnapshot =>
    ({ ompVersion }) as unknown as CapabilitySnapshot;

  /** Opens a call through the real start path and lands omp's listening. */
  const arm = async (): Promise<void> => {
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const start = h.sent.find(
      (s) => s.tabId === h.TAB && s.cmd.type === "live_connect",
    );
    if (start === undefined) throw new Error("startLiveVoice dispatched nothing");
    h.respond(h.TAB, start.cmd, {});
    await starting;
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "live_phase", phase: "listening" });
    h.sent.length = 0;
  };

  /** Closes the call through the real park path (recap folds, stop acks). */
  const park = async (): Promise<void> => {
    const parking = h.useStore.getState().parkLiveVoice(h.TAB);
    await h.flushMicrotasks();
    for (const s of h.sent.filter((e) => e.cmd.type === "live_stop"))
      h.respond(h.TAB, s.cmd, {});
    await parking;
    h.sent.length = 0;
  };

  const frame = (event: object): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, event);
  };
  const delegation = (): void =>
    frame({
      type: "message_start",
      message: {
        role: "custom",
        customType: "live-delegation",
        display: true,
        attribution: "agent",
        content: "deploy the preview",
      },
    });
  const finalAnswer = (text: string): void =>
    frame({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  /** Resolves any live_start/live_stop already on the wire. */
  const settleVerbs = async (): Promise<void> => {
    for (let wave = 0; wave < 3; wave++) {
      await h.flushMicrotasks();
      for (const s of h.sent.filter((e) => e.cmd.type === "live_stop" || e.cmd.type === "live_connect"))
        h.respond(h.TAB, s.cmd, {});
    }
    await h.flushMicrotasks();
  };

  beforeEach(() => {
    h.useStore.setState({
      state: h.backendState,
      activeTabId: h.TAB,
      rpc: { [h.TAB]: rpcTabState({ capabilities: withVersion("18.14.0") }) },
    });
  });

  const badge = () => h.useStore.getState().liveVoice[h.TAB];
  const pending = () => peekTabRuntime(h.TAB)?.livePendingFeedback ?? [];
  const verbs = (type: string) => h.sent.filter((s) => s.cmd.type === type);
  const levels = (output: number): void =>
    h.useStore.getState().reportLiveLevels(h.TAB, 0.05, output);

  it("a parked turn's answer is stored as pending and lights the badge (AC 3)", async () => {
    await arm();
    frame({ type: "agent_start" });
    delegation();
    await park();
    h.useStore.setState({ activeTabId: null });
    finalAnswer("Deployed the preview build");
    frame({ type: "agent_end" });

    expect(pending()).toEqual(["Deployed the preview build"]);
    expect(badge()).toEqual({ armed: true, parked: true, pending: true, talking: false });
    // An unviewed parked call keeps its answer pending until return.
    expect(h.sent.filter((s) => s.cmd.type === "live_connect")).toEqual([]);
  });

  it("a call that heard the request delivers nothing extra (omp speaks it)", async () => {
    await arm();
    frame({ type: "agent_start" });
    delegation();
    finalAnswer("Deployed the preview build");
    frame({ type: "agent_end" });

    expect(pending()).toEqual([]);
    // Still armed, still open: the badge says armed-only (the row shows
    // the phase glyph while the call is open).
    expect(badge()).toEqual({ armed: true, parked: false, pending: false, talking: false });
  });

  it("the first final spoken answer clears exactly the carried prefix (AC 4)", async () => {
    await arm();
    frame({ type: "agent_start" });
    delegation();
    await park();
    h.useStore.setState({ activeTabId: null });
    finalAnswer("Deployed the preview build");
    frame({ type: "agent_end" });

    // Resume: the ack accounts one pending entry as carried.
    h.useStore.setState({ activeTabId: h.TAB });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const start = h.sent.find((s) => s.cmd.type === "live_connect")!;
    h.respond(h.TAB, start.cmd, {});
    await starting;
    await h.flushMicrotasks();

    // A partial of the answer clears nothing — it is not delivered yet.
    frame({ type: "live_transcript", role: "assistant", turn: 0, text: "Deploy", final: false });
    expect(pending()).toEqual(["Deployed the preview build"]);

    frame({ type: "live_transcript", role: "assistant", turn: 0, text: "Deployed the preview build", final: true });
    expect(pending()).toEqual([]);
    expect(badge()).toEqual({ armed: true, parked: false, pending: false, talking: false });
  });

  // #967: the realtime model neither opens a response from instructions nor
  // reads carried results back from them, so a resumed call must append the
  // stored answer on the data channel — once, after the session starts.
  it("a resumed call appends its carried answer once the realtime session starts", async () => {
    await arm();
    frame({ type: "agent_start" });
    delegation();
    await park();
    h.useStore.setState({ activeTabId: null });
    finalAnswer("Deployed the preview build");
    frame({ type: "agent_end" });

    h.useStore.setState({ activeTabId: h.TAB });
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const connect = h.sent.find((s) => s.cmd.type === "live_connect")!;
    const peer = h.livePeers.at(-1)!;
    expect(connect.cmd.sdpOffer).toBe(peer.offer);
    expect(String(connect.cmd.instructions)).toContain("Deployed the preview build");
    h.respond(h.TAB, connect.cmd, { sdpAnswer: "v=0 resumed-answer" });
    await starting;
    expect(peer.answer).toBe("v=0 resumed-answer");
    // Nothing is said before the server's session exists, and the mic is shut.
    expect(peer.sentEvents).toEqual([]);
    expect(peer.micEnabled).toBe(false);

    peer.events.onSessionStarted();
    peer.events.onSessionStarted();
    expect(peer.sentEvents).toEqual([
      { type: "session.context.append", content: [{ type: "input_text", text: '"Agent Final Message":\n\nDeployed the preview build' }] },
    ]);
  });

  it("a resumed call with nothing pending speaks nothing on connect", async () => {
    await arm();
    await park();
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.respond(h.TAB, verbs("live_connect")[0]!.cmd, {});
    await starting;
    const peer = h.livePeers.at(-1)!;
    peer.events.onSessionStarted();
    // No recap was spoken in this test, and nothing speakable is appended.
    expect(peer.sentEvents).toEqual([]);
    // The park released the previous call's microphone.
    expect(h.livePeers[0]!.closed).toBe(true);
  });

  /** Resumes a parked call mid-turn: the ack clears the call's spoken-request
   *  flag while the live-owned turn is still running — the orphan. */
  const resumeMidTurn = async (): Promise<void> => {
    await arm();
    frame({ type: "agent_start" });
    delegation();
    await park();
    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    h.respond(h.TAB, verbs("live_connect")[0]!.cmd, {});
    await starting;
    // Hold-to-talk resting phase: omp reports `muted` while the mic is closed.
    frame({ type: "live_phase", phase: "muted" });
    h.sent.length = 0;
  };

  it("an orphan restarts once the call settles idle", async () => {
    vi.useFakeTimers();
    try {
      await resumeMidTurn();
      // The answer lands while the model is audibly speaking: `muted`
      // outranks `speaking`, so only the output level says so.
      levels(0.4);
      finalAnswer("Deployed the preview build");
      frame({ type: "agent_end" });
      expect(pending()).toEqual(["Deployed the preview build"]);
      await vi.advanceTimersByTimeAsync(LIVE_ORPHAN_SETTLE_MS * 2);
      expect(verbs("live_stop")).toEqual([]);

      // Quiet: the settle deadline starts, and only its expiry restarts.
      levels(0.0);
      await vi.advanceTimersByTimeAsync(LIVE_ORPHAN_SETTLE_MS - 1);
      expect(verbs("live_stop")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await settleVerbs();
    } finally {
      vi.useRealTimers();
    }
    expect(verbs("live_stop")).toHaveLength(1);
    const starts = verbs("live_connect");
    expect(starts).toHaveLength(1);
    expect(String(starts[0]!.cmd.instructions)).toContain("Deployed the preview build");
  });

  it("a held talk defers the orphan restart until release and settle", async () => {
    vi.useFakeTimers();
    try {
      await resumeMidTurn();
      levels(0.0);
      const pressing = h.useStore.getState().setLiveTalking(h.TAB, true);
      await h.flushMicrotasks();
      const unmute = verbs("live_mute")[0];
      expect(unmute?.cmd).toMatchObject({ type: "live_mute", muted: false });
      h.respond(h.TAB, unmute!.cmd, {});
      await pressing;
      expect(badge()?.talking).toBe(true);

      finalAnswer("Deployed the preview build");
      frame({ type: "agent_end" });
      expect(pending()).toEqual(["Deployed the preview build"]);
      // Still `muted` and quiet on the wire, but held: no restart.
      levels(0.0);
      await vi.advanceTimersByTimeAsync(LIVE_ORPHAN_SETTLE_MS * 2);
      expect(verbs("live_stop")).toEqual([]);

      // Release: the badge drops the hold at once; the settle deadline only
      // starts from the next idle frame.
      await h.useStore.getState().setLiveTalking(h.TAB, false);
      expect(badge()?.talking).toBe(false);
      levels(0.0);
      await vi.advanceTimersByTimeAsync(LIVE_ORPHAN_SETTLE_MS - 1);
      expect(verbs("live_stop")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await settleVerbs();
    } finally {
      vi.useRealTimers();
    }
    expect(verbs("live_stop")).toHaveLength(1);
    const starts = verbs("live_connect");
    expect(starts).toHaveLength(1);
    expect(String(starts[0]!.cmd.instructions)).toContain("Deployed the preview build");
  });

  it("a start ack landing after an explicit stop closes the call, not re-arms it", async () => {
    // The resume's `live_start` is in flight when the user stops: the ack
    // must clean omp's fresh call up instead of restoring the intent.
    await arm();
    const parking = h.useStore.getState().parkLiveVoice(h.TAB);
    await h.flushMicrotasks();
    for (const s of verbs("live_stop")) h.respond(h.TAB, s.cmd, {});
    await parking;
    h.sent.length = 0;

    const starting = h.useStore.getState().startLiveVoice(h.TAB);
    await h.flushMicrotasks();
    const start = verbs("live_connect")[0]!;

    // The stop lands while the start is still on the wire: a parked call
    // has nothing to close, so the stop dispatches nothing but bumps the
    // cancellation generation and disarms.
    const stopping = h.useStore.getState().stopLiveVoice(h.TAB);
    await h.flushMicrotasks();
    await stopping;
    expect(verbs("live_stop")).toEqual([]);
    expect(badge()).toBeUndefined();

    // The orphaned ack lands after the user stopped.
    h.respond(h.TAB, start.cmd, {});
    await starting;
    await h.flushMicrotasks();
    // Cleanup stop for omp's fresh call, and NOTHING re-armed.
    expect(verbs("live_stop")).toHaveLength(1);
  });

  it("an orphan restart parks first and starts only after the stop acks", async () => {
    // #811's orphan path rides the switch: stop ack BEFORE start, wire
    // order asserted, exactly one pair dispatched.
    vi.useFakeTimers();
    try {
      await resumeMidTurn();
      levels(0.4);
      finalAnswer("Deployed the preview build");
      frame({ type: "agent_end" });
      expect(pending()).toEqual(["Deployed the preview build"]);
      expect(verbs("live_stop")).toEqual([]);

      levels(0.0);
      await vi.advanceTimersByTimeAsync(LIVE_ORPHAN_SETTLE_MS);
      await h.flushMicrotasks();
      expect(verbs("live_stop")).toHaveLength(1);
      expect(verbs("live_connect")).toEqual([]);
      h.respond(h.TAB, verbs("live_stop")[0]!.cmd, {});
      await h.flushMicrotasks();
      expect(verbs("live_connect")).toHaveLength(1);
      const restart = verbs("live_connect")[0]!;
      expect(String(restart.cmd.instructions)).toContain("Deployed the preview build");
      h.respond(h.TAB, restart.cmd, {});
      await h.flushMicrotasks();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a self-ended armed call folds its turns into the recap", async () => {
    await arm();
    frame({
      type: "live_transcript",
      role: "assistant",
      turn: 0,
      text: "The preview is live",
      final: true,
    });
    // omp's idle timeout ends the call without a park ever running.
    frame({ type: "live_end", error: null });

    const rt = peekTabRuntime(h.TAB)!;
    expect(rt.liveRecap.map((turn) => turn.text)).toEqual(["The preview is live"]);
    expect(rt.liveParked).toBe(true);
    expect(badge()).toEqual({ armed: true, parked: true, pending: false, talking: false });
  });

  it("a call ending for a stopped session folds nothing", () => {
    // No runtime at all (no start ever acked): live_end is pure truth.
    frame({ type: "live_phase", phase: "listening" });
    frame({ type: "live_end", error: null });
    expect(peekTabRuntime(h.TAB)?.liveRecap).toEqual([]);
    expect(badge()).toBeUndefined();
  });
});

describe("stall auto-continue (issue #251)", () => {
  // The loop-guard state lives in module-scoped watchers keyed by tab id, so
  // each test owns its own tab: a shared id would leak counts between cases.
  /** The incident's terminal message_end: the provider watchdog's stall abort. */
  const stallEndFrame = () => ({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Findings: …" }],
      stopReason: "error",
      errorMessage: "OpenAI responses stream stalled while waiting for the next event",
      errorId: 397312, // 0x4000 timeout bit set
    },
  });

  const continuePrompts = () =>
    h.sent.filter((s) => s.cmd.type === "prompt" && s.cmd.message === STALL_CONTINUE_LEAD);

  it("continues a stalled turn end with a bounded follow-up prompt (incident replay)", async () => {
    const T = "tab-stall-a";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      // The real frame sequence of session 01a024fc (issue #250's incident):
      // the ask's args are still streaming when the model stream goes silent.
      store.handleRpcFrame(T, {
        type: "tool_execution_start",
        toolCallId: "tA",
        toolName: "ask",
        args: { i: "Choosing radiance build path" },
      });
      store.handleRpcFrame(T, {
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_delta",
          contentIndex: 0,
          delta: "Choosing radiance build path",
          partial: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "tA",
                name: "ask",
                arguments: { i: "Choosing radiance build path" },
              },
            ],
          },
        },
      });
      // Ninety seconds of silence later, omp's provider watchdog aborts.
      store.handleRpcFrame(T, stallEndFrame());
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();

    // The in-flight ask card reads aborted, not cancelled.
    const items = h.useStore.getState().rpc[T]!.items;
    const tools = items.filter((i) => i.kind === "tool");
    expect(tools).not.toHaveLength(0);
    for (const t of tools) expect(t).toMatchObject({ status: "aborted" });

    // The #100 diagnostic posted at the error turn-end.
    const diagnostic = items.find(
      (i): i is NoticeItem =>
        i.kind === "notice" && i.level === "warn" && i.text.includes("provider stream stall"),
    );
    expect(diagnostic).toBeDefined();
    expect(diagnostic!.text).toContain("OpenAI responses stream stalled");

    // The continue announced itself, then went out as a followUp prompt.
    const announced = items.find(
      (i) => i.kind === "notice" && i.level === "info" && i.text.includes("stall auto-continue #1"),
    );
    expect(announced).toBeDefined();
    const prompts = continuePrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.cmd).toMatchObject({ streamingBehavior: "followUp" });
  });

  it("posts the diagnostic but sends no continue when the app switch is off", async () => {
    const T = "tab-stall-b";
    vi.useFakeTimers();
    try {
      h.backendState = { ...h.backendState, stallAutoContinue: false };
      h.useStore.setState({
        state: h.backendState,
        rpc: { [T]: rpcTabState({ status: "running" }) },
      });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "tool_execution_start",
        toolCallId: "t1",
        toolName: "bash",
      });
      store.handleRpcFrame(T, stallEndFrame());
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
    const items = h.useStore.getState().rpc[T]!.items;
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("provider stream stall")),
    ).toBe(true);
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("stall auto-continue")),
    ).toBe(false);
  });

  it("does not continue a user interrupt: the card cancels, no diagnostic, no prompt", async () => {
    const T = "tab-stall-c";
    h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
    const store = h.useStore.getState();
    store.handleRpcFrame(T, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
    });
    store.handleRpcFrame(T, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "on it" }],
        stopReason: "aborted",
      },
    });
    store.handleRpcFrame(T, { type: "agent_end" });
    await h.flushMicrotasks();
    const items = h.useStore.getState().rpc[T]!.items;
    const tool = items.find((i) => i.kind === "tool");
    expect(tool).toMatchObject({ status: "cancelled" });
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("provider stream stall")),
    ).toBe(false);
  });

  it("aborts cards on a non-stall error end, with no diagnostic and no continue", async () => {
    const T = "tab-stall-d";
    h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
    const store = h.useStore.getState();
    store.handleRpcFrame(T, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
    });
    store.handleRpcFrame(T, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "half done" }],
        stopReason: "error",
        errorMessage: "provider 500",
      },
    });
    store.handleRpcFrame(T, { type: "agent_end" });
    await h.flushMicrotasks();
    const items = h.useStore.getState().rpc[T]!.items;
    const tool = items.find((i) => i.kind === "tool");
    expect(tool).toMatchObject({ status: "aborted" });
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("provider stream stall")),
    ).toBe(false);
  });

  it("a watchdog abort notice feeds auto-continue", async () => {
    const T = "tab-stall-w1";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      // Main's stall watchdog aborted the turn and reported it (issue #253);
      // the tagged notice frame is the only stall marker — the turn itself
      // ends with stopReason "aborted", invisible to isStreamStallEnd.
      store.handleRpcFrame(T, {
        type: "omp_ui_notice",
        level: "warn",
        source: "omp-ui",
        reason: "stall-abort",
        message: "omp-ui aborted a stalled turn #1 — no stream events for 90s",
      });
      store.handleRpcFrame(T, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "half done" }],
          stopReason: "aborted",
        },
      });
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();

    const items = h.useStore.getState().rpc[T]!.items;
    // Main's notice is the diagnostic — no provider-stall diagnostic on top.
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("provider stream stall")),
    ).toBe(false);
    expect(
      items.some(
        (i) =>
          i.kind === "notice" && i.level === "info" && i.text.includes("stall auto-continue #1"),
      ),
    ).toBe(true);
    const prompts = continuePrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.cmd).toMatchObject({ streamingBehavior: "followUp" });
    // Consumed at the turn boundary: a later non-stall end must not continue.
    expect(h.useStore.getState().rpc[T]!.stallAbortPending ?? false).toBe(false);
  });

  it("the app switch also gates watchdog-abort continues", async () => {
    const T = "tab-stall-w2";
    vi.useFakeTimers();
    try {
      h.backendState = { ...h.backendState, stallAutoContinue: false };
      h.useStore.setState({
        state: h.backendState,
        rpc: { [T]: rpcTabState({ status: "running" }) },
      });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "omp_ui_notice",
        level: "warn",
        source: "omp-ui",
        reason: "stall-abort",
        message: "omp-ui aborted a stalled turn #1 — no stream events for 90s",
      });
      store.handleRpcFrame(T, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "half done" }],
          stopReason: "aborted",
        },
      });
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();

    const items = h.useStore.getState().rpc[T]!.items;
    // The abort report still lands in the transcript; only the continue is gated.
    expect(
      items.some(
        (i) =>
          i.kind === "notice" && i.level === "warn" && i.text.includes("aborted a stalled turn"),
      ),
    ).toBe(true);
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
  });

  it("an untagged omp_ui_notice does not arm auto-continue", async () => {
    const T = "tab-stall-w3";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "omp_ui_notice",
        level: "warn",
        source: "omp-ui",
        message: "omp-ui: some unrelated advisory",
      });
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();

    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
    expect(h.useStore.getState().rpc[T]!.stallAbortPending ?? false).toBe(false);
  });

  it("caps consecutive continues, then re-arms on a user prompt", async () => {
    const T = "tab-stall-e";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      // One stalled turn end: the continue prompt goes out, then its turn
      // (simulated) dies to a stall again.
      const stalledTurn = async () => {
        h.useStore.setState((s) => ({
          rpc: { ...s.rpc, [T]: { ...s.rpc[T]!, status: "running" } },
        }));
        h.useStore.getState().handleRpcFrame(T, stallEndFrame());
        h.useStore.getState().handleRpcFrame(T, { type: "agent_end" });
        await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS);
      };

      await stalledTurn();
      expect(continuePrompts()).toHaveLength(1);
      await stalledTurn();
      expect(continuePrompts()).toHaveLength(2);

      // A third consecutive stall hits the cap: explained once, nothing sent.
      await stalledTurn();
      expect(continuePrompts()).toHaveLength(2);
      const capped = h.useStore
        .getState()
        .rpc[T]!.items.filter(
          (i) => i.kind === "notice" && i.text === STALL_CONTINUE_CAP_NOTICE,
        );
      expect(capped).toHaveLength(1);

      // The OS-notification cap report latched exactly once, and clears on the
      // user prompt that re-arms the guard.
      expect(h.mockBackend.reportStallCap).toHaveBeenCalledTimes(1);
      expect(h.mockBackend.reportStallCap).toHaveBeenCalledWith(T, true);

      // The per-session stall counter (issue #100 numbering) advanced across
      // stalls — stallNotice must mutate the live tab, not the frame-start
      // capture the ready patch above it replaced.
      const stallNotices = h.useStore
        .getState()
        .rpc[T]!.items.filter(
          (i): i is NoticeItem =>
            i.kind === "notice" && i.text.includes("provider stream stall"),
        );
      expect(stallNotices.map((n) => n.text)).toEqual([
        expect.stringContaining("provider stream stall #1"),
        expect.stringContaining("provider stream stall #2"),
        expect.stringContaining("provider stream stall #3"),
      ]);

      // A user prompt re-arms the guard: the next stall gets its continue.
      void h.useStore.getState().sendPrompt(T, "carry on");
      await stalledTurn();
      expect(continuePrompts()).toHaveLength(3);
      expect(h.mockBackend.reportStallCap).toHaveBeenCalledTimes(2);
      expect(h.mockBackend.reportStallCap).toHaveBeenLastCalledWith(T, false);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
  });

  it("a user prompt inside the settle window wins the race", async () => {
    const T = "tab-stall-f";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "tool_execution_start",
        toolCallId: "t1",
        toolName: "bash",
      });
      store.handleRpcFrame(T, stallEndFrame());
      store.handleRpcFrame(T, { type: "agent_end" });
      // The user sees the error and types their own continuation.
      void h.useStore.getState().sendPrompt(T, "carry on where you stopped");
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    const prompts = h.sent.filter((s) => s.cmd.type === "prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.cmd.message).toBe("carry on where you stopped");
  });

  it("does not dispatch into a process that died inside the settle window", async () => {
    const T = "tab-stall-g";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "tool_execution_start",
        toolCallId: "t1",
        toolName: "bash",
      });
      store.handleRpcFrame(T, stallEndFrame());
      store.handleRpcFrame(T, { type: "agent_end" });
      // The session process dies before the settle window closes.
      h.useStore.setState((s) => ({ exited: { ...s.exited, [T]: 1 } }));
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
  });

  it("the auto-continue does not reset the advisor-reply streak", async () => {
    const T = "tab-stall-h";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      // The production sequence, load-bearing for the advisor watcher's cursor:
      // the reviewed turn's agent_end lands while the tab still reads running
      // (seeding the baseline past the marker), then the review arrives on the
      // idle session.
      const review = async (note: string) => {
        h.useStore.setState((s) => ({
          rpc: { ...s.rpc, [T]: { ...s.rpc[T]!, status: "running" } },
        }));
        h.useStore.getState().handleRpcFrame(T, { type: "agent_end" });
        h.useStore.getState().handleRpcFrame(T, {
          type: "message_end",
          message: {
            role: "custom",
            customType: "advisor",
            content: "<advisory/>",
            details: { notes: [{ note, severity: "concern", advisor: "ops" }] },
          },
        });
        await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
      };
      const advisorReplies = () =>
        h.sent.filter(
          (s) => s.cmd.type === "prompt" && String(s.cmd.message).startsWith(ADVISOR_REPLY_LEAD),
        );

      // Two reviews fill the reply guard's budget.
      await review("first finding");
      expect(advisorReplies()).toHaveLength(1);
      await review("second finding");
      expect(advisorReplies()).toHaveLength(2);

      // A stall end dispatches its continue; the advisor guard must not reset.
      h.useStore.setState((s) => ({
        rpc: { ...s.rpc, [T]: { ...s.rpc[T]!, status: "running" } },
      }));
      h.useStore.getState().handleRpcFrame(T, stallEndFrame());
      h.useStore.getState().handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS);
      expect(continuePrompts()).toHaveLength(1);

      // A third review arrives: the guard is still capped, so it explains
      // instead of answering. Had the continue reset it, the reply would go out.
      await review("third finding");
      expect(advisorReplies()).toHaveLength(2);
      const capNotice = h.useStore.getState().rpc[T]!.items.find(
        (i) => i.kind === "notice" && i.text === ADVISOR_REPLY_CAP_NOTICE,
      );
      expect(capNotice).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
  });

  // The gateway's repetition halt (issue #839): the server stops generation
  // and appends its notice to the final assistant text; the turn ends clean.
  const repetitionEndFrame = (text: string) => ({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        {
          type: "text",
          text:
            text +
            "\n\n⚠️ **Response stopped: repetition detected.** The model appears to be " +
            "repeating itself. The text above may be incomplete.",
        },
      ],
      stopReason: "stop",
    },
  });

  const repetitionPrompts = () =>
    h.sent.filter(
      (s) => s.cmd.type === "prompt" && s.cmd.message === STALL_CONTINUE_REPETITION_LEAD,
    );

  it("continues a repetition-halted clean turn end with the repetition lead", async () => {
    const T = "tab-stall-r1";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, {
        type: "message_start",
        message: { role: "assistant", content: [] },
      });
      store.handleRpcFrame(T, repetitionEndFrame("Here is the analysis so far: the parser"));
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS - 1);
      expect(repetitionPrompts()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();

    const prompts = repetitionPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.cmd).toMatchObject({ streamingBehavior: "followUp" });
    expect(String(prompts[0]!.cmd.message)).toContain("halted by the server");
    expect(STALL_CONTINUE_LEAD).not.toBe(STALL_CONTINUE_REPETITION_LEAD);
    // The dispatch notice names the repetition cause; the injected gateway
    // text is itself the diagnostic, so no provider-stall notice.
    const items = h.useStore.getState().rpc[T]!.items;
    expect(
      items.some(
        (i) =>
          i.kind === "notice" &&
          i.level === "info" &&
          i.text.includes("stall auto-continue #1") &&
          i.text.includes("repeating"),
      ),
    ).toBe(true);
    expect(
      items.some((i) => i.kind === "notice" && i.text.includes("provider stream stall")),
    ).toBe(false);
  });

  it("the app switch gates repetition continues", async () => {
    const T = "tab-stall-r2";
    vi.useFakeTimers();
    try {
      h.backendState = { ...h.backendState, stallAutoContinue: false };
      h.useStore.setState({
        state: h.backendState,
        rpc: { [T]: rpcTabState({ status: "running" }) },
      });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, repetitionEndFrame("partial work"));
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
  });

  it("a message merely quoting the notice earlier than its tail sends nothing", async () => {
    const T = "tab-stall-r3";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      // The phrase is discussed at the top; the tail is far past the window.
      store.handleRpcFrame(T, {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text:
                "The gateway can append “Response stopped: repetition detected.” to a " +
                "halted message. " +
                "x".repeat(500) +
                " And that is why the classifier only reads the tail.",
            },
          ],
          stopReason: "stop",
        },
      });
      store.handleRpcFrame(T, { type: "agent_end" });
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    expect(h.sent.filter((s) => s.cmd.type === "prompt")).toHaveLength(0);
  });

  it("a user prompt inside the settle window wins the repetition race", async () => {
    const T = "tab-stall-r4";
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [T]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(T, repetitionEndFrame("partial work"));
      store.handleRpcFrame(T, { type: "agent_end" });
      void h.useStore.getState().sendPrompt(T, "carry on where you stopped");
      await vi.advanceTimersByTimeAsync(STALL_CONTINUE_SETTLE_MS * 2);
    } finally {
      vi.useRealTimers();
    }
    await h.flushMicrotasks();
    const prompts = h.sent.filter((s) => s.cmd.type === "prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.cmd.message).toBe("carry on where you stopped");
  });
});

describe("initialization snapshot ordering", () => {
  it("keeps an authoritative Lite state when desktop-only services are absent", async () => {
    const state = makeBackendState();
    h.mockBackend.getState.mockResolvedValueOnce(state);
    h.mockBackend.getAppUpdateState.mockRejectedValueOnce(new Error("unknown channel app:updateGetState"));
    h.mockBackend.getOmpUpdateState.mockRejectedValueOnce(new Error("unknown channel omp:updateGetState"));
    h.mockBackend.getWebhooksState.mockRejectedValueOnce(new Error("unknown channel webhooks:getState"));
    h.mockBackend.getMcpEndpointState.mockRejectedValueOnce(new Error("unknown channel mcp-endpoint:getState"));
    h.mockBackend.getProviderOAuthState.mockRejectedValueOnce(new Error("unknown channel provider-oauth:getState"));
    // Evaluate the initial-hydration latch against a fresh web client.
    vi.resetModules();
    vi.doMock("../../lib/platform", () => ({ IS_ELECTRON: false }));
    try {
      const { useStore: client } = await import("../../store");
      await client.getState().init();
      expect(client.getState().state).toEqual(state);
    } finally { vi.doUnmock("../../lib/platform"); }
  });
  it("registers listeners first, starts all reads together, and commits only after the slowest", async () => {
    const stateRead = h.deferred<BackendState>();
    const appRead = h.deferred<AppUpdateState>();
    const ompRead = h.deferred<OmpUpdateState>();
    const remoteRead = h.deferred<RemoteState>();
    const oauthRead = h.deferred<ProviderOAuthState>();
    const initialState = makeBackendState();
    const initialApp = { ...h.idleAppUpdate, currentVersion: "9.8.7" };
    const initialOmp = { ...h.idleOmpUpdate, installedVersion: "1.2.3" };
    const initialRemote = { ...h.idleRemoteState, enabled: true };
    const initialOauth = { ...h.idleProviderOAuth, phase: "done" as const };
    h.mockBackend.getState.mockImplementationOnce(() => stateRead.promise);
    h.mockBackend.getAppUpdateState.mockImplementationOnce(() => appRead.promise);
    h.mockBackend.getOmpUpdateState.mockImplementationOnce(() => ompRead.promise);
    h.mockBackend.getRemoteState.mockImplementationOnce(() => remoteRead.promise);
    h.mockBackend.getProviderOAuthState.mockImplementationOnce(() => oauthRead.promise);
    // init's StrictMode latch is module-scoped; an earlier routing test initializes
    // the shared store, so this contract test intentionally needs a fresh evaluation.
    vi.resetModules();
    const { useStore: freshStore } = await import("../../store");

    const init = freshStore.getState().init();
    const duplicate = freshStore.getState().init();

    const listeners = [
      h.mockBackend.onStateChanged,
      h.mockBackend.onPtyData,
      h.mockBackend.onPtyExit,
      h.mockBackend.onSessionHibernated,
      h.mockBackend.onShellData,
      h.mockBackend.onShellExit,
      h.mockBackend.onRpcFrame,
      h.mockBackend.onAppUpdateState,
      h.mockBackend.onOmpUpdateState,
      h.mockBackend.onRemoteState,
      h.mockBackend.onProviderOAuthState,
    ];
    const reads = [
      h.mockBackend.getState,
      h.mockBackend.getAppUpdateState,
      h.mockBackend.getOmpUpdateState,
      h.mockBackend.getRemoteState,
      h.mockBackend.getProviderOAuthState,
    ];
    expect(
      listeners.every((listener) => listener.mock.calls.length === 1),
    ).toBe(true);
    expect(reads.every((read) => read.mock.calls.length === 1)).toBe(true);
    expect(
      Math.max(
        ...listeners.map((listener) => listener.mock.invocationCallOrder[0]!),
      ),
    ).toBeLessThan(
      Math.min(...reads.map((read) => read.mock.invocationCallOrder[0]!)),
    );

    stateRead.resolve(initialState);
    appRead.resolve(initialApp);
    ompRead.resolve(initialOmp);
    await h.flushMicrotasks();
    expect(freshStore.getState()).toMatchObject({
      state: null,
      appUpdate: h.idleAppUpdate,
      ompUpdate: h.idleOmpUpdate,
      remote: { ...h.idleRemoteState, token: "" },
      providerOAuth: h.idleProviderOAuth,
    });

    remoteRead.resolve(initialRemote);
    oauthRead.resolve(initialOauth);
    await Promise.all([init, duplicate]);
    expect(freshStore.getState()).toMatchObject({
      state: initialState,
      appUpdate: initialApp,
      ompUpdate: initialOmp,
      remote: initialRemote,
      providerOAuth: initialOauth,
    });
  });

  it("keeps live pushes received during hydration instead of clobbering with stale reads", async () => {
    const stateRead = h.deferred<BackendState>();
    const appRead = h.deferred<AppUpdateState>();
    const ompRead = h.deferred<OmpUpdateState>();
    const remoteRead = h.deferred<RemoteState>();
    const webhooksRead = h.deferred<WebhooksState>();
    const mcpRead = h.deferred<McpEndpointState>();
    const oauthRead = h.deferred<ProviderOAuthState>();

    const staleState = makeBackendState({ ompUpdateCheckOnLaunch: true });
    const staleApp: AppUpdateState = { ...h.idleAppUpdate, status: "checking" };
    const staleOmp: OmpUpdateState = {
      ...h.idleOmpUpdate,
      status: "checking",
      installPath: null,
      installedVersion: null,
    };
    const staleRemote: RemoteState = { ...h.idleRemoteState, enabled: false };
    const staleWebhooks: WebhooksState = {
      enabled: false,
      credentialStore: false,
      webhooks: [],
      deliveries: [],
    };
    const staleMcp: McpEndpointState = { enabled: false, clients: [], calls: [] };
    const staleOauth: ProviderOAuthState = { ...h.idleProviderOAuth, phase: "idle" };

    const pushedState = makeBackendState({ ompUpdateCheckOnLaunch: false });
    const pushedApp: AppUpdateState = {
      ...h.idleAppUpdate,
      status: "up-to-date",
      currentVersion: "0.41.0",
    };
    const pushedOmp: OmpUpdateState = {
      ...h.idleOmpUpdate,
      status: "idle",
      installPath: "/managed/omp",
      installedVersion: "19.4.0",
    };
    const pushedRemote: RemoteState = {
      ...h.idleRemoteState,
      status: "listening",
      enabled: true,
    };
    const pushedWebhooks: WebhooksState = {
      enabled: true,
      credentialStore: true,
      webhooks: [],
      deliveries: [],
    };
    const pushedMcp: McpEndpointState = { enabled: true, clients: [], calls: [] };
    const pushedOauth: ProviderOAuthState = {
      ...h.idleProviderOAuth,
      providerId: "anthropic",
      phase: "done",
    };

    h.mockBackend.getState.mockImplementationOnce(() => stateRead.promise);
    h.mockBackend.getAppUpdateState.mockImplementationOnce(() => appRead.promise);
    h.mockBackend.getOmpUpdateState.mockImplementationOnce(() => ompRead.promise);
    h.mockBackend.getRemoteState.mockImplementationOnce(() => remoteRead.promise);
    h.mockBackend.getWebhooksState.mockImplementationOnce(() => webhooksRead.promise);
    h.mockBackend.getMcpEndpointState.mockImplementationOnce(() => mcpRead.promise);
    h.mockBackend.getProviderOAuthState.mockImplementationOnce(() => oauthRead.promise);

    // Fresh store evaluation resets init()'s module-scoped StrictMode latch.
    vi.resetModules();
    const { useStore: freshStore } = await import("../../store");

    const init = freshStore.getState().init();

    const onStateChanged = h.mockBackend.onStateChanged.mock.calls[0]![0] as (
      state: BackendState,
    ) => void;
    const onAppUpdateState = h.mockBackend.onAppUpdateState.mock.calls[0]![0] as (
      state: AppUpdateState,
    ) => void;
    const onOmpUpdateState = h.mockBackend.onOmpUpdateState.mock.calls[0]![0] as (
      state: OmpUpdateState,
    ) => void;
    const onRemoteState = h.mockBackend.onRemoteState.mock.calls[0]![0] as (
      state: RemoteState,
    ) => void;
    const onWebhooksState = h.mockBackend.onWebhooksState.mock.calls[0]![0] as (
      state: WebhooksState,
    ) => void;
    const onMcpEndpointState = h.mockBackend.onMcpEndpointState.mock.calls[0]![0] as (
      state: McpEndpointState,
    ) => void;
    const onProviderOAuthState = h.mockBackend.onProviderOAuthState.mock.calls[0]![0] as (
      state: ProviderOAuthState,
    ) => void;

    // Fast synchronous getters resolve early while getState() is still in flight.
    ompRead.resolve(staleOmp);
    appRead.resolve(staleApp);
    remoteRead.resolve(staleRemote);
    webhooksRead.resolve(staleWebhooks);
    mcpRead.resolve(staleMcp);
    oauthRead.resolve(staleOauth);
    await h.flushMicrotasks();

    // Live pushes arrive before getState() finishes.
    onOmpUpdateState(pushedOmp);
    onAppUpdateState(pushedApp);
    onRemoteState(pushedRemote);
    onWebhooksState(pushedWebhooks);
    onMcpEndpointState(pushedMcp);
    onProviderOAuthState(pushedOauth);
    onStateChanged(pushedState);
    await h.flushMicrotasks();

    // Atomic initial commit holds until getState() settles.
    expect(freshStore.getState()).toMatchObject({
      state: null,
      appUpdate: h.idleAppUpdate,
      ompUpdate: h.idleOmpUpdate,
      remote: { ...h.idleRemoteState, token: "" },
      webhooks: staleWebhooks,
      mcpEndpoint: staleMcp,
      providerOAuth: h.idleProviderOAuth,
    });

    stateRead.resolve(staleState);
    await init;

    expect(freshStore.getState()).toMatchObject({
      state: pushedState,
      appUpdate: pushedApp,
      ompUpdate: pushedOmp,
      remote: pushedRemote,
      webhooks: pushedWebhooks,
      mcpEndpoint: pushedMcp,
      providerOAuth: pushedOauth,
    });

    // Subsequent post-init pushes continue applying immediately.
    const afterInitOmp: OmpUpdateState = { ...pushedOmp, status: "up-to-date" };
    onOmpUpdateState(afterInitOmp);
    expect(freshStore.getState().ompUpdate).toEqual(afterInitOmp);
  });

  it("flushes buffered pushes and clears the hydration latch if a startup read rejects", async () => {
    const stateRead = Promise.withResolvers<BackendState>();
    h.mockBackend.getState.mockImplementationOnce(() => stateRead.promise);

    // Fresh store evaluation resets init()'s module-scoped StrictMode latch.
    vi.resetModules();
    const { useStore: freshStore } = await import("../../store");

    const init = freshStore.getState().init();
    const onOmpUpdateState = h.mockBackend.onOmpUpdateState.mock.calls[0]![0] as (
      state: OmpUpdateState,
    ) => void;
    const bufferedOmp: OmpUpdateState = {
      ...h.idleOmpUpdate,
      status: "idle",
      installPath: "/managed/omp",
      installedVersion: "19.4.0",
    };
    onOmpUpdateState(bufferedOmp);
    expect(freshStore.getState().ompUpdate).toEqual(h.idleOmpUpdate);

    stateRead.reject(new Error("startup read failed"));
    await expect(init).rejects.toThrow("startup read failed");
    expect(freshStore.getState().ompUpdate).toEqual(bufferedOmp);

    const afterRejectOmp: OmpUpdateState = { ...bufferedOmp, status: "up-to-date" };
    onOmpUpdateState(afterRejectOmp);
    expect(freshStore.getState().ompUpdate).toEqual(afterRejectOmp);
  });
});

describe("transcript commit batching (issue #187)", () => {
  // The file-level window stub executes rAF synchronously so every other
  // suite sees committed items immediately. These tests capture the frame
  // instead and run it by hand, which is what proves the coalescing.
  let rafQueue: FrameRequestCallback[];
  let syncRaf: typeof window.requestAnimationFrame;
  let syncCancel: typeof window.cancelAnimationFrame;

  const runFrame = (): void => {
    const callbacks = rafQueue.splice(0);
    for (const cb of callbacks) cb(0);
  };

  const advisorFrame = (note: string) => ({
    type: "message_end",
    message: {
      role: "custom",
      customType: "advisor",
      content: "<advisory/>",
      details: { notes: [{ note, severity: "concern", advisor: "ops" }] },
    },
  });

  beforeEach(() => {
    rafQueue = [];
    syncRaf = window.requestAnimationFrame;
    syncCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback): number =>
      rafQueue.push(cb);
    window.cancelAnimationFrame = (): void => {};
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  afterEach(() => {
    window.requestAnimationFrame = syncRaf;
    window.cancelAnimationFrame = syncCancel;
    // Never leak a pending batch into the next test's state.
    runFrame();
  });

  it("coalesces a burst of transcript frames into one render commit", () => {
    // Fake timers own the delta batch's wake; the captured rAF stub still
    // models the frame callbacks (#481).
    vi.useFakeTimers();
    const commits: number[] = [];
    const unsub = h.useStore.subscribe((state, prev) => {
      if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items)
        commits.push(state.rpc[h.TAB]!.items.length);
    });
    try {
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "go" }] },
      });
      runFrame(); // lifecycle batch: commits on this frame
      expect(commits).toEqual([1]);
      store.handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "a" },
      });
      store.handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "b" },
      });
      // Nothing committed yet — the renderer stays free for input mid-burst.
      expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
      expect(rafQueue).toHaveLength(1);
      runFrame();
      // #481's discriminating assertion: the delta batch's rAF fast path ran
      // under the cap (the lifecycle commit above just painted), so unlike
      // the pre-#481 frame-exact flush this still commits nothing.
      expect(commits).toEqual([1]);
      vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      expect(commits).toEqual([1, 2]);
      const items = h.useStore.getState().rpc[h.TAB]!.items;
      expect(items[0]).toMatchObject({ kind: "user", text: "go" });
      expect(items[1]).toMatchObject({
        kind: "assistant",
        text: "ab",
        streaming: true,
      });
    } finally {
      unsub();
      vi.useRealTimers();
    }
  });

  it("commits each later burst separately with frame order preserved", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "q1" }] },
    });
    runFrame();
    store.handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "q2" }] },
    });
    expect(
      h.useStore.getState().rpc[h.TAB]!.items.map((i) => i.kind),
    ).toEqual(["user"]);
    runFrame();
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(items.map((i) => (i.kind === "user" ? i.text : ""))).toEqual([
      "q1",
      "q2",
    ]);
  });

  it("keeps control frames immediate while a transcript commit is pending", async () => {
    vi.useFakeTimers();
    try {
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "x" },
      });
      expect(rafQueue).toHaveLength(1);
      // A dialog request must not wait for the flush — omp blocks on its reply.
      store.handleRpcFrame(h.TAB, {
        type: "extension_ui_request",
        id: "e1",
        method: "confirm",
        title: "sure?",
      });
      expect(h.useStore.getState().rpc[h.TAB]!.extensionQueue).toHaveLength(1);
      // A command response also resolves without waiting for the flush.
      const cmd = store.rpcCommand(h.TAB, { type: "get_state" });
      h.respond(h.TAB, h.sent.pop()!.cmd, {});
      await expect(cmd).resolves.toBeDefined();
      expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);
      // The delta batch is capped (#481): its rAF fast path would be a
      // no-op, so the wake timer is what finally commits it.
      vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles running tools from the pending batch on process death", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
      args: { command: "make" },
    });
    // The card exists only in the pending batch.
    expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);
    store.handleRpcFrame(h.TAB, { type: "omp_ui_error", message: "process gone" });
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(items).toEqual([
      expect.objectContaining({
        kind: "tool",
        toolCallId: "t1",
        status: "aborted",
      }),
    ]);
    // The aborted commit landed immediately; the dead batch is gone.
    runFrame();
    expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
  });

  it("drops a pending batch on relaunch so stale frames cannot land", async () => {
    vi.useFakeTimers();
    try {
      h.useStore.setState({ state: h.stateWithRecord(null) });
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "old" },
      });
      expect(rafQueue).toHaveLength(1);
      h.mockBackend.restartSession.mockResolvedValueOnce(undefined);
      await store.restartSession(h.TAB);
      expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);
      // #481: the orphan delta batch also armed a wake timer. Disposal must
      // cancel it — advancing past the cap fires the wake at nothing.
      vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);
      runFrame();
      expect(h.useStore.getState().rpc[h.TAB]!.items).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("feeds the advisor reply watcher from the pending batch, not the commit", async () => {
    vi.useFakeTimers();
    try {
      h.useStore.setState({ rpc: { [h.TAB]: rpcTabState({ status: "running" }) } });
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, { type: "agent_end" });
      runFrame(); // commits only the "agent finished" marker
      store.handleRpcFrame(h.TAB, advisorFrame("Do it now"));
      // The advisory lives only in the pending batch — never flushed here.
      expect(
        h.useStore.getState().rpc[h.TAB]!.items.some((i) => i.kind === "advisory"),
      ).toBe(false);
      await vi.advanceTimersByTimeAsync(ADVISOR_REPLY_SETTLE_MS);
      await h.flushMicrotasks();
      const replies = h.sent.filter((s) => s.cmd.type === "prompt");
      expect(replies).toHaveLength(1);
      expect(String(replies[0]!.cmd.message)).toContain("Do it now");
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps a visible stream to one commit per TRANSCRIPT_FLUSH_MS", () => {
    vi.useFakeTimers();
    let commits = 0;
    const unsub = h.useStore.subscribe((state, prev) => {
      if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
    });
    try {
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "go" }] },
      });
      runFrame(); // lifecycle commit opens the paint
      // A 20 ms delta stream over 200 ms: pre-#481 each frame committed
      // (11 commits here); capped, at most two wakes fall in the window.
      for (let i = 0; i < 10; i++) {
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: String(i) },
        });
        vi.advanceTimersByTime(20);
        runFrame();
      }
      expect(commits).toBeLessThanOrEqual(3);
      vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      const assistant = h.useStore
        .getState()
        .rpc[h.TAB]!.items.find((i) => i.kind === "assistant");
      expect(assistant).toMatchObject({ text: "0123456789", streaming: true });
    } finally {
      unsub();
      vi.useRealTimers();
    }
  });

  it("commits the final text at message_end without waiting for the cap", () => {
    const store = h.useStore.getState();
    store.handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "go" }] },
    });
    // No runFrame, no timer advance: the deltas' batch is capped and stays
    // pending; the lifecycle message_end must force-flush it this tick.
    for (const delta of ["a", "b", "c"]) {
      store.handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta },
      });
    }
    store.handleRpcFrame(h.TAB, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "abc" }] },
    });
    const items = h.useStore.getState().rpc[h.TAB]!.items;
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect(items[1]).toMatchObject({ text: "abc", streaming: false });
  });

  it("keeps hidden-window streams unpainted and converges on the visible edge", () => {
    vi.useFakeTimers();
    let commits = 0;
    const unsub = h.useStore.subscribe((state, prev) => {
      if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
    });
    try {
      vi.stubGlobal("document", { hidden: true });
      const store = h.useStore.getState();
      // A hidden window paints nothing: stream frames, and let the wake
      // ticks run. The rAF fast path consumed on these frames skips via the
      // hidden guard; every wake skips too (re-arming), never commits.
      for (const delta of ["a", "b", "c"]) {
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta },
        });
        runFrame();
        vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      }
      expect(commits).toBe(0);
      // The visible edge: the batch is still pending, and the next wake (or,
      // in a real window, the first frame) converges it immediately.
      vi.stubGlobal("document", { hidden: false });
      vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
      expect(commits).toBe(1);
      const assistant = h.useStore
        .getState()
        .rpc[h.TAB]!.items.find((i) => i.kind === "assistant");
      expect(assistant).toMatchObject({ text: "abc" });
    } finally {
      unsub();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("caps tool partial output but settles the card at once", () => {
    vi.useFakeTimers();
    let commits = 0;
    const unsub = h.useStore.subscribe((state, prev) => {
      if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
    });
    try {
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "tool_execution_start",
        toolCallId: "t1",
        toolName: "bash",
        args: { command: "make" },
      });
      runFrame(); // lifecycle: the running card commits at once
      expect(commits).toBe(1);
      for (let i = 1; i <= 6; i++) {
        store.handleRpcFrame(h.TAB, {
          type: "tool_execution_update",
          toolCallId: "t1",
          partialResult: { content: [{ type: "text", text: `line ${i}` }] },
        });
        vi.advanceTimersByTime(20);
        runFrame();
      }
      // 120 ms of updates fit at most two capped commits (start included).
      expect(commits).toBeLessThanOrEqual(3);
      // Settling the card is lifecycle: it force-flushes the capped batch,
      // so the done state and the last partial land with no timer advance.
      store.handleRpcFrame(h.TAB, {
        type: "tool_execution_end",
        toolCallId: "t1",
        result: { content: [{ type: "text", text: "built" }] },
      });
      const tool = h.useStore
        .getState()
        .rpc[h.TAB]!.items.find((i) => i.kind === "tool");
      expect(tool).toMatchObject({ status: "done", resultText: "built" });
    } finally {
      unsub();
      vi.useRealTimers();
    }
  });

  // Phase 1 (performance plan): the #481 hold extends from the hidden window
  // to any tab whose DOM is not painting. Lifecycle paths stay ungated.
  describe("tab painting gate (performance plan Phase 1)", () => {
    it("holds delta batches for a non-painting tab across several wakes", () => {
      vi.useFakeTimers();
      let commits = 0;
      const unsub = h.useStore.subscribe((state, prev) => {
        if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
      });
      try {
        h.useStore.getState().setTabPainting(h.TAB, false);
        const store = h.useStore.getState();
        for (const delta of ["a", "b", "c"]) {
          store.handleRpcFrame(h.TAB, {
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta },
          });
          runFrame();
          vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
        }
        expect(commits).toBe(0);
      } finally {
        unsub();
        vi.useRealTimers();
      }
    });

    it("still force-flushes a non-delta frame landing on a held delta batch", () => {
      // Path (a) unchanged: settled state never waits, painting or not.
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "go" }] },
      });
      runFrame();
      h.useStore.getState().setTabPainting(h.TAB, false);
      for (const delta of ["a", "b"]) {
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta },
        });
      }
      store.handleRpcFrame(h.TAB, {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "ab" }] },
      });
      const items = h.useStore.getState().rpc[h.TAB]!.items;
      expect(items.map((i) => i.kind)).toEqual(["user", "assistant"]);
      expect(items[1]).toMatchObject({ text: "ab", streaming: false });
    });

    it("commits a standalone lifecycle frame on a non-painting tab at its scheduled frame", () => {
      // Path (b) unchanged: armLifecycleBatch is not gated.
      h.useStore.getState().setTabPainting(h.TAB, false);
      const store = h.useStore.getState();
      store.handleRpcFrame(h.TAB, {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "go" }] },
      });
      expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(0);
      runFrame();
      expect(h.useStore.getState().rpc[h.TAB]!.items).toHaveLength(1);
    });

    it("painting edge flushes held deltas and fires the deferred usage refresh once", () => {
      vi.useFakeTimers();
      let commits = 0;
      const unsub = h.useStore.subscribe((state, prev) => {
        if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
      });
      try {
        h.useStore.setState({
          rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
        });
        h.useStore.getState().setTabPainting(h.TAB, false);
        const store = h.useStore.getState();
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "a" },
        });
        store.handleRpcFrame(h.TAB, {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "a" }] },
        });
        // The lifecycle flush above is path (a); the running-turn usage read
        // was held for the non-painting tab.
        expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
        h.useStore.getState().setTabPainting(h.TAB, true);
        // Same-tick commit of whatever batch remained, and exactly one refresh.
        vi.advanceTimersByTime(2_100);
        expect(commits).toBeGreaterThan(0);
        expect(h.sent.filter((s) => s.cmd.type === "get_state")).toHaveLength(1);
        expect(
          h.sent.filter((s) => s.cmd.type === "get_session_stats"),
        ).toHaveLength(1);
      } finally {
        unsub();
        vi.useRealTimers();
      }
    });

    it("a held usage refresh fires on its own trailing timer and collapses repeats", () => {
      vi.useFakeTimers();
      try {
        h.useStore.setState({
          rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
        });
        h.useStore.getState().setTabPainting(h.TAB, false);
        const end = (text: string) =>
          h.useStore.getState().handleRpcFrame(h.TAB, {
            type: "message_end",
            message: { role: "assistant", content: [{ type: "text", text }] },
          });
        end("a");
        vi.advanceTimersByTime(1_000);
        end("b"); // re-arms the single trailing timer, replacing the held read
        expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
        vi.advanceTimersByTime(2_100);
        expect(h.sent.filter((s) => s.cmd.type === "get_state")).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("discardTabRuntime drops the painting record and any held refresh", () => {
      vi.useFakeTimers();
      try {
        h.useStore.setState({
          rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
        });
        h.useStore.getState().setTabPainting(h.TAB, false);
        h.useStore.getState().handleRpcFrame(h.TAB, {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "a" }] },
        });
        expect(isTabPainting(h.TAB)).toBe(false);
        createMachinery(
          h.useStore.setState,
          h.useStore.getState,
          h.useStore,
        ).discardTabRuntime(h.TAB);
        expect(isTabPainting(h.TAB)).toBe(true);
        vi.advanceTimersByTime(3_000);
        expect(h.sent.some((s) => s.cmd.type === "get_state")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("an unregistered tab defaults to painting: deltas commit at the cap", () => {
      // The map's default, not a set's absence: nothing ever reported for
      // this tab, so it behaves exactly as shipped.
      vi.useFakeTimers();
      let commits = 0;
      const unsub = h.useStore.subscribe((state, prev) => {
        if (state.rpc[h.TAB]?.items !== prev.rpc[h.TAB]?.items) commits++;
      });
      try {
        const store = h.useStore.getState();
        store.handleRpcFrame(h.TAB, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "a" },
        });
        vi.advanceTimersByTime(h.TRANSCRIPT_FLUSH_MS);
        expect(commits).toBe(1);
      } finally {
        unsub();
        vi.useRealTimers();
      }
    });
  });
});

describe("live stream-stall indicator (issue #228)", () => {
  const BLOCK_EVENTS = [
    "text_start",
    "text_end",
    "thinking_start",
    "thinking_end",
  ] as const;

  const BLOCK_LABELS = [
    "text block started",
    "text block complete",
    "thinking block started",
    "thinking block complete",
  ] as const;

  beforeEach(() => {
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });
  });

  /** agent_start plus an open assistant response: the stall gate is armed. */
  const openAssistant = (): void => {
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "turn_start" });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "assistant" },
    });
  };

  afterEach(() => {
    // Terminate any armed interval before the fake clock is discarded; a
    // stale map entry would block re-arming in a later test.
    if (vi.isFakeTimers()) {
      h.useStore.setState({ rpc: {} });
      vi.advanceTimersByTime(1_000);
    }
    vi.useRealTimers();
  });

  it("pins the 60s threshold and 1Hz tick from the plan", () => {
    expect(h.STREAM_STALL_THRESHOLD_MS).toBe(60_000);
    expect(h.STREAM_STALL_TICK_MS).toBe(1_000);
  });

  it("arms at the threshold and ticks once per second", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    vi.advanceTimersByTime(2_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS + 2_000,
    );
  });

  it("clears within one tick when a model-stream frame resumes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    });
    vi.advanceTimersByTime(1_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
  });

  it("classifies each block start/end event as its own checkpoint", () => {
    vi.useFakeTimers();
    for (const [i, type] of BLOCK_EVENTS.entries()) {
      // A distinct time per event: an unclassified event would leave the
      // previous checkpoint in place and fail both assertions.
      vi.setSystemTime(1_000_000 + i * 10_000);
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type, contentIndex: 0 },
      });
      expect(peekTabRuntime(h.TAB)?.streamCheckpoint).toMatchObject({
        at: 1_000_000 + i * 10_000,
        label: BLOCK_LABELS[i],
      });
    }
  });

  it("publishes whole-second (floor) values for off-boundary checkpoints", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    // The response opens 37ms after the interval armed, so every 1s tick
    // boundary sees an off-boundary silence (ceil would overstate it).
    vi.advanceTimersByTime(37);
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "assistant" },
    });
    // Until the first tick that reaches the threshold (silence 30,963ms).
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS + 963);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
  });

  it("block start/end frames reset the silence clock mid-stall", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    for (const type of BLOCK_EVENTS) {
      // Each classified block event restarts the silence clock...
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type, contentIndex: 0 },
      });
      vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
      expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
        h.STREAM_STALL_THRESHOLD_MS,
      );
      // ...and the next frame clears the indicator within one tick.
      h.useStore.getState().handleRpcFrame(h.TAB, {
        type: "message_update",
        assistantMessageEvent: { type, contentIndex: 0 },
      });
      vi.advanceTimersByTime(1_000);
      expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    }
  });

  it("keeps ticking while an auto-retry notice is on screen", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    // omp gives up and schedules a retry: the #100 notice lands...
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 10,
      delayMs: 2000,
      errorMessage:
        "OpenAI responses stream stalled while waiting for the next event",
    });
    // ...and the live indicator keeps ticking on the same clock (the retry
    // frame does not reset it).
    vi.advanceTimersByTime(1_000);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.streamStallMs).toBe(h.STREAM_STALL_THRESHOLD_MS + 1_000);
    expect(tab.items.at(-1)).toMatchObject({ kind: "notice", level: "warn" });
  });

  it("never arms during local tool execution, then re-arms on the next response", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_end",
      message: { role: "assistant" },
    });
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
    });
    vi.advanceTimersByTime(60_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    // The next assistant response in the same run re-arms the clock:
    // every frame while "running" defensively arms it.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "assistant" },
    });
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
  });

  it("agent_end clears the field and stops the clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.streamStallMs).toBeUndefined();
    expect(tab.status).toBe("ready");
    // The clock is stopped: no re-arm, no re-patch, ever.
    vi.advanceTimersByTime(120_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
  });

  it("relaunch resets the field and the checkpoint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    h.useStore.setState({ state: h.stateWithRecord(null) });
    openAssistant();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    expect(peekTabRuntime(h.TAB)?.streamCheckpoint).toBeDefined();
    // The explicit stop is observable without advancing the clock: the armed
    // interval is gone the moment the relaunch lands (self-termination would
    // only remove it on the next tick).
    const timersBefore = vi.getTimerCount();
    h.mockBackend.restartSession.mockResolvedValueOnce(undefined);
    await h.useStore.getState().restartSession(h.TAB);
    expect(vi.getTimerCount()).toBe(timersBefore - 1);
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.status).toBe("starting");
    expect(tab.streamStallMs).toBeUndefined();
    expect(peekTabRuntime(h.TAB)?.streamCheckpoint).toBeUndefined();
    // The clock is stopped: nothing can re-arm it while "starting".
    vi.advanceTimersByTime(120_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
  });

  it("does not bump the reactive rpc map on a pure token delta (#1286)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    // First delta clears requestStartedAt (#1625); subsequent pure token deltas must not bump rpc.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    });
    const beforeRpc = h.useStore.getState().rpc;
    const beforeTab = beforeRpc[h.TAB];
    const checkpointBefore = peekTabRuntime(h.TAB)?.streamCheckpoint;

    vi.setSystemTime(1_000_500);
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hello" },
    });

    expect(h.useStore.getState().rpc).toBe(beforeRpc);
    expect(h.useStore.getState().rpc[h.TAB]).toBe(beforeTab);
    expect(peekTabRuntime(h.TAB)?.streamCheckpoint).not.toEqual(checkpointBefore);
    expect(peekTabRuntime(h.TAB)?.streamCheckpoint).toMatchObject({
      at: 1_000_500,
      label: "streaming text",
    });
  });

  it("does not claim a stall before it has seen a checkpoint (late joiner)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    // A client that joined mid-response: the transcript shows an open
    // assistant, but this client has seen no model-stream frame — it cannot
    // time what it never saw.
    h.useStore.setState((s) => {
      const t = s.rpc[h.TAB]!;
      return {
        rpc: {
          ...s.rpc,
          [h.TAB]: {
            ...t,
            items: [
              {
                kind: "assistant",
                id: "a-late",
                text: "",
                thinking: "",
                narration: "",
                streaming: true,
              },
            ],
          },
        },
      };
    });
    vi.advanceTimersByTime(60_000);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    // The first frame this client sees sets the clock — and arms it.
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    });
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
  });

  it("omp_ui_error clears the field and sets the error status", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    openAssistant();
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(h.useStore.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "omp_ui_error",
      message: "boom",
    });
    const tab = h.useStore.getState().rpc[h.TAB]!;
    expect(tab.streamStallMs).toBeUndefined();
    expect(tab.status).toBe("error");
  });

  it("silent process death stops the clock and clears the field", async () => {
    // A fresh module: init latches per evaluation, and the shell-routing
    // suite already owns the shared module's listener captures.
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.resetModules();
    const { useStore: fresh } = await import("../../store");
    fresh.setState({ rpc: { [h.TAB]: rpcTabState() } });
    fresh.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    fresh.getState().handleRpcFrame(h.TAB, { type: "turn_start" });
    fresh.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "assistant" },
    });
    const init = fresh.getState().init();
    // No tool cards were running — the pure-text-stall shape.
    const exitCb = h.mockBackend.onPtyExit.mock.calls[0]![0] as (
      tabId: string,
      code: number,
    ) => void;
    await init;
    vi.advanceTimersByTime(h.STREAM_STALL_THRESHOLD_MS);
    expect(fresh.getState().rpc[h.TAB]!.streamStallMs).toBe(
      h.STREAM_STALL_THRESHOLD_MS,
    );
    exitCb(h.TAB, 1);
    expect(fresh.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
    expect(fresh.getState().exited[h.TAB]).toBe(1);
    vi.advanceTimersByTime(120_000);
    expect(fresh.getState().rpc[h.TAB]!.streamStallMs).toBeUndefined();
  });
});


describe("live retry and requestStartedAt lifecycle (issue #1625)", () => {
  it("tracks liveRetry on auto_retry_start and clears on auto_retry_end, message_update, message_end, and agent_end", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    h.useStore.setState({ rpc: { [h.TAB]: rpcTabState() } });

    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_start" });
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "turn_start" });
    expect(h.useStore.getState().rpc[h.TAB]!.requestStartedAt).toBe(1_000_000);

    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "auto_retry_start",
      attempt: 2,
      maxAttempts: 5,
      delayMs: 12_000,
      errorMessage: "HTTP 529 overloaded",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.liveRetry).toMatchObject({
      startedAt: 1_000_000,
      attempt: 2,
      maxAttempts: 5,
      delayMs: 12_000,
      status: 529,
    });

    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "auto_retry_end",
      success: true,
      attempt: 2,
      retryErrors: [],
    });
    expect(h.useStore.getState().rpc[h.TAB]!.liveRetry).toBeUndefined();

    // Re-arm and verify message_update clears liveRetry
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 5_000,
      errorMessage: "503 unavailable",
    });
    expect(h.useStore.getState().rpc[h.TAB]!.liveRetry?.status).toBe(503);

    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "hi" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.liveRetry).toBeUndefined();
    expect(h.useStore.getState().rpc[h.TAB]!.requestStartedAt).toBeUndefined();

    // message_start (assistant) stamps requestStartedAt and terminal agent_end clears it
    vi.setSystemTime(1_005_000);
    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "assistant" },
    });
    expect(h.useStore.getState().rpc[h.TAB]!.requestStartedAt).toBe(1_005_000);
    h.useStore.getState().handleRpcFrame(h.TAB, { type: "agent_end" });
    expect(h.useStore.getState().rpc[h.TAB]!.requestStartedAt).toBeUndefined();
    expect(h.useStore.getState().rpc[h.TAB]!.liveRetry).toBeUndefined();
  });
});

// Exchange-receipt spawn reads (issue #1653): the receipts grow to include
// spawned agents' edits once their transcripts are whole — never while a
// child still runs, and never twice.
describe("exchange receipt spawn reads (issue #1653)", () => {
  const SPAWN_TAB = `${h.TAB}-spawns-1653`;

  const taskHost = (opts: { async?: boolean; ids?: string[] } = {}): RenderItem => ({
    kind: "tool",
    id: "task-host",
    toolCallId: "task-host-call",
    name: "task",
    args: {},
    status: "done",
    taskSpawns: (opts.ids ?? ["spawn-A"]).map((id, index) => ({ index, id })),
    ...(opts.async === true ? { taskAsync: true } : {}),
  });

  const spawnReads = () =>
    h.sent.filter(({ cmd }) => cmd.type === "get_subagent_messages" && cmd.subagentId !== undefined);

  // A settled child run: an edit with a real diff. An empty transcript is
  // deliberately NOT a settle answer (the flush-race retry rule, #1653).
  const CHILD_MESSAGES = {
    messages: [
      { role: "assistant", content: [{ type: "toolCall", id: "e1", name: "edit", arguments: {} }] },
      {
        role: "toolResult",
        toolCallId: "e1",
        content: [],
        isError: false,
        details: { path: "src/child.ts", op: "update", diff: "+1|x\n-2|y" },
      },
    ],
  };

  function publishJobs(
    revision: number,
    running: object[],
    recent: object[],
  ): void {
    h.useStore.getState().handleRpcFrame(SPAWN_TAB, {
      type: "extension_ui_request",
      id: `jobs-1653-${revision}`,
      method: "setStatus",
      statusKey: ASYNC_JOBS_STATUS_KEY,
      statusText: JSON.stringify({
        version: ASYNC_JOBS_SNAPSHOT_VERSION,
        processKey: "omp-ui-proc-1653",
        revision,
        available: true,
        unavailable: null,
        canInspect: true,
        canCancel: true,
        canCancelNested: false,
        running,
        recent,
        rootId: null,
        agents: [],
        result: null,
      }),
    });
  }

  const taskJob = (status: string, agentId: string): object => ({
    id: agentId,
    type: "task",
    status,
    label: "l",
    command: null,
    cwd: null,
    startTime: 0,
    endTime: null,
    agentId,
    ownerId: null,
    pids: [],
    exitCode: null,
    outputTail: "",
    outputTruncated: false,
    widget: null,
    completionPercent: null,
    stage: null,
    intent: null,
    caption: null,
    outputFile: null,
  });

  const setTab = (items: RenderItem[]): void => {
    h.useStore.setState({ rpc: { [SPAWN_TAB]: rpcTabState({ items }) } });
  };

  beforeEach(() => {
    resetSpawnChangesForTests();
  });

  it("a settled sync task end reads one transcript per spawn id", async () => {
    setTab([]);
    h.useStore.getState().handleRpcFrame(SPAWN_TAB, {
      type: "tool_execution_end",
      toolCallId: "task-host-call",
      toolName: "task",
      isError: false,
      result: { content: [], details: { progress: [{ index: 0, id: "spawn-A" }, { index: 1, id: "spawn-B" }] } },
    });
    await h.flushMicrotasks();
    expect(spawnReads().map(({ cmd }) => cmd.subagentId).sort()).toEqual(["spawn-A", "spawn-B"]);
    for (const { cmd } of spawnReads()) h.respond(SPAWN_TAB, cmd, CHILD_MESSAGES);
    await h.flushMicrotasks();
    // Cached ids never re-read; the host card keeps its spawns after the touch.
    h.sent.splice(0);
    h.useStore.getState().handleRpcFrame(SPAWN_TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(spawnReads()).toEqual([]);
    const items = h.useStore.getState().rpc[SPAWN_TAB]!.items;
    const host = items.find((i) => i.kind === "tool" && i.name === "task") as ToolItem;
    expect(host.taskSpawns?.map((s) => s.id)).toEqual(["spawn-A", "spawn-B"]);
  });

  it("an errored task end reads nothing", async () => {
    setTab([]);
    h.useStore.getState().handleRpcFrame(SPAWN_TAB, {
      type: "tool_execution_end",
      toolCallId: "task-host-call",
      toolName: "task",
      isError: true,
      result: { content: [], details: { progress: [{ index: 0, id: "spawn-A" }] } },
    });
    await h.flushMicrotasks();
    expect(spawnReads()).toEqual([]);
  });

  it("a jobs snapshot with a completed task job reads each async spawn; running-only reads none", async () => {
    setTab([taskHost({ async: true, ids: ["spawn-A", "spawn-B"] })]);
    // Running children: their transcripts are partial, so nothing reads.
    publishJobs(1, [taskJob("running", "spawn-A"), taskJob("running", "spawn-B")], []);
    await h.flushMicrotasks();
    expect(spawnReads()).toEqual([]);
    // Terminal jobs: the children are whole, one quiet read per id.
    publishJobs(2, [], [taskJob("completed", "spawn-A"), taskJob("cancelled", "spawn-B")]);
    await h.flushMicrotasks();
    expect(spawnReads().map(({ cmd }) => cmd.subagentId).sort()).toEqual(["spawn-A", "spawn-B"]);
    for (const { cmd } of spawnReads()) h.respond(SPAWN_TAB, cmd, CHILD_MESSAGES);
    await h.flushMicrotasks();
    // A later snapshot re-triggers the read pass; cached ids send nothing new.
    h.sent.splice(0);
    publishJobs(3, [], [taskJob("completed", "spawn-A"), taskJob("cancelled", "spawn-B")]);
    await h.flushMicrotasks();
    expect(spawnReads()).toEqual([]);
  });
});

describe("council subagent subscription escalation and marker suppression", () => {
  const TAB = "tab-council-sub";

  const setTab = (items: RenderItem[] = [], extra: Partial<RpcTabState> = {}) => {
    h.useStore.setState({
      rpc: {
        [TAB]: rpcTabState({
          status: "running",
          busy: true,
          subagentAckLevel: "progress",
          items,
          ...extra,
        }),
      },
    });
    h.sent.splice(0);
  };

  const subscriptionLevels = () =>
    h.sent
      .filter((s) => s.tabId === TAB && s.cmd.type === "set_subagent_subscription")
      .map((s) => s.cmd.level);

  it("escalates to events while a council wave runs and drops back to progress when settled", async () => {
    setTab([]);
    h.useStore.getState().handleRpcFrame(TAB, {
      type: "tool_execution_start",
      toolCallId: "council-call-1",
      toolName: "task",
      args: {
        context: "omp-ui council review.",
        tasks: [{ name: "council-opus", agent: COUNCIL_AGENT, model: "anthropic/claude-opus-4-6", task: "review" }],
      },
    });
    await h.flushMicrotasks();
    expect(subscriptionLevels()).toEqual(["events"]);
    const escalateCmd = h.sent.find((s) => s.cmd.type === "set_subagent_subscription")!.cmd;
    h.respond(TAB, escalateCmd, {});
    await h.flushMicrotasks();
    expect(h.useStore.getState().rpc[TAB]!.subagentAckLevel).toBe("events");

    // Settle the task synchronously and finish the turn: subscription drops back to progress
    h.sent.splice(0);
    h.useStore.getState().handleRpcFrame(TAB, {
      type: "tool_execution_end",
      toolCallId: "council-call-1",
      toolName: "task",
      isError: false,
      result: { content: [], details: { results: [{ index: 0, id: "sp-opus", status: "completed" }] } },
    });
    h.useStore.getState().handleRpcFrame(TAB, { type: "agent_end" });
    await h.flushMicrotasks();
    expect(subscriptionLevels()).toEqual(["progress"]);
  });

  it("suppresses generic subagent omp-ui-council markers when a council task card is present, while keeping subagentItems updated", () => {
    const councilCard: ToolItem = {
      kind: "tool",
      id: "council-call-2",
      toolCallId: "council-call-2",
      name: "task",
      args: {
        context: "omp-ui council review.",
        tasks: [{ name: "council-opus", agent: COUNCIL_AGENT, model: "anthropic/claude-opus-4-6", task: "review" }],
      },
      status: "done",
      taskAsync: true,
    };
    setTab([councilCard]);
    h.useStore.getState().handleRpcFrame(TAB, {
      type: "subagent_progress",
      payload: {
        id: "sp-opus",
        agent: COUNCIL_AGENT,
        status: "running",
        progress: { agent: COUNCIL_AGENT, status: "running" },
      },
    });
    const tab = h.useStore.getState().rpc[TAB]!;
    expect(tab.items.some((i) => i.kind === "marker" && i.label.includes(COUNCIL_AGENT))).toBe(false);
    expect(tab.subagentMarkers.get("sp-opus")).toBe(`subagent ${COUNCIL_AGENT}: running`);

    // Ordinary non-council subagents still emit markers unchanged
    h.useStore.getState().handleRpcFrame(TAB, {
      type: "subagent_progress",
      payload: {
        id: "sp-scout",
        agent: "scout",
        status: "running",
      },
    });
    expect(
      h.useStore.getState().rpc[TAB]!.items.some(
        (i) => i.kind === "marker" && i.label === "subagent scout: running",
      ),
    ).toBe(true);
  });

  it("does not flip-flop subagentMarkers or append markers on subagent_event while still updating subagentItems", () => {
    const councilCard: ToolItem = {
      kind: "tool",
      id: "council-call-3",
      toolCallId: "council-call-3",
      name: "task",
      args: {
        context: "omp-ui council review.",
        tasks: [{ name: "council-gemini", agent: COUNCIL_AGENT, model: "google/gemini-3", task: "review" }],
      },
      status: "done",
      taskAsync: true,
    };
    setTab([councilCard]);

    const dispatch = (frame: Record<string, unknown>) =>
      h.useStore.getState().handleRpcFrame(TAB, frame);

    dispatch({
      type: "subagent_lifecycle",
      payload: { id: "council-gemini", agent: COUNCIL_AGENT, status: "started" },
    });
    for (let i = 0; i < 3; i += 1) {
      dispatch({
        type: "subagent_progress",
        payload: {
          index: 0,
          agent: COUNCIL_AGENT,
          progress: { id: "council-gemini", status: "running" },
        },
      });
      dispatch({
        type: "subagent_event",
        payload: {
          id: "council-gemini",
          event: {
            type: "tool_execution_start",
            toolCallId: `cg-tool-${i}`,
            toolName: "read",
            args: { path: `file-${i}.ts` },
          },
        },
      });
    }

    const councilTab = h.useStore.getState().rpc[TAB]!;
    expect(councilTab.items.filter((i) => i.kind === "marker")).toEqual([]);
    expect(councilTab.subagentMarkers.get("council-gemini")).toBe(
      `subagent ${COUNCIL_AGENT}: running`,
    );
    expect(
      councilTab.subagentItems["council-gemini"]?.some(
        (i) => i.kind === "tool" && i.name === "read",
      ),
    ).toBe(true);

    // Non-council subagent: genuine lifecycle/progress transitions still stamp
    // once per state, and interleaved subagent_event never clears the coalescing key.
    dispatch({
      type: "subagent_lifecycle",
      payload: { id: "s1", agent: "scout", status: "started" },
    });
    dispatch({
      type: "subagent_progress",
      payload: { index: 0, agent: "scout", progress: { id: "s1", status: "running" } },
    });
    dispatch({
      type: "subagent_event",
      payload: {
        id: "s1",
        event: {
          type: "tool_execution_start",
          toolCallId: "s1-tool-1",
          toolName: "read",
          args: { path: "scout.ts" },
        },
      },
    });
    dispatch({
      type: "subagent_progress",
      payload: { index: 0, agent: "scout", progress: { id: "s1", status: "running" } },
    });

    const tab = h.useStore.getState().rpc[TAB]!;
    expect(
      tab.items.filter((i) => i.kind === "marker").map((i) => (i.kind === "marker" ? i.label : "")),
    ).toEqual(["subagent scout: started", "subagent scout: running"]);
    expect(tab.subagentMarkers.get("s1")).toBe("subagent scout: running");
    expect(
      tab.subagentItems["s1"]?.some((i) => i.kind === "tool" && i.name === "read"),
    ).toBe(true);
  });
});

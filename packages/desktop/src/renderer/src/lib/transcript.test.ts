import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findMatches,
  historyToItems,
  isAdvisorMessage,
  itemSearchText,
  latestThinkingTitle,
  markerItem,
  noticeItem,
  parsePartialArgs,
  parseShellFork,
  preExchange,
  reduceEvent,
  reduceEventsBatch,
  settleRunningItems,
  shellOutputFields,
  type AssistantItem,
  type RenderItem,
  type ToolItem,
} from "./transcript";
import { withDocumentContext } from "./document-context";
import { withArtifactReferenceContext, withArtifactRefreshContext } from "@omp-ui/core/artifact-references";
import type { ArtifactReference, ArtifactRefreshEntry } from "@omp-ui/core/artifacts";
import { FLEET_WAKE_CUSTOM_TYPE } from "@omp-ui/core/fleet-wake";
import {
  AGENT_KILL_LABEL,
  GENERIC_ABORT_SENTINEL,
  OMP_ERROR_FLAG_ABORT,
  OMP_ERROR_FLAG_SILENT_ABORT,
  OMP_ERROR_FLAG_USER_INTERRUPT,
  SILENT_ABORT_MARKER,
  USER_INTERRUPT_LABEL,
} from "@omp-ui/core/assistant-abort";

afterEach(() => {
  vi.restoreAllMocks();
});

function assistant(items: RenderItem[]): AssistantItem | undefined {
  return items.find((i): i is AssistantItem => i.kind === "assistant");
}

function tool(items: RenderItem[], toolCallId: string): ToolItem | undefined {
  return items.find((i): i is ToolItem => i.kind === "tool" && i.toolCallId === toolCallId);
}

describe("web_search provider failures", () => {
  const failures = [
    { provider: "exa", label: "Exa", reason: "No sources", status: 204 },
    { provider: "brave", label: "Brave", reason: "Unavailable" },
  ];

  function project(details: unknown, isError: boolean, name = "web_search") {
    const content = [{ type: "text", text: isError ? "All providers failed" : "Fallback sources" }];
    const live = reduceEvent([], {
      type: "tool_execution_end", toolCallId: "search", toolName: name, isError,
      result: { content, details },
    });
    const history = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "search", name, arguments: {} }] },
      { role: "toolResult", toolCallId: "search", toolName: name, isError, content, details },
    ]);
    return [tool(live, "search")!, tool(history, "search")!];
  }

  it.each([false, true])("preserves verdict with diagnostics, isError=%s", (isError) => {
    for (const item of project({ failures }, isError)) {
      expect(item).toMatchObject({
        providerFailures: failures,
        status: isError ? "error" : "done",
        resultText: isError ? "All providers failed" : "Fallback sources",
      });
    }
  });

  it("uses the matched search card when completion omits the tool name", () => {
    const started = reduceEvent([], { type: "tool_execution_start", toolCallId: "search", toolName: "web_search" });
    const ended = reduceEvent(started, {
      type: "tool_execution_end", toolCallId: "search",
      result: { content: [{ type: "text", text: "Fallback sources" }], details: { failures } },
    });
    expect(tool(ended, "search")).toMatchObject({ name: "web_search", status: "done", providerFailures: failures });
  });

  it.each([undefined, {}, { failures: "foreign" }, { failures: [null, { reason: "bad" }] }])(
    "keeps legacy and malformed results undecorated %j", (details) => {
      for (const item of project(details, false)) {
        expect(item.status).toBe("done");
        expect("providerFailures" in item).toBe(false);
      }
    },
  );

  it("does not interpret another tool's failures as search diagnostics", () => {
    for (const item of project({ failures }, true, "bash")) {
      expect(item.status).toBe("error");
      expect("providerFailures" in item).toBe(false);
    }
  });
});

const RESOLVED_DIRECTORY_TEXT =
  "Check @packages/desktop/src/renderer/src\n\n" +
  '<file path="packages/desktop/src/renderer/src">\ncomponents/\nlib/\n</file>';

const ONE_IMAGE_CONTEXT =
  "[omp-ui attachment routing: For tool calls, this prompt's attached image is available as attachment://1. Attachment handles restart at 1 for each prompt.]";
const TWO_IMAGE_CONTEXT =
  "[omp-ui attachment routing: For tool calls, this prompt's attached images are available as attachment://1, attachment://2. Attachment handles restart at 1 for each prompt.]";

describe("reduceEvent message lifecycle", () => {
  it("streams user → assistant text deltas → end", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "hello" }] },
    });
    items = reduceEvent(items, { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "Hi" },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: " there" },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", delta: "hmm" },
    });
    items = reduceEvent(items, { type: "message_end", message: { role: "assistant" } });

    expect(items[0]).toMatchObject({ kind: "user", text: "hello" });
    const a = assistant(items);
    expect(a).toMatchObject({ text: "Hi there", thinking: "hmm", streaming: false });
  });

  it("keeps image blocks on a pasted user message", () => {
    // The shape omp actually emits: images follow the single text block, and
    // omp re-encodes on ingest, so a pasted PNG comes back as webp.
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: `what colour?\n\n${TWO_IMAGE_CONTEXT}` },
          { type: "image", data: "AAAB", mimeType: "image/webp" },
          { type: "image", data: "AAAC", mimeType: "image/png" },
        ],
      },
    });
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "what colour?",
      images: [
        { data: "AAAB", mimeType: "image/webp" },
        { data: "AAAC", mimeType: "image/png" },
      ],
    });
  });

  it("carries images but hides routing context on a text-free user message", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: ONE_IMAGE_CONTEXT },
          { type: "image", data: "AAAB", mimeType: "image/png" },
        ],
      },
    });
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "",
      images: [{ data: "AAAB", mimeType: "image/png" }],
    });
  });

  it("leaves images undefined on a text-only message", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "plain" }] },
    });
    expect(items[0]).not.toHaveProperty("images");
  });

  it("drops an image block with no data rather than rendering a broken img", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: "x" }, { type: "image", mimeType: "image/png" }],
      },
    });
    expect(items[0]).not.toHaveProperty("images");
  });

  it("keeps mismatched attachment routing prose visible", () => {
    const text = `inspect\n\n${TWO_IMAGE_CONTEXT}`;
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text },
          { type: "image", data: "AAAB", mimeType: "image/png" },
        ],
      },
    });
    expect(items[0]).toMatchObject({ kind: "user", text });
  });

  it("creates a streaming item when deltas arrive without message_start", () => {
    const items = reduceEvent([], {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "orphan" },
    });
    expect(assistant(items)).toMatchObject({ text: "orphan", streaming: true });
  });

  it("renders a completed assistant message from message_end alone", () => {
    const items = reduceEvent([], {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "final" }] },
    });
    expect(assistant(items)).toMatchObject({ text: "final", streaming: false });
  });

  it("accepts string content as well as blocks", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: { role: "user", content: "plain string" },
    });
    expect(items[0]).toMatchObject({ kind: "user", text: "plain string" });
  });

  it("separates resolved file context from live user prose", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: RESOLVED_DIRECTORY_TEXT }],
      },
    });
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "Check @packages/desktop/src/renderer/src",
      fileMentions: ["packages/desktop/src/renderer/src"],
    });
  });

  it("separates the attached-documents block from live user prose", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: withDocumentContext("summarize this", [
              { name: "spec.pdf", path: "/tmp/omp-ui-attach/aaa.pdf" },
            ]),
          },
        ],
      },
    });
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "summarize this",
      documents: [{ name: "spec.pdf", path: "/tmp/omp-ui-attach/aaa.pdf" }],
    });
  });

  it("parses both file blocks and documents from one steer message", () => {
    // The wire order the steer path composes: prose, file block, doc block.
    // The mention splitter anchors its close at end-of-text, so the doc
    // block must not defeat it.
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: withDocumentContext(RESOLVED_DIRECTORY_TEXT, [
              { name: "spec.pdf", path: "/tmp/omp-ui-attach/aaa.pdf" },
            ]),
          },
        ],
      },
    });
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "Check @packages/desktop/src/renderer/src",
      fileMentions: ["packages/desktop/src/renderer/src"],
      documents: [{ name: "spec.pdf", path: "/tmp/omp-ui-attach/aaa.pdf" }],
    });
  });

  it("keeps malformed file-tag prose visible", () => {
    const text = 'Explain @a.ts\n\n<file path="elsewhere.ts">\nbody\n</file>';
    const items = reduceEvent([], {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text }] },
    });
    expect(items[0]).toMatchObject({ kind: "user", text });
    expect(items[0]).not.toHaveProperty("fileMentions");
  });

  describe("artifact refresh blocks", () => {
    const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const artifactRef: ArtifactReference = { version: 1, referenceId: uuid(2), ownerInstanceId: uuid(3), artifactId: uuid(4), codeRevisionId: uuid(5), dataSnapshotId: uuid(6), title: "Budget", machine: "desk-main", snapshotAt: "2026-11-09T06:00:00.000Z", includeData: false, manifestUri: `omp-ui://artifacts/reference/${uuid(2)}/manifest`, definitionUri: `omp-ui://artifacts/reference/${uuid(2)}/definition` };
    const refresh: ArtifactRefreshEntry = { version: 1, refreshRequestId: uuid(7), artifactId: uuid(4), title: "Budget", datasetIds: ["rows", "totals"] };

    function userPair(text: string): [RenderItem, RenderItem] {
      const content = [{ type: "text", text }];
      const live = reduceEvent([], { type: "message_start", message: { role: "user", content } });
      const history = historyToItems([{ role: "user", content }]);
      return [live[0]!, history[0]!];
    }

    it("projects the leading refresh block identically live and from history", () => {
      const wire = withArtifactRefreshContext(withArtifactReferenceContext("refresh the numbers", [artifactRef]), [refresh]);
      for (const item of userPair(wire)) {
        expect(item).toMatchObject({
          kind: "user",
          text: "refresh the numbers",
          artifactReferences: [artifactRef],
          artifactRefreshes: [refresh],
        });
        expect(item).not.toHaveProperty("legacyArtifactRefresh");
      }
    });

    it("synthesizes an entry for a legacy prompt with exactly one paired grant", () => {
      const legacy = `Refresh the requested datasets for this accepted artifact in this ordinary session.\nrows\ntotals\n<artifact refresh>\nrefresh-request: ${uuid(7)}\n</artifact refresh>`;
      for (const item of userPair(withArtifactReferenceContext(legacy, [artifactRef]))) {
        expect(item).toMatchObject({
          kind: "user",
          text: "",
          artifactReferences: [artifactRef],
          // The grant carries the artifact id the legacy wire never named.
          artifactRefreshes: [{ version: 1, refreshRequestId: uuid(7), artifactId: uuid(4), title: "Budget", datasetIds: [] }],
        });
        expect(item).not.toHaveProperty("legacyArtifactRefresh");
      }
    });

    it("keeps an unpaired legacy prompt a display-only marker", () => {
      const legacy = `Refresh the requested datasets for this accepted artifact in this ordinary session.\nrows\n<artifact refresh>\nrefresh-request: ${uuid(7)}\n</artifact refresh>`;
      for (const item of userPair(legacy)) {
        expect(item).toMatchObject({ kind: "user", text: "", legacyArtifactRefresh: { refreshRequestId: uuid(7) } });
        expect(item).not.toHaveProperty("artifactRefreshes");
      }
    });

    it("leaves a misplaced refresh block as prose on both sides", () => {
      const text = `quoting ${withArtifactRefreshContext("", [refresh])} back to you`;
      for (const item of userPair(text)) {
        expect(item).toMatchObject({ kind: "user", text });
        expect(item).not.toHaveProperty("artifactRefreshes");
      }
    });
  });

  it("extracts usage, model and timings from an assistant message_end", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "done" },
    });
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        model: "claude-opus-5",
        provider: "anthropic",
        stopReason: "stop",
        duration: 4200,
        ttft: 610,
        responseId: "resp-42",
        upstreamProvider: "anthropic-direct",
        usage: {
          input: 12,
          output: 34,
          cacheRead: 5,
          cacheWrite: 6,
          totalTokens: 57,
          cost: { input: 0.1, output: 0.2, total: 0.3 },
        },
        // Megabytes of raw provider response ride along on every message_end.
        providerPayload: { huge: "x".repeat(1000) },
      },
    });
    const a = assistant(items);
    expect(a).toMatchObject({
      text: "done",
      streaming: false,
      model: "claude-opus-5",
      provider: "anthropic",
      stopReason: "stop",
      durationMs: 4200,
      ttftMs: 610,
      responseId: "resp-42",
      upstreamProvider: "anthropic-direct",
    });
    expect(a?.usage).toEqual({
      input: 12,
      output: 34,
      cacheRead: 5,
      cacheWrite: 6,
      total: 57,
      cost: 0.3,
    });
    expect(a).not.toHaveProperty("providerPayload");
  });

  it("lifts the message timestamp onto the finished assistant item", () => {
    const timestamp = 1_754_404_327_000;
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, {
      type: "message_end",
      message: { role: "assistant", timestamp, content: [{ type: "text", text: "done" }] },
    });
    expect(assistant(items)).toMatchObject({ timestamp, streaming: false });
  });

  // issue #1337: omp ≥ 19.2 marks an unmet-soft-tool-requirement stop
  // errorFromAgentLoop; the transcript says so distinctly instead of leaving
  // it as a bare provider-error turn.
  it("appends omp's own notice text when the agent loop stopped the turn", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "working" },
    });
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage:
          "Soft tool requirement 'task' was not satisfied after 3 forced turns; aborting to avoid an unbounded force loop.",
        errorFromAgentLoop: true,
      },
    });
    const a = assistant(items);
    expect(a).toMatchObject({ stopReason: "error", errorFromAgentLoop: true });
    const notice = items.at(-1);
    expect(notice?.kind).toBe("notice");
    expect(notice).toMatchObject({
      level: "warn",
      text:
        "Soft tool requirement 'task' was not satisfied after 3 forced turns; aborting to avoid an unbounded force loop.",
    });
  });

  it("falls back to generic loop-stop copy when the message carries no text", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_end",
      message: { role: "assistant", content: [], stopReason: "error", errorFromAgentLoop: true },
    });
    const notice = items.at(-1);
    expect(notice?.kind).toBe("notice");
    if (notice?.kind !== "notice") throw new Error("expected a notice item");
    expect(notice.text).toContain("agent loop");
  });

  it("keeps a provider-error turn notice-free", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "Request failed: overloaded_error",
      },
    });
    expect(assistant(items)).not.toHaveProperty("errorFromAgentLoop");
    expect(items.some((i) => i.kind === "notice")).toBe(false);
  });

  it("replays a persisted agent-loop stop with the same notice", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "Soft tool requirement 'task' was not satisfied after 3 forced turns; aborting to avoid an unbounded force loop.",
        errorFromAgentLoop: true,
      },
    ]);
    expect(items[0]).toMatchObject({ kind: "assistant", errorFromAgentLoop: true });
    expect(items[1]).toMatchObject({
      kind: "notice",
      level: "warn",
      text: "Soft tool requirement 'task' was not satisfied after 3 forced turns; aborting to avoid an unbounded force loop.",
    });
  });

  it("replays the agent-loop-stop notice after the message's tool cards, as the live path streamed it", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }],
        stopReason: "error",
        errorMessage: "Soft tool requirement 'bash' was not satisfied after 3 forced turns.",
        errorFromAgentLoop: true,
      },
    ]);
    expect(items.map((i) => i.kind)).toEqual(["assistant", "tool", "notice"]);
  });
});

describe("reduceEvent tool executions", () => {
  it("runs start → end with diff and notes", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "edit",
      args: { path: "a.ts" },
    });
    expect(tool(items, "t1")).toMatchObject({ status: "running", name: "edit" });

    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t1",
      result: {
        content: [{ type: "text", text: "edited" }],
        details: { diff: "+1|x", notes: [{ note: "careful", severity: "concern", advisor: "sec" }] },
      },
    });
    const t = tool(items, "t1");
    expect(t).toMatchObject({ status: "done", resultText: "edited" });
    expect(t?.diff).toEqual([{ kind: "add", lineNum: 1, text: "x" }]);
    expect(t?.notes).toEqual([{ note: "careful", severity: "concern", advisor: "sec" }]);
  });

  it("carries parsed vault details onto omp-ui vault tool cards only", () => {
    const details = {
      vaultName: "Notes",
      vaultId: null,
      path: "omp-ui/Plain.md",
      action: "append",
      createdByOmpUi: false,
      title: "Plain",
      preview: "tail",
    };
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "v1", toolName: "omp-ui_vault_append" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "v1",
      result: { content: [{ type: "text", text: "appended" }], details },
    });
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "b1", toolName: "bash" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "b1",
      result: { content: [{ type: "text", text: "ok" }], details: { wallTimeMs: 5 } },
    });

    expect(tool(items, "v1")?.vault).toEqual(details);
    expect(tool(items, "b1")?.vault).toBeUndefined();
  });

  it("marks isError results as error", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "t2", toolName: "bash" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t2",
      isError: true,
      result: { content: [{ type: "text", text: "exit 1" }] },
    });
    expect(tool(items, "t2")?.status).toBe("error");
  });

  it("creates a done item for an unmatched end", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "ghost",
      result: { content: [] },
    });
    expect(tool(items, "ghost")).toMatchObject({ status: "done" });
  });

  it("carries image blocks from the end result onto the tool card", () => {
    // Issue #520: an eval screenshot or read-of-image must survive the live
    // tool_execution_end fold, not just the user-attachment path.
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "ti1", toolName: "eval" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "ti1",
      result: {
        content: [
          { type: "text", text: "captured frame" },
          { type: "image", data: "AAAB", mimeType: "image/jpeg" },
        ],
      },
    });
    const t = tool(items, "ti1");
    expect(t?.resultText).toBe("captured frame");
    expect(t?.images).toEqual([{ data: "AAAB", mimeType: "image/jpeg" }]);
  });

  it("defaults an image block's missing mimeType to image/png", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "ti2",
      result: { content: [{ type: "image", data: "AAAB" }] },
    });
    expect(tool(items, "ti2")?.images).toEqual([{ data: "AAAB", mimeType: "image/png" }]);
  });

  it("leaves images absent for text-only ends and for image blocks without data", () => {
    const textOnly = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "ti3",
      result: { content: [{ type: "text", text: "ok" }] },
    });
    expect(tool(textOnly, "ti3")).not.toHaveProperty("images");
    const noData = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "ti4",
      result: { content: [{ type: "image", mimeType: "image/png" }] },
    });
    expect(tool(noData, "ti4")).not.toHaveProperty("images");
  });

  it("sources thumbnails and provenance from generate_image details (issue #672)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "gi1",
      toolName: "generate_image",
      result: {
        content: [{ type: "text", text: "Provider: openai\nModel: gpt-image-1\nGenerated 1 image(s)" }],
        details: {
          provider: "openai",
          model: "gpt-image-1",
          imageCount: 1,
          images: [{ data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" }],
        },
      },
    });
    const t = tool(items, "gi1");
    expect(t?.images).toEqual([
      { data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" },
    ]);
    expect(t?.imageModel).toBe("gpt-image-1");
  });

  it("lets content image blocks win over details.images without growing a caption (issue #672)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "gi2",
      result: {
        content: [{ type: "image", data: "CCCC", mimeType: "image/png" }],
        details: { model: "gpt-image-1", images: [{ data: "AAAB", mimeType: "image/webp" }] },
      },
    });
    const t = tool(items, "gi2");
    expect(t?.images).toEqual([{ data: "CCCC", mimeType: "image/png" }]);
    expect(t).not.toHaveProperty("imageModel");
  });

  it("skips details.images entries without data and leaves fields absent when empty (issue #672)", () => {
    const noData = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "gi3",
      result: {
        content: [{ type: "text", text: "ok" }],
        details: { model: "m", images: [{ mimeType: "image/png" }] },
      },
    });
    expect(tool(noData, "gi3")).not.toHaveProperty("images");
    expect(tool(noData, "gi3")).not.toHaveProperty("imageModel");
    const empty = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "gi4",
      result: {
        content: [{ type: "text", text: "No image data returned." }],
        details: { model: "m", images: [] },
      },
    });
    expect(tool(empty, "gi4")).not.toHaveProperty("images");
    expect(tool(empty, "gi4")).not.toHaveProperty("imageModel");
  });

  it("never grows an orphan caption: model without images stays unpaired (issue #672)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "gi5",
      result: { content: [{ type: "text", text: "ok" }], details: { model: "gpt-image-1" } },
    });
    expect(tool(items, "gi5")).not.toHaveProperty("images");
    expect(tool(items, "gi5")).not.toHaveProperty("imageModel");
  });

  it("captures the start intent as the card headline", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "t3",
      toolName: "read",
      intent: "Reading hello.txt",
    });
    expect(tool(items, "t3")).toMatchObject({ intent: "Reading hello.txt", status: "running" });
  });

  it("tool_execution_update streams partial text without ending the run", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "t4",
      toolName: "bash",
    });
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "t4",
      toolName: "bash",
      partialResult: { content: [{ type: "text", text: "line 1" }] },
    });
    expect(tool(items, "t4")).toMatchObject({ partialText: "line 1", status: "running" });

    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "t4",
      partialResult: { content: [{ type: "text", text: "line 1\nline 2" }] },
    });
    expect(tool(items, "t4")?.partialText).toBe("line 1\nline 2");
  });

  it("an update for an unknown toolCallId is ignored", () => {
    const items = reduceEvent([], {
      type: "tool_execution_update",
      toolCallId: "nobody",
      partialResult: { content: [{ type: "text", text: "x" }] },
    });
    expect(items).toEqual([]);
  });

  it("extracts path and op from edit details", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "t5",
      toolName: "edit",
    });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t5",
      result: { content: [], details: { path: "src/a.ts", op: "update", diff: "+1|x" } },
    });
    expect(tool(items, "t5")).toMatchObject({ path: "src/a.ts", op: "update" });
  });

  it("extracts one parsed diff per file from edit details.perFileResults", () => {
    const perFileResults = [
      { path: "src/a.ts", op: "update", diff: "+1|x\n-2|y" },
      { path: "src/b.ts", op: "update", diff: "+3|z" },
    ];
    // Live path: tool_execution_end.
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "t7", toolName: "edit" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t7",
      result: { content: [], details: { diff: "+1|x\n-2|y\n+3|z", perFileResults } },
    });
    const live = tool(items, "t7");
    expect(live?.perFileDiffs).toEqual([
      {
        path: "src/a.ts",
        op: "update",
        rows: [
          { kind: "add", lineNum: 1, text: "x" },
          { kind: "del", lineNum: 2, text: "y" },
        ],
      },
      { path: "src/b.ts", op: "update", rows: [{ kind: "add", lineNum: 3, text: "z" }] },
    ]);
    // Persisted path: role "toolResult".
    const history = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "t7", name: "edit", arguments: { input: "x" } }] },
      { role: "toolResult", toolCallId: "t7", content: [], details: { diff: "+1|x\n-2|y\n+3|z", perFileResults } },
    ]);
    expect(tool(history, "t7")?.perFileDiffs).toEqual(live?.perFileDiffs);
  });

  it("clears perFileDiffs when a later result for the same call has no perFileResults", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "t8", toolName: "edit" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t8",
      result: {
        content: [],
        details: { diff: "+1|x", perFileResults: [{ path: "src/a.ts", op: "update", diff: "+1|x" }] },
      },
    });
    expect(tool(items, "t8")?.perFileDiffs).toHaveLength(1);
    // A failed retry of the same call: diff "" + errorKind, no perFileResults.
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t8",
      isError: true,
      result: { content: [{ type: "text", text: "rejected" }], details: { diff: "", errorKind: "stale_tag" } },
    });
    const t = tool(items, "t8");
    expect(t?.diff).toBeUndefined();
    expect(t?.perFileDiffs).toBeUndefined();
  });

  it("extracts the read path from details.meta.source.value", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "t6",
      toolName: "read",
      result: {
        content: [],
        details: { meta: { source: { type: "file", value: "docs/readme.md" } } },
      },
    });
    expect(tool(items, "t6")?.path).toBe("docs/readme.md");
  });

  it("extracts wallTimeMs from bash details", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "t7",
      toolName: "bash",
      result: { content: [], details: { timeoutSeconds: 30, wallTimeMs: 1234 } },
    });
    expect(tool(items, "t7")?.wallTimeMs).toBe(1234);
  });

  it("carries the omp 19 spill reference from details.meta.truncation (issue #1236)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "s1",
      toolName: "bash",
      result: {
        content: [],
        details: { meta: { truncation: { artifactId: "0", elidedBytes: 4 } } },
      },
    });
    expect(tool(items, "s1")?.spillRef).toEqual({ id: 0, sample: false });
  });

  it("marks a capped spill file as a head/tail sample and accepts the minimizer carrier", () => {
    const capped = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "s2",
      toolName: "bash",
      result: {
        content: [],
        details: { meta: { truncation: { artifactId: "9", artifactElidedBytes: 4096 } } },
      },
    });
    expect(tool(capped, "s2")?.spillRef).toEqual({ id: 9, sample: true });
    const minimized = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "s3",
      toolName: "bash",
      result: {
        content: [],
        details: { meta: { minimized: { filter: "git", inputBytes: 10, outputBytes: 5, artifactId: "3" } } },
      },
    });
    expect(tool(minimized, "s3")?.spillRef).toEqual({ id: 3, sample: false });
  });

  it("leaves spillRef absent when no carrier names a spill", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "s4",
      toolName: "bash",
      result: { content: [], details: { meta: { truncation: {} } } },
    });
    expect("spillRef" in tool(items, "s4")!).toBe(false);
  });

  it("carries bash minimizer provenance from details.meta.minimized (omp 18.16.0)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "m1",
      toolName: "bash",
      result: {
        content: [],
        details: { meta: { minimized: { filter: "git", inputBytes: 123340, outputBytes: 3276, artifactId: "a1" } } },
      },
    });
    expect(tool(items, "m1")?.minimized).toEqual({ filter: "git", inputBytes: 123340, outputBytes: 3276 });
  });

  it("leaves minimized absent when an end frame has no provenance", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "m2",
      toolName: "bash",
      result: { content: [], details: { wallTimeMs: 5 } },
    });
    expect(tool(items, "m2")?.minimized).toBeUndefined();
    expect("minimized" in tool(items, "m2")!).toBe(false);
  });

  it("drops a malformed minimized shape without throwing", () => {
    const noFilter = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "m3",
      toolName: "bash",
      result: { content: [], details: { meta: { minimized: { inputBytes: 10, outputBytes: 5 } } } },
    });
    expect(tool(noFilter, "m3")?.minimized).toBeUndefined();
    const stringBytes = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "m4",
      toolName: "bash",
      result: {
        content: [],
        details: { meta: { minimized: { filter: "git", inputBytes: "10", outputBytes: 5 } } },
      },
    });
    expect(tool(stringBytes, "m4")?.minimized).toBeUndefined();
  });

  it("keeps a failed edit's errorKind (issue #953)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "e1",
      toolName: "edit",
      isError: true,
      result: { content: [{ type: "text", text: "rejected" }], details: { diff: "", errorKind: "stale_tag" } },
    });
    expect(tool(items, "e1")).toMatchObject({ status: "error", errorKind: "stale_tag" });
  });
});

describe("bash execution directory (issue #1093)", () => {
  it("projects details.cwd from a settled bash result", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: "bash",
      result: { content: [], details: { cwd: "/repo/packages/core", wallTimeMs: 5 } },
    });
    expect(tool(items, "c1")?.cwd).toBe("/repo/packages/core");
  });

  it("projects a metadata-only update: a bare cwd frame is progress", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "c2",
      toolName: "bash",
      args: { command: "pwd", cwd: "/other" },
    });
    const before = items;
    // The 18.18 guard: the frame carries no text, no replies, no truncation —
    // only the resolved directory. It must not be swallowed by the early-out.
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "c2",
      partialResult: { content: [], details: { cwd: "/other" } },
    });
    expect(items).not.toBe(before);
    expect(tool(items, "c2")).toMatchObject({ cwd: "/other", status: "running" });
    // A repeat of the same directory adds nothing.
    expect(reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "c2",
      partialResult: { content: [], details: { cwd: "/other" } },
    })).toBe(items);
  });

  it("leaves cwd absent for malformed or missing metadata, never invented", () => {
    const blank = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "c3",
      toolName: "bash",
      result: { content: [], details: { cwd: "   " } },
    });
    expect("cwd" in tool(blank, "c3")!).toBe(false);
    const wrongType = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "c4",
      toolName: "bash",
      result: { content: [], details: { cwd: 42 } },
    });
    expect("cwd" in tool(wrongType, "c4")!).toBe(false);
    const noDetails = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "c5",
      toolName: "bash",
      result: { content: [] },
    });
    expect("cwd" in tool(noDetails, "c5")!).toBe(false);
  });

  it("carries cwd through historyToItems like the live stream does", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "h1", name: "bash", arguments: { command: "pwd" } }],
      },
      {
        role: "toolResult",
        toolCallId: "h1",
        content: [{ type: "text", text: "/other" }],
        details: { cwd: "/other", cdSeparator: ";" },
      },
    ]);
    expect(tool(items, "h1")?.cwd).toBe("/other");
  });
});

describe("run-end tool settlement", () => {
  it("agent_end cancels tools still running and appends the finished marker", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "t8",
      toolName: "edit",
    });
    items = reduceEvent(items, { type: "agent_end" });
    expect(tool(items, "t8")?.status).toBe("cancelled");
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent finished" });
  });

  it("agent_end with no running tools leaves prior items untouched by identity", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "t9", toolName: "bash" });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "t9",
      result: { content: [] },
    });
    const settled = tool(items, "t9");
    const after = reduceEvent(items, { type: "agent_end" });
    expect(tool(after, "t9")).toBe(settled);
  });

  // Issue #1192: omp flags a loop pause inside an open run `isTerminal:
  // false` — a continuation, queued input, or background work resumes it. The
  // transcript must keep showing the run as live: no tool settlement, no
  // streaming close, no "agent finished" marker. Only the terminal end lands.
  it("non-terminal agent_end leaves running tools running and emits no marker", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tC",
      toolName: "task",
    });
    const before = items;
    items = reduceEvent(items, { type: "agent_end", isTerminal: false, awaitingAsyncWork: true });
    expect(items).toBe(before);
    expect(tool(items, "tC")?.status).toBe("running");
    expect(items.at(-1)).not.toMatchObject({ kind: "marker" });
  });

  it("non-terminal agent_end keeps a streaming assistant item streaming", () => {
    let items = reduceEvent([], {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "partial" },
    });
    items = reduceEvent(items, { type: "agent_end", isTerminal: false });
    expect(assistant(items)?.streaming).toBe(true);
  });

  it("the terminal end after a pause settles the run as usual", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tD",
      toolName: "bash",
    });
    items = reduceEvent(items, { type: "agent_end", isTerminal: false });
    items = reduceEvent(items, { type: "agent_end", isTerminal: true });
    expect(tool(items, "tD")?.status).toBe("cancelled");
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent finished" });
  });

  // Issue #1193: omp 18.21+ carries the same loop pause on the raw session
  // stream as its own `agent_pause` frame — what subagent_event payloads are.
  // The loop's reply is complete, so its caret closes; the run stays open, so
  // running cards keep streaming and no "agent finished" marker lands.
  it("agent_pause closes the streaming caret but leaves running tools running", () => {
    let items = reduceEvent([], {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "partial" },
    });
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tE",
      toolName: "task",
    });
    items = reduceEvent(items, { type: "agent_pause", messages: [], yielded: true, awaiting: true });
    expect(assistant(items)?.streaming).toBe(false);
    expect(tool(items, "tE")?.status).toBe("running");
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent paused" });
  });

  it("agent_pause with no streaming assistant only lands the marker", () => {
    let items = reduceEvent([], { type: "tool_execution_start", toolCallId: "tF", toolName: "bash" });
    const before = items;
    items = reduceEvent(items, { type: "agent_pause", messages: [], yielded: false, awaiting: false });
    expect(items.length).toBe(before.length + 1);
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent paused" });
    expect(tool(items, "tF")?.status).toBe("running");
  });

  it("the run's single agent_end after an agent_pause settles the run as usual", () => {
    let items = reduceEvent([], {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "partial" },
    });
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tG",
      toolName: "task",
    });
    items = reduceEvent(items, { type: "agent_pause", messages: [], yielded: true, awaiting: true });
    // On 18.21+ the run's end carries no isTerminal field on the raw stream:
    // an unflagged agent_end is terminal.
    items = reduceEvent(items, { type: "agent_end", messages: [] });
    expect(tool(items, "tG")?.status).toBe("cancelled");
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent finished" });
  });

  it("settleRunningItems returns the same array by identity when nothing runs", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "t10",
      result: { content: [] },
    });
    expect(settleRunningItems(items)).toBe(items);
  });

  it("agent_end settles a streaming assistant item", () => {
    let items = reduceEvent([], {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "partial" },
    });
    expect(assistant(items)?.streaming).toBe(true);
    items = reduceEvent(items, { type: "agent_end" });
    expect(assistant(items)?.streaming).toBe(false);
  });

  it("agent_end after an error message_end aborts running tools", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tA",
      toolName: "ask",
    });
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Findings:" }],
        stopReason: "error",
        errorMessage: "OpenAI responses stream stalled while waiting for the next event",
      },
    });
    items = reduceEvent(items, { type: "agent_end" });
    expect(tool(items, "tA")?.status).toBe("aborted");
  });

  it("agent_end after a user-interrupt message_end keeps cancelled", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "tB",
      toolName: "bash",
    });
    items = reduceEvent(items, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "on it" }], stopReason: "aborted" },
    });
    items = reduceEvent(items, { type: "agent_end" });
    expect(tool(items, "tB")?.status).toBe("cancelled");
  });

  it("settleRunningItems honors an explicit tool settlement target", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "tC",
      toolName: "bash",
    });
    expect(tool(settleRunningItems(items, "aborted"), "tC")?.status).toBe("aborted");
    expect(tool(settleRunningItems(items, "cancelled"), "tC")?.status).toBe("cancelled");
  });
});

describe("reduceEvent tool-call args streaming (issue #97)", () => {
  const partialWith = (args: unknown, extra: Record<string, unknown> = {}) => ({
    role: "assistant",
    content: [
      { type: "text", text: "let me write that" },
      { type: "toolCall", id: "w1", name: "write", arguments: args, ...extra },
    ],
  });
  const update = (type: string, fields: Record<string, unknown>) => ({
    type: "message_update",
    assistantMessageEvent: { type, contentIndex: 1, ...fields },
  });

  it("streams a growing write draft into one running card", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, update("toolcall_start", { partial: partialWith({}) }));
    expect(tool(items, "w1")).toMatchObject({ status: "running", argsStreaming: true, name: "write" });

    items = reduceEvent(
      items,
      update("toolcall_delta", { delta: "x", partial: partialWith({ path: "/tmp/a.py", content: "print(" }) }),
    );
    expect(tool(items, "w1")?.args).toEqual({ path: "/tmp/a.py", content: "print(" });

    items = reduceEvent(
      items,
      update("toolcall_end", {
        toolCall: { type: "toolCall", id: "w1", name: "write", arguments: { path: "/tmp/a.py", content: "print(1)" } },
      }),
    );
    const t = tool(items, "w1");
    expect(t).toMatchObject({ status: "running", argsStreaming: false });
    expect(t?.args).toEqual({ path: "/tmp/a.py", content: "print(1)" });
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
  });

  it("tool_execution_start merges into the streamed card instead of duplicating", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, update("toolcall_start", { partial: partialWith({}) }));
    items = reduceEvent(items, {
      type: "tool_execution_start",
      toolCallId: "w1",
      toolName: "write",
      args: { path: "/tmp/a.py", content: "print(1)" },
      intent: "Writing a.py",
    });
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(tool(items, "w1")).toMatchObject({
      status: "running",
      argsStreaming: false,
      intent: "Writing a.py",
      args: { path: "/tmp/a.py", content: "print(1)" },
    });
  });

  it("a turn aborted mid-generation settles the streaming card to cancelled", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, update("toolcall_start", { partial: partialWith({ content: "half" }) }));
    items = reduceEvent(items, { type: "agent_end" });
    expect(tool(items, "w1")?.status).toBe("cancelled");
  });

  it("a later message's call at the same contentIndex gets its own card", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, update("toolcall_start", { partial: partialWith({}) }));
    items = reduceEvent(
      items,
      update("toolcall_end", {
        toolCall: { type: "toolCall", id: "w1", name: "write", arguments: {} },
      }),
    );
    const second = {
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 1,
        partial: {
          role: "assistant",
          content: [
            { type: "text", text: "" },
            { type: "toolCall", id: "w2", name: "write", arguments: {} },
          ],
        },
      },
    };
    items = reduceEvent(items, second);
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(2);
    expect(tool(items, "w2")).toMatchObject({ status: "running", argsStreaming: true });
  });
});

describe("reduceEvent advisory cards", () => {
  const advisorMessage = {
    role: "custom",
    customType: "advisor",
    content: "<advisory>xml not parsed</advisory>",
    details: { notes: [{ note: "Hardcoded key", severity: "blocker", advisor: "security" }] },
  };

  it("renders from details.notes on message_start", () => {
    const items = reduceEvent([], { type: "message_start", message: advisorMessage });
    expect(items[0]).toMatchObject({
      kind: "advisory",
      notes: [{ note: "Hardcoded key", severity: "blocker", advisor: "security" }],
    });
  });

  it("does not duplicate the card when message_end repeats the message", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: advisorMessage });
    items = reduceEvent(items, { type: "message_end", message: advisorMessage });
    expect(items.filter((i) => i.kind === "advisory")).toHaveLength(1);
  });

  it("isAdvisorMessage ports the custom/advisor rule", () => {
    expect(isAdvisorMessage(advisorMessage)).toBe(true);
    expect(isAdvisorMessage({ role: "assistant" })).toBe(false);
    expect(isAdvisorMessage({ role: "custom", customType: "other" })).toBe(false);
  });

  it("attributes a fresh turn after a parked card to the advisor (#882)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: advisorMessage });
    items = reduceEvent(items, { type: "agent_start" });
    expect(items.at(-1)).toMatchObject({
      kind: "marker",
      label: "advisor continued the run",
      tone: "copper",
    });
  });

  it("skips ambient marker chrome when looking for the advisor tail (#882)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: advisorMessage });
    items = reduceEvent(items, { type: "agent_end" });
    const markersBefore = items.filter((i) => i.kind === "marker").length;
    expect(markersBefore).toBeGreaterThan(0);
    items = reduceEvent(items, { type: "agent_start" });
    expect(items.at(-1)).toMatchObject({
      kind: "marker",
      label: "advisor continued the run",
      tone: "copper",
    });
  });

  it("keeps a prompted resume plain when the user echo precedes agent_start (#882)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: advisorMessage });
    items = reduceEvent(items, { type: "agent_end" });
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "go on" }] },
    });
    items = reduceEvent(items, { type: "agent_start" });
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent started" });
  });

  it("keeps a bare agent_start as the generic marker (#882)", () => {
    const items = reduceEvent([], { type: "agent_start" });
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "agent started" });
  });
});

describe("reduceEvent fleet wake cards (#957)", () => {
  const card = {
    wakeId: "d1.result",
    dispatchId: "d1",
    kind: "result",
    title: "Fix the build",
    machine: "this computer",
    childTabId: "tab-child",
    outcome: "complete",
  };
  const wakeMessage = {
    role: "custom",
    customType: FLEET_WAKE_CUSTOM_TYPE,
    content: "The build is green.",
    display: true,
    details: card,
  };

  it("renders one card when message_start and message_end carry the same message", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: wakeMessage });
    items = reduceEvent(items, { type: "message_end", message: wakeMessage });
    const cards = items.filter((i) => i.kind === "fleetWake");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: "fleetWake", card, text: "The build is green." });
  });

  it("drops a message whose card is malformed", () => {
    const bad = { ...wakeMessage, details: { ...card, kind: "other" } };
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: bad });
    items = reduceEvent(items, { type: "message_end", message: bad });
    expect(items.filter((i) => i.kind === "fleetWake")).toHaveLength(0);
  });

  it("keeps the card when rebuilding from history", () => {
    const items = historyToItems([wakeMessage]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "fleetWake", card, text: "The build is green." });
  });

  const fleetMarkers = (items: RenderItem[]) =>
    items.filter((i) => i.kind === "marker" && i.label === "fleet result started the run");

  it("attributes the run the card opens, in omp's idle-delivery frame order", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "agent_start" });
    items = reduceEvent(items, { type: "turn_start" });
    items = reduceEvent(items, { type: "message_start", message: wakeMessage });
    items = reduceEvent(items, { type: "message_end", message: wakeMessage });
    expect(items.map((i) => i.kind)).toEqual(["marker", "fleetWake", "marker"]);
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "fleet result started the run", tone: "copper" });
    expect(fleetMarkers(items)).toHaveLength(1);
  });

  it("still attributes the run after an empty assistant turn precedes the card", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "agent_start" });
    items = reduceEvent(items, { type: "turn_start" });
    items = reduceEvent(items, { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, { type: "message_end", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, { type: "turn_end" });
    items = reduceEvent(items, { type: "turn_start" });
    items = reduceEvent(items, { type: "message_start", message: wakeMessage });
    items = reduceEvent(items, { type: "message_end", message: wakeMessage });
    expect(items.at(-1)).toMatchObject({ kind: "marker", label: "fleet result started the run" });
    expect(fleetMarkers(items)).toHaveLength(1);
  });

  it("adds no marker when the card lands mid-run as a follow-up", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "agent_start" });
    items = reduceEvent(items, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "working on it" }] },
    });
    items = reduceEvent(items, { type: "message_start", message: wakeMessage });
    items = reduceEvent(items, { type: "message_end", message: wakeMessage });
    expect(items.at(-1)).toMatchObject({ kind: "fleetWake" });
    expect(fleetMarkers(items)).toHaveLength(0);
  });
});

describe("reduceEvent async-notify cards (issue #1235)", () => {
  const report = {
    id: "bg_1",
    type: "bash",
    pattern: "ERROR",
    lines: ["ERROR boom"],
    omitted: 0,
    running: true,
    stopped: false,
  };
  const noticeMessage = (timestamp: number, overrides: Record<string, unknown> = {}) => ({
    role: "custom",
    customType: "async-notify",
    content: "<system-notice>raw model text never rendered</system-notice>",
    display: true,
    attribution: "agent",
    timestamp,
    details: { reports: [{ ...report, ...overrides }] },
  });

  it("renders one card when message_start and message_end carry the same message", () => {
    const message = noticeMessage(1_000);
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message });
    items = reduceEvent(items, { type: "message_end", message });
    const cards = items.filter((i) => i.kind === "asyncNotify");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: "asyncNotify", reports: [report] });
  });

  it("cards a second delivery of identical lines — omp stamps each notice separately", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_end", message: noticeMessage(1_000) });
    items = reduceEvent(items, { type: "message_end", message: noticeMessage(2_000) });
    expect(items.filter((i) => i.kind === "asyncNotify")).toHaveLength(2);
  });

  it("never reconciles a notice into the streaming assistant item", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "work" } });
    const message = noticeMessage(1_000);
    items = reduceEvent(items, { type: "message_end", message });
    const a = assistant(items);
    expect(a).toMatchObject({ text: "work", streaming: true });
    expect(items.filter((i) => i.kind === "asyncNotify")).toHaveLength(1);
    expect(items.some((i) => JSON.stringify(i).includes("raw model text"))).toBe(false);
  });

  it("drops a notice whose reports are unusable", () => {
    const bad = { ...noticeMessage(1_000), details: { reports: [{ ...report, type: "nope" }] } };
    expect(reduceEvent([], { type: "message_end", message: bad })).toEqual([]);
  });

  it("keeps the card when rebuilding from history", () => {
    const items = historyToItems([noticeMessage(1_000)]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "asyncNotify", reports: [report] });
  });

  it("searches the reported lines and the source id", () => {
    const items = reduceEvent([], { type: "message_end", message: noticeMessage(1_000) });
    expect(findMatches(items, "boom")).toEqual([items[0]!.id]);
    expect(findMatches(items, "bg_1")).toEqual([items[0]!.id]);
    expect(findMatches(items, "system-notice")).toEqual([]);
  });
});

describe("reduceEvent markers, notice, irc, unknowns", () => {
  it("emits quiet marker rows for lifecycle events", () => {
    let items: RenderItem[] = [];
    for (const type of [
      "agent_start",
      "auto_compaction_start",
      "auto_compaction_end",
      "auto_retry_start",
      "auto_retry_end",
      "retry_fallback_applied",
      "retry_succeeded",
      "todo_reminder",
      "todo_auto_clear",
      "agent_end",
    ]) {
      items = reduceEvent(items, { type });
    }
    expect(items).toHaveLength(10);
    expect(items.every((i) => i.kind === "marker")).toBe(true);
  });

  it("stays silent on turn boundaries", () => {
    // One live prompt emitted four turn pairs; rendering them buried the
    // actual content. agent_start/agent_end already bracket the exchange.
    let items: RenderItem[] = [];
    for (let i = 0; i < 4; i++) {
      items = reduceEvent(items, { type: "turn_start" });
      items = reduceEvent(items, { type: "turn_end" });
    }
    expect(items).toEqual([]);
  });

  it("tones markers by meaning: liveness signal, attention copper", () => {
    const toneOf = (type: string): string | undefined => {
      const item = reduceEvent([], { type })[0];
      return item?.kind === "marker" ? item.tone : undefined;
    };
    expect(toneOf("agent_start")).toBe("neutral");
    expect(toneOf("agent_end")).toBe("signal");
    expect(toneOf("retry_succeeded")).toBe("signal");
    expect(toneOf("auto_compaction_start")).toBe("copper");
    expect(toneOf("auto_retry_end")).toBe("copper");
    expect(toneOf("retry_fallback_applied")).toBe("copper");
    expect(toneOf("todo_reminder")).toBe("copper");
  });

  it("labels auto_retry_start with attempt, budget, and retry delay (issue #100)", () => {
    const item = reduceEvent([], { type: "auto_retry_start", attempt: 2, maxAttempts: 10, delayMs: 4000 })[0];
    expect(item).toMatchObject({
      kind: "marker",
      label: "auto-retry 2/10 started — retrying in 4.0s",
      tone: "copper",
    });
  });

  it("labels a recovered auto_retry_end as retry succeeded (issue #100)", () => {
    const item = reduceEvent([], { type: "auto_retry_end", success: true, attempt: 2 })[0];
    expect(item).toMatchObject({ kind: "marker", label: "retry succeeded", tone: "signal" });
  });

  it("labels a failed auto_retry_end with the clipped final error (issue #100)", () => {
    const item = reduceEvent([], {
      type: "auto_retry_end",
      success: false,
      attempt: 10,
      finalError: "e".repeat(200),
    })[0];
    if (item?.kind !== "marker") throw new Error("expected a marker");
    expect(item.label.startsWith("auto-retry failed: ")).toBe(true);
    expect(item.label.length).toBeLessThanOrEqual(140);
    expect(item.label.endsWith("…")).toBe(true);
    expect(item.tone).toBe("rose");
  });

  it("labels retry_fallback_applied with the provider switch and clipped reason (issues #100, #1016)", () => {
    const switchFields = { type: "retry_fallback_applied", from: "openrouter/kimi", to: "anthropic/claude", role: "default" };
    const bare = reduceEvent([], switchFields)[0];
    expect(bare).toMatchObject({
      kind: "marker",
      label: "retry fallback: openrouter/kimi → anthropic/claude",
      tone: "copper",
    });

    const withReason = reduceEvent([], { ...switchFields, reason: "no credential for openrouter" })[0];
    expect(withReason).toMatchObject({
      kind: "marker",
      label: "retry fallback: openrouter/kimi → anthropic/claude · no credential for openrouter",
      tone: "copper",
    });

    const long = reduceEvent([], { ...switchFields, reason: "e".repeat(300) })[0];
    if (long?.kind !== "marker") throw new Error("expected a marker");
    const clipped = long.label.split(" · ")[1] ?? "";
    expect(clipped.length).toBe(120);
    expect(clipped.endsWith("…")).toBe(true);
  });

  it("renders notice and irc_message", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "notice", message: "watch out" });
    items = reduceEvent(items, { type: "irc_message", from: "agent-2", text: "ping" });
    expect(items[0]).toMatchObject({ kind: "notice", text: "watch out" });
    expect(items[1]).toMatchObject({ kind: "irc", from: "agent-2", text: "ping" });
  });

  it("reads irc from the nested CustomMessage payload omp actually sends", () => {
    const items = reduceEvent([], {
      type: "irc_message",
      message: {
        role: "custom",
        customType: "irc:incoming",
        content: "[IRC `scout` → `main`]\n\nrendered template",
        details: { id: "m1", from: "scout", message: "found it" },
      },
    });
    expect(items[0]).toMatchObject({ kind: "irc", from: "scout", text: "found it" });
  });

  // Issue #1202: omp 18.18.2+ rides a parent's steer into a subagent as a user
  // message with `parentIrc`, and marks the matching irc_message display:false.
  it("renders a live parentIrc steer as an irc row, not a user bubble", () => {
    const items = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: '<irc from="parent" agent="Main">check the tests</irc>' }],
        parentIrc: { from: "Main", body: "check the tests" },
        steering: true,
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "irc", from: "Main", text: "check the tests" });
  });

  it("drops an irc_message omp marked display:false (its steer paints the row)", () => {
    const items = reduceEvent([], {
      type: "irc_message",
      message: {
        role: "custom",
        customType: "irc:incoming",
        content: "[IRC `Main` → `scout`]\n\ncheck the tests",
        display: false,
        details: { id: "m1", from: "Main", message: "check the tests", fromParent: true },
      },
    });
    expect(items).toHaveLength(0);
  });

  it("keeps irc_messages whose display is true or absent", () => {
    let items: RenderItem[] = [];
    for (const display of [true, undefined]) {
      items = reduceEvent(items, {
        type: "irc_message",
        message: {
          role: "custom",
          customType: "irc:incoming",
          ...(display === undefined ? {} : { display }),
          details: { id: "m1", from: "scout", message: "ping" },
        },
      });
    }
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.kind === "irc")).toBe(true);
  });

  it("falls back to the user bubble when parentIrc is malformed", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: "hello" }],
        parentIrc: { from: "Main" },
      },
    });
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "plain" }] },
    });
    expect(items[0]).toMatchObject({ kind: "user", text: "hello" });
    expect(items[1]).toMatchObject({ kind: "user", text: "plain" });
  });

  it("history renders a persisted parentIrc steer as an irc row and leaves plain prompts alone", () => {
    const items = historyToItems([
      { role: "user", content: [{ type: "text", text: "start the task" }], timestamp: 111 },
      {
        role: "user",
        content: [{ type: "text", text: '<irc from="parent" agent="Main">use the boring design</irc>' }],
        parentIrc: { from: "Main", body: "use the boring design" },
        timestamp: 222,
      },
    ]);
    expect(items[0]).toMatchObject({ kind: "user", text: "start the task", timestamp: 111 });
    expect(items[1]).toMatchObject({ kind: "irc", from: "Main", text: "use the boring design" });
  });

  it("carries notice level and source, folding omp's 'warning' onto 'warn'", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "notice",
      level: "warning",
      source: "advisor",
      message: "slow down",
    });
    items = reduceEvent(items, { type: "notice", level: "error", message: "boom" });
    items = reduceEvent(items, { type: "notice", level: "bogus", message: "shrug" });
    expect(items[0]).toMatchObject({ kind: "notice", level: "warn", source: "advisor" });
    expect(items[1]).toMatchObject({ kind: "notice", level: "error" });
    expect(items[2]).toMatchObject({ kind: "notice", level: undefined });
  });

  it("flags only omp's error-level cost-gate notice as the spend-cap stop (issue #952)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "notice", level: "error", source: "cost-gate", message: "cap hit" });
    items = reduceEvent(items, { type: "notice", level: "warning", source: "cost-gate", message: "near cap" });
    items = reduceEvent(items, { type: "notice", level: "error", source: "advisor", message: "boom" });
    expect(items[0]).toMatchObject({ kind: "notice", level: "error", source: "cost-gate", costCap: true });
    expect(items[1]).not.toHaveProperty("costCap");
    expect(items[2]).not.toHaveProperty("costCap");
  });

  // The xdev mount notice wall (issue #848): the collapse contract and its
  // deliberately narrow pass-throughs.
  it("collapses an xdev mount notice with MCP tools to a count", () => {
    const items = reduceEvent([], {
      type: "notice",
      level: "info",
      source: "xdev",
      message: "xd://: mounted mcp__a_x, mcp__b_y, lsp",
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "notice",
      level: "info",
      source: "xdev",
      text: "",
      mcpMount: { count: 2 },
    });
  });

  it("keeps a mounted notice without mcp__ names verbatim", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "xdev",
      message: "xd://: mounted lsp, skill://foo",
    });
    expect(items[0]).toMatchObject({
      kind: "notice",
      text: "xd://: mounted lsp, skill://foo",
    });
    expect(items[0]).not.toHaveProperty("mcpMount");
  });

  it("keeps a mixed-segment xdev notice verbatim", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "xdev",
      message: "xd://: mounted mcp__a_x; unmounted mcp__b_y",
    });
    expect(items[0]).toMatchObject({
      kind: "notice",
      text: "xd://: mounted mcp__a_x; unmounted mcp__b_y",
    });
    expect(items[0]).not.toHaveProperty("mcpMount");
  });

  // The omp ≥19.1 "Tool commands:" mount-delta wall (issue #1315): the
  // collapse contract and its pass-throughs, companion of the #848 block above.
  it("collapses a tool-commands mount notice to its mcp__ counts", () => {
    const items = reduceEvent([], {
      type: "notice",
      level: "info",
      source: "toolCommands",
      message: "Tool commands: added mcp__a_x",
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "notice",
      level: "info",
      source: "toolCommands",
      text: "",
      toolCommandMount: { added: 1 },
    });
    expect(items[0]).not.toHaveProperty("mcpMount");
  });

  it("counts only mcp__ names in an added list", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: added mcp__a_x, omp-ui_notify, mcp__b_y",
    });
    expect(items[0]).toMatchObject({ text: "", toolCommandMount: { added: 2 } });
  });

  it("collapses an added-and-removed delta with per-segment counts", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: added mcp__a_x; removed mcp__b_y, mcp__c_z",
    });
    expect(items[0]).toMatchObject({ text: "", toolCommandMount: { added: 1, removed: 2 } });
  });

  it("represents a pure-unmount batch as added: 0", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: removed mcp__b_y",
    });
    expect(items[0]).toMatchObject({ text: "", toolCommandMount: { added: 0, removed: 1 } });
  });

  it("suppresses pure omp-ui_* tool-commands mount notices", () => {
    expect(
      reduceEvent([], {
        type: "notice",
        source: "toolCommands",
        message: "Tool commands: added omp-ui_notify",
      }),
    ).toEqual([]);
    expect(
      reduceEvent([], {
        type: "notice",
        source: "toolCommands",
        message: "Tool commands: added omp-ui_routines_create, omp-ui_fleet_machines; removed omp-ui_theme_list",
      }),
    ).toEqual([]);
  });

  it("keeps a tool-commands notice with unknown non-host, non-mcp names verbatim", () => {
    const items = reduceEvent([], {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: added my_ext_tool",
    });
    expect(items[0]).toMatchObject({ text: "Tool commands: added my_ext_tool" });
    expect(items[0]).not.toHaveProperty("toolCommandMount");
  });

  it("keeps malformed or unknown-segment tool-commands notices verbatim", () => {
    let items = reduceEvent([], {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: added mcp__a; added mcp__b",
    });
    items = reduceEvent(items, { type: "notice", source: "toolCommands", message: "Tool commands:" });
    items = reduceEvent(items, {
      type: "notice",
      source: "toolCommands",
      message: "Tool commands: updated mcp__x",
    });
    expect(items.map((i) => (i.kind === "notice" ? i.text : ""))).toEqual([
      "Tool commands: added mcp__a; added mcp__b",
      "Tool commands:",
      "Tool commands: updated mcp__x",
    ]);
    for (const item of items) expect(item).not.toHaveProperty("toolCommandMount");
  });

  it("renders thinking_level_changed as a marker and adds nothing for goal_updated", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "thinking_level_changed", thinkingLevel: "high" });
    items = reduceEvent(items, { type: "goal_updated" });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "marker", label: "thinking level: high" });
  });

  it("renders ttsr_triggered as a copper rule-interrupt marker", () => {
    const items = reduceEvent([], {
      type: "ttsr_triggered",
      rules: [{ name: "no-any", path: "/r/no-any.md", content: "" }],
    });
    expect(items[0]).toMatchObject({
      kind: "marker",
      label: "rule interrupt: no-any",
      tone: "copper",
    });
  });

  it("warns once per unknown type and never throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "brand_new_event", foo: 1 });
    items = reduceEvent(items, { type: "brand_new_event", foo: 2 });
    items = reduceEvent(items, { type: "another_new_event" });
    items = reduceEvent(items, "garbage");
    items = reduceEvent(items, 42);
    expect(items).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("historyToItems", () => {
  it("pairs tool calls with results and folds advisor messages", () => {
    const items = historyToItems([
      { role: "user", content: [{ type: "text", text: "fix it" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "plan" },
          { type: "text", text: "editing" },
          { type: "toolCall", id: "c1", name: "edit", arguments: { path: "a" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        content: [{ type: "text", text: "ok" }],
        details: { diff: "-2|old\n+2|new" },
      },
      {
        role: "custom",
        customType: "advisor",
        content: "<advisory/>",
        details: { notes: [{ note: "nitpick", severity: "nit", advisor: "style" }] },
      },
    ]);

    expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "tool", "advisory"]);
    const a = assistant(items);
    expect(a).toMatchObject({ text: "editing", thinking: "plan", streaming: false });
    const t = tool(items, "c1");
    expect(t).toMatchObject({ status: "done", resultText: "ok" });
    expect(t?.diff).toEqual([
      { kind: "del", lineNum: 2, text: "old" },
      { kind: "add", lineNum: 2, text: "new" },
    ]);
    expect(items[3]).toMatchObject({
      kind: "advisory",
      notes: [{ note: "nitpick", severity: "nit", advisor: "style" }],
    });
  });

  it("restores vault details and the edit diff on a backfilled vault tool result", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "ve1", name: "omp-ui_vault_edit", arguments: { path: "omp-ui/Plan.md" } }],
      },
      {
        role: "toolResult",
        toolCallId: "ve1",
        content: [{ type: "text", text: "edited" }],
        details: {
          vaultName: "Notes",
          vaultId: null,
          path: "omp-ui/Plan.md",
          action: "edit",
          createdByOmpUi: true,
          diff: " 1|a\n-2|old\n+2|new",
        },
      },
    ]);
    const t = tool(items, "ve1");
    expect(t?.vault).toMatchObject({ action: "edit", path: "omp-ui/Plan.md", createdByOmpUi: true });
    expect(t?.diff).toEqual([
      { kind: "ctx", lineNum: 1, text: "a" },
      { kind: "del", lineNum: 2, text: "old" },
      { kind: "add", lineNum: 2, text: "new" },
    ]);
  });

  it("restores images on a resumed session's user messages", () => {
    // Reopening a session goes through get_messages, not the event stream, so
    // the attachments have to survive that path too or they vanish on resume.
    const items = historyToItems([
      {
        role: "user",
        content: [
          { type: "text", text: `what is this?\n\n${ONE_IMAGE_CONTEXT}` },
          { type: "image", data: "AAAB", mimeType: "image/webp" },
        ],
      },
    ]);
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "what is this?",
      images: [{ data: "AAAB", mimeType: "image/webp" }],
    });
  });

  it("restores tool result images on backfill", () => {
    // The same blocks have to survive get_messages, or a resumed session shows
    // a tool card with no trace of the screenshot it captured (issue #520).
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "t9", name: "eval", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: "t9",
        content: [
          { type: "text", text: "captured frame" },
          { type: "image", data: "AAAB", mimeType: "image/jpeg" },
        ],
      },
    ]);
    expect(tool(items, "t9")).toMatchObject({
      status: "done",
      resultText: "captured frame",
      images: [{ data: "AAAB", mimeType: "image/jpeg" }],
    });
  });

  it("leaves images absent on a text-only backfilled tool result", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "ta", name: "bash", arguments: {} }] },
      { role: "toolResult", toolCallId: "ta", content: [{ type: "text", text: "ok" }] },
    ]);
    expect(tool(items, "ta")).not.toHaveProperty("images");
  });

  it("restores generate_image provenance on backfill (issue #672)", () => {
    // The resume path must not lose the details-sourced thumbnails or caption.
    const items = historyToItems([
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tg", name: "generate_image", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: "tg",
        content: [{ type: "text", text: "Provider: openai\nModel: gpt-image-1\nGenerated 1 image(s)" }],
        details: {
          provider: "openai",
          model: "gpt-image-1",
          imageCount: 1,
          images: [{ data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" }],
        },
      },
    ]);
    expect(tool(items, "tg")).toMatchObject({
      status: "done",
      images: [{ data: "AAAB", mimeType: "image/webp", size: "1024x1536", quality: "high" }],
      imageModel: "gpt-image-1",
    });
  });

  it("matches live display fields when resolved context is backfilled", () => {
    const message = {
      role: "user",
      content: [{ type: "text", text: RESOLVED_DIRECTORY_TEXT }],
      timestamp: 1234,
    };
    const live = reduceEvent([], { type: "message_start", message })[0];
    const resumed = historyToItems([message])[0];

    expect(resumed).toMatchObject({
      kind: "user",
      text: "Check @packages/desktop/src/renderer/src",
      fileMentions: ["packages/desktop/src/renderer/src"],
      timestamp: 1234,
    });
    expect(resumed).toMatchObject({
      text: live?.kind === "user" ? live.text : undefined,
      fileMentions: live?.kind === "user" ? live.fileMentions : undefined,
    });
  });

  it("carries assistant usage/model and toolResult path/op out of stored history", () => {
    const items = historyToItems([
      {
        role: "assistant",
        model: "claude-opus-5",
        stopReason: "stop",
        responseId: "resp-77",
        upstreamProvider: "anthropic-direct",
        usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { total: 0.01 } },
        content: [{ type: "toolCall", id: "c9", name: "write", arguments: {} }],
        // Megabytes of raw provider response ride along on stored history too.
        providerPayload: { huge: "x".repeat(1000) },
      },
      {
        role: "toolResult",
        toolCallId: "c9",
        content: [{ type: "text", text: "wrote" }],
        details: { path: "src/new.ts", op: "create" },
      },
    ]);
    expect(assistant(items)).toMatchObject({
      model: "claude-opus-5",
      stopReason: "stop",
      responseId: "resp-77",
      upstreamProvider: "anthropic-direct",
    });
    expect(assistant(items)?.usage).toMatchObject({ total: 3, cost: 0.01 });
    expect(assistant(items)).not.toHaveProperty("providerPayload");
    expect(tool(items, "c9")).toMatchObject({ path: "src/new.ts", op: "create" });
  });

  it("carries the assistant timestamp out of stored history", () => {
    const timestamp = 1_754_404_327_000;
    const items = historyToItems([
      { role: "assistant", timestamp, content: [{ type: "text", text: "hi" }] },
    ]);
    expect(assistant(items)).toMatchObject({ timestamp });
  });

  it("skips malformed entries without throwing", () => {
    const items = historyToItems(["junk", null, { role: "user", content: "hi" }]);
    expect(items).toHaveLength(1);
  });

  it("maps bashExecution entries to shell items in message order", () => {
    const items = historyToItems([
      { role: "user", content: "check this" },
      {
        role: "bashExecution",
        command: "echo hello",
        output: "hello\n",
        exitCode: 0,
        cancelled: false,
        timestamp: 42,
      },
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
    ]);
    const shell = items.find((i) => i.kind === "shell");
    expect(shell).toMatchObject({
      kind: "shell",
      command: "echo hello",
      status: "done",
      output: "hello\n",
      exitCode: 0,
      shared: true,
      timestamp: 42,
    });
    expect(items.indexOf(shell!)).toBe(1);
  });

  it("maps a cancelled bashExecution and a non-zero exit", () => {
    const cancelled = historyToItems([
      {
        role: "bashExecution",
        command: "sleep 45",
        output: "[Command cancelled]\n",
        cancelled: true,
      },
    ])[0];
    if (cancelled?.kind !== "shell") throw new Error("expected a shell item");
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.exitCode).toBeUndefined();

    const failing = historyToItems([
      { role: "bashExecution", command: "false", output: "", exitCode: 3, cancelled: false },
    ])[0];
    expect(failing).toMatchObject({ kind: "shell", status: "done", exitCode: 3 });
  });

  it("marks an excludeFromContext entry as not shared", () => {
    const item = historyToItems([
      {
        role: "bashExecution",
        command: "git log",
        output: "…",
        exitCode: 0,
        cancelled: false,
        excludeFromContext: true,
      },
    ])[0];
    expect(item).toMatchObject({ kind: "shell", shared: false });
  });

  it("preserves raw bash truncation provenance without cutting omp's preview again", () => {
    const output = `${"head\n".repeat(14 * 1024)}[…100ln elided…]\ntail-marker`;
    const truncation = {
      elidedBytes: 123456,
      elidedLines: 100,
      columnDroppedBytes: 4096,
      columnTruncatedLines: 3,
      columnTruncatedRange: { first: 2, last: 11 },
      columnMax: 1024,
    };
    const row = historyToItems([{ role: "bashExecution", command: "verbose-command", output, truncated: true, ...truncation }])[0];
    if (row?.kind !== "shell") throw new Error("expected a shell item");
    expect(row.output).toBe(output);
    expect(row.truncation).toEqual(truncation);
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("restores the actual persisted OutputMeta subset without inventing column counts", () => {
    const output = "head\n[…100ln elided…]\ntail";
    const row = historyToItems([{
      role: "bashExecution", command: "verbose-command", output, truncated: true,
      meta: {
        truncation: { direction: "middle", truncatedBy: "middle", elidedBytes: 123456, elidedLines: 100, artifactId: "hidden" },
        limits: { columnTruncated: { maxColumn: 1024, unit: "bytes", lines: { first: 2, last: 11 }, artifactId: "hidden" } },
      },
    }])[0];
    if (row?.kind !== "shell") throw new Error("expected a shell item");
    expect(row.truncation).toEqual({
      elidedBytes: 123456, elidedLines: 100,
      columnTruncatedRange: { first: 2, last: 11 }, columnMax: 1024,
    });
    expect(row.output).toBe(output);
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("preserves column-only previews despite truncated false", () => {
    const output = "x".repeat(70 * 1024);
    const row = historyToItems([{
      role: "bashExecution", output, truncated: false,
      meta: { limits: { columnTruncated: { maxColumn: 1024, unit: "bytes", lines: { first: 2, last: 11 } } } },
    }])[0];
    if (row?.kind !== "shell") throw new Error("expected a shell item");
    expect(row).toMatchObject({ output, truncated: false, truncation: { columnMax: 1024, columnTruncatedRange: { first: 2, last: 11 } } });
    expect(row.localDroppedChars).toBeUndefined();
  });

  it.each([
    {},
    { elidedBytes: "100", columnTruncatedRange: { first: 2, last: 1 } },
    { elidedBytes: 0, elidedLines: 0, columnDroppedBytes: 0, columnTruncatedLines: 0, columnMax: 0 },
    { meta: { truncation: "invalid", limits: { columnTruncated: [] } } },
  ])("does not invent provenance for old, malformed, or zero-only history", (fields) => {
    const row = historyToItems([{ role: "bashExecution", output: "old preview", truncated: true, ...fields }])[0];
    if (row?.kind !== "shell") throw new Error("expected a shell item");
    expect(row.output).toBe("old preview");
    expect(row.truncation).toBeUndefined();
    expect(row.localDroppedChars).toBeUndefined();
  });

  it("discloses a local history cut in UTF-16 units without splitting a surrogate pair", () => {
    const output = `${"x".repeat(64 * 1024 - 1)}😀tail`;
    const row = historyToItems([{ role: "bashExecution", output }])[0];
    if (row?.kind !== "shell") throw new Error("expected a shell item");
    expect(row.output).toBe("x".repeat(64 * 1024 - 1));
    expect(row.localDroppedChars).toBe(6);
    expect(row.truncation).toBeUndefined();
    expect(row.truncated).toBe(false);
  });

  it("restores a failed edit's errorKind on backfill (issue #953)", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "e2", name: "edit", arguments: {} }] },
      {
        role: "toolResult",
        toolCallId: "e2",
        toolName: "edit",
        isError: true,
        content: [{ type: "text", text: "rejected" }],
        details: { diff: "", errorKind: "unseen_lines" },
      },
    ]);
    expect(tool(items, "e2")).toMatchObject({ status: "error", errorKind: "unseen_lines" });
  });

  it("restores bash minimizer provenance on backfill, same as the live frame (omp 18.16.0)", () => {
    const details = { meta: { minimized: { filter: "grep", inputBytes: 2048, outputBytes: 512 } } };
    const live = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "m5",
      toolName: "bash",
      result: { content: [], details },
    });
    const backfilled = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "m5", name: "bash", arguments: {} }] },
      { role: "toolResult", toolCallId: "m5", toolName: "bash", isError: false, content: [], details },
    ]);
    expect(tool(backfilled, "m5")?.minimized).toEqual(tool(live, "m5")?.minimized);
    expect(tool(backfilled, "m5")?.minimized).toEqual({ filter: "grep", inputBytes: 2048, outputBytes: 512 });
  });
});

describe("preExchange", () => {
  it("is true for an empty transcript", () => {
    expect(preExchange([])).toBe(true);
  });

  it("is true for ambient notices and markers only", () => {
    expect(preExchange([noticeItem("xd:// mounted"), markerItem("THINKING LEVEL")])).toBe(true);
  });

  const exchangeItems: [string, RenderItem][] = [
    ["user", { kind: "user", id: "u1", text: "hello" }],
    ["assistant", { kind: "assistant", id: "a1", text: "hi", thinking: "", narration: "", streaming: false }],
    ["tool", { kind: "tool", id: "t1", toolCallId: "c1", name: "read", args: {}, status: "done" }],
    ["plan", { kind: "plan", id: "p1", title: "Ship it", planFilePath: "PLAN.md", planAbsPath: null, text: null, status: "pending" }],
    ["advisory", { kind: "advisory", id: "ad1", notes: [] }],
    ["irc", { kind: "irc", id: "i1", from: "Main", text: "ping" }],
    ["shell", { kind: "shell", id: "sh1", command: "ls", status: "done" }],
  ];

  it.each(exchangeItems)("is false once a %s item is present", (_kind, item) => {
    expect(preExchange([noticeItem("n"), item])).toBe(false);
  });
});

describe("itemSearchText", () => {
  it("includes the assistant's thinking beside its text", () => {
    const item: RenderItem = { kind: "assistant", id: "a1", text: "Ship it", thinking: "hmm, let me check", narration: "", streaming: false };

    const text = itemSearchText(item);
    expect(text).toContain("Ship it");
    expect(text).toContain("hmm, let me check");
  });

  it("includes a tool's intent, args and resultText", () => {
    const item: RenderItem = {
      kind: "tool",
      id: "t1",
      toolCallId: "c1",
      name: "bash",
      args: { command: "deploy.sh --env staging" },
      status: "done",
      intent: "Running the deploy script",
      resultText: "Deployed to staging",
    };
    const text = itemSearchText(item);
    expect(text).toContain("Running the deploy script");
    expect(text).toContain("deploy.sh --env staging");
    expect(text).toContain("Deployed to staging");
  });

  it("includes a command's output", () => {
    const item: RenderItem = { kind: "command", id: "c1", name: "mcp", args: "", status: "done", output: "3 servers online" };
    expect(itemSearchText(item)).toContain("3 servers online");
  });

  it("includes a shell row's command and output", () => {
    const item: RenderItem = {
      kind: "shell",
      id: "sh1",
      command: "git log --oneline",
      status: "done",
      output: "deadbeef fix it",
    };
    const text = itemSearchText(item);
    expect(text).toContain("git log --oneline");
    expect(text).toContain("deadbeef fix it");
  });

  it("is a marker's label", () => {
    expect(itemSearchText(markerItem("THINKING LEVEL"))).toBe("THINKING LEVEL");
  });
});

describe("findMatches", () => {
  const items: RenderItem[] = [
    { kind: "user", id: "u1", text: "Ship the FIND bar" },
    { kind: "assistant", id: "a1", text: "Find is Find, the bar is small", thinking: "", narration: "", streaming: false },
    { kind: "user", id: "u2", text: "unrelated" },
    { kind: "user", id: "u3", text: "then ship find" },
  ];

  it("matches case-insensitively as a literal substring", () => {
    expect(findMatches(items, "FIND")).toEqual(["u1", "a1", "u3"]);
  });

  it("transcript order, one id per matching item", () => {
    expect(findMatches(items, "find")).toEqual(["u1", "a1", "u3"]);
  });

  it("excludes non-matching items", () => {
    expect(findMatches(items, "the FIND bar")).toEqual(["u1"]);
    expect(findMatches(items, "no-such-token")).toEqual([]);
  });

  it("returns [] for an empty or whitespace query", () => {
    expect(findMatches(items, "")).toEqual([]);
    expect(findMatches(items, "   ")).toEqual([]);
  });

  it("finds shell rows by command and output text", () => {
    const shell: RenderItem[] = [
      { kind: "shell", id: "sh1", command: "seq 1 3", status: "done", output: "1\n2\n3\n" },
    ];
    expect(findMatches(shell, "seq")).toEqual(["sh1"]);
    expect(findMatches(shell, "2\n3")).toEqual(["sh1"]);
  });
});

describe("item timestamps (issue #273)", () => {
  const FIXED = Date.parse("2026-08-24T12:00:00.000Z");

  it("stamps a live user item off the message timestamp, falling back to Date.now", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(FIXED));
      const stamped = reduceEvent([], {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1234 },
      });
      expect(stamped[0]).toMatchObject({ kind: "user", timestamp: 1234 });
      const fallback = reduceEvent([], {
        type: "message_start",
        message: { role: "user", content: [{ type: "text", text: "hi" }] },
      });
      expect(fallback[0]).toMatchObject({ kind: "user", timestamp: FIXED });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stamps live tool cards at creation in both branches; later updates do not re-stamp", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(FIXED));
      const streamed = reduceEvent([], {
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_start",
          contentIndex: 0,
          partial: {
            content: [{ type: "toolCall", id: "c1", name: "write", arguments: {} }],
          },
        },
      });
      expect(tool(streamed, "c1")).toMatchObject({ timestamp: FIXED });

      const exec = reduceEvent([], {
        type: "tool_execution_start",
        toolCallId: "c2",
        toolName: "edit",
      });
      expect(tool(exec, "c2")).toMatchObject({ timestamp: FIXED });

      vi.setSystemTime(new Date(FIXED + 1000));
      const again = reduceEvent(streamed, {
        type: "tool_execution_start",
        toolCallId: "c1",
        toolName: "write",
      });
      expect(tool(again, "c1")).toMatchObject({ timestamp: FIXED });
    } finally {
      vi.useRealTimers();
    }
  });

  it("backfills user and tool timestamps from entry fields; toolResult never overwrites", () => {
    const items = historyToItems([
      { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 111 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c9", name: "write", arguments: {} }],
        timestamp: 222,
      },
      {
        role: "toolResult",
        toolCallId: "c9",
        content: [{ type: "text", text: "ok" }],
        details: { path: "/a.txt", op: "write", timestamp: 333 },
      },
    ]);
    const u = items.find((i) => i.kind === "user");
    expect(u).toMatchObject({ timestamp: 111 });
    expect(tool(items, "c9")).toMatchObject({ timestamp: 222, path: "/a.txt", op: "write" });
  });

  it("markerItem stamps Date.now() by default and honors an explicit timestamp", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(FIXED));
      expect(markerItem("auto-compaction started")).toMatchObject({ timestamp: FIXED });
      expect(markerItem("auto-retry 1/3 started", "copper", 42)).toMatchObject({ timestamp: 42 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("backfill synthesizes no markers", () => {
    const items = historyToItems([
      { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 },
      { role: "custom", customType: "advisor", content: "note", timestamp: 3 },
    ]);
    expect(items.some((i) => i.kind === "marker")).toBe(false);
  });
});

describe("delta-mode streaming (issue #718)", () => {
  const delta = (type: string, fields: Record<string, unknown> = {}) => ({
    type: "message_update",
    assistantMessageEvent: { type, contentIndex: 1, ...fields },
  });

  it("accumulates toolcall_delta fragments into a growing args draft", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("toolcall_start"));
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(tool(items, "")).toMatchObject({ name: "tool", argsStreaming: true });

    items = reduceEvent(items, delta("toolcall_delta", { delta: '{"path": "a.txt"' }));
    expect(tool(items, "")?.args).toEqual({ path: "a.txt" });

    items = reduceEvent(items, delta("toolcall_delta", { delta: ', "content": "hi' }));
    expect(tool(items, "")?.args).toEqual({ path: "a.txt", content: "hi" });

    items = reduceEvent(items, delta("toolcall_delta", { delta: '"}' }));
    expect(tool(items, "")?.args).toEqual({ path: "a.txt", content: "hi" });
  });

  it("keeps one card across toolcall_start → delta fragments → end", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("toolcall_start"));
    items = reduceEvent(items, delta("toolcall_delta", { delta: '{"path": "haiku.txt"}' }));
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_end",
        contentIndex: 1,
        toolCall: { type: "toolCall", id: "w1", name: "write", arguments: { path: "haiku.txt" } },
      },
    });
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(tool(items, "w1")).toMatchObject({
      args: { path: "haiku.txt" },
      argsStreaming: false,
    });
    expect(tool(items, "w1")).not.toHaveProperty("argsText");
  });

  it("drops an unrepairable args fragment without losing the card", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("toolcall_start"));
    items = reduceEvent(items, delta("toolcall_delta", { delta: "{not json" }));
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(tool(items, "")).toMatchObject({ argsStreaming: true });
    expect(tool(items, "")?.argsText).toBe("{not json");
    expect(tool(items, "")?.args).toBeUndefined();
  });

  it("names the card from toolcall_start's block, so a reply write is known while it streams (#969)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(
      items,
      delta("toolcall_start", { block: { type: "toolCall", id: "w1", name: "write", arguments: {} } }),
    );
    items = reduceEvent(items, delta("toolcall_delta", { delta: '{"path":"out://","content":"Hal' }));
    expect(tool(items, "w1")).toMatchObject({
      name: "write",
      argsStreaming: true,
      args: { path: "out://", content: "Hal" },
    });
  });

  it("keeps a bash run's out:// replies from an update with no output text (#969)", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: {} });
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b1",
      partialResult: { content: [{ type: "text", text: "" }], details: { replies: ["first\n"] } },
    });
    expect(tool(items, "b1")).toMatchObject({ status: "running", replies: ["first\n"] });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "b1",
      result: { content: [{ type: "text", text: "(no output)" }], details: { replies: ["first\n", "second"] } },
    });
    expect(tool(items, "b1")).toMatchObject({ status: "done", replies: ["first\n", "second"] });
  });

  it("adapts per frame when a stream mixes partial snapshots and deltas", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_delta",
        contentIndex: 1,
        partial: {
          role: "assistant",
          content: [
            { type: "text", text: "" },
            { type: "toolCall", id: "w1", name: "write", arguments: { path: "a.txt" } },
          ],
        },
      },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: ', "x": 1}' },
    });
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(1);
    expect(tool(items, "w1")?.argsStreaming).toBe(true);
    // The snapshot path wins for correlation; the fragment path keeps the
    // card alive without inventing a second one.
    expect(tool(items, "w1")?.args).toBeDefined();
  });

  it("accumulates text and thinking from delta-only frames", () => {
    let items = reduceEvent([], {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("thinking_delta", { delta: "hm" }));
    items = reduceEvent(items, delta("text_delta", { delta: "hel" }));
    items = reduceEvent(items, delta("text_delta", { delta: "lo" }));
    expect(assistant(items)).toMatchObject({ text: "hello", thinking: "hm", streaming: true });
  });

  it("reconciles the finished item with the authoritative message_end content", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("text_delta", { delta: "half a sent" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "half a sentence" }],
      },
    });
    expect(assistant(items)).toMatchObject({ text: "half a sentence", streaming: false });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("keeps streamed text when message_end carries empty content", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("text_delta", { delta: "partial before the stall" }));
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "stream stalled",
      },
    });
    expect(assistant(items)).toMatchObject({
      text: "partial before the stall",
      streaming: false,
    });
  });

  it("stays silent when the accumulation already matches message_end", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("text_delta", { delta: "exact" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    items = reduceEvent(items, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "exact" }] },
    });
    expect(assistant(items)).toMatchObject({ text: "exact", streaming: false });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("splits message_end-only content into thinking and narration (issue #884)", () => {
    const items = reduceEvent([], {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "narrate", narration: true },
          { type: "thinking", thinking: "plan" },
          { type: "text", text: "done" },
        ],
      },
    });
    expect(assistant(items)).toMatchObject({ thinking: "plan", narration: "narrate", streaming: false });
  });

  it("clears leaked narration from the thinking pane on reconcile without a false warn", () => {
    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    // Narration streams as plain thinking_delta, contaminating item.thinking.
    items = reduceEvent(items, delta("thinking_delta", { delta: "plan" }));
    items = reduceEvent(items, delta("thinking_delta", { delta: "narrate" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "narrate", narration: true },
          { type: "thinking", thinking: "plan" },
        ],
      },
    });
    expect(assistant(items)).toMatchObject({ thinking: "plan", narration: "narrate", streaming: false });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("empties the thinking pane on a pure-narration turn", () => {
    let items = reduceEvent([], {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, delta("thinking_delta", { delta: "running the tests now" }));
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "running the tests now", narration: true }],
      },
    });
    expect(assistant(items)).toMatchObject({ thinking: "", narration: "running the tests now" });
  });

  it("keeps non-boolean and missing narration flags in the thinking pane, joining narration with blank lines", () => {
    const items = reduceEvent([], {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "a", narration: "yes" },
          { type: "thinking", thinking: "b" },
          { type: "thinking", thinking: "c", narration: true },
          { type: "thinking", thinking: "d", narration: true },
        ],
      },
    });
    expect(assistant(items)).toMatchObject({ thinking: "a\nb", narration: "c\n\nd" });
  });

  it("historyToItems splits a narrated replay row identically (issue #884)", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "narrate", narration: true },
          { type: "thinking", thinking: "plan" },
          { type: "text", text: "done" },
        ],
      },
    ]);
    expect(assistant(items)).toMatchObject({ thinking: "plan", narration: "narrate", streaming: false });
  });
});

describe("task file details (issue #975)", () => {
  const sha = "1d2bba0563c367e5b113bdb150f48bfabd28f03abd6f66236a5f80fe1f848cd8";
  // The omp 18.14.0 result shape a file-backed batch item produced for real.
  const details = {
    projectAgentsDir: null,
    totalDurationMs: 1500,
    results: [
      { index: 0, id: "Inline", agent: "task", task: "t", assignment: "t" },
      { index: 1, id: "Pine", agent: "task", assignment: "x", taskFile: "/tmp/brief.md", taskFileSha256: sha },
    ],
  };

  it("replay records the file-backed item at its own index and skips inline items", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "task", arguments: { tasks: [] } }] },
      { role: "toolResult", toolCallId: "c1", toolName: "task", content: [{ type: "text", text: "ok" }], details },
    ]);
    expect(tool(items, "c1")?.taskFiles).toEqual([{ index: 1, path: "/tmp/brief.md", sha256: sha }]);
  });

  it("a live progress update records the hash before the call settles", () => {
    const start = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "c2",
      toolName: "task",
      args: { agent: "task", taskFile: "/tmp/brief.md" },
    });
    const updated = reduceEvent(start, {
      type: "tool_execution_update",
      toolCallId: "c2",
      partialResult: {
        content: [{ type: "text", text: "Running agent Pine..." }],
        details: { results: [], progress: [{ index: 0, id: "Pine", taskFile: "/tmp/brief.md", taskFileSha256: sha }] },
      },
    });
    expect(tool(updated, "c2")).toMatchObject({
      status: "running",
      taskFiles: [{ index: 0, path: "/tmp/brief.md", sha256: sha }],
    });
  });
});

describe.each(["update", "end", "history"] as const)("tool truncation %s projection (issue #1065)", (source) => {
  const truncation = {
    direction: "middle",
    truncatedBy: "middle",
    elidedBytes: 312000,
    elidedLines: 4120,
    headRange: { start: 1, end: 10 },
    tailRange: { start: 4131, end: 4140 },
  };
  const columnTruncated = {
    maxColumn: 768,
    unit: "bytes",
    lines: { first: 5, last: 9 },
    rawByteCap: 4096,
  };
  const output = "head\n[Some lines truncated to 768 bytes. Use artifact://result:raw:5-9 to read complete lines.]\ntail";

  function project(details: unknown, text = output): ToolItem | undefined {
    const content = [{ type: "text", text }];
    if (source === "history") {
      return tool(historyToItems([
        { role: "assistant", content: [{ type: "toolCall", id: "cut", name: "bash", arguments: {} }] },
        { role: "toolResult", toolCallId: "cut", content, details },
      ]), "cut");
    }
    const started = reduceEvent([], { type: "tool_execution_start", toolCallId: "cut", toolName: "bash" });
    return tool(reduceEvent(started, source === "update"
      ? { type: "tool_execution_update", toolCallId: "cut", partialResult: { content, details } }
      : { type: "tool_execution_end", toolCallId: "cut", result: { content, details } }), "cut");
  }

  it("keeps both metadata branches and leaves the recovery notice identical", () => {
    const item = project({
      meta: {
        truncation: { ...truncation, artifactId: "not-for-display" },
        limits: { columnTruncated },
        minimized: { filter: "grep", inputBytes: 500000, outputBytes: 1000 },
      },
    });
    expect(item?.toolTruncation).toEqual({ truncation, columnTruncated });
    expect(item?.minimized).toEqual({ filter: "grep", inputBytes: 500000, outputBytes: 1000 });
    expect(source === "update" ? item?.partialText : item?.resultText).toBe(output);
    expect(item?.status).toBe(source === "update" ? "running" : "done");
  });

  it("projects middle elision even when the column metadata is malformed", () => {
    expect(project({ meta: { truncation, limits: { columnTruncated: { maxColumn: "768" } } } })?.toolTruncation)
      .toEqual({ truncation });
  });

  it("projects column limits even when middle-elision metadata is malformed", () => {
    expect(project({ meta: { truncation: { direction: "sideways" }, limits: { columnTruncated } } })?.toolTruncation)
      .toEqual({ columnTruncated });
  });

  it.each([
    undefined,
    null,
    { wallTimeMs: 5 },
    { meta: {} },
    { meta: { truncation: [], limits: { columnTruncated: "invalid" } } },
    { meta: { truncation: { direction: "middle", truncatedBy: "unknown" }, limits: { columnTruncated: { maxColumn: "768" } } } },
    { truncated: true, outputBytes: 1000, outputLines: 50, columnMax: 768 },
  ])("omits toolTruncation for absent or deviant details %j", (details) => {
    const item = project(details);
    expect(item).toBeDefined();
    expect(item?.toolTruncation).toBeUndefined();
    expect(source === "update" ? item?.partialText : item?.resultText).toBe(output);
  });

  it("retains metadata when output text is empty", () => {
    const item = project({ meta: { truncation, limits: { columnTruncated } } }, "");
    expect(item?.toolTruncation).toEqual({ truncation, columnTruncated });
  });
});

describe("tool truncation settlement", () => {
  const preview = { direction: "middle", truncatedBy: "middle", elidedLines: 40 };

  it.each([undefined, { meta: { truncation: { ...preview, elidedLines: 2 } } }])(
    "replaces preview facts with the final result %j", (details) => {
      const started = reduceEvent([], { type: "tool_execution_start", toolCallId: "cut", toolName: "bash" });
      const running = reduceEvent(started, {
        type: "tool_execution_update", toolCallId: "cut",
        partialResult: { details: { meta: { truncation: preview } } },
      });
      const updated = reduceEvent(running, {
        type: "tool_execution_update", toolCallId: "cut",
        partialResult: { content: [{ type: "text", text: "still running" }] },
      });
      expect(tool(updated, "cut")?.toolTruncation).toEqual({ truncation: preview });
      const ended = reduceEvent(updated, {
        type: "tool_execution_end", toolCallId: "cut",
        result: { content: [{ type: "text", text: "final output" }], details },
      });
      expect(tool(ended, "cut")?.toolTruncation).toEqual(
        details ? { truncation: { ...preview, elidedLines: 2 } } : undefined,
      );
      expect(tool(ended, "cut")?.status).toBe("done");
    },
  );
});

// Provider replay resets (issue #1089): `assistantMessageEvent.type === "start"`
// is the boundary where a replacement attempt abandons the previous one. The
// reducer must clear the abandoned text/thinking, retract previews that never
// executed, keep cards whose execution genuinely started (including work that
// parks as background), let later calls reuse content indexes cleanly, and do
// all of it identically in full-snapshot and delta event modes.
describe("provider replay reset (issue #1089)", () => {
  const frame = (type: string, fields: Record<string, unknown> = {}) => ({
    type: "message_update",
    assistantMessageEvent: { type, ...fields },
  });
  const startWith = (message: Record<string, unknown> = { role: "assistant", content: [] }) => ({
    type: "message_update",
    assistantMessageEvent: { type: "start", message },
  });

  /** The issue's reproduction, delta shape: full frames carry `partial` on every update. */
  function replayAbandonedAttempt(withPartial: boolean): RenderItem[] {
    const partialAt = (text: string, toolArgs?: Record<string, unknown>) =>
      withPartial
        ? {
            partial: {
              role: "assistant",
              content: [
                { type: "text", text },
                ...(toolArgs
                  ? [{ type: "toolCall", id: "abandoned", name: "bash", arguments: toolArgs }]
                  : []),
              ],
            },
          }
        : {};
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "Abandoned attempt. ", ...partialAt("Abandoned attempt. ") }));
    items = reduceEvent(
      items,
      frame("toolcall_start", {
        contentIndex: 1,
        ...(withPartial
          ? partialAt("Abandoned attempt. ", {})
          : { block: { type: "toolCall", id: "abandoned", name: "bash", arguments: {} } }),
      }),
    );
    items = reduceEvent(
      items,
      frame("toolcall_delta", {
        contentIndex: 1,
        delta: '{"command":"echo old"}',
        ...partialAt("Abandoned attempt. ", { command: "echo old" }),
      }),
    );
    // No tool_execution_start: the preview never ran. The provider replays.
    items = reduceEvent(items, startWith());
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "Replacement attempt." }));
    return items;
  }

  for (const mode of ["delta", "full"] as const) {
    const withPartial = mode === "full";
    it(`resets text and retracts the unexecuted preview (${mode} mode)`, () => {
      const items = replayAbandonedAttempt(withPartial);
      expect(assistant(items)).toMatchObject({ text: "Replacement attempt.", streaming: true });
      expect(items.filter((i) => i.kind === "tool")).toHaveLength(0);
    });
  }

  it("retracts abandoned thinking and narration with the text", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("thinking_delta", { contentIndex: 0, delta: "old thoughts" }));
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "old prose" }));
    items = reduceEvent(items, startWith());
    expect(assistant(items)).toMatchObject({ text: "", thinking: "", narration: "", streaming: true });
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "new" }));
    expect(assistant(items)).toMatchObject({ text: "new", thinking: "" });
  });

  it("never trusts the snapshot a start carries — its streamed content is not trustworthy", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "streamed" }));
    // The cloned partial may hold MORE than what streamed before the start was
    // consumed; adopting it would resurrect abandoned text.
    items = reduceEvent(
      items,
      { type: "message_update", assistantMessageEvent: { type: "start", contentIndex: 0, message: { role: "assistant", content: [{ type: "text", text: "untrusted snapshot" }] } } },
    );
    expect(assistant(items)).toMatchObject({ text: "", thinking: "" });
  });

  it("keeps cards whose execution started through a replay, with identity and lifecycle", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 0, block: { type: "toolCall", id: "bg1", name: "bash", arguments: {} } }));
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "bg1", toolName: "bash", args: { command: "sleep 60" } });
    // Execution ended (a job parked as background settles its card at return);
    // the replay must not touch this card either way.
    items = reduceEvent(items, startWith());
    expect(tool(items, "bg1")).toMatchObject({ status: "running", executionStarted: true });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 0, block: { type: "toolCall", id: "abandoned", name: "write", arguments: {} } }));
    items = reduceEvent(items, startWith());
    expect(tool(items, "bg1")).toMatchObject({ status: "running" });
    expect(tool(items, "abandoned")).toBeUndefined();
  });

  it("keeps a settled card ahead of the streaming assistant through a replay", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 0, block: { type: "toolCall", id: "e1", name: "edit", arguments: {} } }));
    items = reduceEvent(items, { type: "tool_execution_start", toolCallId: "e1", toolName: "edit" });
    items = reduceEvent(items, { type: "tool_execution_end", toolCallId: "e1", result: { content: [{ type: "text", text: "ok" }] } });
    // message_end settles the assistant; a fresh message replays after it.
    items = reduceEvent(items, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "first" }] } });
    items = reduceEvent(items, { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, startWith());
    expect(tool(items, "e1")).toMatchObject({ status: "done", executionStarted: true });
  });

  it("lets a later call reuse the content index without inheriting the abandoned preview", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 1, block: { type: "toolCall", id: "abandoned", name: "bash", arguments: {} } }));
    items = reduceEvent(items, frame("toolcall_delta", { contentIndex: 1, delta: '{"command":"echo old"}' }));
    // No reset frame at all — the replacement attempt starts via message_start
    // (the shape some runtimes take): the stranded preview must not absorb it.
    items = reduceEvent(items, { type: "message_end", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 1, block: { type: "toolCall", id: "fresh", name: "write", arguments: {} } }));
    expect(tool(items, "fresh")).toMatchObject({ name: "write", argsStreaming: true });
    expect(tool(items, "abandoned")).toMatchObject({ status: "running", argsStreaming: true });
    expect(items.filter((i) => i.kind === "tool")).toHaveLength(2);
  });

  it("an ordinary initial stream start opens the assistant without resetting history", () => {
    let items = reduceEvent([], { type: "message_end", message: { role: "user", content: [{ type: "text", text: "go" }] } });
    // No message_start (a client joined between the frames): `start` is the
    // stream opening; the earlier user item stands.
    items = reduceEvent(items, startWith());
    items = reduceEvent(items, frame("text_delta", { contentIndex: 0, delta: "working" }));
    expect(items.filter((i) => i.kind === "assistant")).toHaveLength(1);
    expect(assistant(items)).toMatchObject({ text: "working", streaming: true });
  });

  it("argsStreaming false is not execution: a card settled only by toolcall_end is still retractable by a replay", () => {
    // toolcall_end clears argsStreaming BEFORE tool_execution_start; a preview
    // whose args completed but never ran must still retract.
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, frame("toolcall_start", { contentIndex: 0, block: { type: "toolCall", id: "p1", name: "bash", arguments: {} } }));
    items = reduceEvent(items, frame("toolcall_end", { contentIndex: 0, toolCall: { type: "toolCall", id: "p1", name: "bash", arguments: { command: "echo old" } } }));
    expect(tool(items, "p1")).toMatchObject({ argsStreaming: false, status: "running" });
    items = reduceEvent(items, startWith());
    expect(tool(items, "p1")).toBeUndefined();
  });
});

// Issue #1205: omp ≥18.18.2's BashResult.fork (ShellForkOutcome on the wire)
// reaches the shell row through shellOutputFields; malformed or absent reads as none.
describe("parseShellFork / shellOutputFields fork (issue #1205)", () => {
  it("reads a well-formed fork outcome", () => {
    expect(parseShellFork({ fork: { carried: false, jobs: true } })).toEqual({ carried: false, jobs: true });
    expect(parseShellFork({ fork: { carried: true, jobs: false } })).toEqual({ carried: true, jobs: false });
  });

  it("reads absent or malformed fork as none", () => {
    expect(parseShellFork({})).toBeUndefined();
    expect(parseShellFork({ fork: undefined })).toBeUndefined();
    expect(parseShellFork({ fork: "yes" })).toBeUndefined();
    expect(parseShellFork({ fork: { carried: false } })).toBeUndefined();
    expect(parseShellFork({ fork: { carried: "false", jobs: false } })).toBeUndefined();
  });

  it("carries fork through shellOutputFields on both the plain and the locally-capped path", () => {
    expect(shellOutputFields({ output: "hi\n", fork: { carried: false, jobs: false } })).toMatchObject({
      fork: { carried: false, jobs: false },
    });
    const capped = shellOutputFields({
      output: "x".repeat(70 * 1024),
      fork: { carried: true, jobs: true },
    });
    expect(capped.fork).toEqual({ carried: true, jobs: true });
    expect(capped.localDroppedChars).toBeGreaterThan(0);
  });

  it("omits fork entirely for a result without one", () => {
    expect("fork" in shellOutputFields({ output: "hi\n" })).toBe(false);
  });
});

describe("ask answer details (issue #1203)", () => {
  function asked(details: unknown, name = "ask") {
    const content = [{ type: "text", text: "User answers:\n..." }];
    const live = reduceEvent(
      [{ kind: "tool", id: "a1", toolCallId: "ask1", name, args: { html: "<form></form>" }, status: "running" }],
      { type: "tool_execution_end", toolCallId: "ask1", toolName: name, isError: false, result: { content, details } },
    );
    const history = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "ask1", name, arguments: { html: "<form></form>" } }] },
      { role: "toolResult", toolCallId: "ask1", toolName: name, isError: false, content, details },
    ]);
    return [tool(live, "ask1")!, tool(history, "ask1")!];
  }

  it("reads the 18.18.3+ answers/notes/timedOut shape", () => {
    const details = {
      answers: [
        { name: "db", question: "Session store", answer: "SQLite" },
        { name: "ttl", question: "Lifetime (days)", answer: 30 },
        { name: "tags", question: "Tags", answer: ["a", "b"] },
        { name: "skip", question: "Optional", answer: "" },
      ],
      notes: [{ name: "db", question: "Session store", option: "SQLite", value: "sqlite", text: "one file" }],
      timedOut: true,
    };
    for (const item of asked(details)) {
      expect(item.askFacts).toEqual({
        answers: [
          { name: "db", question: "Session store", answer: "SQLite" },
          { name: "ttl", question: "Lifetime (days)", answer: "30" },
          { name: "tags", question: "Tags", answer: ["a", "b"] },
          { name: "skip", question: "Optional", answer: "" },
        ],
        notes: [{ name: "db", option: "SQLite", text: "one file" }],
        timedOut: true,
      });
    }
  });

  it("normalizes the pre-18.18.3 single-question shape", () => {
    const details = {
      question: "Which retry?",
      options: ["none", "backoff"],
      multi: false,
      selectedOptions: ["backoff"],
      customInput: " jittered backoff ",
      note: "keeps tests fast",
      noteOption: "backoff",
      timedOut: true,
    };
    for (const item of asked(details)) {
      expect(item.askFacts).toEqual({
        answers: [{ name: "", question: "Which retry?", answer: ["backoff", "jittered backoff"] }],
        notes: [{ name: "", option: "backoff", text: "keeps tests fast" }],
        timedOut: true,
      });
    }
  });

  it("normalizes the pre-18.18.3 results[] shape and folds per-question timeouts", () => {
    const details = {
      results: [
        { id: "q1", question: "One?", options: [], multi: false, selectedOptions: ["yes"] },
        { id: "q2", question: "Two?", options: [], multi: true, selectedOptions: [] },
      ],
    };
    for (const item of asked(details)) {
      expect(item.askFacts).toEqual({
        answers: [
          { name: "q1", question: "One?", answer: ["yes"] },
          { name: "q2", question: "Two?", answer: [] },
        ],
        timedOut: false,
      });
    }
  });

  it.each([undefined, {}, { answers: "foreign" }, { answers: [null, { answer: "x" }] }, { results: [{ options: [] }] }])(
    "leaves cards undecorated for malformed or questionless details %j",
    (details) => {
      for (const item of asked(details)) expect("askFacts" in item).toBe(false);
    },
  );

  it("does not interpret another tool's answers as ask facts", () => {
    const details = { answers: [{ name: "x", question: "Q", answer: "A" }] };
    for (const item of asked(details, "web_search")) expect("askFacts" in item).toBe(false);
  });
});

describe("bash tool-command nesting (issue #1274)", () => {
  const dispatches = [
    { tool: "lsp", mode: "help", exitCode: 0 },
    { tool: "read", mode: "execute", exitCode: 0, args: { path: "a.ts" } },
  ];

  it("carries the bash result's dispatch record onto the card", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "b1",
      toolName: "bash",
      result: { content: [{ type: "text", text: "ok" }], details: { toolCommands: dispatches } },
    });
    expect(tool(items, "b1")).toMatchObject({ toolCommands: dispatches });
  });

  it("grows the record mid-run and ignores a heartbeat repeating it", () => {
    let items = reduceEvent([], { type: "tool_execution_start", toolCallId: "b2", toolName: "bash" });
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b2",
      toolName: "bash",
      partialResult: { content: [], details: { toolCommands: [dispatches[0]] } },
    });
    expect(tool(items, "b2")?.toolCommands).toHaveLength(1);
    // A repeat of the record already carried leaves the item identity untouched.
    const repeated = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b2",
      toolName: "bash",
      partialResult: { content: [], details: { toolCommands: [dispatches[0]] } },
    });
    expect(repeated).toBe(items);
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b2",
      toolName: "bash",
      partialResult: { content: [], details: { toolCommands: dispatches } },
    });
    expect(tool(items, "b2")?.toolCommands).toHaveLength(2);
  });

  it("carries the record through replay and leaves a quiet run without one", () => {
    const history = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "b3", name: "bash", arguments: {} }] },
      {
        role: "toolResult", toolCallId: "b3", toolName: "bash", isError: false,
        content: [{ type: "text", text: "ok" }], details: { toolCommands: dispatches },
      },
      { role: "assistant", content: [{ type: "toolCall", id: "b4", name: "bash", arguments: {} }] },
      {
        role: "toolResult", toolCallId: "b4", toolName: "bash", isError: false,
        content: [{ type: "text", text: "ok" }], details: {},
      },
    ]);
    expect(tool(history, "b3")).toMatchObject({ toolCommands: dispatches });
    expect(tool(history, "b4")).not.toHaveProperty("toolCommands");
  });

  it("updates an in-place dispatch when a running command settles its exitCode", () => {
    let items = reduceEvent([], { type: "tool_execution_start", toolCallId: "b5", toolName: "bash" });
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b5",
      toolName: "bash",
      partialResult: {
        content: [],
        details: { toolCommands: [{ tool: "read", mode: "execute", exitCode: 1, args: { path: "a.ts" } }] },
      },
    });
    expect(tool(items, "b5")?.toolCommands?.[0]?.exitCode).toBe(1);
    // Same array length, but exitCode transitions 1 → 0 once finish() fires.
    items = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b5",
      toolName: "bash",
      partialResult: {
        content: [],
        details: { toolCommands: [{ tool: "read", mode: "execute", exitCode: 0, args: { path: "a.ts" } }] },
      },
    });
    expect(tool(items, "b5")?.toolCommands?.[0]?.exitCode).toBe(0);
  });

  it("ignores stray toolCommands details on non-bash tools and indexes bash dispatches in search", () => {
    const nonBash = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "w1",
      toolName: "write",
      result: { content: [{ type: "text", text: "ok" }], details: { toolCommands: dispatches } },
    });
    expect(tool(nonBash, "w1")).not.toHaveProperty("toolCommands");

    const bash = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "b6",
      toolName: "bash",
      result: { content: [{ type: "text", text: "x".repeat(40_000) }], details: { toolCommands: dispatches } },
    });
    expect(itemSearchText(tool(bash, "b6")!)).toContain("lsp");
  });
});

describe("nested tool calls and brief intent labels (issue #1274)", () => {
  it("carries parentToolCallId/toolIntentLabel from tool_execution_start", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "c1",
      toolName: "read",
      parentToolCallId: "e1",
      toolIntentLabel: "Reading config",
      intent: "Reading config.json: 3 lines",
    });
    expect(tool(items, "c1")?.parentToolCallId).toBe("e1");
    expect(tool(items, "c1")?.toolIntentLabel).toBe("Reading config");
  });

  it("carries the fields when the end event arrives without a start", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "c2",
      toolName: "grep",
      parentToolCallId: "e1",
      toolIntentLabel: "Searching",
      result: { content: [{ type: "text", text: "ok" }] },
      isError: false,
    });
    expect(tool(items, "c2")?.parentToolCallId).toBe("e1");
    expect(tool(items, "c2")?.toolIntentLabel).toBe("Searching");
  });

  it("merges the fields across start and end without clearing either", () => {
    let items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "c3",
      toolName: "bash",
      parentToolCallId: "e1",
    });
    items = reduceEvent(items, {
      type: "tool_execution_end",
      toolCallId: "c3",
      toolName: "bash",
      toolIntentLabel: "Running tests",
      result: { content: [{ type: "text", text: "done" }] },
      isError: false,
    });
    expect(tool(items, "c3")?.parentToolCallId).toBe("e1");
    expect(tool(items, "c3")?.toolIntentLabel).toBe("Running tests");
  });

  it("omits the keys entirely for direct calls (the pre-19.1 wire)", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "d1",
      toolName: "bash",
    });
    expect(tool(items, "d1")).not.toHaveProperty("parentToolCallId");
    expect(tool(items, "d1")).not.toHaveProperty("toolIntentLabel");
  });

  it("drops a non-string parent id instead of trusting it", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "c4",
      toolName: "bash",
      parentToolCallId: { nope: true },
    });
    expect(tool(items, "c4")).not.toHaveProperty("parentToolCallId");
  });

  it("replays the fields through historyToItems from both the call block and the result row", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "e9", name: "eval", arguments: { language: "js" }, toolIntentLabel: "Evaluating JS" },
          { type: "toolCall", id: "c9", name: "read", arguments: { path: "a.ts" }, parentToolCallId: "e9" },
        ],
      },
      { role: "toolResult", toolCallId: "c9", content: [{ type: "text", text: "ok" }], toolIntentLabel: "Reading a.ts" },
    ]);
    expect(tool(items, "e9")?.toolIntentLabel).toBe("Evaluating JS");
    expect(tool(items, "c9")?.parentToolCallId).toBe("e9");
    expect(tool(items, "c9")?.toolIntentLabel).toBe("Reading a.ts");
  });
});

describe("subagent model attribution (issue #1513)", () => {
  const results = [
    { index: 0, id: "Alpha", agent: "scout", resolvedModel: "openrouter/anthropic/claude-opus-5.5:low", resolvedModelIsFallback: false },
    { index: 1, id: "Pine", agent: "task", resolvedModel: "litellm/GLM-5.3-Flash", resolvedModelIsFallback: true },
  ];
  const details = { projectAgentsDir: null, totalDurationMs: 2000, results };

  it("settles the call with one row per spawn, fallback flag carried", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "task",
      result: { content: [{ type: "text", text: "done" }], details },
      isError: false,
    });
    expect(tool(items, "t1")?.taskModels).toEqual([
      { index: 0, model: "openrouter/anthropic/claude-opus-5.5:low", fallback: false },
      { index: 1, model: "litellm/GLM-5.3-Flash", fallback: true },
    ]);
  });

  it("records progress models while the call runs and results win per index", () => {
    const start = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "t2",
      toolName: "task",
      args: { agent: "task", task: "x" },
    });
    const updated = reduceEvent(start, {
      type: "tool_execution_update",
      toolCallId: "t2",
      partialResult: {
        content: [{ type: "text", text: "Running..." }],
        details: { results: [], progress: [{ index: 0, resolvedModel: "litellm/Qwen3.8-Flash-Next" }] },
      },
    });
    expect(tool(updated, "t2")?.taskModels).toEqual([
      { index: 0, model: "litellm/Qwen3.8-Flash-Next", fallback: false },
    ]);
    const settled = reduceEvent(updated, {
      type: "tool_execution_end",
      toolCallId: "t2",
      toolName: "task",
      result: { content: [{ type: "text", text: "done" }], details },
      isError: false,
    });
    expect(tool(settled, "t2")?.taskModels?.find((r) => r.index === 0)?.model).toBe(
      "openrouter/anthropic/claude-opus-5.5:low",
    );
  });

  it("carries nothing for older omp results with no model rows", () => {
    const items = reduceEvent([], {
      type: "tool_execution_end",
      toolCallId: "t3",
      toolName: "task",
      result: { content: [{ type: "text", text: "done" }], details: { results: [{ index: 0, agent: "task" }] } },
      isError: false,
    });
    expect(tool(items, "t3")).not.toHaveProperty("taskModels");
  });

  it("replays model rows through historyToItems", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "toolCall", id: "h1", name: "task", arguments: { tasks: [] } }] },
      { role: "toolResult", toolCallId: "h1", toolName: "task", content: [{ type: "text", text: "ok" }], details },
    ]);
    expect(tool(items, "h1")?.taskModels?.map((r) => r.fallback)).toEqual([false, true]);
  });
});

describe("thinking duration (issue #1513)", () => {
  it("sums the thinking blocks' measured durations on message_end", () => {
    let items = reduceEvent([], { type: "message_start", message: { role: "assistant", content: [] } });
    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "a", duration: 4200 },
          { type: "thinking", thinking: "b", duration: 1300 },
          { type: "text", text: "hi" },
        ],
      },
    });
    expect(assistant(items)).toMatchObject({ thinkingMs: 5500 });
  });

  it("leaves the field absent when no block reports a duration", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "thinking", thinking: "old" }, { type: "text", text: "hi" }] },
    ]);
    expect(assistant(items)).not.toHaveProperty("thinkingMs");
  });

  it("replays a persisted duration from the session file", () => {
    const items = historyToItems([
      { role: "assistant", content: [{ type: "thinking", thinking: "m", duration: 900 }] },
    ]);
    expect(assistant(items)).toMatchObject({ thinkingMs: 900 });
  });
});

describe("assistant abort & interrupted classification (omp 19.4.1, issue #1512)", () => {
  const CLASS_BIT = 0x1000;

  function liveMessageEnd(message: Record<string, unknown>, streamFirst = true): AssistantItem {
    let items: RenderItem[] = [];
    if (streamFirst) {
      items = reduceEvent(items, { type: "message_start", message: { role: "assistant" } });
    }
    items = reduceEvent(items, { type: "message_end", message });
    const item = assistant(items);
    expect(item).toBeDefined();
    return item!;
  }

  function backfilled(message: Record<string, unknown>): AssistantItem {
    const items = historyToItems([message]);
    const item = assistant(items);
    expect(item).toBeDefined();
    return item!;
  }

  it.each(["live", "standalone", "backfill"] as const)(
    "classifies bare, Flag.Abort, and custom normal aborts identically (%s)",
    (mode) => {
      const run = (msg: Record<string, unknown>) =>
        mode === "backfill" ? backfilled(msg) : liveMessageEnd(msg, mode === "live");

      const bare = run({
        role: "assistant",
        content: [{ type: "text", text: "Partial" }],
        stopReason: "aborted",
      });
      expect(bare.stopReason).toBe("aborted");
      expect(bare.interrupted).toBe(true);
      expect(bare.userInterrupted).toBeUndefined();
      expect(bare.abortReason).toBe("Operation aborted");

      const flaggedGeneric = run({
        role: "assistant",
        content: [],
        stopReason: "aborted",
        errorId: OMP_ERROR_FLAG_ABORT | CLASS_BIT,
        errorMessage: GENERIC_ABORT_SENTINEL,
      });
      expect(flaggedGeneric.interrupted).toBe(true);
      expect(flaggedGeneric.userInterrupted).toBeUndefined();
      expect(flaggedGeneric.abortReason).toBe("Operation aborted");

      const custom = run({
        role: "assistant",
        content: [],
        stopReason: "aborted",
        errorMessage: "Provider stream timed out",
      });
      expect(custom.interrupted).toBe(true);
      expect(custom.userInterrupted).toBeUndefined();
      expect(custom.abortReason).toBe("Provider stream timed out");
    },
  );

  it.each(["live", "backfill"] as const)(
    "suppresses abortReason when the aborted assistant message contains a toolCall block (%s)",
    (mode) => {
      const msg = {
        role: "assistant",
        content: [
          { type: "text", text: "Checking" },
          { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
        ],
        stopReason: "aborted",
        errorMessage: "Provider stream timed out",
      };
      const item = mode === "backfill" ? backfilled(msg) : liveMessageEnd(msg);
      expect(item.interrupted).toBe(true);
      expect(item.userInterrupted).toBeUndefined();
      expect(item.abortReason).toBeUndefined();
    },
  );

  it.each(["live", "backfill"] as const)(
    "marks Esc user interrupts and parent agent kills as quiet userInterrupted without abortReason (%s)",
    (mode) => {
      const run = (msg: Record<string, unknown>) =>
        mode === "backfill" ? backfilled(msg) : liveMessageEnd(msg);

      const flaggedEsc = run({
        role: "assistant",
        content: [{ type: "text", text: "Halfway" }],
        stopReason: "aborted",
        errorId: OMP_ERROR_FLAG_USER_INTERRUPT | CLASS_BIT,
        errorMessage: USER_INTERRUPT_LABEL,
      });
      expect(flaggedEsc.stopReason).toBe("aborted");
      expect(flaggedEsc.interrupted).toBe(true);
      expect(flaggedEsc.userInterrupted).toBe(true);
      expect(flaggedEsc.abortReason).toBeUndefined();

      const legacyEsc = run({
        role: "assistant",
        content: [{ type: "text", text: "Halfway" }],
        stopReason: "aborted",
        errorMessage: USER_INTERRUPT_LABEL,
      });
      expect(legacyEsc.interrupted).toBe(true);
      expect(legacyEsc.userInterrupted).toBe(true);
      expect(legacyEsc.abortReason).toBeUndefined();

      const parentKill = run({
        role: "assistant",
        content: [{ type: "text", text: "Working" }],
        stopReason: "aborted",
        errorMessage: AGENT_KILL_LABEL,
      });
      expect(parentKill.interrupted).toBe(true);
      expect(parentKill.userInterrupted).toBe(true);
      expect(parentKill.abortReason).toBeUndefined();
    },
  );

  it.each(["live", "backfill"] as const)(
    "normalizes silent aborts (Flag.SilentAbort, legacy marker, and TTSR custom text) to stop without interrupted (%s)",
    (mode) => {
      const run = (msg: Record<string, unknown>) =>
        mode === "backfill" ? backfilled(msg) : liveMessageEnd(msg);

      const planTransition = run({
        role: "assistant",
        content: [{ type: "text", text: "Switching to plan." }],
        stopReason: "aborted",
        errorId: OMP_ERROR_FLAG_SILENT_ABORT | CLASS_BIT,
        errorMessage: SILENT_ABORT_MARKER,
      });
      expect(planTransition.stopReason).toBe("stop");
      expect(planTransition.interrupted).toBeUndefined();
      expect(planTransition.userInterrupted).toBeUndefined();
      expect(planTransition.abortReason).toBeUndefined();

      const legacySilent = run({
        role: "assistant",
        content: [{ type: "text", text: "Done." }],
        stopReason: "aborted",
        errorMessage: SILENT_ABORT_MARKER,
      });
      expect(legacySilent.stopReason).toBe("stop");
      expect(legacySilent.interrupted).toBeUndefined();
      expect(legacySilent.abortReason).toBeUndefined();

      const ttsrRewind = run({
        role: "assistant",
        content: [{ type: "text", text: "Rewinding." }],
        stopReason: "aborted",
        errorId: OMP_ERROR_FLAG_SILENT_ABORT | CLASS_BIT,
        errorMessage: "TTSR rule triggered",
      });
      expect(ttsrRewind.stopReason).toBe("stop");
      expect(ttsrRewind.interrupted).toBeUndefined();
      expect(ttsrRewind.abortReason).toBeUndefined();
    },
  );

  it("honors explicit wire interrupted overrides on live and backfilled messages", () => {
    const forcedTrue = liveMessageEnd({
      role: "assistant",
      content: [{ type: "text", text: "Cut off" }],
      stopReason: "stop",
      interrupted: true,
    });
    expect(forcedTrue.stopReason).toBe("stop");
    expect(forcedTrue.interrupted).toBe(true);
    expect(forcedTrue.abortReason).toBe("Operation aborted");

    const forcedFalse = backfilled({
      role: "assistant",
      content: [{ type: "text", text: "Done anyway" }],
      stopReason: "aborted",
      interrupted: false,
    });
    expect(forcedFalse.stopReason).toBe("stop");
    expect(forcedFalse.interrupted).toBeUndefined();
    expect(forcedFalse.userInterrupted).toBeUndefined();
    expect(forcedFalse.abortReason).toBeUndefined();

    const silentOverriddenTrue = backfilled({
      role: "assistant",
      content: [{ type: "text", text: "Cut" }],
      stopReason: "aborted",
      errorId: OMP_ERROR_FLAG_SILENT_ABORT | CLASS_BIT,
      interrupted: true,
    });
    expect(silentOverriddenTrue.stopReason).toBe("aborted");
    expect(silentOverriddenTrue.interrupted).toBe(true);
  });
});

describe("attachment citation metadata preservation (issue #1554)", () => {
  it("extracts image, video, paste, and model citations from user message richText", () => {
    const items = historyToItems([
      {
        role: "user",
        content: [
          { type: "text", text: "Compare these" },
          { type: "image", data: "abc", mimeType: "image/png" },
        ],
        richText: [
          { type: "image", n: 1, ref: 2, dims: { w: 640, h: 480 }, link: "/tmp/a.png" },
          { type: "video", n: 1, ref: 3, dims: { w: 1280, h: 720 }, link: "/tmp/b.mp4" },
          { type: "paste", n: 1, ref: 4, wrapped: true, content: "pasted body" },
          { type: "model", agent: "m1", name: "Claude Opus", selector: "anthropic/claude-opus" },
        ],
      },
    ]);
    expect(items).toHaveLength(1);
    const user = items[0]!;
    expect(user.kind).toBe("user");
    if (user.kind !== "user") return;
    expect(user.citations).toEqual([
      { kind: "IMG", ref: 2, imageIndex: 1, dims: { w: 640, h: 480 }, path: "/tmp/a.png" },
      { kind: "VID", ref: 3, imageIndex: 1, dims: { w: 1280, h: 720 }, path: "/tmp/b.mp4" },
      { kind: "ATT", ref: 4, content: "pasted body" },
      { kind: "MDL", ref: 1, label: "Claude Opus", agent: "m1", selector: "anthropic/claude-opus" },
    ]);
  });

  it("captures scratch paths and inline XML citation tags when richText is absent", () => {
    const rawText = [
      'Check <IMG id="1" width="320" height="240"/> and <ATT id="2">hello\nworld</ATT> and <MDL id="1" agent="m1" name="Sonnet"/>',
      "",
      "[omp-ui attachment routing: For tool calls, this prompt's attached image is available as attachment://1. Attachment handles restart at 1 for each prompt. The same image is saved as a file:",
      "/tmp/scratch-1.png",
      "]",
    ].join("\n");
    const items = historyToItems([
      {
        role: "user",
        content: [
          { type: "text", text: rawText },
          { type: "image", data: "imgbytes", mimeType: "image/png" },
        ],
      },
    ]);
    const user = items[0]!;
    expect(user.kind).toBe("user");
    if (user.kind !== "user") return;
    expect(user.citations).toEqual([
      { kind: "IMG", ref: 1, imageIndex: 1, dims: { w: 320, h: 240 }, path: "/tmp/scratch-1.png" },
      { kind: "ATT", ref: 2, content: "hello\nworld" },
      { kind: "MDL", ref: 1, label: "Sonnet", agent: "m1" },
    ]);
  });

  it("attaches hidden image-attachment and video-attachment custom messages to the next user item without rendering rows", () => {
    const items = historyToItems([
      {
        role: "custom",
        customType: "image-attachment",
        display: false,
        details: { index: 1, ref: 7, path: "/tmp/hidden.png" },
      },
      {
        role: "custom",
        customType: "video-attachment",
        display: false,
        details: { index: 1, ref: 2, path: "/tmp/hidden.mp4" },
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Analyze" },
          { type: "image", data: "xyz", mimeType: "image/png" },
        ],
      },
    ]);
    expect(items).toHaveLength(1);
    const user = items[0]!;
    expect(user.kind).toBe("user");
    if (user.kind !== "user") return;
    expect(user.citations).toEqual([
      { kind: "IMG", ref: 7, imageIndex: 1, path: "/tmp/hidden.png" },
      { kind: "VID", ref: 2, imageIndex: 1, path: "/tmp/hidden.mp4" },
    ]);
  });
});

describe("Work Tape bashPrograms reduction (issue #1623)", () => {
  const traceDetails = (state: "running" | "ok", ns?: number, st?: number) => ({
    trace: {
      v: 1,
      seq: 3,
      t_ns: 120_000_000,
      script: "rg foo src | python3 parse.py",
      units: [
        {
          at: 0,
          line: 1,
          nodes: [
            { k: "simple", lo: 0, hi: 10, state: "ok", res: "external", at: 1_000_000, ns: 20_000_000, st: 0 },
            { k: "word", p: 0, lo: 0, hi: 2, state: "ok" },
            { k: "simple", lo: 13, hi: 29, state, res: "external", at: 25_000_000, ...(ns !== undefined ? { ns } : {}), ...(st !== undefined ? { st } : {}), ...(state === "running" ? { live: 1 } : {}) },
            { k: "word", p: 2, lo: 13, hi: 20, state: "ok" },
          ],
        },
      ],
    },
  });

  it("reduces details.trace across tool_execution_update with heartbeat dedupe and tool_execution_end", () => {
    const items = reduceEvent([], {
      type: "tool_execution_start",
      toolCallId: "b1",
      toolName: "bash",
      args: { command: "rg foo src | python3 parse.py" },
    });
    const firstUpdate = reduceEvent(items, {
      type: "tool_execution_update",
      toolCallId: "b1",
      partialResult: { content: [], details: traceDetails("running") },
    });
    expect(firstUpdate).not.toBe(items);
    const runningTool = firstUpdate[0]!;
    expect(runningTool.kind).toBe("tool");
    if (runningTool.kind !== "tool") return;
    expect(runningTool.bashPrograms?.map((p) => [p.name, p.state])).toEqual([
      ["rg", "ok"],
      ["python3", "running"],
    ]);

    // Identical heartbeat frame returns the exact same array reference
    const dupUpdate = reduceEvent(firstUpdate, {
      type: "tool_execution_update",
      toolCallId: "b1",
      partialResult: { content: [], details: traceDetails("running") },
    });
    expect(dupUpdate).toBe(firstUpdate);

    const ended = reduceEvent(firstUpdate, {
      type: "tool_execution_end",
      toolCallId: "b1",
      toolName: "bash",
      isError: false,
      result: { content: [{ type: "text", text: "ok" }], details: traceDetails("ok", 80_000_000, 0) },
    });
    const doneTool = ended[0]!;
    expect(doneTool.kind).toBe("tool");
    if (doneTool.kind !== "tool") return;
    expect(doneTool.bashPrograms?.map((p) => [p.name, p.state, p.durationMs])).toEqual([
      ["rg", "ok", 20],
      ["python3", "ok", 80],
    ]);
    expect(itemSearchText(doneTool)).toContain("python3");
  });

  it("hydrates bashPrograms in historyToItems and ignores details.trace on non-bash tools", () => {
    const items = historyToItems([
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "b1", name: "bash", arguments: { command: "rg foo src | python3 parse.py" } },
          { type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "b1",
        toolName: "bash",
        content: [{ type: "text", text: "ok" }],
        details: traceDetails("ok", 50_000_000, 0),
      },
      {
        role: "toolResult",
        toolCallId: "r1",
        toolName: "read",
        content: [{ type: "text", text: "file" }],
        details: traceDetails("ok", 50_000_000, 0),
      },
    ]);
    const bashItem = items.find((i) => i.kind === "tool" && i.toolCallId === "b1");
    const readItem = items.find((i) => i.kind === "tool" && i.toolCallId === "r1");
    expect(bashItem?.kind === "tool" && bashItem.bashPrograms?.length).toBe(2);
    expect(readItem?.kind === "tool" && readItem.bashPrograms).toBeUndefined();
  });
});

describe("parsePartialArgs trailing escape hardening (issue #1624)", () => {
  it("repairs an odd trailing backslash inside an open string", () => {
    expect(parsePartialArgs('{"html":"<form><p>Hello\\')).toEqual({ html: "<form><p>Hello" });
    expect(parsePartialArgs('{"html":"<form><p>Slash\\\\\\')).toEqual({ html: "<form><p>Slash\\" });
  });

  it("preserves an even trailing backslash pair inside an open string", () => {
    expect(parsePartialArgs('{"html":"<form><p>Slash\\\\')).toEqual({ html: "<form><p>Slash\\" });
  });

  it("strips an incomplete \\uXXXX escape at the end of an open string", () => {
    expect(parsePartialArgs('{"html":"<form><p>Arrow \\u21')).toEqual({ html: "<form><p>Arrow " });
    expect(parsePartialArgs('{"html":"<form><p>Arrow \\u')).toEqual({ html: "<form><p>Arrow " });
    expect(parsePartialArgs('{"html":"<form><p>Escaped \\\\u21')).toEqual({ html: "<form><p>Escaped \\u21" });
  });
});

describe("settled assistant request telemetry (issue #1625)", () => {
  it("preserves requestId, providerRetries, and longestSilenceMs across message_end and historyToItems", () => {
    const wireMsg = {
      role: "assistant",
      content: [{ type: "text", text: "Done." }],
      requestId: "req_abc123",
      ttft: 65_000,
      duration: 90_000,
      longestSilenceMs: 72_000,
      providerRetries: [
        { at: 1000, attempt: 1, maxAttempts: 5, status: 529, reason: "Overloaded", delayMs: 3000 },
      ],
    };

    let items = reduceEvent([], { type: "message_start", message: { role: "assistant" } });
    items = reduceEvent(items, { type: "message_end", message: wireMsg });
    const liveItem = items[0]!;
    expect(liveItem.kind).toBe("assistant");
    if (liveItem.kind === "assistant") {
      expect(liveItem.requestId).toBe("req_abc123");
      expect(liveItem.ttftMs).toBe(65_000);
      expect(liveItem.longestSilenceMs).toBe(72_000);
      expect(liveItem.providerRetries).toHaveLength(1);
      expect(liveItem.providerRetries?.[0]?.status).toBe(529);
    }

    const hist = historyToItems([wireMsg]);
    const histItem = hist[0]!;
    expect(histItem.kind).toBe("assistant");
    if (histItem.kind === "assistant") {
      expect(histItem.requestId).toBe("req_abc123");
      expect(histItem.longestSilenceMs).toBe(72_000);
      expect(histItem.providerRetries).toHaveLength(1);
    }
  });
});

describe("btw-inject custom messages (#1828)", () => {
  it("reduces live message_start + message_end into one deduplicated btwInject row, never a user bubble", () => {
    const msg = {
      role: "custom",
      customType: "btw-inject",
      content: "Refocus on the parser error path",
      display: true,
      attribution: "user",
      timestamp: 1766050000000,
    };
    let items = reduceEvent([], { type: "message_start", message: msg });
    items = reduceEvent(items, { type: "message_end", message: msg });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "btwInject",
      text: "Refocus on the parser error path",
      timestamp: 1766050000000,
    });
  });

  it("replays btw-inject block arrays with images and unwraps <inject> envelopes via historyToItems", () => {
    const items = historyToItems([
      {
        role: "custom",
        customType: "btw-inject",
        content: [
          { type: "text", text: "Note <inject>Check line 42\tfirst</inject>" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
        timestamp: 1766050001000,
      },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "btwInject",
      text: "Check line 42   first",
      images: [{ data: "AAAA", mimeType: "image/png" }],
      timestamp: 1766050001000,
    });
  });
});

describe("reduceEventsBatch", () => {
  it("matches sequential reduceEvent across mixed text, thinking, delta toolcalls (split mid-escape), and lifecycle frames", () => {
    const startFrame = { type: "message_start", message: { role: "assistant" } };
    const toolStart = {
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 1,
        block: { type: "toolCall", id: "call-1", name: "write", arguments: {} },
      },
    };
    const jsonPayload = '{"path":"src/app.ts","content":"line1\\nline2\\u0041\\t\\"ok\\""}';
    const deltaFrames = Array.from(jsonPayload, (ch) => ({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: ch },
    }));
    const frames: unknown[] = [
      startFrame,
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "Plan " } },
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", text: "step 1" } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hello " } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", text: "world" } },
      toolStart,
      ...deltaFrames.slice(0, 25),
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "!" } },
      ...deltaFrames.slice(25),
      {
        type: "message_update",
        assistantMessageEvent: {
          type: "toolcall_end",
          contentIndex: 1,
          toolCall: {
            type: "toolCall",
            id: "call-1",
            name: "write",
            arguments: JSON.parse(jsonPayload),
          },
        },
      },
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Plan step 1" },
            { type: "text", text: "Hello world!" },
          ],
        },
      },
    ];

    const stripVolatile = (list: RenderItem[]) =>
      list.map((item) => {
        const copy: Record<string, unknown> = { ...item };
        delete copy.id;
        delete copy.timestamp;
        return copy;
      });

    let sequential: RenderItem[] = [];
    for (const frame of frames) sequential = reduceEvent(sequential, frame);
    const batched = reduceEventsBatch([], frames);
    expect(stripVolatile(batched)).toEqual(stripVolatile(sequential));
  });

  it("coalesces 2,000 delta-mode toolcall_delta fragments so JSON.parse runs once", () => {
    let base = reduceEvent([], { type: "message_start", message: { role: "assistant" } });
    base = reduceEvent(base, {
      type: "message_update",
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 0,
        block: { type: "toolCall", id: "call-big", name: "write", arguments: {} },
      },
    });
    const body = "a".repeat(1980);
    const json = `{"path":"big.txt","content":"${body}"}`;
    const frames = Array.from(json, (ch) => ({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: ch },
    }));
    expect(frames.length).toBeGreaterThan(2000);

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      const next = reduceEventsBatch(base, frames);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      const tool = next.find((i): i is ToolItem => i.kind === "tool");
      expect(tool?.args).toEqual({ path: "big.txt", content: body });
      expect(tool?.argsText).toBe(json);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("tracks thinkingTitles live across thinking_start, thinking_delta, and message_end", () => {
    expect(latestThinkingTitle("Inspecting auth\nUpdating tests\n")).toBe("Updating tests");
    expect(latestThinkingTitle("   \n  ")).toBeUndefined();

    let items: RenderItem[] = [];
    items = reduceEvent(items, {
      type: "message_start",
      message: { role: "assistant", content: [] },
    });
    items = reduceEvent(items, {
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_start",
        contentIndex: 0,
        partial: { content: [{ type: "thinking", thinking: "", titles: true }] },
      },
    });
    items = reduceEventsBatch(items, [
      {
        type: "message_update",
        assistantMessageEvent: {
          type: "thinking_delta",
          contentIndex: 0,
          delta: "Reading config\nPatching parser",
          partial: { content: [{ type: "thinking", thinking: "Reading config\nPatching parser", titles: true }] },
        },
      },
    ]);
    const streaming = items.find((i): i is AssistantItem => i.kind === "assistant");
    expect(streaming?.thinkingTitled).toBe(true);
    expect(streaming?.thinkingTitle).toBe("Patching parser");

    items = reduceEvent(items, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Reading config\nPatching parser\nVerifying build", titles: true },
          { type: "text", text: "Done." },
        ],
      },
    });
    const settled = items.find((i): i is AssistantItem => i.kind === "assistant");
    expect(settled?.thinkingTitled).toBe(true);
    expect(settled?.thinkingTitle).toBe("Verifying build");

    // todo_updated and loop_updated are state-only frames and append no transcript rows.
    const before = items;
    expect(reduceEvent(before, { type: "todo_updated", phases: [] })).toBe(before);
    expect(reduceEvent(before, { type: "loop_updated", loop: null })).toBe(before);
  });

  it("peels Multiplayer guest [From <name>] prefix onto UserItem.guestSender in live and history paths", () => {
    const live = reduceEvent([], {
      type: "message_start",
      message: {
        role: "user",
        content: [{ type: "text", text: "[From Test]\nCan you tell me a story?" }],
      },
    });
    expect(live).toEqual([
      expect.objectContaining({
        kind: "user",
        guestSender: "Test",
        text: "Can you tell me a story?",
      }),
    ]);

    const history = historyToItems([
      {
        role: "user",
        content: "[From Alex]\nExplain this diff.",
      },
    ]);
    expect(history).toEqual([
      expect.objectContaining({
        kind: "user",
        guestSender: "Alex",
        text: "Explain this diff.",
      }),
    ]);
  });
});

